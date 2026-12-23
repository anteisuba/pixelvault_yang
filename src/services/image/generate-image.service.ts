import {
  NOVELAI_MAX_PIXELS,
  getNovelAiMaxCharacters,
  getNovelAiTextLimit,
  isValidNovelAiDimensions,
  pickNovelAiPreciseReferenceTarget,
  supportsNovelAiCharacters,
} from '@/constants/novelai'
import 'server-only'

import {
  getCapabilityConfig,
  VOLCENGINE_TRANSPARENT_BACKGROUND,
} from '@/constants/provider-capabilities'

import {
  API_USAGE,
  isH3PublicEnabled,
  RATE_LIMIT_CONFIGS,
} from '@/constants/config'
import {
  getModelById,
  isH3RunnerModel,
  type ModelOption,
} from '@/constants/models'
import {
  getImageReferenceCapability,
  getReferenceCapabilityMax,
} from '@/constants/reference-image-capabilities'
import {
  AI_ADAPTER_TYPES,
  getProviderLabel,
  type ProviderConfig,
} from '@/constants/providers'
import type { GenerateRequest } from '@/types'
import {
  findActiveKeyForAdapter,
  getApiKeyValueById,
} from '@/services/apiKey.service'
import { getProviderAdapter } from '@/services/providers/registry'
import {
  fetchAsBuffer,
  generateStorageKey,
  isOwnedStorageUrl,
  uploadFromHttpToR2,
  uploadToR2,
} from '@/services/storage/r2'
import {
  assertPlatformGenerationEnabled,
  assertRunnerMonthlyLimitNotExceeded,
  createGenerationJob,
  RunnerMonthlyLimitExceededError,
} from '@/services/usage.service'
import { ensureUser } from '@/services/user.service'
import { checkNovelAiText, planNovelAiText } from '@/lib/novelai-compose'
import { validateNovelAiPreciseReferencesForModel } from '@/lib/novelai-spec'
import { readImageHeader } from '@/lib/image-header'
import {
  decodeImage,
  encodePng,
  fitImage,
  flattenImage,
  luminance,
} from '@/lib/image-pixels'
import { isAdmin, isH3QuotaExempt } from '@/lib/admin'
import { db } from '@/lib/db'
import { ProviderError, RateLimitError } from '@/lib/errors'
import { logger } from '@/lib/logger'
import { rateLimit } from '@/lib/rate-limit'
import { isGifImageUrl } from '@/lib/gif-image'
import { isSvgImageUrl } from '@/lib/svg-image'
import { validatePrompt } from '@/services/kernel/prompt-guard'
import { getResolvedModelOption } from '@/services/model-config.service'
import {
  GENERATION_STAGE,
  GenerationStageTimer,
} from '@/lib/generation-observability'

export interface ResolvedGenerationRoute {
  modelId: string
  externalModelId: string
  adapterType: AI_ADAPTER_TYPES
  providerConfig: ProviderConfig
  apiKey: string
  resolvedApiKeyId?: string | null
  isFreeGeneration?: boolean
  /** Credit cost for this generation (from model config, fallback 1) */
  creditCost: number
  /** DB-first catalog entry, including hardcoded capability fallbacks. */
  modelConfig?: ModelOption
}

type GenerateImageServiceErrorCode =
  | 'CIVITAI_TOKEN_INVALID'
  | 'CUSTOM_MODEL_REQUIRES_ROUTE'
  | 'FORBIDDEN'
  | 'INVALID_API_KEY'
  | 'INVALID_JOB'
  | 'LORA_DOWNLOAD_DISABLED'
  | 'LORA_EARLY_ACCESS'
  | 'INVALID_ROUTE_SELECTION'
  | 'JOB_NOT_FOUND'
  | 'MISSING_API_KEY'
  | 'NOT_FOUND'
  | 'NOVELAI_TIER_LIMIT'
  | 'PLATFORM_KEY_MISSING'
  | 'PROVIDER_ERROR'
  | 'REFERENCE_IMAGE_LIMIT_EXCEEDED'
  | 'RUNNER_MONTHLY_LIMIT_EXCEEDED'
  | 'UNSUPPORTED_MODEL'
  | 'USER_NOT_FOUND'
  | 'VALIDATION_ERROR'

export class GenerateImageServiceError extends Error {
  readonly code: GenerateImageServiceErrorCode
  readonly status: number

  constructor(
    code: GenerateImageServiceErrorCode,
    message: string,
    status: number,
  ) {
    super(message)
    this.code = code
    this.status = status
    this.name = 'GenerateImageServiceError'
  }
}

export function isGenerateImageServiceError(
  error: unknown,
): error is GenerateImageServiceError {
  return error instanceof GenerateImageServiceError
}

