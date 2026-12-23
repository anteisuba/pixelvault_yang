import 'server-only'

import {
  EXECUTION_INTERNAL,
  EXECUTION_WORKER,
  EXECUTION_WORKFLOW_IDS,
} from '@/constants/execution'
import { WORKER_VIDEO_PROVIDER_IDS } from '@/constants/worker-video-providers'
import {
  AI_MODELS,
  getExecutionModelId,
  getModelById,
  isH3RunnerModel,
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
  r2ObjectExists,
  uploadToR2,
} from '@/services/storage/r2'
import {
  findCivitaiLorasWithDownloadDisabled,
  getCivitaiTokenByInternalUserId,
} from '@/features/lora/server'
import { prepareRunnerLoras } from '@/services/runner/civitai-lora-to-r2.service'
import {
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

function normalizeH3RefineModelId(modelId: string): string {
  if (modelId === AI_MODELS.MINIMAX_H3_PRISM_RUNNER_REFERENCE) {
    return AI_MODELS.MINIMAX_H3_PRISM_RUNNER
  }
  if (modelId === AI_MODELS.MINIMAX_H3_OFFICIAL_RUNNER_REFERENCE) {
    return AI_MODELS.MINIMAX_H3_OFFICIAL_RUNNER
  }
  return modelId
}

interface ResolvedH3RefineParent {
  readonly parentGenerationId: string
  readonly latents: H3LatentsMetadata
  readonly pass1Key: string
  readonly modelId: string
}

async function resolveH3RefineParent(
  userId: string,
  parentGenerationId: string,
  requestedModelId: string,
): Promise<ResolvedH3RefineParent> {
  const parent = await db.generation.findUnique({
    where: { id: parentGenerationId },
    select: {
      id: true,
      userId: true,
      model: true,
      snapshot: true,
    },
  })
  if (!parent || parent.userId !== userId) {
    throw new GenerateImageServiceError(
      'NOT_FOUND',
      'Parent generation not found',
      404,
    )
  }
  const latents = readH3LatentsFromSnapshot(parent.snapshot)
  if (!latents || !isH3Pass1Refinable(latents) || !latents.pass1Key) {
    throw new GenerateImageServiceError(
      'VALIDATION_ERROR',
      'This clip cannot be refined because its Pass 1 latent is missing or expired.',
      410,
    )
  }
  const exists = await r2ObjectExists(latents.pass1Key)
  if (!exists) {
    throw new GenerateImageServiceError(
      'VALIDATION_ERROR',
      'Pass 1 latent expired and is no longer available in storage.',
      410,
    )
  }
  const effectiveModelId = normalizeH3RefineModelId(
    isH3RunnerModel(parent.model) ? parent.model : requestedModelId,
  )
  return {
    parentGenerationId: parent.id,
    latents,
    pass1Key: latents.pass1Key,
    modelId: effectiveModelId,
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
  // 卡片总线的视频出口：@ 了角色的镜头，把她勾的图追加进参考图（按端点封顶）。
  const input = await withCharacterVideoReferences(userId, {
    ...request,
    characterCardIds:
      characterCardIds.length > 0 ? characterCardIds : undefined,
  })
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
  const h3RefineParent = input.h3RefineParentGenerationId
    ? await resolveH3RefineParent(
        userId,
        input.h3RefineParentGenerationId,
        input.modelId,
      )
    : null
  const effectiveInput: GenerateVideoRequest = h3RefineParent
    ? {
        ...input,
        modelId: h3RefineParent.modelId,
        resolution: '1080p',
        referenceImage: undefined,
        referenceImages: undefined,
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
      h3RefineParent,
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

async function submitFalVideoWorkerRun(params: {
  jobId?: string
  input: GenerateVideoRequest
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
  h3RefineParent: ResolvedH3RefineParent | null
  providerBaseUrl: string
  timer: GenerationStageTimer
}): Promise<VideoSubmitResponseData> {
  const {
    jobId,
    input,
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
    h3RefineParent,
    providerBaseUrl,
    timer,
  } = params

  const isRunner = adapterType === AI_ADAPTER_TYPES.RUNNER
  if (!isRunner && !apiKeyId && !useSystemKey) {
    throw new GenerateImageServiceError(
      'MISSING_API_KEY',
      'Execution worker runs require a saved API key or platform key',
      400,
    )
  }

  // Compute H3 mode & weighted compute units up front (using the parent clip's
  // real frame count on Pass 2 refine so callers cannot spoof shorter duration).
  const h3Mode: H3Mode | null = isRunner
    ? resolveH3QuotaMode({
        resolution: input.resolution,
        isRefine: Boolean(h3RefineParent),
      })
    : null
  const effectiveH3Duration = h3RefineParent?.latents.frames
    ? Math.round(h3RefineParent.latents.frames / 24)
    : input.duration
  const h3QuotaUnits = h3Mode
    ? computeH3QuotaUnits({ mode: h3Mode, duration: effectiveH3Duration })
    : 1

  // Fast-fail quota & concurrency guardrails before uploading reference images
  // or creating presigned R2 URLs. Re-checked atomically under DB lock inside
  // `createWorkerGenerationJob`.
  if (isRunner) {
    await assertH3VideoQuotaNotExceeded(userId, h3QuotaUnits)
  }
  await assertVideoGenerationLimitNotExceeded(userId)

  // Loud-fail Civitai Creator Controls before creating a job row.
  const loraUrls = isRunner ? (input.loras ?? []).map((lora) => lora.url) : []
  if (loraUrls.length > 0) {
    const blocked = await findCivitaiLorasWithDownloadDisabled(loraUrls)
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

  // Multi-reference models (Veo 3.1) supply `referenceImages`; for everything
  // else we just upload the singular `referenceImage`. Parallel uploads keep
  // multi-image latency under the slowest single image, not their sum.
  const sourceRefs: string[] =
    input.referenceImages && input.referenceImages.length > 0
      ? input.referenceImages
      : input.referenceImage
        ? [input.referenceImage]
        : []
  let firstFrameAspectRatio: string | undefined
  const uploadedRefUrls: string[] =
    sourceRefs.length > 0
      ? await timer.measure(GENERATION_STAGE.REFERENCE_UPLOAD, () =>
          Promise.all(
            sourceRefs.map(async (ref, index) => {
              const refKey = generateStorageKey('IMAGE', userId)
              const { buffer: refBuffer, mimeType: refMimeType } =
                await fetchAsBuffer(ref)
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
      referenceImages: uploadedRefUrls,
      videoUrls: input.videoUrls,
      audioUrls: input.audioUrls,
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
        h3RefineParent
          ? createPresignedR2GetUrl({
              key: h3RefineParent.pass1Key,
              expiresInSeconds: 3600,
            })
          : Promise.resolve(undefined),
        input.loras && input.loras.length > 0
          ? (async () => {
              const userCivitaiToken = await getCivitaiTokenByInternalUserId(
                userId,
              ).catch(() => null)
              try {
                return await prepareRunnerLoras(
                  input.loras!,
                  userCivitaiToken,
                  {
                    requesterUserId: userId,
                  },
                )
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
        mode: h3Mode,
        checkpointId:
          h3RefineParent?.latents.checkpointId ??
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
        ...(h3RefineParent?.latents.frames
          ? { frames: h3RefineParent.latents.frames }
          : {}),
        ...(h3RefineParent?.latents.pass1Width
          ? { pass1Width: h3RefineParent.latents.pass1Width }
          : {}),
        ...(h3RefineParent?.latents.pass1Height
          ? { pass1Height: h3RefineParent.latents.pass1Height }
          : {}),
        ...(h3RefineParent?.latents.pass2Width
          ? { pass2Width: h3RefineParent.latents.pass2Width }
          : {}),
        ...(h3RefineParent?.latents.pass2Height
          ? { pass2Height: h3RefineParent.latents.pass2Height }
          : {}),
        ...(preparedLoras.length > 0
          ? {
              loras: preparedLoras.map((lora) => ({
                filename: lora.filename,
                url: lora.downloadUrl,
                source: 'r2' as const,
                strength: lora.scale,
                pass: 'both' as const,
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
        prompt: input.prompt,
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
    ...(h3Latents ? { h3Latents } : {}),
  }
}
