import 'server-only'

import { randomInt } from 'node:crypto'

import {
  EXECUTION_INTERNAL,
  EXECUTION_WORKER,
  EXECUTION_WORKFLOW_IDS,
  WORKER_MIGRATED_IMAGE_ADAPTERS,
} from '@/constants/execution'
import { IMAGE_GENERATION } from '@/constants/config'
import { resolveNovelAiDimensions } from '@/constants/novelai'
import {
  getExecutionModelId,
  supportsSearchGrounding,
} from '@/constants/models'
import { hasCapability } from '@/constants/provider-capabilities'
import { AI_ADAPTER_TYPES } from '@/constants/providers'
import type {
  CharacterImagePick,
  GenerateRequest,
  GenerationRecord,
  GenerationSourceSurface,
  ImageStatusResponseData,
  ImageSubmitResponseData,
  MultiViewGeneratedAngle,
  RunnerDispatchParams,
  SearchGroundingResult,
  WorkerRunContext,
} from '@/types'
import { db } from '@/lib/db'
import { logger } from '@/lib/logger'
import { normalizePromptForAdapter } from '@/lib/prompt-weight-syntax'
import { openAISafetyIdentifierFor } from '@/lib/openai-safety-identifier'
import { GenerationStageTimer } from '@/lib/generation-observability'
import { withoutSearchGrounding } from '@/lib/search-grounding'
import {
  buildInternalUrl,
  isExecutionWorkerDispatchConfigured,
} from '@/services/execution-worker.service'
import {
  createWorkerGenerationJob,
  dispatchWorkerRunDurably,
} from '@/services/worker-dispatch-outbox.service'
import {
  GenerateImageServiceError,
  resolveImageRouteAndValidate,
  prepareIdeogramInpaintMask,
  readNovelAiInpaintDimensions,
  uploadInpaintMaskIfNeeded,
  uploadNovelAiPreciseReferencesIfNeeded,
  uploadReferenceImagesIfNeeded,
  type GenerateImageDeps,
} from '@/services/image/generate-image.service'
import { getGenerationByIdForUser } from '@/services/generation.service'
import { buildGenerationFailureResponseFields } from '@/services/generation-failure-response.service'
import {
  getImageInputCount,
  parseWorkerJobMetadata,
} from '@/services/execution-callback.service'
import { failGenerationJob } from '@/services/usage.service'
import { isWaitingForSlot } from '@/services/execution-slot.service'
import { ownedCharacterCardIds } from '@/features/cards/server'
import { getCivitaiTokenByInternalUserId } from '@/features/lora/server'
import { findCivitaiLorasWithDownloadDisabled } from '@/features/lora/server'
import {
  createPresignedR2PutUrl,
  generateStorageKey,
} from '@/services/storage/r2'
import { prepareRunnerLoras } from '@/services/runner/civitai-lora-to-r2.service'
import {
  prepareOnDemandRunnerCheckpoint,
  prepareRunnerCheckpoint,
} from '@/services/runner/prepare-runner-checkpoint.service'
import { reconcileActiveGenerationJob } from '@/services/execution-sweeper.service'
import { EXECUTION_PROGRESS_STAGES } from '@/constants/generation-progress'

/**
 * 收种子、出完却不回传实际种子的几家（p-auto-recipe）。用户没填种子时由我们先定一颗
 * 发过去，配方才记得住「这张图用的哪颗种子」，复刻能换回原样。
 * NovelAI / Ideogram 自己回传，不用定；其它家不收种子。
 */
const SEED_ASSIGNED_ADAPTERS: ReadonlySet<AI_ADAPTER_TYPES> = new Set([
  AI_ADAPTER_TYPES.RUNNER,
  AI_ADAPTER_TYPES.FAL,
  AI_ADAPTER_TYPES.REPLICATE,
])

/** 0 ~ 2^31-1：各家都收（Ideogram / 火山上限就是 int32）。 */
const ASSIGNED_SEED_MAX = 2_147_483_647