export async function resolveGenerationRoute(
  userId: string,
  { modelId, apiKeyId }: Pick<GenerateRequest, 'modelId' | 'apiKeyId'>,
): Promise<ResolvedGenerationRoute> {
  const builtInModel = await getResolvedModelOption(modelId)

  if (
    builtInModel &&
    (!builtInModel.available ||
      builtInModel.adapterType === AI_ADAPTER_TYPES.PIXAI)
  ) {
    throw new GenerateImageServiceError(
      'UNSUPPORTED_MODEL',
      'This model is no longer available for new generations',
      400,
    )
  }

  if (builtInModel?.adminOnly) {
    const dbUser = await db.user.findUnique({
      where: { id: userId },
      select: { clerkId: true },
    })
    if (!dbUser || !isAdmin(dbUser.clerkId)) {
      throw new GenerateImageServiceError(
        'FORBIDDEN',
        'This model is restricted to administrators',
        403,
      )
    }
  }

  if (apiKeyId) {
    const selectedApiKey = await getApiKeyValueById(apiKeyId, userId)

    if (!selectedApiKey) {
      logger.warn('[resolveGenerationRoute] API key not found or inactive', {
        apiKeyId,
        userId,
      })
      throw new GenerateImageServiceError(
        'INVALID_ROUTE_SELECTION',
        'Selected API key is unavailable',
        400,
      )
    }

    if (selectedApiKey.adapterType === AI_ADAPTER_TYPES.PIXAI) {
      throw new GenerateImageServiceError(
        'UNSUPPORTED_MODEL',
        'PixAI is not available for new generations',
        400,
      )
    }

    // Validate adapter compatibility: the key's adapter must match the
    // model's adapter. Provider keys (Replicate, fal, etc.) are universal
    // within their adapter type — they work for any model on that platform.
    const expectedAdapter = builtInModel?.adapterType
    logger.info('[resolveGenerationRoute] Route resolution', {
      apiKeyId,
      keyAdapterType: selectedApiKey.adapterType,
      keyModelId: selectedApiKey.modelId,
      requestedModelId: modelId,
      expectedAdapter: expectedAdapter ?? 'N/A (custom model)',
    })
    if (expectedAdapter && selectedApiKey.adapterType !== expectedAdapter) {
      throw new GenerateImageServiceError(
        'INVALID_ROUTE_SELECTION',
        `API key adapter (${selectedApiKey.adapterType}) does not match model adapter (${expectedAdapter})`,
        400,
      )
    }

    return {
      modelId,
      externalModelId: builtInModel?.externalModelId ?? modelId,
      adapterType: selectedApiKey.adapterType,
      providerConfig: selectedApiKey.providerConfig,
      apiKey: selectedApiKey.keyValue,
      resolvedApiKeyId: selectedApiKey.id,
      creditCost:
        builtInModel?.cost ?? API_USAGE.DEFAULT_REQUESTS_PER_GENERATION,
      modelConfig: builtInModel,
    }
  }

  if (!builtInModel) {
    throw new GenerateImageServiceError(
      'CUSTOM_MODEL_REQUIRES_ROUTE',
      'Custom models require selecting an active API key',
      400,
    )
  }

  // Comfy Runner has no BYOK path and no key on this side at all: the Worker
  // calls Modal with its own RUNNER_MODAL_TOKEN. Image Runner is gated by
  // `RUNNER_MONTHLY_LIMIT`; MiniMax H3 video Runner has its own weighted
  // compute-unit & concurrency caps checked in `generate-video.service.ts`
  // and `createGenerationJobWithinLimits`.
  if (builtInModel.adapterType === AI_ADAPTER_TYPES.RUNNER) {
    const isH3Video =
      builtInModel.outputType === 'VIDEO' || isH3RunnerModel(builtInModel.id)
    if (isH3Video) {
      if (!isH3PublicEnabled()) {
        const dbUser = await db.user.findUnique({
          where: { id: userId },
          select: { clerkId: true },
        })
        if (!dbUser || !isH3QuotaExempt(dbUser.clerkId)) {
          throw new GenerateImageServiceError(
            'FORBIDDEN',
            'MiniMax H3 video Runner is currently restricted to administrators',
            403,
          )
        }
      }
      assertPlatformGenerationEnabled()
    } else {
      try {
        await assertRunnerMonthlyLimitNotExceeded(userId)
      } catch (error) {
        if (error instanceof RunnerMonthlyLimitExceededError) {
          throw new GenerateImageServiceError(
            'RUNNER_MONTHLY_LIMIT_EXCEEDED',
            error.message,
            429,
          )
        }
        throw error
      }
    }

    // 平台出钱的只有这一支：上面几道额度之外再限一次频率，Redis 不可用时拒绝。
    const { limit, windowSeconds } = RATE_LIMIT_CONFIGS.platformGeneration
    const { success, unavailable } = await rateLimit(
      `platform-generation:${userId}`,
      RATE_LIMIT_CONFIGS.platformGeneration,
    )
    // 数不了（不是超了）：照实说这个模型暂时用不了，⛔ 说成「请求太多」。
    if (unavailable) {
      throw new ProviderError(
        AI_ADAPTER_TYPES.RUNNER,
        'Platform generation is temporarily unavailable',
        { status: 503, i18nKey: 'errors.provider.temporarilyUnavailable' },
      )
    }
    if (!success) throw new RateLimitError(limit, windowSeconds)

    return {
      modelId,
      externalModelId: builtInModel.externalModelId,
      adapterType: AI_ADAPTER_TYPES.RUNNER,
      providerConfig: builtInModel.providerConfig,
      // Runner 只走 Worker，这里没有供应商 key 可给（见上）。
      apiKey: '',
      resolvedApiKeyId: null,
      isFreeGeneration: false,
      creditCost: builtInModel.cost,
      modelConfig: builtInModel,
    }
  }

  // Auto-find an active key for this model's adapter
  const autoKey = await findActiveKeyForAdapter(
    userId,
    builtInModel.adapterType,
  )
  if (autoKey) {
    // VolcEngine requires endpoint IDs (ep-xxx), not model names.
    // If the user's key stores an endpoint ID, use it; otherwise fall through
    // to the built-in model name (works for pay-per-use models).
    const effectiveModelId =
      autoKey.adapterType === AI_ADAPTER_TYPES.VOLCENGINE &&
      autoKey.modelId.startsWith('ep-')
        ? autoKey.modelId
        : modelId

    logger.info('[resolveGenerationRoute] Auto route resolution', {
      apiKeyId: autoKey.id,
      keyAdapterType: autoKey.adapterType,
      keyModelId: autoKey.modelId,
      requestedModelId: modelId,
      effectiveModelId,
    })

    return {
      modelId: effectiveModelId,
      externalModelId:
        effectiveModelId === modelId
          ? builtInModel.externalModelId
          : effectiveModelId,
      adapterType: autoKey.adapterType,
      providerConfig: autoKey.providerConfig,
      apiKey: autoKey.keyValue,
      resolvedApiKeyId: autoKey.id,
      creditCost: builtInModel.cost,
      modelConfig: builtInModel,
    }
  }

  throw new GenerateImageServiceError(
    'MISSING_API_KEY',
    'Please bind your own API key for this model in the API Keys settings',
    400,
  )
}

