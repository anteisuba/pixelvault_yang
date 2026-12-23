import 'server-only'
import { readKlingDraft } from '@/lib/kling-draft'
import {
  resolveKlingDraft,
  validateKlingInput,
  klingFrameRatio,
} from './kling-video.service'

import {
  EXECUTION_INTERNAL,
  EXECUTION_WORKER,
  EXECUTION_WORKFLOW_IDS,
} from '@/constants/execution'
import { WORKER_VIDEO_PROVIDER_IDS } from '@/constants/worker-video-providers'
import { VIDEO_ASPECT_RATIOS } from '@/constants/video-options'
import {
  AI_MODELS,
  getExecutionModelId,
  getModelById,
  isH3RunnerModel,
  isH3RunnerReferenceModel,
} from '@/constants/models'
import { AI_ADAPTER_TYPES, getProviderLabel } from '@/constants/providers'
import type {
  GenerateVideoRequest,
  GenerationRecord,
  WorkerRunContext,
  VideoStatusResponseData,
  VideoSubmitResponseData,
} from '@/types'
import {
  createPresignedR2GetUrl,
  createPresignedR2PutUrl,
  fetchAsBuffer,
  generateStorageKey,
  isOwnedStorageUrl,
  r2ObjectExists,
  uploadToR2,
} from '@/services/storage/r2'
import {
  REFERENCE_AUDIO_MAX_BYTES,
  uploadReferenceAudio,
  validateReferenceAudio,
} from '@/services/audio-reference.service'
import {
  findCivitaiLorasWithDownloadDisabled,
  getCivitaiTokenByInternalUserId,
} from '@/features/lora/server'
import { prepareRunnerLoras } from '@/services/runner/civitai-lora-to-r2.service'
import {
  H3_FPS,
  H3_LATENT_R2_PREFIX,
  isH3Pass1Refinable,
  readH3LatentsFromSnapshot,
  type H3LatentsMetadata,
  type H3Mode,
} from '@/lib/h3-latents'
import { computeH3QuotaUnits, resolveH3QuotaMode } from '@/lib/h3-quota'
import {
  assertH3VideoQuotaNotExceeded,
  assertVideoGenerationLimitNotExceeded,
  failGenerationJob,
} from '@/services/usage.service'
import { buildVideoRecipeDraft } from '@/services/generation-recipe.service'
import {
  createWorkerGenerationJob,
  dispatchWorkerRunDurably,
} from '@/services/worker-dispatch-outbox.service'
import { buildGenerationFailureResponseFields } from '@/services/generation-failure-response.service'
import {
  getImageInputCount,
  parseWorkerJobMetadata,
} from '@/services/execution-callback.service'
import { ensureUser } from '@/services/user.service'
import {
  ownedCharacterCardIds,
  withCharacterVideoReferences,
} from '@/features/cards/server'
import {
  GenerateImageServiceError,
  resolveGenerationRoute,
  type ResolvedGenerationRoute,
} from '@/services/image/generate-image.service'
import {
  buildInternalUrl,
  isExecutionWorkerDispatchConfigured,
} from '@/services/execution-worker.service'
import { db } from '@/lib/db'
import { isGifImageUrl } from '@/lib/gif-image'
import { orientedSize, readImageHeader } from '@/lib/image-header'
import { logger } from '@/lib/logger'
import { isSvgImageUrl } from '@/lib/svg-image'
import { getVideoOutputSize } from '@/lib/video-utils'
import { validatePrompt } from '@/services/kernel/prompt-guard'
import {
  GENERATION_STAGE,
  GenerationStageTimer,
} from '@/lib/generation-observability'
import { validateVideoGenerationInput } from '@/services/video-generation-validation.service'
import { reconcileActiveGenerationJob } from '@/services/execution-sweeper.service'

/**
 * 能派给执行 Worker 的视频服务商：名单在共享契约 `worker-video-providers.ts`，
 * Worker 的提交 / 轮询驱动表按同一份穷举，两边不会再对不上。
 */
// 赋值这一步就是编译期检查：名单里每一家都得是真实存在的 adapter 类型。
const WORKER_VIDEO_ADAPTER_IDS: readonly `${AI_ADAPTER_TYPES}`[] =
  WORKER_VIDEO_PROVIDER_IDS
const WORKER_CAPABLE_VIDEO_ADAPTERS: ReadonlySet<string> = new Set(
  WORKER_VIDEO_ADAPTER_IDS,
)

function canSubmitVideoViaExecutionWorker(route: {
  adapterType: string
  resolvedApiKeyId?: string | null
  isFreeGeneration?: boolean
}): boolean {
  return (
    isExecutionWorkerDispatchConfigured() &&
    WORKER_CAPABLE_VIDEO_ADAPTERS.has(route.adapterType) &&
    (route.adapterType === AI_ADAPTER_TYPES.RUNNER ||
      Boolean(route.resolvedApiKeyId) ||
      route.isFreeGeneration === true)
  )
}