export function assignDispatchSeed(
  adapterType: AI_ADAPTER_TYPES,
  modelId: string,
  advancedParams: { seed?: number } | undefined,
): number | undefined {
  if (!SEED_ASSIGNED_ADAPTERS.has(adapterType)) return undefined
  if (!hasCapability(adapterType, 'seed', modelId)) return undefined
  const userSeed = advancedParams?.seed
  if (typeof userSeed === 'number' && userSeed >= 0) return undefined
  return randomInt(0, ASSIGNED_SEED_MAX + 1)
}

/**
 * Worker job metadata persisted on `GenerationJob.externalRequestId` at submit
 * time and read back by the execution callback to finalize the generation.
 * Mirrors the IMAGE fields of `WorkerJobMetadataSchema` in
 * `execution-callback.service`; keep the two in sync.
 */
export interface ImageQueueMetadata {
  outputType: 'IMAGE'
  isFreeGeneration?: boolean
  creditCost: number
  aspectRatio: string
  referenceImageUrl?: string
  referenceImages?: string[]
  characterCardIds?: string[]
  characterLookIds?: Record<string, string>
  projectId?: string
  apiKeyId?: string
  /** Model the user originally requested — survives a provider fallback. */
  originalModelId: string
  recipeUsage?: GenerateRequest['recipeUsage']
  advancedParams?: GenerateRequest['advancedParams']
  /**
   * 用户没填种子时，派发前由我们定好、随参数发给服务商的那颗（p-auto-recipe）。
   * 只给「收种子但出完不回传」的几家定，见 `SEED_ASSIGNED_ADAPTERS`。
   * ⚠ 不写进 `advancedParams`：那里只放用户自己填的，配方据此区分 user / provider。
   */
  assignedSeed?: number
  workflowInstanceId?: string
  runGroupId?: string
  runGroupType?: 'single' | 'compare' | 'variant'
  runGroupIndex?: number
  multiViewBatchId?: string
  multiViewAngle?: MultiViewGeneratedAngle
  sourceGenerationId?: string
  imageOperation?: 'precise-edit'
  imageEditSourcePrompt?: string
  /** 产物来源 surface（LoRA 域生成传 LORA_WORKBENCH；缺省 IMAGE_STUDIO）。 */
  sourceSurface?: GenerationSourceSurface
  /**
   * 助手给这一枪起的名（切片 Y）。落库那一跳交给
   * `createGeneration({ displayLabel })`，成为产物名的**摘要段**。
   *
   * ⭐ 它必须搭这趟队列元数据走：图片生成是异步的，请求这一跳只建 job，而名字
   * 只有在几十秒后的回调里才写得进 snapshot。⛔ 不另起一张表。
   * ⚠ 缺席 = 没人给名字，摘要照旧从提示词里摘一段。
   */
  displayLabel?: string
  studioSnapshot?: {
    /** 用户自己写的那句（卡片总线编译前）；重混与详情读它。 */
    freePrompt?: string
    /** 卡片总线编译用到的角色卡与版本（进度表 35 ⑤）；`lookId` = 当时的造型。 */
    characterCards?: {
      id: string
      version: number
      lookId?: string
      /** 当时勾的那几张卡图（重混原样挂回）。 */
      imagePicks?: CharacterImagePick[]
    }[]
  }
}