// ─── Reference image upload ──────────────────────────────────────

async function uploadSingleReferenceImageIfNeeded(params: {
  userId: string
  referenceImage: string
  timer: GenerationStageTimer
}): Promise<string> {
  const { userId, referenceImage, timer } = params

  if (isOwnedStorageUrl(referenceImage)) return referenceImage

  const refKey = generateStorageKey('IMAGE', userId)
  if (referenceImage.startsWith('data:')) {
    return timer.measure(GENERATION_STAGE.REFERENCE_UPLOAD, async () => {
      const refData = await fetchAsBuffer(referenceImage)
      return uploadToR2({
        data: refData.buffer,
        key: refKey,
        mimeType: refData.mimeType,
      })
    })
  }
  const { publicUrl } = await timer.measure(
    GENERATION_STAGE.REFERENCE_UPLOAD,
    () =>
      uploadFromHttpToR2({
        sourceUrl: referenceImage,
        key: refKey,
      }),
  )
  timer.addNote('reference_upload_streams_download_and_r2_upload')
  return publicUrl
}

const BLACK = { r: 0, g: 0, b: 0 }

/**
 * 这张图能不能原样发给 NAI：已经是 PNG、尺寸正好、没有 EXIF 转向（有转向的要先摆正）。
 * 读的是文件头，不解码像素。
 */
async function isReadyNovelAiReference(
  buffer: Buffer,
  size: { width: number; height: number },
): Promise<boolean> {
  try {
    const header = readImageHeader(buffer)
    return (
      header?.format === 'png' &&
      header.width === size.width &&
      header.height === size.height &&
      (header.orientation === undefined || header.orientation === 1)
    )
  } catch {
    return false
  }
}

/**
 * 遮罩重绘锁回底图原尺寸：读底图文件头宽高（不解码像素）。
 * 若底图本身合法（64 倍数且在面积上限内）返回该尺寸供 Worker 原样使用，
 * 避免底图、遮罩与 `parameters.width/height` 不一致。
 */
export async function readNovelAiInpaintDimensions(
  referenceImageUrl: string,
): Promise<{ width: number; height: number } | null> {
  try {
    const data = await fetchAsBuffer(referenceImageUrl)
    const header = readImageHeader(data.buffer)
    if (!header) return null
    const rotated =
      header.orientation !== undefined &&
      header.orientation >= 5 &&
      header.orientation <= 8
    const width = rotated ? header.height : header.width
    const height = rotated ? header.width : header.height
    return isValidNovelAiDimensions(width, height) ? { width, height } : null
  } catch {
    return null
  }
}