function h3BaseModelId(modelId: string): string {
  if (modelId === AI_MODELS.MINIMAX_H3_PRISM_RUNNER_REFERENCE) {
    return AI_MODELS.MINIMAX_H3_PRISM_RUNNER
  }
  if (modelId === AI_MODELS.MINIMAX_H3_OFFICIAL_RUNNER_REFERENCE) {
    return AI_MODELS.MINIMAX_H3_OFFICIAL_RUNNER
  }
  return modelId
}

interface ResolvedH3Parent {
  readonly action: 'refine' | 'continue'
  readonly latents: H3LatentsMetadata
  readonly pass1Key: string
  readonly pass2Key?: string
  readonly modelId: string
  readonly aspectRatio: GenerateVideoRequest['aspectRatio']
  readonly resolution: '480p' | '1080p'
}

function isOwnedH3Latent(
  key: string | undefined,
  userId: string,
  pass: 'pass1' | 'pass2',
): key is string {
  if (!key) return false
  const [prefix, owner, jobId, filename, extra] = key.split('/')
  return (
    prefix === H3_LATENT_R2_PREFIX &&
    owner === userId &&
    /^[\w-]+$/.test(jobId) &&
    filename === `${pass}.safetensors` &&
    extra === undefined
  )
}

async function resolveH3Parent(
  userId: string,
  input: GenerateVideoRequest,
): Promise<ResolvedH3Parent | null> {
  const { h3RefineParentGenerationId, h3ContinueParentGenerationId } = input
  const parentGenerationId =
    h3RefineParentGenerationId ?? h3ContinueParentGenerationId
  if (!parentGenerationId) return null
  if (h3RefineParentGenerationId && h3ContinueParentGenerationId) {
    throw new GenerateImageServiceError(
      'VALIDATION_ERROR',
      'Choose either refinement or continuation',
      400,
    )
  }
  const action = h3RefineParentGenerationId ? 'refine' : 'continue'
  const parent = await db.generation.findUnique({
    where: {
      id: parentGenerationId,
      userId,
      outputType: 'VIDEO',
      status: 'COMPLETED',
    },
    select: {
      model: true,
      recipe: true,
      snapshot: true,
    },
  })
  if (!parent || !isH3RunnerModel(parent.model)) {
    throw new GenerateImageServiceError(
      'NOT_FOUND',
      'Parent generation not found',
      404,
    )
  }
  const latents = readH3LatentsFromSnapshot(parent.snapshot)
  const needsPass2 = action === 'continue' && latents?.mode !== 'pass1'
  const pass2Key = needsPass2 ? latents?.pass2Key : undefined
  const recipe = parent.recipe
  const storedRatio =
    recipe && typeof recipe === 'object' && !Array.isArray(recipe)
      ? VIDEO_ASPECT_RATIOS.find((ratio) => ratio === recipe.aspectRatio)
      : undefined
  if (
    !latents ||
    latents.checkpointId !== getExecutionModelId(parent.model) ||
    !(Date.parse(latents.expiresAt) > Date.now()) ||
    !isOwnedH3Latent(latents.pass1Key, userId, 'pass1') ||
    (needsPass2 && !isOwnedH3Latent(pass2Key, userId, 'pass2')) ||
    (action === 'refine' && !isH3Pass1Refinable(latents)) ||
    (action === 'continue' &&
      (!storedRatio ||
        !latents.pass1Width ||
        !latents.pass1Height ||
        !latents.pass2Width ||
        !latents.pass2Height))
  ) {
    throw new GenerateImageServiceError(
      'VALIDATION_ERROR',
      'The parent clip has missing, invalid or expired H3 latents.',
      410,
    )
  }
  const resolution = action === 'refine' || needsPass2 ? '1080p' : '480p'
  if (
    action === 'continue' &&
    (h3BaseModelId(input.modelId) !== h3BaseModelId(parent.model) ||
      (input.resolution && input.resolution !== resolution))
  ) {
    throw new GenerateImageServiceError(
      'VALIDATION_ERROR',
      'H3 continuation requires the original model and resolution.',
      400,
    )
  }
  const exists = await Promise.all([
    r2ObjectExists(latents.pass1Key),
    ...(pass2Key ? [r2ObjectExists(pass2Key)] : []),
  ])
  if (!exists.every(Boolean)) {
    throw new GenerateImageServiceError(
      'VALIDATION_ERROR',
      'The parent clip is missing a required H3 latent in storage.',
      410,
    )
  }
  return {
    action,
    latents,
    pass1Key: latents.pass1Key,
    pass2Key,
    modelId:
      action === 'continue' &&
      (input.referenceImage ||
        input.referenceImages?.length ||
        input.audioUrls?.length)
        ? input.modelId
        : h3BaseModelId(parent.model),
    aspectRatio: storedRatio ?? input.aspectRatio,
    resolution,
  }
}

// ─── Submit video to fal.ai queue ────────────────────────────────

export async function submitVideoGeneration(
  clerkId: string,
  input: GenerateVideoRequest,
  jobId?: string,
): Promise<VideoSubmitResponseData> {
  const dbUser = await ensureUser(clerkId)

  return submitVideoGenerationForUserId(dbUser.id, input, jobId)
}

