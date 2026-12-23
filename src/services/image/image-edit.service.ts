import 'server-only'

import { z } from 'zod'

import { AI_PROVIDER_ENDPOINTS } from '@/constants/config'
import { AI_MODELS } from '@/constants/models'
import { AI_ADAPTER_TYPES } from '@/constants/providers'
import {
  getCapabilityConfig,
  OPENAI_GPT_IMAGE_EDIT_COMPLEXITY_DEFAULT,
} from '@/constants/provider-capabilities'
import { GENERATED_RESULT_DOWNLOAD } from '@/constants/uploads'
import { readOpenAIImageStream } from '@/lib/openai-image-stream'
import { openAISafetyIdentifierFor } from '@/lib/openai-safety-identifier'
import { encodeSseEvent } from '@/lib/sse'
import { ensureUser } from '@/services/user.service'
import {
  ApiKeyError,
  GenerationValidationError,
  SafetyFilterError,
  isGenerationError,
} from '@/lib/errors'
import { orientedSize, readImageHeader } from '@/lib/image-header'
import { renderObjectReplaceMarkup } from '@/lib/object-replace-markup'
import {
  decodeImage,
  encodePng,
  luminance,
  resizeImage,
} from '@/lib/image-pixels'
import { isGifImageUrl } from '@/lib/gif-image'
import { logger } from '@/lib/logger'
import { isSvgImageUrl } from '@/lib/svg-image'
import { withRetry } from '@/lib/with-retry'
import {
  findActiveKeyForAdapter,
  getApiKeyValueById,
} from '@/services/apiKey.service'
import { ProviderError } from '@/services/providers/types'
import {
  createImagePreviewAssets,
  fetchAsBuffer,
  generateStorageKey,
  uploadToR2,
} from '@/services/storage/r2'
import {
  createGeneration,
  getGenerationByIdForUser,
} from '@/services/generation.service'
import { submitImageGeneration } from '@/services/image/submit-image.service'
import { GenerateImageServiceError } from '@/services/image/generate-image.service'
import type {
  GenerationRecord,
  ObjectReplaceAnnotation,
  ImageEditOptions,
  ImageEditStreamRequest,
  InpaintRequest,
  ObjectReplaceRequest,
  ImageSubmitResponseData,
} from '@/types'

// ─── fal.ai image editing endpoints ──────────────────────────────

/**
 * Default fal.ai model IDs per task. The Workspace's provider picker can
 * override these by passing a specific `modelId` — the legacy callers that
 * omit it fall back to these defaults.
 */
const FAL_DEFAULT_UPSCALE_MODEL = 'fal-ai/aura-sr'
const FAL_CLARITY_UPSCALER_MODEL = 'fal-ai/clarity-upscaler'
const FAL_DEFAULT_REMOVE_BG_MODEL = 'fal-ai/birefnet/v2'
const FAL_DEFAULT_INPAINT_MODEL = 'fal-ai/flux-pro/v1/fill'
/**
 * 多框注释一次全改的默认模型。2026-08-19 三选一实测（任务包 §7.11）：同一张
 * 三视图 + 同样三条注释，Gemini 与 GPT 都一次改全且无标注痕，但 **GPT 把
 * 1672×941 强制成 1024×1024 并重排了三视图** —— 设定图必须保住版式，所以选
 * Gemini。`flux-2-pro/edit` 当时没被公平测到（旧路由往 fal 传了它不认的
 * `mask_url`），要换回它得先按 edit 端点的正确载荷重测。
 */
const DEFAULT_OBJECT_REPLACE_MODEL = 'gemini-3-pro-image'
/**
 * fal edit endpoints that take `image_urls[]` instead of a single `image_url`
 * (both mark it required in their OpenAPI, checked 2026-09-11). They are the
 * catalog's `imageKind: edit` entries, surfaced through object-replace.
 */
const FAL_IMAGE_URLS_EDIT_MODELS = new Set([
  'fal-ai/flux-pro/kontext/max/multi',
  'fal-ai/flux-2-pro/edit',
])

export type UpscaleTargetScale = '2x' | '4x'

/**
 * 改图 / 放大 / 抠图的模型只吃静态位图：SVG（GPT Image 2.5 / 2.6 的矢量输出）
 * 与 GIF 动图（模型只看一帧）在这里拦成 400，⛔ 别让它进解码器或原样转给服务商。
 * 两者文案分开：SVG 先转 PNG，GIF 先取首帧（前端各有一个弹窗）。每个导出入口
 * 各拦一次；蒙版恒为我们自己画的 PNG，不查。
 */
function assertNoSvgOrGifEditInputs(
  urls: ReadonlyArray<string | null | undefined>,
): void {
  const message = urls.some((url) => isSvgImageUrl(url))
    ? "SVG images can't be used as input. Convert it to PNG first."
    : urls.some((url) => isGifImageUrl(url))
      ? "GIF images can't be used as input. Extract its first frame as a PNG to continue."
      : null
  if (!message) return
  throw new GenerationValidationError([{ field: 'imageUrl', message }], message)
}