export async function uploadReferenceImagesIfNeeded(params: {
  userId: string
  input: GenerateRequest
  timer: GenerationStageTimer
  /**
   * NovelAI 图生图的出图尺寸。⚠ 它要求原图与出图**同尺寸**，否则直接 500
   * （09-24 owner：2368×1776 的参考图发给 1216×832 的 V5，连续 500；同参数换一张
   * 1216×832 的参考就成）。官方网页是先缩放再发，我们在这里补上。
   */
  novelAiImg2ImgSize?: { width: number; height: number }
}): Promise<string[]> {
  const { userId, input, timer, novelAiImg2ImgSize } = params
  const referenceImages =
    input.referenceImages && input.referenceImages.length > 0
      ? input.referenceImages
      : input.referenceImage
        ? [input.referenceImage]
        : []

  if (referenceImages.length === 0) return []

  if (novelAiImg2ImgSize) {
    return Promise.all(
      referenceImages.map(async (referenceImage) => {
        const data = await fetchAsBuffer(referenceImage)
        // 拿 NAI 出的图接着改（最常见）时尺寸本来就对：直接用原图，省掉重编码和重存一份。
        if (
          isOwnedStorageUrl(referenceImage) &&
          (await isReadyNovelAiReference(data.buffer, novelAiImg2ImgSize))
        ) {
          timer.addNote('novelai_reference_already_sized')
          return referenceImage
        }
        // 铺满再居中裁，⛔ 不拉伸：比例不同时拉伸会把人压扁。
        const buffer = await encodePng(
          await fitImage(
            await decodeImage(data.buffer),
            novelAiImg2ImgSize.width,
            novelAiImg2ImgSize.height,
            'cover',
            BLACK,
          ),
        )
        return uploadToR2({
          data: buffer,
          key: generateStorageKey('IMAGE', userId),
          mimeType: 'image/png',
        })
      }),
    )
  }

  return Promise.all(
    referenceImages.map((referenceImage) =>
      uploadSingleReferenceImageIfNeeded({
        userId,
        referenceImage,
        timer,
      }),
    ),
  )
}

/**
 * 按目标型号预处理 `advancedParams.novelAi.preciseReferences[]` 并落 R2，
 * 使 Worker 与作品快照永远只存稳定 R2 URL、不存客户端 data URL：
 * - V4.5：三档比例分桶（`1024×1536` / `1536×1024` / `1472×1472`）+ 黑边 `contain` 垫齐；
 * - V5：官方 97 档约 1MP 分桶 + `cover` 缩放居中裁切（无黑边）。
 * 已在自有 R2 且正好命中目标分桶尺寸、无 EXIF 旋转的 PNG 直接复用，跳过重编。
 */
export async function uploadNovelAiPreciseReferencesIfNeeded(params: {
  userId: string
  input: GenerateRequest
  modelId?: string
  timer: GenerationStageTimer
}): Promise<GenerateRequest['advancedParams']> {
  const { userId, input, timer } = params
  const modelId = params.modelId ?? input.modelId
  const preciseReferences = input.advancedParams?.novelAi?.preciseReferences
  if (!preciseReferences?.length) return input.advancedParams

  const uploaded = await Promise.all(
    preciseReferences.map(async (ref) => {
      const data = await fetchAsBuffer(ref.url)
      const header = readImageHeader(data.buffer)
      let width = header?.width
      let height = header?.height
      if (
        header &&
        header.orientation !== undefined &&
        header.orientation >= 5 &&
        header.orientation <= 8
      ) {
        width = header.height
        height = header.width
      }
      let decoded: Awaited<ReturnType<typeof decodeImage>> | undefined
      if (!width || !height) {
        decoded = await decodeImage(data.buffer)
        width = decoded.width
        height = decoded.height
      }
      const target = pickNovelAiPreciseReferenceTarget(width, height, modelId)
      if (
        isOwnedStorageUrl(ref.url) &&
        (await isReadyNovelAiReference(data.buffer, target))
      ) {
        timer.addNote('novelai_precise_reference_already_bucketed')
        return ref
      }
      const image = decoded ?? (await decodeImage(data.buffer))
      const buffer = await encodePng(
        await fitImage(image, target.width, target.height, target.fit, BLACK),
      )
      const url = await uploadToR2({
        data: buffer,
        key: generateStorageKey('IMAGE', userId),
        mimeType: 'image/png',
      })
      return { ...ref, url }
    }),
  )

  return {
    ...input.advancedParams,
    novelAi: {
      ...input.advancedParams?.novelAi,
      preciseReferences: uploaded,
    },
  }
}

/**
 * 遮罩同样要变成 worker 拿得到的稳定 URL —— worker 解不了 `data:`，而 DB 里也
 * 不该躺一串几十 KB 的 base64。走的是参考图那条**同一个**上传通路。
 *
 * @returns 换过遮罩地址的 advancedParams；没有遮罩时原样返回。
 */
export async function uploadInpaintMaskIfNeeded(params: {
  userId: string
  input: GenerateRequest
  timer: GenerationStageTimer
}): Promise<GenerateRequest['advancedParams']> {
  const { userId, input, timer } = params
  const mask = input.advancedParams?.inpaintMask
  if (!mask) return input.advancedParams

  const inpaintMask = await uploadSingleReferenceImageIfNeeded({
    userId,
    referenceImage: mask,
    timer,
  })
  return { ...input.advancedParams, inpaintMask }
}