export async function submitVideoGenerationForUserId(
  userId: string,
  request: GenerateVideoRequest,
  jobId?: string,
): Promise<VideoSubmitResponseData> {
  // 归属只记本人的角色卡（与出图同一道）。
  const characterCardIds = await ownedCharacterCardIds(
    userId,
    request.characterCardIds ?? [],
  )
  const owned: GenerateVideoRequest = {
    ...request,
    characterCardIds:
      characterCardIds.length > 0 ? characterCardIds : undefined,
  }
  // 卡片总线的视频出口：@ 了角色的镜头，把她勾的图追加进参考图（按端点封顶）。
  const klingDraft = await resolveKlingDraft(userId, owned)
  const input: GenerateVideoRequest & { h3CastPrompt?: string } =
    klingDraft?.input ?? (await withCharacterVideoReferences(userId, owned))
  validateKlingInput(input)
  if (
    input.h3ReferenceRegions &&
    (!isH3RunnerReferenceModel(input.modelId) ||
      input.h3RefineParentGenerationId ||
      input.h3ReferenceRegions.length !==
        (input.referenceImages?.length || (input.referenceImage ? 1 : 0)))
  ) {
    throw new GenerateImageServiceError(
      'VALIDATION_ERROR',
      'Supply one H3 crop or null per reference picture.',
      400,
    )
  }
  // 参考图 / 首帧只吃静态位图：SVG（GPT Image 的矢量输出）与 GIF 动图（只看一帧）
  // 在这里拦成 400，文案分开（SVG 先转 PNG，GIF 先取首帧）。放在角色卡追加之后，
  // 卡里挑的图一起查。
  const imageInputs = [input.referenceImage, ...(input.referenceImages ?? [])]
  if (imageInputs.some((url) => isSvgImageUrl(url))) {
    throw new GenerateImageServiceError(
      'VALIDATION_ERROR',
      "SVG images can't be used as input. Convert it to PNG first.",
      400,
    )
  }
  if (imageInputs.some((url) => isGifImageUrl(url))) {
    throw new GenerateImageServiceError(
      'VALIDATION_ERROR',
      "GIF images can't be used as input. Extract its first frame as a PNG to continue.",
      400,
    )
  }
  const h3Parent = await resolveH3Parent(userId, input)
  const effectiveInput: GenerateVideoRequest = h3Parent
    ? {
        ...input,
        modelId: h3Parent.modelId,
        aspectRatio: h3Parent.aspectRatio,
        resolution: h3Parent.resolution,
        // A refine keeps the parent's frame count in the recipe, dispatch
        // and quota. A continuation uses the newly requested duration.
        ...(h3Parent.action === 'refine' && h3Parent.latents.frames
          ? {
              duration: Math.round(h3Parent.latents.frames / H3_FPS),
              referenceImage: undefined,
              referenceImages: undefined,
            }
          : {}),
      }
    : input

  const timer = new GenerationStageTimer({
    outputType: 'VIDEO',
    modelId: effectiveInput.modelId,
  })

  const { executionRoute, provider, modelConfig } = await timer.measure(
    GENERATION_STAGE.AUTH_ROUTE_RESOLVE,
    async () => {
      // 长度只认模型自己声明的上限（厂商硬上限）；没声明就不拦（owner 2026-09-27）。
      const promptCheck = validatePrompt(
        effectiveInput.prompt,
        getModelById(effectiveInput.modelId)?.maxPromptChars ?? null,
      )
      if (!promptCheck.valid) {
        throw new GenerateImageServiceError(
          'PROVIDER_ERROR',
          promptCheck.reason ?? 'Invalid prompt',
          400,
        )
      }

      validateVideoGenerationInput({
        modelId: effectiveInput.modelId,
        aspectRatio: effectiveInput.aspectRatio,
        duration: effectiveInput.duration,
        referenceImage:
          effectiveInput.referenceImage ?? effectiveInput.referenceImages?.[0],
        referenceImages: effectiveInput.referenceImages,
        audioUrls: effectiveInput.audioUrls,
        videoUrls: effectiveInput.videoUrls,
        resolution: effectiveInput.resolution,
      })

      const resolvedRoute = await resolveGenerationRoute(userId, effectiveInput)
      if (
        effectiveInput.modelId === AI_MODELS.KLING_45_PREVIEW &&
        (resolvedRoute.adapterType !== AI_ADAPTER_TYPES.KLING ||
          !resolvedRoute.resolvedApiKeyId ||
          (klingDraft &&
            resolvedRoute.resolvedApiKeyId !== effectiveInput.apiKeyId))
      ) {
        throw new GenerateImageServiceError(
          'MISSING_API_KEY',
          'Kling video requires a saved Kling API key.',
          400,
        )
      }
      const resolvedProvider = getProviderLabel(resolvedRoute.providerConfig)

      return {
        executionRoute: resolvedRoute,
        provider: resolvedProvider,
        modelConfig:
          resolvedRoute.modelConfig ?? getModelById(resolvedRoute.modelId),
      }
    },
  )

  timer.setContext({
    modelId: executionRoute.modelId,
    adapterType: executionRoute.adapterType,
    provider,
    routeKind: executionRoute.isFreeGeneration ? 'free-tier' : 'user-key',
  })

  if (modelConfig && canSubmitVideoViaExecutionWorker(executionRoute)) {
    return submitFalVideoWorkerRun({
      jobId,
      input: effectiveInput,
      h3CastPrompt:
        h3Parent?.action === 'refine' ? undefined : input.h3CastPrompt,
      userId,
      adapterType: executionRoute.adapterType,
      provider,
      routeModelId: executionRoute.modelId,
      apiKeyId: executionRoute.resolvedApiKeyId ?? effectiveInput.apiKeyId,
      useSystemKey:
        executionRoute.isFreeGeneration === true &&
        !executionRoute.resolvedApiKeyId,
      isFreeGeneration: executionRoute.isFreeGeneration,
      // resolvedApiKeyId 非空 = 调用方自带 key(BYOK)，平台没掏钱。
      isPlatformFunded: !executionRoute.resolvedApiKeyId,
      modelConfig,
      externalModelId: executionRoute.externalModelId,
      h3Parent,
      klingDraft,
      providerBaseUrl:
        executionRoute.providerConfig.baseUrl ||
        modelConfig.providerConfig.baseUrl,
      timer,
    })
  }

  throw new GenerateImageServiceError(
    'UNSUPPORTED_MODEL',
    'This video provider has not been migrated to the execution worker yet',
    501,
  )
}