export async function submitIdeogramImageEdit(
  clerkId: string,
  request: InpaintRequest | ObjectReplaceRequest,
  jobId?: string,
): Promise<ImageSubmitResponseData> {
  assertNoSvgOrGifEditInputs([
    request.imageUrl,
    ...(request.referenceImages ?? []),
  ])
  const user = await ensureUser(clerkId)
  const sourceGeneration = request.sourceGenerationId
    ? await getGenerationByIdForUser(request.sourceGenerationId, user.id)
    : null
  if (request.sourceGenerationId && !sourceGeneration) {
    throw new GenerateImageServiceError(
      'VALIDATION_ERROR',
      'Source generation not found.',
      404,
    )
  }
  const masked = 'maskImageUrl' in request
  const references = request.referenceImages ?? []
  if (references.length > (masked ? 3 : 4)) {
    throw new GenerateImageServiceError(
      'REFERENCE_IMAGE_LIMIT_EXCEEDED',
      'Too many references for this edit.',
      400,
    )
  }
  if (masked && request.negativePrompt?.trim()) {
    throw new GenerateImageServiceError(
      'VALIDATION_ERROR',
      'Ideogram precise edit does not support a negative prompt.',
      400,
    )
  }
  return submitImageGeneration(
    clerkId,
    {
      modelId: AI_MODELS.IDEOGRAM_45,
      prompt: masked
        ? request.prompt
        : compileAnnotationPrompt(request.annotations),
      aspectRatio: '1:1',
      apiKeyId: request.apiKeyId,
      referenceImages: [request.imageUrl, ...references],
      advancedParams: {
        quality: request.options?.quality ?? 'medium',
        ...(masked ? { inpaintMask: request.maskImageUrl } : {}),
      },
    },
    {},
    {
      sourceGenerationId: request.sourceGenerationId,
      imageOperation: 'precise-edit',
      imageEditSourcePrompt: sourceGeneration?.prompt ?? '',
      sourceSurface: 'EDIT',
      jobId,
    },
  )
}

// ─── Provider routing ───────────────────────────────────────────

type EditProvider = 'fal' | 'openai' | 'gemini'

/**
 * Infer the provider from the model ID's prefix. Used so the dispatcher
 * doesn't have to maintain a hand-written allowlist — every fal.ai model is
 * `fal-ai/…`, every Gemini image model is `gemini-…`, every GPT Image model
 * starts with `gpt-image-…`. Anything else falls back to fal for backwards
 * compatibility with the legacy hardcoded paths.
 */
function providerForModel(modelId: string): EditProvider {
  if (modelId.startsWith('gemini-')) return 'gemini'
  if (modelId.startsWith('gpt-image-')) return 'openai'
  return 'fal'
}

const PROVIDER_TO_ADAPTER: Record<EditProvider, AI_ADAPTER_TYPES> = {
  fal: AI_ADAPTER_TYPES.FAL,
  openai: AI_ADAPTER_TYPES.OPENAI,
  gemini: AI_ADAPTER_TYPES.GEMINI,
}

/**
 * Read the buffer's intrinsic dimensions. Gemini and OpenAI both return
 * base64-encoded image data without surfacing width/height fields, so we read
 * them from the file header.
 */
async function readBufferDimensions(
  buffer: Buffer,
): Promise<{ width: number; height: number }> {
  const header = readImageHeader(buffer)
  return {
    width: header?.width ?? 1024,
    height: header?.height ?? 1024,
  }
}

const FalImageEditResponseSchema = z.object({
  image: z.object({
    url: z.string().url(),
    width: z.number().int().positive(),
    height: z.number().int().positive(),
  }),
})

// fal's shared `ImageFile` type (e.g. flux-2-pro/edit) marks width/height
// optional, so the list shape can't require them — see `withDimensions`.
const FalImageListEditResponseSchema = z.object({
  images: z
    .array(
      z.object({
        url: z.string().url(),
        width: z.number().int().positive().optional(),
        height: z.number().int().positive().optional(),
      }),
    )
    .min(1),
})

export interface ImageEditResult {
  imageUrl: string
  width: number
  height: number
}

type FalEditImage = Pick<ImageEditResult, 'imageUrl'> &
  Partial<Pick<ImageEditResult, 'width' | 'height'>>

function parseFalImageEditResult(value: unknown): FalEditImage {
  const result = FalImageEditResponseSchema.safeParse(value)

  if (result.success) {
    return {
      imageUrl: result.data.image.url,
      width: result.data.image.width,
      height: result.data.image.height,
    }
  }

  const listResult = FalImageListEditResponseSchema.safeParse(value)
  if (listResult.success) {
    const image = listResult.data.images[0]
    return {
      imageUrl: image.url,
      width: image.width,
      height: image.height,
    }
  }

  throw new ProviderError('fal.ai', 502, 'Malformed image edit response')
}

/** Measure the result when fal leaves out its size, instead of guessing. */
async function withDimensions(image: FalEditImage): Promise<ImageEditResult> {
  if (image.width && image.height) {
    return {
      imageUrl: image.imageUrl,
      width: image.width,
      height: image.height,
    }
  }
  const { buffer } = await fetchAsBuffer(
    image.imageUrl,
    GENERATED_RESULT_DOWNLOAD,
  )
  return { imageUrl: image.imageUrl, ...(await readBufferDimensions(buffer)) }
}