function normalizeImagePromptSyntax(
  input: GenerateRequest,
  adapterType: AI_ADAPTER_TYPES,
): GenerateRequest {
  const normalize = (text: string) =>
    normalizePromptForAdapter(text, adapterType)
  const advanced = input.advancedParams
  const layout = advanced?.novelAiLayout
  // 正文只剩一枚 `<lora:…>` 的那种：拿空了就照原样发，⛔ 不发空提示词。
  const prompt = normalize(input.prompt)
  return {
    ...input,
    prompt: prompt.trim() ? prompt : input.prompt,
    ...(advanced
      ? {
          advancedParams: {
            ...advanced,
            ...(advanced.negativePrompt
              ? { negativePrompt: normalize(advanced.negativePrompt) }
              : {}),
            ...(layout
              ? {
                  novelAiLayout: {
                    ...layout,
                    characters: layout.characters.map((character) => ({
                      ...character,
                      prompt: normalize(character.prompt),
                      negativePrompt: normalize(character.negativePrompt),
                    })),
                  },
                }
              : {}),
          },
        }
      : {}),
  }
}

/**
 * Submit an image generation to the execution worker. Next.js owns control
 * plane work only: validation, route/key selection, job creation, and signed
 * dispatch. Provider execution must not fall back to the Next.js server.
 */