/** External previews may redirect or expire. The GPU only downloads our stored audio. */
async function prepareH3Voices(userId: string, input: GenerateVideoRequest) {
  if (!input.audioBindings?.length) return input
  const audioBindings = await Promise.all(
    input.audioBindings.map(async (binding) => {
      if (isOwnedStorageUrl(binding.url)) return binding
      const { buffer, mimeType } = await fetchAsBuffer(binding.url, {
        maxBytes: REFERENCE_AUDIO_MAX_BYTES,
        signal: AbortSignal.timeout(30_000),
      }).catch(() => {
        throw new GenerateImageServiceError(
          'VALIDATION_ERROR',
          'Could not read the H3 voice sample.',
          400,
        )
      })
      const type = mimeType.split(';')[0].trim().toLowerCase()
      const error = validateReferenceAudio(buffer, type)
      if (error)
        throw new GenerateImageServiceError(
          'VALIDATION_ERROR',
          error.message,
          400,
        )
      const stored = await uploadReferenceAudio({
        userId,
        fileBuffer: buffer,
        mimeType: type,
      })
      return { ...binding, url: stored.url }
    }),
  )
  return {
    ...input,
    audioBindings,
    audioUrls: audioBindings.map(({ url }) => url),
  }
}

async function submitFalVideoWorkerRun(params: {
  jobId?: string
  input: GenerateVideoRequest
  h3CastPrompt?: string
  userId: string
  adapterType: string
  provider: string
  routeModelId: string
  apiKeyId?: string | null
  useSystemKey: boolean
  isFreeGeneration?: boolean
  isPlatformFunded: boolean
  modelConfig: NonNullable<ResolvedGenerationRoute['modelConfig']>
  externalModelId?: string
  klingDraft?: Awaited<ReturnType<typeof resolveKlingDraft>>
  h3Parent: ResolvedH3Parent | null
  providerBaseUrl: string
  timer: GenerationStageTimer
}): Promise<VideoSubmitResponseData> {
  const {
    jobId,
    userId,
    adapterType,
    provider,
    routeModelId,
    apiKeyId,
    useSystemKey,
    isFreeGeneration,
    isPlatformFunded,
    modelConfig,
    externalModelId,
    h3Parent,
    providerBaseUrl,
    timer,
  } = params

  const isRunner = adapterType === AI_ADAPTER_TYPES.RUNNER
  let input = params.input
  if (!isRunner && !apiKeyId && !useSystemKey) {
    throw new GenerateImageServiceError(
      'MISSING_API_KEY',
      'Execution worker runs require a saved API key or platform key',
      400,
    )
  }

  // The effective input already reflects the parent for a refine.
  const h3Mode: H3Mode | null = isRunner
    ? resolveH3QuotaMode({
        resolution: input.resolution,
        isRefine: h3Parent?.action === 'refine',
      })
    : null
  const h3QuotaUnits = h3Mode
    ? computeH3QuotaUnits({ mode: h3Mode, duration: input.duration })
    : 1

  // Fast-fail quota & concurrency guardrails before uploading reference images
  // or creating presigned R2 URLs. Re-checked atomically under DB lock inside
  // `createWorkerGenerationJob`.
  if (isRunner) {
    await assertH3VideoQuotaNotExceeded(userId, h3QuotaUnits)
  }
  await assertVideoGenerationLimitNotExceeded(userId)

  // A draft and its refine can share one stack. Only resolve weights for
  // the pass being run, before checking download permissions or signing URLs.
  const h3Loras = h3Mode
    ? (input.loras ?? []).filter(
        (lora) =>
          lora.scale !== 0 &&
          !(h3Mode === 'pass1' && lora.pass === 'pass2') &&
          !(h3Mode === 'pass2_refine' && lora.pass === 'pass1'),
      )
    : []
  if (h3Loras.length > 0) {
    const blocked = await findCivitaiLorasWithDownloadDisabled(
      h3Loras.map((lora) => lora.url),
    )
    if (blocked.length > 0) {
      const names = blocked
        .map((policy) => policy.name ?? `#${policy.modelVersionId}`)
        .join('、')
      throw new GenerateImageServiceError(
        'LORA_DOWNLOAD_DISABLED',
        `The creator disabled downloads for this LoRA on Civitai (${names}), so no backend can fetch its weights. Pick a different LoRA.`,
        422,
      )
    }
  }

  if (h3Mode) input = await prepareH3Voices(userId, input)
  // Multi-reference models (Veo 3.1) supply `referenceImages`; for everything
  // else we just upload the singular `referenceImage`. Parallel uploads keep
  // multi-image latency under the slowest single image, not their sum.
  const sourceRefs: string[] =
    input.referenceImages && input.referenceImages.length > 0
      ? input.referenceImages
      : input.referenceImage
        ? [input.referenceImage]
        : []
  let firstFrameAspectRatio: string | undefined = params.klingDraft?.ratio
  const uploadedRefUrls: string[] =
    sourceRefs.length > 0
      ? await timer.measure(GENERATION_STAGE.REFERENCE_UPLOAD, () =>
          Promise.all(
            sourceRefs.map(async (ref, index) => {
              const refKey = generateStorageKey('IMAGE', userId)
              const { buffer: refBuffer, mimeType: refMimeType } =
                await fetchAsBuffer(ref)
              if (adapterType === AI_ADAPTER_TYPES.KLING) {
                const ratio = klingFrameRatio(refBuffer)
                if (index === 0) firstFrameAspectRatio = ratio
              }
              const region = input.h3ReferenceRegions?.[index]
              if (region) {
                const header = readImageHeader(refBuffer)
                const size = header && orientedSize(header)
                const [x, y, width, height] = region
                if (
                  !size ||
                  x + width > size.width ||
                  y + height > size.height
                ) {
                  throw new GenerateImageServiceError(
                    'VALIDATION_ERROR',
                    'H3 crop exceeds the reference picture bounds.',
                    400,
                  )
                }
              }
              if (
                index === 0 &&
                modelConfig.id === AI_MODELS.MINIMAX_H3_MAX_TURBO
              ) {
                const header = readImageHeader(refBuffer)
                if (header) {
                  const { width, height } = orientedSize(header)
                  firstFrameAspectRatio = `${width}:${height}`
                }
              }
              return uploadToR2({
                data: refBuffer,
                key: refKey,
                mimeType: refMimeType,
              })
            }),
          ),
        )
      : []
  const referenceImageUrl: string | undefined = uploadedRefUrls[0]

  const { width, height } = getVideoOutputSize(
    firstFrameAspectRatio ?? input.aspectRatio,
    modelConfig.videoKind === 'edit'
      ? (modelConfig.videoDefaults?.resolution ?? input.resolution)
      : (input.resolution ?? modelConfig.videoDefaults?.resolution),
  )
  const outputStorageKey = generateStorageKey('VIDEO', userId)
  const metadata = {
    workerManaged: true,
    outputType: 'VIDEO',
    workflowId: input.workflowId,
    executionWorkflowId: EXECUTION_WORKFLOW_IDS.FAL_QUEUE,
    referenceImageUrl,
    characterCardIds: input.characterCardIds,
    characterLookIds: input.characterLookIds,
    isFreeGeneration,
    /**
     * 助手给这一枪起的名（切片 Y）。⭐ 只能搭这趟队列元数据走：视频生成是异步的，
     * 请求这一跳只建 job，产物名要等几十秒后的回调（`execution-callback.service`）
     * 才写得进 snapshot。⚠ 缺席 = 没人给名字，摘要照旧从提示词里摘一段。
     */
    displayLabel: input.displayLabel,
    /** 生成配方草稿（p-auto-recipe）：回调落库时补上服务商回传的种子，写进 Generation.recipe。 */
    recipe: buildVideoRecipeDraft({
      modelId: routeModelId,
      prompt: input.prompt,
      workflowId: input.workflowId,
      negativePrompt: input.negativePrompt,
      aspectRatio: input.aspectRatio,
      duration: input.duration,
      resolution: input.resolution,
      seed: input.seed,
      generateAudio: input.generateAudio,
      klingPromptMode: input.klingPromptMode,
      referenceImages: uploadedRefUrls,
      videoUrls: input.videoUrls,
      audioUrls: input.audioUrls,
      audioBindings: isH3RunnerModel(routeModelId)
        ? input.audioBindings
        : undefined,
      h3ReferenceRegions: input.h3ReferenceRegions,
      loras: h3Loras,
      characterCardIds: input.characterCardIds,
    }),
  }

  const generationJob = await timer.measure(GENERATION_STAGE.JOB_CREATE, () =>
    createWorkerGenerationJob({
      id: jobId,
      userId,
      adapterType,
      provider,
      modelId: routeModelId,
      outputType: 'VIDEO',
      quotaUnits: h3QuotaUnits,
      prompt: input.prompt,
      externalRequestId: JSON.stringify(metadata),
      isPlatformFunded,
      conversationId: input.conversationId,
    }),
  )
  timer.setContext({ jobId: generationJob.id })

  const isSandAi = adapterType === AI_ADAPTER_TYPES.SAND_AI
  try {
    let h3Runner:
      | Extract<
          WorkerRunContext,
          { outputType: 'VIDEO' }
        >['providerInput']['h3Runner']
      | undefined

    if (isRunner && h3Mode) {
      const posterKey = outputStorageKey.replace(/\.mp4$/i, '-poster.jpg')
      const pass1LatentKey =
        h3Mode !== 'pass2_refine'
          ? `${H3_LATENT_R2_PREFIX}/${userId}/${generationJob.id}/pass1.safetensors`
          : undefined
      const pass2LatentKey =
        h3Mode !== 'pass1'
          ? `${H3_LATENT_R2_PREFIX}/${userId}/${generationJob.id}/pass2.safetensors`
          : undefined

      const [
        videoPutUrl,
        posterPutUrl,
        pass1PutUrl,
        pass2PutUrl,
        parentPass1LatentUrl,
        parentPass2LatentUrl,
        preparedLoras,
      ] = await Promise.all([
        createPresignedR2PutUrl({
          key: outputStorageKey,
          mimeType: 'video/mp4',
          expiresInSeconds: 3600,
          cacheControl: 'public, max-age=31536000, immutable',
        }),
        createPresignedR2PutUrl({
          key: posterKey,
          mimeType: 'image/jpeg',
          expiresInSeconds: 3600,
          cacheControl: 'public, max-age=31536000, immutable',
        }),
        pass1LatentKey
          ? createPresignedR2PutUrl({
              key: pass1LatentKey,
              mimeType: 'application/octet-stream',
              expiresInSeconds: 3600,
            })
          : Promise.resolve(undefined),
        pass2LatentKey
          ? createPresignedR2PutUrl({
              key: pass2LatentKey,
              mimeType: 'application/octet-stream',
              expiresInSeconds: 3600,
            })
          : Promise.resolve(undefined),
        h3Parent
          ? createPresignedR2GetUrl({
              key: h3Parent.pass1Key,
              expiresInSeconds: 3600,
            })
          : Promise.resolve(undefined),
        h3Parent?.pass2Key
          ? createPresignedR2GetUrl({
              key: h3Parent.pass2Key,
              expiresInSeconds: 3600,
            })
          : Promise.resolve(undefined),
        h3Loras.length > 0
          ? (async () => {
              const userCivitaiToken = await getCivitaiTokenByInternalUserId(
                userId,
              ).catch(() => null)
              try {
                return await prepareRunnerLoras(h3Loras, userCivitaiToken, {
                  requesterUserId: userId,
                })
              } catch (error) {
                const runnerCode =
                  error instanceof Error && 'code' in error
                    ? error.code
                    : undefined
                throw new GenerateImageServiceError(
                  runnerCode === 'AUTH_REQUIRED'
                    ? 'INVALID_API_KEY'
                    : 'PROVIDER_ERROR',
                  error instanceof Error
                    ? error.message
                    : 'Failed to prepare runner LoRA',
                  runnerCode === 'AUTH_REQUIRED'
                    ? 401
                    : runnerCode === 'ACCESS_DENIED'
                      ? 403
                      : 502,
                )
              }
            })()
          : Promise.resolve([]),
      ])

      h3Runner = {
        referenceRegions: input.h3ReferenceRegions,
        mode: h3Mode,
        checkpointId:
          h3Parent?.latents.checkpointId ??
          externalModelId ??
          getExecutionModelId(routeModelId),
        outputUploads: {
          video: {
            url: videoPutUrl,
            contentType: 'video/mp4',
            cacheControl: 'public, max-age=31536000, immutable',
          },
          poster: {
            url: posterPutUrl,
            contentType: 'image/jpeg',
            cacheControl: 'public, max-age=31536000, immutable',
          },
          ...(pass1PutUrl
            ? {
                pass1Latent: {
                  url: pass1PutUrl,
                  contentType: 'application/octet-stream',
                },
              }
            : {}),
          ...(pass2PutUrl
            ? {
                pass2Latent: {
                  url: pass2PutUrl,
                  contentType: 'application/octet-stream',
                },
              }
            : {}),
        },
        posterKey,
        ...(pass1LatentKey ? { pass1LatentKey } : {}),
        ...(pass2LatentKey ? { pass2LatentKey } : {}),
        ...(parentPass1LatentUrl ? { parentPass1LatentUrl } : {}),
        ...(parentPass2LatentUrl ? { parentPass2LatentUrl } : {}),
        ...(h3Parent?.action === 'refine'
          ? {
              pass1LatentKey: h3Parent.pass1Key,
              pass1ExpiresAt: h3Parent.latents.expiresAt,
              frames: h3Parent.latents.frames,
            }
          : {}),
        ...(h3Parent
          ? {
              pass1Width: h3Parent.latents.pass1Width,
              pass1Height: h3Parent.latents.pass1Height,
              pass2Width: h3Parent.latents.pass2Width,
              pass2Height: h3Parent.latents.pass2Height,
            }
          : {}),
        ...(preparedLoras.length > 0
          ? {
              loras: preparedLoras.map((lora, index) => ({
                filename: lora.filename,
                url: lora.downloadUrl,
                source: lora.source ?? 'r2',
                ...(lora.sha256 ? { sha256: lora.sha256 } : {}),
                strength: lora.scale,
                pass: h3Loras[index].pass ?? 'both',
              })),
            }
          : {}),
      }
    }

    const runContext: WorkerRunContext = {
      runId: generationJob.id,
      workflowId: EXECUTION_WORKFLOW_IDS.FAL_QUEUE,
      outputType: 'VIDEO',
      providerId: adapterType,
      apiKeyId: apiKeyId ?? undefined,
      useSystemKey: useSystemKey || undefined,
      callbackUrl: buildInternalUrl(EXECUTION_INTERNAL.CALLBACK_PATH),
      resolveKeyUrl: buildInternalUrl(EXECUTION_INTERNAL.RESOLVE_KEY_PATH),
      timeoutMs: isRunner
        ? EXECUTION_WORKER.RUNNER_VIDEO_TIMEOUT_MS
        : isSandAi
          ? EXECUTION_WORKER.SAND_AI_TIMEOUT_MS
          : (modelConfig.timeoutMs ?? EXECUTION_WORKER.DEFAULT_TIMEOUT_MS),
      maxAttempts: isRunner
        ? EXECUTION_WORKER.RUNNER_VIDEO_MAX_ATTEMPTS
        : isSandAi
          ? EXECUTION_WORKER.SAND_AI_MAX_ATTEMPTS
          : EXECUTION_WORKER.DEFAULT_MAX_ATTEMPTS,
      pollIntervalMs: isRunner
        ? EXECUTION_WORKER.RUNNER_VIDEO_POLL_INTERVAL_MS
        : isSandAi
          ? EXECUTION_WORKER.SAND_AI_POLL_INTERVAL_MS
          : EXECUTION_WORKER.DEFAULT_POLL_INTERVAL_MS,
      providerInput: {
        prompt: params.h3CastPrompt
          ? `${params.h3CastPrompt}\n${input.prompt}`
          : input.prompt,
        modelId: routeModelId,
        externalModelId: externalModelId ?? getExecutionModelId(routeModelId),
        aspectRatio: input.aspectRatio,
        duration: input.duration,
        referenceImage: referenceImageUrl,
        referenceImages:
          uploadedRefUrls.length > 1 ? uploadedRefUrls : undefined,
        audioUrls:
          input.audioUrls && input.audioUrls.length > 0
            ? input.audioUrls
            : undefined,
        audioBindings:
          input.audioBindings && input.audioBindings.length > 0
            ? input.audioBindings
            : undefined,
        videoUrls:
          input.videoUrls && input.videoUrls.length > 0
            ? input.videoUrls
            : undefined,
        negativePrompt: input.negativePrompt,
        generateAudio: input.generateAudio,
        seed: input.seed,
        resolution: input.resolution,
        i2vModelId: modelConfig.i2vModelId,
        videoDefaults: modelConfig.videoDefaults,
        providerBaseUrl,
        outputStorageKey,
        ...(h3Runner ? { h3Runner } : {}),
        ...(params.klingDraft ? { klingDraftId: params.klingDraft.id } : {}),
        ...(input.klingPromptMode
          ? { klingPromptMode: input.klingPromptMode }
          : {}),
        width,
        height,
      },
    }

    const dispatch = await timer.measure(GENERATION_STAGE.WORKER_DISPATCH, () =>
      dispatchWorkerRunDurably(runContext),
    )
    if (!dispatch.delivered) {
      // 送没送到不知道：任务照常交回，状态轮询会从 outbox 补发（Worker 按 job.id 去重）。
      timer.log({ workflowInstanceId: generationJob.id })
      return { jobId: generationJob.id, requestId: generationJob.id }
    }

    try {
      await timer.measure(GENERATION_STAGE.DB_FINALIZE, () =>
        db.generationJob.update({
          where: { id: generationJob.id },
          data: {
            externalRequestId: JSON.stringify({
              ...metadata,
              workflowInstanceId: dispatch.workflowInstanceId,
            }),
          },
        }),
      )
    } catch (error) {
      logger.warn(
        'Video workflow accepted but workflow metadata persistence failed',
        {
          jobId: generationJob.id,
          workflowInstanceId: dispatch.workflowInstanceId,
          error: error instanceof Error ? error.message : String(error),
        },
      )
    }

    logger.info('FAL video dispatched to execution worker', {
      jobId: generationJob.id,
      workflowInstanceId: dispatch.workflowInstanceId,
    })
    timer.log({ workflowInstanceId: dispatch.workflowInstanceId })

    return {
      jobId: generationJob.id,
      requestId: dispatch.workflowInstanceId,
    }
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : 'Failed to dispatch execution worker'

    await failGenerationJob(generationJob.id, {
      errorMessage: message,
    })

    throw error
  }
}