async function postFalImageEdit(
  model: string,
  apiKey: string,
  body: Record<string, unknown>,
  label: string,
): Promise<ImageEditResult> {
  const endpoint = `${AI_PROVIDER_ENDPOINTS.FAL}/${model}`

  // Measuring sits outside the retry: a failed download must not re-run a
  // paid edit.
  const image = await withRetry(
    async () => {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          Authorization: `Key ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      })

      if (!response.ok) {
        const errorBody = await response.text().catch(() => 'Unknown error')
        throw new ProviderError('fal.ai', response.status, errorBody)
      }

      return parseFalImageEditResult(await response.json())
    },
    { label, maxAttempts: 3, baseDelayMs: 1000 },
  )
  return await withDimensions(image)
}

/**
 * Resolve which fal model to call for an upscale request. `modelId` wins when
 * the caller picked one explicitly; otherwise `targetScale` decides between
 * Aura SR (4x, fixed) and Clarity Upscaler (configurable, defaulted to 2x).
 */
function resolveUpscaleModel(
  modelId: string | undefined,
  targetScale: UpscaleTargetScale | undefined,
): string {
  if (modelId) return modelId
  if (targetScale === '2x') return FAL_CLARITY_UPSCALER_MODEL
  return FAL_DEFAULT_UPSCALE_MODEL
}

/**
 * Upscale an image. Aura SR uses its fixed 4x pipeline; Clarity Upscaler reads
 * `scale_factor` so 2x output is possible.
 */
export async function upscaleImage(
  imageUrl: string,
  apiKey: string,
  modelId?: string,
  targetScale?: UpscaleTargetScale,
): Promise<ImageEditResult> {
  assertNoSvgOrGifEditInputs([imageUrl])
  const resolvedModel = resolveUpscaleModel(modelId, targetScale)
  const endpoint = `${AI_PROVIDER_ENDPOINTS.FAL}/${resolvedModel}`
  const body: Record<string, unknown> = { image_url: imageUrl }
  if (resolvedModel === FAL_CLARITY_UPSCALER_MODEL) {
    body.scale_factor = targetScale === '4x' ? 4 : 2
  }

  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Key ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  })

  if (!response.ok) {
    const errorBody = await response.text().catch(() => 'Unknown error')
    throw new ProviderError('fal.ai', response.status, errorBody)
  }

  return await withDimensions(parseFalImageEditResult(await response.json()))
}

/**
 * Remove background using a fal.ai matting model. Defaults to BiRefNet V2.
 */
export async function removeBackground(
  imageUrl: string,
  apiKey: string,
  modelId: string = FAL_DEFAULT_REMOVE_BG_MODEL,
): Promise<ImageEditResult> {
  assertNoSvgOrGifEditInputs([imageUrl])
  const endpoint = `${AI_PROVIDER_ENDPOINTS.FAL}/${modelId}`
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Key ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      image_url: imageUrl,
    }),
  })

  if (!response.ok) {
    const errorBody = await response.text().catch(() => 'Unknown error')
    throw new ProviderError('fal.ai', response.status, errorBody)
  }

  return await withDimensions(parseFalImageEditResult(await response.json()))
}

/**
 * Inpaint an image by regenerating the masked region. Defaults to FLUX Pro Fill.
 */
/**
 * Detect whether a provider's error body indicates a content-moderation
 * refusal vs. an outage / quota / malformed-request error. Matches against
 * the strings every major provider tends to return (OpenAI's "safety system",
 * Gemini's "SAFETY" / "blocked", generic "content policy" / "moderation").
 * Used so we can surface a SafetyFilterError with a "try another provider"
 * suggestion instead of a generic 500.
 */
function isSafetyFilterMessage(message: string): boolean {
  const lower = message.toLowerCase()
  return (
    lower.includes('safety system') ||
    lower.includes('safety filter') ||
    lower.includes('content policy') ||
    lower.includes('content_policy') ||
    lower.includes('moderation_blocked') ||
    lower.includes('moderation blocked') ||
    lower.includes('was filtered') ||
    lower.includes('content was filtered')
  )
}

// ─── Gemini Nano Banana Pro (gemini-3-pro-image) ────────

const GeminiEditResponseSchema = z.object({
  candidates: z
    .array(
      z.object({
        content: z
          .object({
            parts: z.array(
              z.object({
                inlineData: z
                  .object({
                    mimeType: z.string().min(1),
                    data: z.string().min(1),
                  })
                  .optional(),
              }),
            ),
          })
          .optional(),
      }),
    )
    .optional(),
})

async function inlineImagePart(imageUrl: string): Promise<{
  inlineData: { mimeType: string; data: string }
}> {
  const dataUrlMatch = imageUrl.match(/^data:([^;]+);base64,(.+)$/)
  if (dataUrlMatch) {
    return {
      inlineData: { mimeType: dataUrlMatch[1], data: dataUrlMatch[2] },
    }
  }
  const { buffer, mimeType } = await fetchAsBuffer(imageUrl)
  return {
    inlineData: { mimeType, data: buffer.toString('base64') },
  }
}

/**
 * Conversational edit via Gemini Nano Banana Pro / Flash Image. Gemini doesn't
 * accept a separate mask — the prompt describes what to change. Source image
 * is sent as inlineData, optional references stacked after it.
 */
async function editImageWithGemini(params: {
  modelId: string
  apiKey: string
  imageUrl: string
  prompt: string
  referenceImages?: string[]
}): Promise<ImageEditResult> {
  const endpoint = `${AI_PROVIDER_ENDPOINTS.GEMINI}/${params.modelId}:generateContent`
  const parts: Array<Record<string, unknown>> = [{ text: params.prompt }]
  parts.push(await inlineImagePart(params.imageUrl))
  for (const ref of params.referenceImages ?? []) {
    parts.push(await inlineImagePart(ref))
  }

  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'x-goog-api-key': params.apiKey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      contents: [{ parts }],
      generationConfig: { responseModalities: ['TEXT', 'IMAGE'] },
    }),
    signal: AbortSignal.timeout(60_000),
  })

  if (!response.ok) {
    const errorBody = await response.text().catch(() => 'Unknown error')
    if (isSafetyFilterMessage(errorBody)) {
      throw new SafetyFilterError('Gemini', errorBody)
    }
    throw new ProviderError('Gemini', response.status, errorBody)
  }

  const rawResponse = (await response.json()) as Record<string, unknown>
  const parsed = GeminiEditResponseSchema.parse(rawResponse)
  const imagePart = parsed.candidates?.[0]?.content?.parts?.find(
    (p) => p.inlineData,
  )
  if (!imagePart?.inlineData) {
    // Gemini swallows safety blocks into a 200 OK with no inlineData; the
    // refusal lives in candidates[0].finishReason (SAFETY / PROHIBITED_CONTENT
    // / IMAGE_SAFETY) or in promptFeedback.blockReason. Treat any of these as
    // a SafetyFilterError so the client gets the "try the other provider"
    // toast instead of a generic 502.
    const serialized = JSON.stringify(rawResponse).toLowerCase()
    if (
      serialized.includes('"safety"') ||
      serialized.includes('prohibited_content') ||
      serialized.includes('image_safety') ||
      serialized.includes('blockreason')
    ) {
      throw new SafetyFilterError('Gemini', 'Gemini refused due to safety.')
    }
    throw new ProviderError('Gemini', 502, 'No image data returned')
  }

  const buffer = Buffer.from(imagePart.inlineData.data, 'base64')
  const { width, height } = await readBufferDimensions(buffer)
  return {
    imageUrl: `data:${imagePart.inlineData.mimeType};base64,${imagePart.inlineData.data}`,
    width,
    height,
  }
}

// ─── OpenAI gpt-image-2 ─────────────────────────────────────────

const OpenAiEditResponseSchema = z.object({
  data: z.array(
    z.object({
      b64_json: z.string().min(1).optional(),
      url: z.string().url().optional(),
    }),
  ),
})

/** 官方给标注文件的大小上限。 */
const OPENAI_MARKUP_MAX_BYTES = 50 * 1024 * 1024

/**
 * 按原图**摆正后**的宽高画标注层（官方：after orientation 同宽高）。读不出尺寸、
 * 没框位置、超像素 / 字节上限 → `null`（调用方退回纯文字清单）。
 */
async function renderMarkupPng(
  annotations: readonly ObjectReplaceAnnotation[],
  sourceBuffer: Buffer,
): Promise<Buffer | null> {
  const header = readImageHeader(sourceBuffer)
  if (!header) return null
  const { width, height } = orientedSize(header)
  const layer = renderObjectReplaceMarkup(annotations, width, height)
  if (!layer) return null
  const png = await encodePng(layer)
  return png.byteLength <= OPENAI_MARKUP_MAX_BYTES ? png : null
}

/**
 * OpenAI image edits via `/v1/images/edits`. Accepts an optional mask (soft
 * mask — the model regenerates the whole image but biases toward the masked
 * area). Returns base64; we re-read the buffer for dimensions.
 */
async function editImageWithOpenAI(params: {
  modelId: string
  apiKey: string
  /** 内部 DB user id，用来算 OpenAI `safety_identifier`（哈希后发）。 */
  userId: string
  imageUrl: string
  prompt: string
  maskImageUrl?: string
  referenceImages?: string[]
  /**
   * 多框编号改图：模型认 `markup`（`acceptsMarkup`）且框能画成标注层时，附上标注层
   * 并改用 `promptWithMarkup`；画不出来（没有框位置 / 超像素上限）照旧发 `prompt`。
   * ⛔ 与 `maskImageUrl` 同给 —— 官方禁止两者同发。
   */
  markup?: {
    annotations: readonly ObjectReplaceAnnotation[]
    promptWithMarkup: string
  }
  options?: ImageEditOptions
  onPreview?: (url: string) => void
  signal?: AbortSignal
}): Promise<ImageEditResult> {
  const config = getCapabilityConfig(AI_ADAPTER_TYPES.OPENAI, params.modelId)
  // ⚠ 文案别写成「Unsupported image …」—— generation-errors 的 UNSUPPORTED_FORMAT
  // 正则会把它认成参考图格式错，用户看到的是「请转换图片格式」。
  if (
    params.options?.quality &&
    !config.qualityOptions?.includes(params.options.quality)
  ) {
    throw new ProviderError(
      'OpenAI',
      400,
      'Unsupported quality for the selected model',
    )
  }
  if (
    params.options?.complexity &&
    !config.complexityOptions?.includes(params.options.complexity)
  ) {
    throw new ProviderError(
      'OpenAI',
      400,
      'Unsupported complexity for the selected model',
    )
  }
  const baseUrl = AI_PROVIDER_ENDPOINTS.OPENAI.replace(/\/$/, '').replace(
    /\/(generations|edits)$/,
    '',
  )
  const endpoint = `${baseUrl}/edits`

  const { buffer: imageBuffer, mimeType: imageMime } = await fetchAsBuffer(
    params.imageUrl,
  )
  const markupPng =
    params.markup && config.acceptsMarkup && !params.maskImageUrl
      ? await renderMarkupPng(params.markup.annotations, imageBuffer)
      : null

  const formData = new FormData()
  formData.append('model', params.modelId)
  formData.append(
    'prompt',
    markupPng && params.markup ? params.markup.promptWithMarkup : params.prompt,
  )
  formData.append('size', 'auto')
  formData.append('output_format', 'png')
  if (params.onPreview) {
    formData.append('stream', 'true')
    formData.append('partial_images', '2')
  }
  if (params.options?.quality)
    formData.append('quality', params.options.quality)
  // 改图默认 low（owner 2026-11-05）；只对声明了 complexityOptions 的模型（2.6）代发
  const complexity =
    params.options?.complexity ??
    (config.complexityOptions ? OPENAI_GPT_IMAGE_EDIT_COMPLEXITY_DEFAULT : null)
  if (complexity) formData.append('complexity', complexity)
  if (params.options?.background)
    formData.append('background', params.options.background)
  const safetyIdentifier = openAISafetyIdentifierFor(
    AI_ADAPTER_TYPES.OPENAI,
    params.modelId,
    params.userId,
  )
  if (safetyIdentifier) formData.append('safety_identifier', safetyIdentifier)

  formData.append(
    params.referenceImages?.length ? 'image[]' : 'image',
    new Blob([Uint8Array.from(imageBuffer)], { type: imageMime }),
    `source.${imageMime.split('/')[1] ?? 'png'}`,
  )
  if (markupPng) {
    formData.append(
      'markup',
      new Blob([Uint8Array.from(markupPng)], { type: 'image/png' }),
      'markup.png',
    )
  }

  // Additional reference images stack as `image[]` per OpenAI's multi-input
  // contract (gpt-image-2 supports multi-reference compositing).
  for (const ref of params.referenceImages ?? []) {
    const { buffer, mimeType } = await fetchAsBuffer(ref)
    formData.append(
      'image[]',
      new Blob([Uint8Array.from(buffer)], { type: mimeType }),
      `ref.${mimeType.split('/')[1] ?? 'png'}`,
    )
  }

  if (params.maskImageUrl) {
    const { buffer: maskBuffer } = await fetchAsBuffer(params.maskImageUrl)
    // 我们的遮罩白 = 要改；OpenAI 要的是「透明 = 要改」：白底，透明度 = 255 − 灰度。
    const mask = await decodeImage(maskBuffer)
    const pixelCount = mask.width * mask.height
    const rgba = new Uint8Array(pixelCount * 4).fill(255)
    for (let i = 0; i < pixelCount; i++) {
      rgba[i * 4 + 3] = 255 - luminance(mask, i)
    }
    const alphaMask = await encodePng({
      width: mask.width,
      height: mask.height,
      data: rgba,
    })
    formData.append(
      'mask',
      new Blob([Uint8Array.from(alphaMask)], { type: 'image/png' }),
      'mask.png',
    )
  }

  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { Authorization: `Bearer ${params.apiKey}` },
    body: formData,
    signal: params.signal,
  })

  if (!response.ok) {
    const errorBody = await response.text().catch(() => 'Unknown error')
    if (isSafetyFilterMessage(errorBody)) {
      throw new SafetyFilterError('OpenAI', errorBody)
    }
    throw new ProviderError('OpenAI', response.status, errorBody)
  }

  const item = params.onPreview
    ? {
        b64_json: (
          await readOpenAIImageStream(
            response.body ??
              (() => {
                throw new ProviderError('OpenAI', 502, 'Empty image stream')
              })(),
            (base64) => params.onPreview?.(`data:image/png;base64,${base64}`),
          )
        ).base64,
      }
    : OpenAiEditResponseSchema.parse(await response.json()).data[0]

  if (item?.b64_json) {
    const buffer = Buffer.from(item.b64_json, 'base64')
    const { width, height } = await readBufferDimensions(buffer)
    return {
      imageUrl: `data:image/png;base64,${item.b64_json}`,
      width,
      height,
    }
  }
  if (item?.url) {
    const { buffer } = await fetchAsBuffer(item.url, GENERATED_RESULT_DOWNLOAD)
    const { width, height } = await readBufferDimensions(buffer)
    return { imageUrl: item.url, width, height }
  }

  throw new ProviderError('OpenAI', 502, 'No image data returned')
}

// ─── Inpaint dispatcher ─────────────────────────────────────────

/**
 * Inpaint dispatcher. Routes to fal (mask-based), Gemini (prompt-only,
 * conversational), or OpenAI (`/v1/images/edits` with optional mask).
 */
export async function inpaintImage(params: {
  userId: string
  onPreview?: (url: string) => void
  signal?: AbortSignal
  options?: ImageEditOptions
  imageUrl: string
  maskImageUrl: string
  prompt: string
  apiKey: string
  negativePrompt?: string
  modelId?: string
}): Promise<ImageEditResult> {
  assertNoSvgOrGifEditInputs([params.imageUrl])
  const modelId = params.modelId ?? FAL_DEFAULT_INPAINT_MODEL
  const provider = providerForModel(modelId)

  if (provider === 'gemini') {
    return editImageWithGemini({
      modelId,
      apiKey: params.apiKey,
      imageUrl: params.imageUrl,
      prompt: params.prompt,
    })
  }
  if (provider === 'openai') {
    return editImageWithOpenAI({
      modelId,
      apiKey: params.apiKey,
      userId: params.userId,
      imageUrl: params.imageUrl,
      prompt: params.prompt,
      maskImageUrl: params.maskImageUrl,
      options: params.options,
      onPreview: params.onPreview,
      signal: params.signal,
    })
  }

  return await postFalImageEdit(
    modelId,
    params.apiKey,
    {
      image_url: params.imageUrl,
      mask_url: params.maskImageUrl,
      prompt: params.prompt,
      ...(params.negativePrompt && {
        negative_prompt: params.negativePrompt,
      }),
    },
    'fal.inpaintImage',
  )
}

// ─── Object Replace (多框编号 + 注释清单) ───────────────────────

/** 把框心落在九宫格的哪一格 —— 只给粗略方位，不是坐标。 */
function describeArea(area: NonNullable<ObjectReplaceAnnotation['area']>) {
  const cx = area.x + area.width / 2
  const cy = area.y + area.height / 2
  const col = cx < 1 / 3 ? 'left' : cx < 2 / 3 ? 'center' : 'right'
  const row = cy < 1 / 3 ? 'upper' : cy < 2 / 3 ? 'middle' : 'lower'
  return row === 'middle' && col === 'center' ? 'center' : `${row}-${col}`
}

/**
 * 注释清单 → 一条 prompt。
 *
 * ⚠ 这段措辞不是随手写的，是 2026-08-19 实测跑通的那一版（任务包 §7.11）：
 * 「一次全改 + 其余不动 + 输出不带任何标注」三句缺一不可 —— 少了最后一句，
 * 模型有可能把编号画进成品。
 */
export function compileAnnotationPrompt(
  annotations: readonly ObjectReplaceAnnotation[],
  { withMarkup = false }: { withMarkup?: boolean } = {},
): string {
  const lines = [...annotations]
    .sort((a, b) => a.index - b.index)
    .map((annotation) => {
      const where =
        withMarkup && annotation.area
          ? ' (inside red box ' + annotation.index + ')'
          : annotation.area
            ? ` (${describeArea(annotation.area)} area)`
            : ''
      return `${annotation.index}.${where} ${annotation.instruction}`
    })

  // 带标注层时：说清红框和编号在哪一层、成品里必须去掉（官方示例的写法：
  // 「Remove the red circle from the finished photo」）。其余三句不变。
  return [
    withMarkup
      ? 'The markup layer marks each edit with a numbered red box. Apply ALL of the following edits to this image in a single pass, and keep every other part of the image unchanged:'
      : 'Apply ALL of the following edits to this image in a single pass, and keep every other part of the image unchanged:',
    ...lines,
    withMarkup
      ? 'Remove the red boxes and numbers from the finished image. Output a clean image with no annotations, numbers, boxes or markings.'
      : 'Output a clean image with no annotations, numbers, boxes or markings.',
  ].join('\n')
}

/**
 * 多框注释一次全改。⚠ 喂给模型的是**干净原图**，编号只存在于 UI 与这段
 * prompt 里 —— 不落像素，所以成品不可能带标注痕。
 */
export async function replaceObjects(params: {
  userId: string
  onPreview?: (url: string) => void
  signal?: AbortSignal
  options?: ImageEditOptions
  imageUrl: string
  annotations: readonly ObjectReplaceAnnotation[]
  apiKey: string
  modelId?: string
}): Promise<ImageEditResult> {
  assertNoSvgOrGifEditInputs([params.imageUrl])
  const modelId = params.modelId ?? DEFAULT_OBJECT_REPLACE_MODEL
  const provider = providerForModel(modelId)
  const prompt = compileAnnotationPrompt(params.annotations)

  if (provider === 'gemini') {
    return editImageWithGemini({
      modelId,
      apiKey: params.apiKey,
      imageUrl: params.imageUrl,
      prompt,
    })
  }
  if (provider === 'openai') {
    return editImageWithOpenAI({
      modelId,
      apiKey: params.apiKey,
      userId: params.userId,
      imageUrl: params.imageUrl,
      prompt,
      markup: {
        annotations: params.annotations,
        promptWithMarkup: compileAnnotationPrompt(params.annotations, {
          withMarkup: true,
        }),
      },
      options: params.options,
      onPreview: params.onPreview,
      signal: params.signal,
    })
  }

  return await postFalImageEdit(
    modelId,
    params.apiKey,
    FAL_IMAGE_URLS_EDIT_MODELS.has(modelId)
      ? { image_urls: [params.imageUrl], prompt }
      : { image_url: params.imageUrl, prompt },
    'fal.replaceObjects',
  )
}

// ─── Element Extraction (text-guided cutout) ────────────────────

const FAL_DEFAULT_EXTRACT_MODEL = 'fal-ai/sam-3/image'
const FAL_EVF_SAM_MODEL = 'fal-ai/evf-sam'
const FAL_LANG_SAM_MODEL = 'fal-ai/lang-segment-anything'
const FAL_BIREFNET_MODEL = 'fal-ai/birefnet/v2'

/** SAM 3 / Lang-SAM share this shape: array of masks (string url or object). */
const FalMaskListSchema = z.object({
  masks: z
    .array(
      z
        .union([z.string().url(), z.object({ url: z.string().url() })])
        .transform((entry) => (typeof entry === 'string' ? entry : entry.url)),
    )
    .min(1),
})

/** EVF-SAM returns a single mask as `image: { url }`. */
const FalSingleImageSchema = z.object({
  image: z.object({ url: z.string().url() }),
})

/** BiRefNet with `output_mask: true` returns the mask separately. */
const FalBirefnetSchema = z.object({
  mask_image: z.object({ url: z.string().url() }),
})

/**
 * Per-model adapter that turns the extract request into the right fal body +
 * parser. Each branch returns the mask URL so the calling function can do the
 * common fetch + sharp composite pipeline.
 */
async function callExtractionModel(
  modelId: string,
  apiKey: string,
  imageUrl: string,
  prompt: string,
): Promise<string> {
  const endpoint = `${AI_PROVIDER_ENDPOINTS.FAL}/${modelId}`

  const body: Record<string, unknown> = (() => {
    if (modelId === FAL_LANG_SAM_MODEL) {
      return { image_url: imageUrl, text_prompt: prompt }
    }
    if (modelId === FAL_EVF_SAM_MODEL) {
      return { image_url: imageUrl, prompt, mask_only: true }
    }
    if (modelId === FAL_BIREFNET_MODEL) {
      return { image_url: imageUrl, output_mask: true }
    }
    // SAM 3 and any future text-prompt models default here.
    return { image_url: imageUrl, prompt }
  })()

  const response = await withRetry(
    async () => {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          Authorization: `Key ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      })
      if (!res.ok) {
        const errorBody = await res.text().catch(() => 'Unknown error')
        throw new ProviderError('fal.ai', res.status, errorBody)
      }
      return res.json()
    },
    { label: `fal.extract.${modelId}`, maxAttempts: 3, baseDelayMs: 1000 },
  )

  if (modelId === FAL_EVF_SAM_MODEL) {
    const parsed = FalSingleImageSchema.safeParse(response)
    if (!parsed.success) {
      throw new ProviderError(
        'fal.ai',
        502,
        `Malformed EVF-SAM response: ${parsed.error.message}`,
      )
    }
    return parsed.data.image.url
  }

  if (modelId === FAL_BIREFNET_MODEL) {
    const parsed = FalBirefnetSchema.safeParse(response)
    if (!parsed.success) {
      throw new ProviderError(
        'fal.ai',
        502,
        `Malformed BiRefNet response: ${parsed.error.message}`,
      )
    }
    return parsed.data.mask_image.url
  }

  const parsed = FalMaskListSchema.safeParse(response)
  if (!parsed.success) {
    throw new ProviderError(
      'fal.ai',
      502,
      `Malformed mask-list response from ${modelId}: ${parsed.error.message}`,
    )
  }
  return parsed.data.masks[0]
}