export async function prepareIdeogramInpaintMask(
  userId: string,
  sourceUrl: string,
  maskUrl: string,
): Promise<string> {
  const [source, mask] = await Promise.all([
    fetchAsBuffer(sourceUrl),
    fetchAsBuffer(maskUrl),
  ])
  const sourceSize = readImageHeader(source.buffer)
  const maskSize = readImageHeader(mask.buffer)
  if (
    !sourceSize ||
    sourceSize.width !== maskSize?.width ||
    sourceSize.height !== maskSize.height
  ) {
    throw new GenerateImageServiceError(
      'VALIDATION_ERROR',
      'The mask must have exactly the same dimensions as the source image.',
      400,
    )
  }
  // 铺黑底 → 灰度：白 = 要改、黑 = 保留；Ideogram 要的正好相反（黑 = 要改），下面反过来。
  const flattened = flattenImage(await decodeImage(mask.buffer), BLACK)
  const pixelCount = flattened.width * flattened.height
  let min = 255
  let max = 0
  for (let i = 0; i < pixelCount; i++) {
    const grey = luminance(flattened, i)
    if (grey < min) min = grey
    if (grey > max) max = grey
    const inverted = 255 - grey
    flattened.data[i * 4] = inverted
    flattened.data[i * 4 + 1] = inverted
    flattened.data[i * 4 + 2] = inverted
  }
  if (min !== 0 || max !== 255) {
    throw new GenerateImageServiceError(
      'VALIDATION_ERROR',
      'The mask must include both an editable region and a preserved region.',
      400,
    )
  }
  return uploadToR2({
    data: await encodePng(flattened),
    key: generateStorageKey('IMAGE', userId),
    mimeType: 'image/png',
  })
}

// ─── Orchestrator ───────────────────────────────────────────────

/**
 * Optional injection seams for the orchestrator. Callers (tests, alternate
 * worker entry points, future cohort/A-B branches) can override individual
 * collaborators without `vi.mock`-ing the whole module. Production keeps the
 * existing behaviour because every field falls back to the real
 * implementation imported at the top of this file.
 */
export interface GenerateImageDeps {
  ensureUser?: typeof ensureUser
  validatePrompt?: typeof validatePrompt
  resolveGenerationRoute?: typeof resolveGenerationRoute
  getModelById?: typeof getModelById
  createGenerationJob?: typeof createGenerationJob
  getProviderAdapter?: typeof getProviderAdapter
}

/**
 * Auth + prompt validation + route resolution + reference-image capability
 * checks. Shared entry point ahead of the async `submitImageGeneration` path
 * (submit-image.service.ts) — kept separate from `resolveGenerationRoute` so
 * callers get identical gating to what happens inside
 * `resolveGenerationRoute`.
 */