export async function submitImageGeneration(
  clerkId: string,
  rawInput: GenerateRequest,
  deps: GenerateImageDeps = {},
  queueMetadataInput: Pick<
    ImageQueueMetadata,
    | 'runGroupId'
    | 'runGroupType'
    | 'runGroupIndex'
    | 'multiViewBatchId'
    | 'multiViewAngle'
    | 'sourceGenerationId'
    | 'imageOperation'
    | 'imageEditSourcePrompt'
    | 'sourceSurface'
    | 'studioSnapshot'
    | 'displayLabel'
  > & {
    /** 在哪段助手对话里出的（9f-3）：只记在任务上，⛔ 进队列元数据。 */
    conversationId?: string
    /** 提交去重给的任务 id（`submitOnce`）。 */
    jobId?: string
  } = {},
): Promise<ImageSubmitResponseData> {
  const createGenerationJobFn =
    deps.createGenerationJob ?? createWorkerGenerationJob

  const { dbUser, route, provider } = await resolveImageRouteAndValidate(
    clerkId,
    rawInput,
    deps,
  )
  // 同一句提示词哪里都能用：别家的权重写法翻成这家认的，`<lora:…>` 拿掉。各台、
  // 画布、助手的每一枪都经过这里 —— ⛔ 别在某一台另翻一遍。
  const input = normalizeImagePromptSyntax(rawInput, route.adapterType)

  if (!isExecutionWorkerDispatchConfigured()) {
    throw new GenerateImageServiceError(
      'PROVIDER_ERROR',
      'Execution worker is required for image generation',
      503,
    )
  }

  if (!WORKER_MIGRATED_IMAGE_ADAPTERS.includes(route.adapterType)) {
    throw new GenerateImageServiceError(
      'UNSUPPORTED_MODEL',
      'This image provider has not been migrated to the execution worker yet',
      501,
    )
  }

  const apiKeyId = route.resolvedApiKeyId ?? input.apiKeyId
  // Comfy Runner is platform-managed (no BYOK) and needs no provider key: the
  // Worker authenticates to Modal with its own RUNNER_MODAL_TOKEN and skips
  // resolve-key for it. So a RUNNER run legitimately carries no apiKeyId and
  // must not be rejected as MISSING_API_KEY. The monthly cap was enforced when
  // the route was resolved. Billing keys off route.isFreeGeneration (false for
  // RUNNER).
  const useSystemKey =
    route.isFreeGeneration === true && !route.resolvedApiKeyId
  const needsProviderKey = route.adapterType !== AI_ADAPTER_TYPES.RUNNER
  if (needsProviderKey && !apiKeyId && !useSystemKey) {
    throw new GenerateImageServiceError(
      'MISSING_API_KEY',
      'Execution worker runs require a saved API key or platform key',
      400,
    )
  }

  // ⛔ Civitai Creator Controls：作者关掉下载的 LoRA 谁都拉不到权重，两条线
  // （Runner 自己下 / 云端 API 由 provider 下）都会在几十秒后以 401 收场，而
  // 401 一路被翻译成「你的 API Key 无效或已过期」——一句把人送去查一把没坏的
  // key 的假话（2026-08-29 owner 真机）。所以在这里、在建 job 行和传参考图之前
  // 就断掉，说清楚唯一的出路是换 LoRA。判不了时放行，见
  // `CivitaiLoraDownloadPolicy.downloadDisabled`。
  const loraUrls = (input.advancedParams?.loras ?? []).map((lora) => lora.url)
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

  // Upload the reference image to R2 up front so the worker receives a stable
  // URL (it cannot resolve data: URLs or short-lived client blobs itself).
  const timer = new GenerationStageTimer({
    outputType: 'IMAGE',
    modelId: route.modelId,
  })
  const referenceImages = await uploadReferenceImagesIfNeeded({
    userId: dbUser.id,
    input,
    timer,
    // 底图轨（图生图）按目标出图尺寸缩放；遮罩重绘的遮罩按原图画，缩了会对不上。
    // 精确参考已完全独立于 `advancedParams.novelAi.preciseReferences[]`，走下方三档比例分桶。
    ...(route.adapterType === AI_ADAPTER_TYPES.NOVELAI &&
    !input.advancedParams?.inpaintMask
      ? {
          novelAiImg2ImgSize: resolveNovelAiDimensions({
            aspectRatio: input.aspectRatio,
            novelAiWidth: input.advancedParams?.novelAiWidth,
            novelAiHeight: input.advancedParams?.novelAiHeight,
          }),
        }
      : {}),
  })
  const referenceImageUrl = referenceImages[0]
  // 遮罩与精确参考图走同一套前置 R2 上传通路 —— 从这里往下，advancedParams 里的
  // `inpaintMask` 与 `novelAi.preciseReferences[].url` 均已是稳定 R2 URL。
  const maskUploadedParams = await uploadInpaintMaskIfNeeded({
    userId: dbUser.id,
    input,
    timer,
  })
  const uploadedAdvancedParams = await uploadNovelAiPreciseReferencesIfNeeded({
    userId: dbUser.id,
    input: { ...input, advancedParams: maskUploadedParams },
    modelId: route.externalModelId,
    timer,
  })
  // 「先搜再画」只对支持的型号生效：别的型号带着这一位既不会搜，也不该被
  // 当成「用过搜索」挡住公开 —— 在进快照之前就去掉。
  const advancedParams =
    uploadedAdvancedParams?.searchGrounding &&
    !supportsSearchGrounding(route.modelId)
      ? { ...uploadedAdvancedParams, searchGrounding: undefined }
      : uploadedAdvancedParams
  const outputStorageKey = generateStorageKey(
    'IMAGE',
    dbUser.id,
    advancedParams?.outputFormat,
  )
  const assignedSeed = assignDispatchSeed(
    route.adapterType,
    route.modelId,
    advancedParams,
  )
  const seededAdvancedParams =
    assignedSeed != null
      ? { ...advancedParams, seed: assignedSeed }
      : advancedParams
  let workerAdvancedParams =
    route.adapterType === AI_ADAPTER_TYPES.IDEOGRAM &&
    seededAdvancedParams?.inpaintMask
      ? {
          ...seededAdvancedParams,
          inpaintMask: await prepareIdeogramInpaintMask(
            dbUser.id,
            referenceImages[0],
            seededAdvancedParams.inpaintMask,
          ),
        }
      : seededAdvancedParams

  // NovelAI 遮罩重绘锁回底图原尺寸（避免遮罩与 parameters.width/height 错位）。
  if (
    route.adapterType === AI_ADAPTER_TYPES.NOVELAI &&
    workerAdvancedParams?.inpaintMask &&
    referenceImageUrl
  ) {
    const locked = await readNovelAiInpaintDimensions(referenceImageUrl)
    if (locked) {
      workerAdvancedParams = {
        ...workerAdvancedParams,
        novelAiWidth: locked.width,
        novelAiHeight: locked.height,
      }
    }
  }

  // 归属只记本人的角色卡：每个出图入口都经过这里，⛔ 别在某个入口另查一遍。
  const characterCardIds = await ownedCharacterCardIds(
    dbUser.id,
    input.characterCardIds ?? [],
  )

  const metadata: ImageQueueMetadata = {
    outputType: 'IMAGE',
    isFreeGeneration: route.isFreeGeneration,
    creditCost: route.creditCost,
    aspectRatio: input.aspectRatio,
    referenceImageUrl,
    referenceImages: referenceImages.length > 0 ? referenceImages : undefined,
    characterCardIds:
      characterCardIds.length > 0 ? characterCardIds : undefined,
    characterLookIds: input.characterLookIds,
    projectId: input.projectId,
    apiKeyId: apiKeyId ?? undefined,
    originalModelId: input.modelId,
    recipeUsage: input.recipeUsage,
    advancedParams,
    assignedSeed,
    runGroupId: queueMetadataInput.runGroupId,
    runGroupType: queueMetadataInput.runGroupType,
    runGroupIndex: queueMetadataInput.runGroupIndex,
    multiViewBatchId: queueMetadataInput.multiViewBatchId,
    multiViewAngle: queueMetadataInput.multiViewAngle,
    sourceGenerationId: queueMetadataInput.sourceGenerationId,
    imageOperation: queueMetadataInput.imageOperation,
    imageEditSourcePrompt: queueMetadataInput.imageEditSourcePrompt,
    sourceSurface: queueMetadataInput.sourceSurface,
    studioSnapshot: queueMetadataInput.studioSnapshot,
    displayLabel: queueMetadataInput.displayLabel,
  }

  const job = await createGenerationJobFn({
    id: queueMetadataInput.jobId,
    userId: dbUser.id,
    adapterType: route.adapterType,
    provider,
    modelId: route.modelId,
    prompt: input.prompt,
    externalRequestId: JSON.stringify(metadata),
    // resolvedApiKeyId 非空 = 调用方自带 key(BYOK)，平台没掏钱。
    isPlatformFunded: !route.resolvedApiKeyId,
    conversationId: queueMetadataInput.conversationId,
  })

  // Everything after create must mark the job FAILED on error — otherwise a
  // Vercel timeout / prepareRunnerLoras failure leaves a permanent RUNNING row
  // (seen with multi-GB files mis-attached as LoRAs).
  try {
    // RUNNER 路径把每把
    // LoRA 确保进 R2 + 生成预签名下载链，注入 advancedParams.runnerLoras 供 Worker →
    // Modal runner。非 runner 原样透传。⚠ 下载同步跑在本请求里：边下边传、几把并行，
    // 每把 240 s 截止；入口路由的 maxDuration 因此是 300（2026-10-21 撞过 60 s 与内存上限）。
    let runnerAdvancedParams: RunnerDispatchParams | undefined =
      workerAdvancedParams
    if (route.adapterType === AI_ADAPTER_TYPES.RUNNER) {
      // 为 Modal 直写 R2 成图预签 PUT（1h 有效，不写入 DB metadata），避免几十 MB base64 经过 128MB CF Worker。
      const runnerOutputUploadUrl = await createPresignedR2PutUrl({
        key: outputStorageKey,
        mimeType: 'image/png',
        expiresInSeconds: 3600,
        cacheControl: 'public, max-age=31536000, immutable',
      })
      runnerAdvancedParams = {
        ...runnerAdvancedParams,
        runnerOutputUploadUrl,
      }
      const loras = input.advancedParams?.loras ?? []
      if (loras.length > 0) {
        try {
          const userCivitaiToken = await getCivitaiTokenByInternalUserId(
            dbUser.id,
          ).catch(() => null)
          const runnerLoras = await prepareRunnerLoras(
            loras,
            userCivitaiToken,
            {
              requesterUserId: dbUser.id,
            },
          )
          runnerAdvancedParams = { ...runnerAdvancedParams, runnerLoras }
        } catch (error) {
          // 大声失败：LoRA 下载/缓存失败 → 明确报错而非静默出一张没挂 LoRA 的图。
          const runnerCode =
            error instanceof Error && 'code' in error ? error.code : undefined
          const message =
            error instanceof Error
              ? error.message
              : 'Failed to prepare runner LoRA'
          if (runnerCode === 'EARLY_ACCESS') {
            throw new GenerateImageServiceError(
              'LORA_EARLY_ACCESS',
              message,
              422,
            )
          }
          if (runnerCode === 'DOWNLOAD_DISABLED') {
            throw new GenerateImageServiceError(
              'LORA_DOWNLOAD_DISABLED',
              message,
              422,
            )
          }
          if (runnerCode === 'AUTH_REQUIRED') {
            throw new GenerateImageServiceError(
              'CIVITAI_TOKEN_INVALID',
              message,
              401,
            )
          }
          throw new GenerateImageServiceError(
            'PROVIDER_ERROR',
            message,
            runnerCode === 'ACCESS_DENIED' ? 403 : 502,
          )
        }
      }
      // 配方带底模引用时
      // 分级——T1 解析出精确 checkpoint 供 fork GPU 侧下、T2 标记近似、T3 大声报错。
      // 无引用（非配方生成）则维持现状，用选中的预烤底模。
      const adv = runnerAdvancedParams
      const runnerExternalModelId =
        route.externalModelId ?? getExecutionModelId(route.modelId)
      if (
        adv &&
        (adv.checkpointVersionId != null ||
          adv.checkpointHash ||
          adv.checkpointName)
      ) {
        try {
          const prepared = await prepareRunnerCheckpoint({
            checkpointVersionId: adv.checkpointVersionId,
            checkpointHash: adv.checkpointHash,
            checkpointName: adv.checkpointName,
            loraBaseModel: adv.loraBaseModel,
            externalModelId: runnerExternalModelId,
          })
          runnerAdvancedParams = {
            ...adv,
            runnerCheckpoint: prepared.runnerCheckpoint,
            runnerCheckpointApproximate: prepared.approximate || undefined,
          }
        } catch (error) {
          throw new GenerateImageServiceError(
            'PROVIDER_ERROR',
            error instanceof Error
              ? error.message
              : 'Failed to prepare runner checkpoint',
            502,
          )
        }
      }
      // 选中的是不预装的清单档（如 RIN Flanime）且上面没定底模：下发它的下载规格，
      // fork 首次下载后缓存。
      if (!runnerAdvancedParams?.runnerCheckpoint) {
        try {
          const onDemand = await prepareOnDemandRunnerCheckpoint(
            runnerExternalModelId,
          )
          if (onDemand) {
            runnerAdvancedParams = {
              ...runnerAdvancedParams,
              runnerCheckpoint: onDemand,
            }
          }
        } catch (error) {
          throw new GenerateImageServiceError(
            'PROVIDER_ERROR',
            error instanceof Error
              ? error.message
              : 'Failed to prepare runner checkpoint',
            502,
          )
        }
      }
    }

    const runContext: WorkerRunContext = {
      runId: job.id,
      workflowId: EXECUTION_WORKFLOW_IDS.IMAGE_QUEUE,
      outputType: 'IMAGE',
      providerId: route.adapterType,
      apiKeyId: apiKeyId ?? undefined,
      useSystemKey: useSystemKey || undefined,
      callbackUrl: buildInternalUrl(EXECUTION_INTERNAL.CALLBACK_PATH),
      resolveKeyUrl: buildInternalUrl(EXECUTION_INTERNAL.RESOLVE_KEY_PATH),
      slotUrl: buildInternalUrl(EXECUTION_INTERNAL.SLOT_PATH),
      timeoutMs: EXECUTION_WORKER.DEFAULT_TIMEOUT_MS,
      maxAttempts:
        route.adapterType === AI_ADAPTER_TYPES.FAL ||
        route.adapterType === AI_ADAPTER_TYPES.REPLICATE ||
        route.adapterType === AI_ADAPTER_TYPES.IDEOGRAM ||
        // Runner cold starts (scale-to-zero) can run minutes before the job even
        // starts running — needs the full poll window, not the single-shot
        // path used by adapters that resolve synchronously inside one step.do.
        route.adapterType === AI_ADAPTER_TYPES.RUNNER
          ? EXECUTION_WORKER.DEFAULT_MAX_ATTEMPTS
          : 1,
      pollIntervalMs: EXECUTION_WORKER.DEFAULT_POLL_INTERVAL_MS,
      providerInput: {
        prompt: input.prompt,
        modelId: route.modelId,
        externalModelId:
          route.externalModelId ?? getExecutionModelId(route.modelId),
        aspectRatio: input.aspectRatio,
        imageOperation: queueMetadataInput.imageOperation,
        referenceImage: referenceImageUrl,
        referenceImages:
          referenceImages.length > 0 ? referenceImages : undefined,
        // ⚠ 只在长度对得上时才带：上传那一跳不增删参考图，对不上说明有人改了
        //   顺序，宁可退回无说明的旧行为也不能把 A 的说明贴到 B 的图上。
        ...(input.referenceImageLabels &&
        input.referenceImageLabels.length === referenceImages.length
          ? { referenceImageLabels: input.referenceImageLabels }
          : {}),
        advancedParams: runnerAdvancedParams,
        // Lets one worker branch serve both Ark stations (火山 cn-beijing vs
        // BytePlus ap-southeast). Mirrors what generate-video.service.ts and
        // generate-audio.service.ts have always sent.
        providerBaseUrl: route.providerConfig.baseUrl,
        outputStorageKey,
        safetyIdentifier: openAISafetyIdentifierFor(
          route.adapterType,
          route.modelId,
          dbUser.id,
        ),
      },
    }

    const dispatch = await dispatchWorkerRunDurably(runContext)
    if (!dispatch.delivered) {
      // 送没送到不知道：任务照常交回，状态轮询会从 outbox 补发（Worker 按 job.id 去重）。
      return { jobId: job.id, requestId: job.id }
    }

    try {
      await db.generationJob.update({
        where: { id: job.id },
        data: {
          externalRequestId: JSON.stringify({
            ...metadata,
            workflowInstanceId: dispatch.workflowInstanceId,
          }),
        },
      })
    } catch (error) {
      // The workflow id is the GenerationJob id by contract, so this field is
      // audit metadata rather than callback correlation. Once the worker has
      // accepted the run, a secondary metadata write must never turn the
      // business job into FAILED and cause its eventual callback to be ignored.
      logger.warn(
        'Image workflow accepted but workflow metadata persistence failed',
        {
          jobId: job.id,
          workflowInstanceId: dispatch.workflowInstanceId,
          error: error instanceof Error ? error.message : String(error),
        },
      )
    }

    logger.info('Image generation dispatched to execution worker', {
      jobId: job.id,
      workflowInstanceId: dispatch.workflowInstanceId,
      model: route.modelId,
      routeKind: route.isFreeGeneration ? 'free-tier' : 'user-key',
    })

    return { jobId: job.id, requestId: dispatch.workflowInstanceId }
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : 'Failed to prepare or dispatch image worker'
    await failGenerationJob(job.id, { errorMessage: message })
    throw error
  }
}