/**
 * Combine source image RGB + a mask into a single transparent PNG. The mask's
 * grayscale value drives the output alpha channel directly via `joinChannel`,
 * which is more reliable than `composite(blend: 'dest-in')` because the
 * latter's behaviour depends on whether the mask happens to carry an alpha
 * channel of its own (fal models are inconsistent here — some return RGB
 * binary masks, some return RGBA with alpha-only mask data).
 *
 * Pipeline: resize the mask to the source → take its grey level per pixel →
 * write that as the source image's alpha. When `invert` is true the mask is
 * negated first — that's how the "extract background" preset works.
 */
async function applyMaskToImage(
  sourceBuffer: Buffer,
  maskBuffer: Buffer,
  invert: boolean,
): Promise<{ buffer: Buffer; width: number; height: number }> {
  const source = await decodeImage(sourceBuffer)
  const { width, height } = source
  // 遮罩的透明通道不算（fal 有的回 RGB、有的回带透明的 RGBA），只看颜色的灰度。
  const mask = await resizeImage(await decodeImage(maskBuffer), width, height)
  const pixelCount = width * height
  const maskAlpha = new Uint8Array(pixelCount)
  for (let i = 0; i < pixelCount; i++) {
    const grey = luminance(mask, i)
    maskAlpha[i] = invert ? 255 - grey : grey
  }

  // Quick sanity log so failed extractions show whether the model returned
  // an empty mask vs. a fully-white "select everything" mask vs. an actual
  // segmentation result.
  let zeroCount = 0
  let fullCount = 0
  for (let i = 0; i < pixelCount; i++) {
    const v = maskAlpha[i]!
    if (v < 8) zeroCount++
    else if (v > 247) fullCount++
  }
  logger.info('[extract] mask stats', {
    width,
    height,
    zeroPct: ((zeroCount / pixelCount) * 100).toFixed(1),
    fullPct: ((fullCount / pixelCount) * 100).toFixed(1),
  })

  // 原图自带的透明度丢掉，换成遮罩。
  for (let i = 0; i < pixelCount; i++) source.data[i * 4 + 3] = maskAlpha[i]!
  const cutoutBuffer = await encodePng(source)

  return { buffer: cutoutBuffer, width, height }
}