export async function resolveImageRouteAndValidate(
  clerkId: string,
  input: GenerateRequest,
  deps: GenerateImageDeps = {},
): Promise<{
  dbUser: Awaited<ReturnType<typeof ensureUser>>
  route: ResolvedGenerationRoute
  provider: string
}> {
  const ensureUserFn = deps.ensureUser ?? ensureUser
  const validatePromptFn = deps.validatePrompt ?? validatePrompt
  const resolveRouteFn = deps.resolveGenerationRoute ?? resolveGenerationRoute
  const getModelByIdFn = deps.getModelById ?? getModelById
  const getProviderAdapterFn = deps.getProviderAdapter ?? getProviderAdapter

  const ensuredUser = await ensureUserFn(clerkId)

  // 长度只认模型自己声明的上限（厂商硬上限）；没声明就不拦（owner 2026-09-27）。
  const promptCheck = validatePromptFn(
    input.prompt,
    getModelByIdFn(input.modelId)?.maxPromptChars ?? null,
  )
  if (!promptCheck.valid) {
    throw new GenerateImageServiceError(
      'PROVIDER_ERROR',
      promptCheck.reason ?? 'Invalid prompt',
      400,
    )
  }

  // 角色标签、台词、画面文字都会进 NovelAI 的提示词 —— 同一道检查。
  for (const text of [
    ...(input.advancedParams?.novelAiLayout?.characters ?? []).flatMap(
      (character) => [character.prompt, character.dialogue ?? ''],
    ),
    ...(input.advancedParams?.novelAiSceneTexts ?? []).map((item) => item.text),
  ]) {
    if (!text.trim()) continue
    const check = validatePromptFn(text)
    if (!check.valid) {
      throw new GenerateImageServiceError(
        'PROVIDER_ERROR',
        check.reason ?? 'Invalid character prompt',
        400,
      )
    }
  }

  const resolvedRoute = await resolveRouteFn(ensuredUser.id, input)

  if (
    input.advancedParams?.novelAiLayout &&
    !supportsNovelAiCharacters(input.modelId)
  ) {
    throw new GenerateImageServiceError(
      'VALIDATION_ERROR',
      'Character layout requires a NovelAI model that supports it',
      400,
    )
  }

  // 人数上限**逐模型**不同（V5 22 人自由定位 / V4.5 6 人 5×5 网格）。schema 卡的
  // 是名册里最大的那个数，所以真上限只能在这里按型号判。
  const maxCharacters = getNovelAiMaxCharacters(input.modelId)
  if (
    input.advancedParams?.novelAiLayout &&
    input.advancedParams.novelAiLayout.characters.length > maxCharacters
  ) {
    throw new GenerateImageServiceError(
      'VALIDATION_ERROR',
      `This NovelAI model accepts at most ${maxCharacters} characters`,
      400,
    )
  }

  const builtInModel = getModelByIdFn(input.modelId)
  const refCount =
    input.referenceImages?.length ?? (input.referenceImage ? 1 : 0)
  const hasReferenceImage = refCount > 0
  const preciseReferenceUrls = (
    input.advancedParams?.novelAi?.preciseReferences ?? []
  ).map((ref) => ref.url)
  const allInputImageUrls = [
    input.referenceImage,
    ...(input.referenceImages ?? []),
    ...preciseReferenceUrls,
  ]
  // 参考图只吃位图：SVG（GPT Image 的矢量输出）在这里拦成 400，⛔ 别让它进解码器
  // 或原样转给服务商。底图与精确参考轨一并检查。
  if (allInputImageUrls.some((url) => isSvgImageUrl(url))) {
    throw new GenerateImageServiceError(
      'VALIDATION_ERROR',
      "SVG images can't be used as input. Convert it to PNG first.",
      400,
    )
  }
  // GIF 同理：参考图只看一帧，⛔ 别把动图原样转给服务商。前端会先弹「用首帧继续」，
  // 这里兜助手 @ / API 直调这些没有前端拦截的入口。
  if (allInputImageUrls.some((url) => isGifImageUrl(url))) {
    throw new GenerateImageServiceError(
      'VALIDATION_ERROR',
      "GIF images can't be used as input. Extract its first frame as a PNG to continue.",
      400,
    )
  }
  if (resolvedRoute.adapterType === AI_ADAPTER_TYPES.IDEOGRAM) {
    const quality = input.advancedParams?.quality
    if (
      quality !== undefined &&
      (!['very_low', 'low', 'medium', 'high'].includes(quality) ||
        (quality === 'very_low' && !hasReferenceImage))
    ) {
      throw new GenerateImageServiceError(
        'VALIDATION_ERROR',
        'This quality is not supported for the selected image operation.',
        400,
      )
    }
    if (!input.advancedParams?.inpaintMask && input.aspectRatio !== '1:1') {
      throw new GenerateImageServiceError(
        'VALIDATION_ERROR',
        'Ideogram text-to-image currently supports the square format.',
        400,
      )
    }
    const resolution = input.advancedParams?.resolution
    if (resolution !== undefined && !['1K', '2K'].includes(resolution)) {
      throw new GenerateImageServiceError(
        'VALIDATION_ERROR',
        'Ideogram supports 1K or 2K resolution.',
        400,
      )
    }
    const seed = input.advancedParams?.seed
    if (
      seed !== undefined &&
      (!Number.isInteger(seed) || seed < 0 || seed > 2147483647)
    ) {
      throw new GenerateImageServiceError(
        'VALIDATION_ERROR',
        'Ideogram seed must be between 0 and 2147483647.',
        400,
      )
    }
  }
  const preciseReferences = input.advancedParams?.novelAi?.preciseReferences
  if (preciseReferences?.length) {
    if (resolvedRoute.adapterType !== AI_ADAPTER_TYPES.NOVELAI) {
      throw new GenerateImageServiceError(
        'VALIDATION_ERROR',
        'Precise Reference is only supported for NovelAI models.',
        400,
      )
    }
    const preciseCheck = validateNovelAiPreciseReferencesForModel(
      preciseReferences,
      resolvedRoute.externalModelId,
      { hasInpaintMask: Boolean(input.advancedParams?.inpaintMask) },
    )
    if (!preciseCheck.valid) {
      throw new GenerateImageServiceError(
        'VALIDATION_ERROR',
        preciseCheck.reason,
        400,
      )
    }
  }

  // 值域校验：能力表声明了候选的 select 档，客户端送来一个表外的值就在这里
  // 死掉，⛔ 不要放到 provider 去吃 400。三家共用同一份表，所以列在一起。
  if (
    resolvedRoute.adapterType === AI_ADAPTER_TYPES.OPENAI ||
    resolvedRoute.adapterType === AI_ADAPTER_TYPES.VOLCENGINE ||
    resolvedRoute.adapterType === AI_ADAPTER_TYPES.BYTEPLUS ||
    resolvedRoute.adapterType === AI_ADAPTER_TYPES.PIXAI
  ) {
    const config = getCapabilityConfig(resolvedRoute.adapterType, input.modelId)
    for (const [field, options] of [
      ['quality', config.qualityOptions],
      // 只有 GPT Image 2.6 声明了候选 —— 其他 OpenAI 型号上 `options` 是
      // undefined，任何值都在这里死掉，不发给不认它的 2 / 2.5 去吃 400。
      ['complexity', config.complexityOptions],
      ['background', config.backgroundOptions],
      // ⚠ `pixaiMode` 只在 Tsubaki 家族的 override 里有候选 —— 别的 PixAI 型号
      // 上 `options` 是 undefined，于是任何值都在这里死掉，⛔ 不放到 provider
      // 去吃一个 400 INVALID_ARGUMENT。
      ['pixaiMode', config.pixaiModeOptions],
      ['pixaiSize', config.pixaiSizeOptions],
    ] as const) {
      const value = input.advancedParams?.[field]
      if (value !== undefined && !options?.includes(value)) {
        throw new GenerateImageServiceError(
          'VALIDATION_ERROR',
          `Unsupported ${field} for the selected model`,
          400,
        )
      }
    }

    // SVG / GIF 只在 `/images/generations` 上成立；挂了参考图会走 `/images/edits`。
    const outputFormat = input.advancedParams?.outputFormat
    if (
      (outputFormat === 'svg' || outputFormat === 'gif') &&
      (refCount > 0 || input.advancedParams?.inpaintMask)
    ) {
      throw new GenerateImageServiceError(
        'VALIDATION_ERROR',
        `${outputFormat.toUpperCase()} output is only available without reference images.`,
        400,
      )
    }
    // 官方：帧数 / 每帧时长只能与 gif 同发。
    if (
      outputFormat !== 'gif' &&
      (input.advancedParams?.gifFrameCount ||
        input.advancedParams?.gifFrameDuration)
    ) {
      throw new GenerateImageServiceError(
        'VALIDATION_ERROR',
        'GIF frame settings require GIF output.',
        400,
      )
    }

    // 火山 Ark 5.0 Pro 的透明底前置：「仅支持图生图场景，且只支持输入 1 张带
    // 透明通道的图片」。0 张和 ≥2 张都不成立 —— worker 侧遇到这两种情况会
    // **不发** `background`，这里再把它变成一条能读懂的错误，而不是让用户拿到
    // 一张默默不透明的图。图片格式（必须带 alpha）只有 provider 能判，交给它报。
    // 哪些模型有这条前置由能力表的 referenceDependentCapabilities 声明（OpenAI、
    // Seedream 5.5 文生图就能透明，不声明）。
    // https://www.volcengine.com/docs/82379/1541523
    if (
      config.referenceDependentCapabilities?.includes('background') &&
      input.advancedParams?.background === VOLCENGINE_TRANSPARENT_BACKGROUND &&
      refCount !== 1
    ) {
      throw new GenerateImageServiceError(
        'VALIDATION_ERROR',
        'Transparent background requires exactly one reference image with an alpha channel.',
        400,
      )
    }

    // 图层拆分的前置是**另一条**：「仅支持输入单张待拆分图，传入多张报错」，
    // 且开了它之后 `image` 是必选。两颗还**互斥**：文档写 `background`「is not
    // supported for layer decomposition. Passing it causes an error」（2026-12-11
    // 核实）——worker 遇到这种组合只发图层拆分，这里提前报成能读懂的错。
    // https://docs.byteplus.com/docs/en/modelark/image-generation-api.md
    const wantsLayers = input.advancedParams?.layerDecomposition === true
    if (wantsLayers && !config.capabilities.includes('layerDecomposition')) {
      throw new GenerateImageServiceError(
        'VALIDATION_ERROR',
        'Unsupported layerDecomposition for the selected model',
        400,
      )
    }
    if (
      wantsLayers &&
      input.advancedParams?.background === VOLCENGINE_TRANSPARENT_BACKGROUND
    ) {
      throw new GenerateImageServiceError(
        'VALIDATION_ERROR',
        'Layer decomposition cannot be combined with a transparent background.',
        400,
      )
    }
    if (wantsLayers && refCount !== 1) {
      throw new GenerateImageServiceError(
        'VALIDATION_ERROR',
        'Layer decomposition requires exactly one reference image to take apart.',
        400,
      )
    }
  }
  // 按逐模型能力声明校验专属参数，拒绝不支持的字段和值。
  {
    const naiConfig = getCapabilityConfig(
      resolvedRoute.adapterType,
      input.modelId,
    )
    const declared = new Set(naiConfig.capabilities)
    for (const [field, options] of [
      ['qualityToggle', naiConfig.qualityToggleOptions],
      ['ucPreset', naiConfig.ucPresetOptions],
      // 不认它的模型收到 `svg` 会照出 PNG，而存储键已按 .svg 起好 —— 必须在这里死。
      ['outputFormat', naiConfig.outputFormatOptions],
      ['gifFrameCount', naiConfig.gifFrameCountOptions],
      ['gifFrameDuration', naiConfig.gifFrameDurationOptions],
    ] as const) {
      const value = input.advancedParams?.[field]
      if (value === undefined) continue
      if (!declared.has(field) || !options?.includes(value)) {
        throw new GenerateImageServiceError(
          'VALIDATION_ERROR',
          `Unsupported ${field} for the selected model`,
          400,
        )
      }
    }
    for (const field of [
      'img2imgStrength',
      'cfgRescale',
      'img2imgNoise',
    ] as const) {
      const value = input.advancedParams?.[field]
      const range = naiConfig[field]
      if (
        value !== undefined &&
        (!declared.has(field) ||
          !range ||
          !Number.isFinite(value) ||
          value < range.min ||
          value > range.max)
      ) {
        throw new GenerateImageServiceError(
          'VALIDATION_ERROR',
          `Unsupported ${field} for the selected model`,
          400,
        )
      }
    }
    // NovelAI 自定义 / 预设宽高：只给 NovelAI、必须成对、且不超总像素上限。
    const naiWidth = input.advancedParams?.novelAiWidth
    const naiHeight = input.advancedParams?.novelAiHeight
    if (naiWidth !== undefined || naiHeight !== undefined) {
      if (resolvedRoute.adapterType !== AI_ADAPTER_TYPES.NOVELAI) {
        throw new GenerateImageServiceError(
          'VALIDATION_ERROR',
          'NovelAI dimensions are only supported for NovelAI models',
          400,
        )
      }
      if (naiWidth === undefined || naiHeight === undefined) {
        throw new GenerateImageServiceError(
          'VALIDATION_ERROR',
          'NovelAI width and height must be provided together',
          400,
        )
      }
      if (!isValidNovelAiDimensions(naiWidth, naiHeight)) {
        throw new GenerateImageServiceError(
          'VALIDATION_ERROR',
          `NovelAI dimensions must be multiples of 64 within ${NOVELAI_MAX_PIXELS.toLocaleString('en-US')} total pixels`,
          400,
        )
      }
    }

    // 遮罩重绘：要一张底图 + 一张遮罩，缺一个都不是重绘。⚠ 能力表里没声明
    // `inpaint` 就是「这个模型没有 inpaint 模型可换」（NovelAI 的 infill 是换
    // 模型换 action，不是加参数），⛔ 不能默默当普通图生图跑掉。
    if (input.advancedParams?.inpaintMask) {
      if (!declared.has('inpaint')) {
        throw new GenerateImageServiceError(
          'VALIDATION_ERROR',
          'Unsupported inpaintMask for the selected model',
          400,
        )
      }
      if (
        resolvedRoute.adapterType === AI_ADAPTER_TYPES.IDEOGRAM
          ? refCount < 1 || refCount > 4
          : refCount !== 1
      ) {
        throw new GenerateImageServiceError(
          'VALIDATION_ERROR',
          resolvedRoute.adapterType === AI_ADAPTER_TYPES.IDEOGRAM
            ? 'Inpainting requires a source image and at most three additional references.'
            : 'Inpainting requires exactly one reference image to repaint.',
          400,
        )
      }
    }

    // NovelAI 的台词与画面文字：与 worker、界面计数同一份编排（`novelai-compose`），
    // 逐模型上限与「V4.5 只认英文」在这里拒，⛔ 不放到 provider 去画乱码。
    const layout = input.advancedParams?.novelAiLayout
    const naiText = planNovelAiText({
      characters: layout?.characters ?? [],
      positioning: layout?.positioning ?? 'auto',
      sceneTexts: input.advancedParams?.novelAiSceneTexts,
    })
    if (naiText.texts.length) {
      if (!getNovelAiTextLimit(input.modelId)) {
        throw new GenerateImageServiceError(
          'VALIDATION_ERROR',
          'Text in the image is not supported by the selected model',
          400,
        )
      }
      const problem = checkNovelAiText(naiText, input.modelId)
      if (problem?.kind === 'latinOnly') {
        throw new GenerateImageServiceError(
          'VALIDATION_ERROR',
          'The selected model only draws English text',
          400,
        )
      }
      if (problem?.kind === 'tooLong') {
        throw new GenerateImageServiceError(
          'VALIDATION_ERROR',
          `Text in the image is limited to ${problem.max} characters`,
          400,
        )
      }
    }
  }
  if (builtInModel?.requiresReferenceImage && !hasReferenceImage) {
    throw new GenerateImageServiceError(
      'VALIDATION_ERROR',
      'This model requires at least one reference image',
      400,
    )
  }
  // Defence-in-depth: front-end already caps reference count via the
  // capability layer, but a stale / malicious client could still POST an
  // over-cap array. Reject before reaching the provider so users get a
  // structured error rather than a 4xx from the upstream service.
  const refCap = getReferenceCapabilityMax(
    getImageReferenceCapability(resolvedRoute.adapterType, input.modelId),
  )
  if (hasReferenceImage && refCap === 0) {
    throw new GenerateImageServiceError(
      'VALIDATION_ERROR',
      'The selected model does not support reference images',
      400,
    )
  }
  if (refCount > refCap) {
    throw new GenerateImageServiceError(
      'REFERENCE_IMAGE_LIMIT_EXCEEDED',
      `This model accepts at most ${refCap} reference ${refCap === 1 ? 'image' : 'images'} (got ${refCount}).`,
      400,
    )
  }

  const resolvedProvider = getProviderLabel(resolvedRoute.providerConfig)
  const providerAdapter = getProviderAdapterFn(resolvedRoute.adapterType)
  if (!providerAdapter) {
    throw new GenerateImageServiceError(
      'UNSUPPORTED_MODEL',
      `Unsupported model: ${resolvedRoute.modelId}`,
      400,
    )
  }

  return {
    dbUser: ensuredUser,
    route: resolvedRoute,
    provider: resolvedProvider,
  }
}