// ─── Check video generation status ──────────────────────────────

export async function checkVideoGenerationStatus(
  clerkId: string,
  jobId: string,
): Promise<VideoStatusResponseData> {
  const job = await db.generationJob.findFirst({
    where: { id: jobId, user: { clerkId } },
  })

  if (!job) {
    throw new GenerateImageServiceError(
      'JOB_NOT_FOUND',
      'Video generation job not found',
      404,
    )
  }

  const reconciled = await reconcileActiveGenerationJob(job)
  if (reconciled) {
    return { jobId: job.id, status: 'FAILED', ...reconciled }
  }

  // Already completed — return cached result
  if (job.status === 'COMPLETED') {
    const generation = job.generationId
      ? await db.generation.findUnique({ where: { id: job.generationId } })
      : null
    // 出完又被删掉了：没有东西可交，⛔ 说成「还在跑」让卡一直转。
    if (!generation) {
      throw new GenerateImageServiceError(
        'JOB_NOT_FOUND',
        'Video generation result no longer exists',
        404,
      )
    }
    return {
      jobId: job.id,
      status: 'COMPLETED',
      generation: mapGenerationToRecord(generation),
    }
  }

  // Already failed
  if (job.status === 'FAILED') {
    const metadata = parseWorkerJobMetadata(job.externalRequestId)
    return {
      jobId: job.id,
      status: 'FAILED',
      ...buildGenerationFailureResponseFields({
        ...job,
        hasReferenceImage: getImageInputCount(metadata) > 0,
      }),
    }
  }

  // User-cancelled (see generation-cancel.service.ts)
  if (job.status === 'CANCELLED') {
    return { jobId: job.id, status: 'CANCELLED' }
  }

  if (!job.externalRequestId) {
    throw new GenerateImageServiceError(
      'INVALID_JOB',
      'Job has no external request ID',
      400,
    )
  }

  // Parse stored queue metadata
  let queueMeta: {
    workerManaged?: boolean
  }
  try {
    queueMeta = JSON.parse(job.externalRequestId)
  } catch {
    throw new GenerateImageServiceError(
      'INVALID_JOB',
      'Job has invalid queue metadata',
      400,
    )
  }

  if (queueMeta.workerManaged) {
    return { jobId: job.id, status: 'IN_PROGRESS' }
  }

  await failGenerationJob(job.id, {
    errorMessage:
      'Legacy inline video jobs are no longer supported; video execution must run on the execution worker',
  })
  return {
    jobId: job.id,
    status: 'FAILED',
    error:
      'Legacy inline video jobs are no longer supported; video execution must run on the execution worker',
  }
}