/**
 * Build the instruction we send to Gemini / GPT-Image. They aren't segmentation
 * models — they regenerate the image from scratch — so the prompt is the only
 * lever to (a) keep only the requested element, (b) ditch everything else, and
 * (c) emit a transparent background. Invert flips the meaning ("background"
 * preset = drop the named subject, keep the rest).
 */
function buildGenerativeExtractPrompt(
  element: string,
  invert: boolean,
): string {
  const subject = element.trim() || 'subject'
  // Both variants describe the task as an isolation / masking operation rather
  // than "remove" — softer language is less likely to trip OpenAI's image
  // moderation, which is unusually strict on figure-removal phrasings.
  if (invert) {
    return [
      `Produce a clean cutout that keeps everything except the ${subject}.`,
      `In the output, the area previously occupied by the ${subject} should be fully transparent (PNG alpha = 0).`,
      'Keep all other pixels with their original lighting, colors, materials, and details.',
      'Do not add shadows, halos, decorations, watermarks, or text.',
      'Do not stylize, smooth, or recolor the kept regions.',
      'Return only the edited image, no commentary.',
    ].join(' ')
  }
  return [
    `Produce a clean cutout that isolates the ${subject} from this image.`,
    `Only the ${subject} should remain visible; everything else should be fully transparent (PNG alpha = 0), not white, checker, or any solid color.`,
    `Keep the ${subject}'s original lighting, colors, materials, edges, and fine details.`,
    'Include the full extent of the subject — do not crop limbs, accessories, or trailing edges.',
    'Do not add shadows, halos, decorations, watermarks, or text.',
    'Do not stylize, smooth, or recolor the subject.',
    'Return only the edited image, no commentary.',
  ].join(' ')
}