/**
 * Poll an async image job. Push model: the worker finalizes via the execution
 * callback, so this only reads job state — no provider-side polling needed.
 */
export async function checkImageGenerationStatus(
  clerkId: string,
  jobId: string,
): Promise<ImageStatusResponseData> {
  const job = await db.generationJob.findFirst({
    where: { id: jobId, user: { clerkId } },
    select: {
      id: true,
      userId: true,
      status: true,
      generationId: true,
      errorMessage: true,
      errorCode: true,
      startedAt: true,
      externalRequestId: true,
      slotKey: true,
      slotAcquiredAt: true,
    },
  })

  if (!job) {
    throw new GenerateImageServiceError(
      'JOB_NOT_FOUND',
      'Image generation job not found',
      404,
    )
  }

  const reconciled = await reconcileActiveGenerationJob(job)
  if (reconciled) {
    return { jobId: job.id, status: 'FAILED', ...reconciled }
  }

  if (job.status === 'COMPLETED') {
    const generation = job.generationId
      ? await getGenerationByIdForUser(job.generationId, job.userId)
      : null
    // 出完又被删掉了：没有东西可交，⛔ 说成「还在跑」让卡一直转。
    if (!generation) {
      throw new GenerateImageServiceError(
        'JOB_NOT_FOUND',
        'Image generation result no longer exists',
        404,
      )
    }
    const searchGrounding = await takeSearchGrounding(job)
    return {
      jobId: job.id,
      status: 'COMPLETED',
      generation,
      ...(searchGrounding ? { searchGrounding } : {}),
    }
  }

  if (job.status === 'FAILED' || job.status === 'CANCELLED') {
    // 没出图就没有可展示的搜索结果：暂放的来源直接清掉。
    await takeSearchGrounding(job)
  }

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

  if (job.status === 'CANCELLED') {
    return { jobId: job.id, status: 'CANCELLED' }
  }

  const metadata = parseWorkerJobMetadata(job.externalRequestId)
  const executionStage = isWaitingForSlot(job)
    ? EXECUTION_PROGRESS_STAGES.ACCOUNT_QUEUED
    : metadata?.executionStage
  return {
    jobId: job.id,
    status: 'IN_PROGRESS',
    ...(metadata?.previewUrl ? { previewUrl: metadata.previewUrl } : {}),
    ...(executionStage ? { executionStage } : {}),
  }
}