// ─── Helpers ─────────────────────────────────────────────────────

function mapGenerationToRecord(gen: {
  id: string
  createdAt: Date
  outputType: string
  status: string
  url: string
  storageKey: string
  mimeType: string
  thumbnailUrl?: string | null
  thumbnailStorageKey?: string | null
  previewUrl?: string | null
  previewStorageKey?: string | null
  width: number
  height: number
  duration?: number | null
  prompt: string
  negativePrompt?: string | null
  model: string
  provider: string
  requestCount: number
  isPublic: boolean
  isPromptPublic: boolean
  userId?: string | null
  seed?: bigint | string | number | null
  snapshot?: unknown
}): GenerationRecord {
  const klingDraft = readKlingDraft(gen.snapshot)
  const h3Latents = readH3LatentsFromSnapshot(gen.snapshot)
  return {
    id: gen.id,
    createdAt: gen.createdAt,
    outputType: gen.outputType as GenerationRecord['outputType'],
    status: gen.status as GenerationRecord['status'],
    url: gen.url,
    storageKey: gen.storageKey,
    mimeType: gen.mimeType,
    thumbnailUrl: gen.thumbnailUrl,
    thumbnailStorageKey: gen.thumbnailStorageKey,
    previewUrl: gen.previewUrl,
    previewStorageKey: gen.previewStorageKey,
    width: gen.width,
    height: gen.height,
    duration: gen.duration,
    prompt: gen.prompt,
    negativePrompt: gen.negativePrompt,
    model: gen.model,
    provider: gen.provider,
    requestCount: gen.requestCount,
    isPublic: gen.isPublic,
    isPromptPublic: gen.isPromptPublic,
    userId: gen.userId,
    // Generation.seed is a prisma BigInt — coerce to number for JSON-safe
    // serialization in the video status API (seed ≤ 2^31, Number is exact).
    // Without this, JSON.stringify throws "Do not know how to serialize a BigInt".
    seed: gen.seed != null ? Number(gen.seed) : null,
    ...(klingDraft ? { klingDraftExpiresAt: klingDraft.expiresAt } : {}),
    ...(h3Latents ? { h3Latents } : {}),
  }
}