/**
 * Generative-model extract path (Gemini Nano Banana Pro, GPT Image 2). These
 * models redraw the image with the requested element isolated on transparent
 * background — they sidestep fal's mask + sharp composite pipeline entirely,
 * which means they also avoid the "all-white mask → looks like the original"
 * failure mode of text-guided SAM when the prompt doesn't match anything.
 */
async function extractElementWithGenerativeModel(
  provider: 'gemini' | 'openai',
  modelId: string,
  apiKey: string,
  userId: string,
  imageUrl: string,
  prompt: string,
  invert: boolean,
): Promise<ImageEditResult> {
  const instruction = buildGenerativeExtractPrompt(prompt, invert)
  if (provider === 'gemini') {
    return editImageWithGemini({
      modelId,
      apiKey,
      imageUrl,
      prompt: instruction,
    })
  }
  return editImageWithOpenAI({
    modelId,
    apiKey,
    userId,
    imageUrl,
    prompt: instruction,
    options: { background: 'transparent' },
  })
}

/**
 * Text-guided element extraction.
 *
 * Two execution paths share the same input shape so the API route doesn't have
 * to branch:
 *
 *   - **fal (SAM 3 / EVF-SAM / Lang-SAM / BiRefNet)** — segmentation models
 *     return a binary mask; we composite source × mask into a transparent PNG.
 *     The `invert` flag negates the mask (powering the "background" preset).
 *
 *   - **Gemini / OpenAI (gpt-image-2, gemini-3-pro-image)** —
 *     generative edit models redraw the image with the named subject isolated
 *     on transparent background. `invert` flips the prompt to remove the
 *     subject instead of keeping it.
 */