/**
 * 「先搜再画」来源只交一次：从任务行上取走并当场清掉。清用 `externalRequestId`
 * 原值做 CAS —— 两个并发轮询只有一个拿得到，另一个照常只拿到图。
 */
async function takeSearchGrounding(job: {
  id: string
  externalRequestId: string | null
}): Promise<SearchGroundingResult | undefined> {
  if (!job.externalRequestId) return undefined
  const { searchGrounding } = parseWorkerJobMetadata(job.externalRequestId)
  if (!searchGrounding) return undefined

  const cleared = await db.generationJob.updateMany({
    where: { id: job.id, externalRequestId: job.externalRequestId },
    data: { externalRequestId: withoutSearchGrounding(job.externalRequestId) },
  })
  return cleared.count > 0 ? searchGrounding : undefined
}

export async function waitForImageGenerationResult(
  clerkId: string,
  jobId: string,
  options: {
    maxAttempts?: number
    pollIntervalMs?: number
  } = {},
): Promise<GenerationRecord> {
  const maxAttempts = options.maxAttempts ?? IMAGE_GENERATION.MAX_POLL_ATTEMPTS
  const pollIntervalMs =
    options.pollIntervalMs ?? IMAGE_GENERATION.POLL_INTERVAL_MS

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const status = await checkImageGenerationStatus(clerkId, jobId)

    if (status.status === 'COMPLETED') {
      return status.generation
    }

    if (status.status === 'FAILED') {
      throw new GenerateImageServiceError(
        'PROVIDER_ERROR',
        status.error ?? 'Image generation failed',
        502,
      )
    }

    await new Promise((resolve) => setTimeout(resolve, pollIntervalMs))
  }

  throw new GenerateImageServiceError(
    'PROVIDER_ERROR',
    'Image generation timed out',
    504,
  )
}