export async function extractElement(params: {
  userId: string
  imageUrl: string
  prompt: string
  apiKey: string
  invert?: boolean
  modelId?: string
}): Promise<ImageEditResult> {
  assertNoSvgOrGifEditInputs([params.imageUrl])
  const modelId = params.modelId ?? FAL_DEFAULT_EXTRACT_MODEL
  const provider = providerForModel(modelId)

  if (provider === 'gemini' || provider === 'openai') {
    return extractElementWithGenerativeModel(
      provider,
      modelId,
      params.apiKey,
      params.userId,
      params.imageUrl,
      params.prompt,
      params.invert === true,
    )
  }

  const maskUrl = await callExtractionModel(
    modelId,
    params.apiKey,
    params.imageUrl,
    params.prompt,
  )

  const [{ buffer: sourceBuffer }, { buffer: maskBuffer }] = await Promise.all([
    fetchAsBuffer(params.imageUrl),
    fetchAsBuffer(maskUrl),
  ])

  const cutout = await applyMaskToImage(
    sourceBuffer,
    maskBuffer,
    params.invert === true,
  )

  // Return as data URL so the route's existing persistEditedImage pipeline
  // (fetchAsBuffer → uploadToR2 → createGeneration) handles persistence the
  // same way it does for fal / Gemini / OpenAI returns.
  return {
    imageUrl: `data:image/png;base64,${cutout.buffer.toString('base64')}`,
    width: cutout.width,
    height: cutout.height,
  }
}

/** Generic API key resolver that picks the right adapter based on `modelId`. */
export async function resolveEditApiKey(
  userId: string,
  modelId: string | undefined,
  apiKeyId?: string,
): Promise<string> {
  const provider = providerForModel(modelId ?? '')
  const adapterType = PROVIDER_TO_ADAPTER[provider]

  if (apiKeyId) {
    const selectedApiKey = await getApiKeyValueById(apiKeyId, userId)

    if (!selectedApiKey || selectedApiKey.adapterType !== adapterType) {
      throw new ApiKeyError(
        'invalid',
        `Selected API key is not valid for ${adapterType} image editing.`,
      )
    }

    return selectedApiKey.keyValue
  }

  const userKeyRecord = await findActiveKeyForAdapter(userId, adapterType)
  if (userKeyRecord?.keyValue) {
    return userKeyRecord.keyValue
  }

  // BYOK only: no provider falls back to a platform key (owner 2026-10-07) —
  // the cost would silently land on the project owner.
  throw new ApiKeyError(
    'missing',
    `No ${adapterType} API key configured. Add one in API Keys to use this model.`,
  )
}

/**
 * Persist an edited image (upscale/remove-bg) result to R2 and create a Generation record.
 */
export async function persistEditedImage(params: {
  userId: string
  resultUrl: string
  sourceGenerationId?: string | null
  action: 'upscale' | 'remove-bg' | 'inpaint' | 'extract' | 'object-replace'
  modelId?: string
  prompt?: string
  width: number
  height: number
}): Promise<GenerationRecord> {
  const storageKey = generateStorageKey('IMAGE', params.userId)
  const { buffer, mimeType } = await fetchAsBuffer(
    params.resultUrl,
    GENERATED_RESULT_DOWNLOAD,
  )
  // 小图由 Worker 从 R2 读原图来做，所以先等原图落进 R2。
  const permanentUrl = await uploadToR2({
    data: buffer,
    key: storageKey,
    mimeType,
  })
  const previewAssets = await createImagePreviewAssets({
    sourceStorageKey: storageKey,
  })

  return createGeneration({
    url: permanentUrl,
    storageKey,
    mimeType,
    thumbnailUrl: previewAssets.thumbnailUrl,
    thumbnailStorageKey: previewAssets.thumbnailStorageKey,
    previewUrl: previewAssets.previewUrl,
    previewStorageKey: previewAssets.previewStorageKey,
    width: params.width,
    height: params.height,
    prompt:
      params.prompt ??
      (params.sourceGenerationId
        ? `[${params.action}] from generation ${params.sourceGenerationId}`
        : `[${params.action}] from external image`),
    model: params.modelId ?? params.action,
    provider: params.modelId
      ? PROVIDER_TO_ADAPTER[providerForModel(params.modelId)]
      : AI_ADAPTER_TYPES.FAL,
    requestCount: 0,
    userId: params.userId,
  })
}

export async function streamImageEdit(
  clerkId: string,
  request: ImageEditStreamRequest,
  signal: AbortSignal,
): Promise<Response> {
  if (!request.modelId || providerForModel(request.modelId) !== 'openai') {
    throw new ProviderError(
      'OpenAI',
      400,
      'Streaming requires an OpenAI image model.',
    )
  }
  // 流一开就只能回 200 + SSE error 事件 —— 在开流之前拦，路由才回得出 400。
  assertNoSvgOrGifEditInputs([request.imageUrl])
  const user = await ensureUser(clerkId)
  const apiKey = await resolveEditApiKey(
    user.id,
    request.modelId,
    request.apiKeyId,
  )
  const encoder = new TextEncoder()
  const abort = new AbortController()
  const linkedSignal = AbortSignal.any([signal, abort.signal])
  let cancelled = false
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const emit = (event: string, value: unknown) => {
        if (!cancelled && !linkedSignal.aborted)
          controller.enqueue(encoder.encode(encodeSseEvent(event, value)))
      }
      emit('open', {})
      try {
        const controls = {
          apiKey,
          signal: linkedSignal,
          onPreview: (url: string) => emit('preview', { url }),
        }
        const result =
          request.action === 'inpaint'
            ? await inpaintImage({ ...request, ...controls, userId: user.id })
            : await replaceObjects({ ...request, ...controls, userId: user.id })
        const generation = await persistEditedImage({
          userId: user.id,
          resultUrl: result.imageUrl,
          sourceGenerationId: request.sourceGenerationId,
          action: request.action,
          modelId: request.modelId,
          prompt:
            request.action === 'inpaint'
              ? request.prompt
              : compileAnnotationPrompt(request.annotations),
          width: result.width,
          height: result.height,
        })
        emit('completed', { success: true, data: { ...result, generation } })
      } catch (error) {
        logger.error('Image edit stream failed', { error })
        emit(
          'error',
          isGenerationError(error)
            ? error.toJSON()
            : { success: false, error: 'Image editing failed.' },
        )
      } finally {
        if (!cancelled) controller.close()
      }
    },
    cancel() {
      cancelled = true
      abort.abort()
    },
  })
  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
    },
  })
}
