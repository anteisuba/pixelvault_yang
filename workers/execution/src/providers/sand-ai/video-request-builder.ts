/**
 * Sand AI (MAGI-2) official Ark-compatible video request builder — execution worker side.
 *
 * Kept intentionally separate from `providers/volcengine/video-request-builder.ts`
 * despite sharing the Ark task path shape:
 *   POST   {base}/contents/generations/tasks       → { id }
 *   GET    {base}/contents/generations/tasks/{id}  → { status, content: { video_url } }
 *   DELETE {base}/contents/generations/tasks/{id}  (cancel while queued)
 *
 * Divergences that MUST NOT drift back to VolcEngine:
 *   1. `watermark` MUST be omitted — Sand AI returns HTTP 400 for any boolean value.
 *   2. `return_last_frame` is not documented on Sand AI — omit it.
 *   3. Fixed `1080p` resolution, `4–30s` integer duration, `seed` up to `4_294_967_295`.
 *   4. Multimodal reference limits: <=10 images, <=5 videos, <=5 audio clips,
 *      <=20 media items total; audio references are accepted without visual inputs.
 */

export const SAND_AI_PROVIDER_ID = 'sand_ai'

/** Official Sand AI Ark-compatible base URL. */
export const SAND_AI_DEFAULT_BASE_URL =
  'https://api.sand.ai/compatible/ark/api/v3'

/**
 * Sand AI enforces a 20 req / 60s org-wide GET retrieve ceiling (max 5 concurrent
 * generations). Enforce at least 10s between status polls as defense-in-depth.
 */
export const SAND_AI_MIN_POLL_INTERVAL_MS = 10_000

export function isSandAiProviderId(providerId: string): boolean {
  return providerId === SAND_AI_PROVIDER_ID
}

const MIN_DURATION = 4
const MAX_DURATION = 30
const DEFAULT_DURATION = 5
const DEFAULT_ASPECT_RATIO = '16:9'
const FIXED_RESOLUTION = '1080p'
const MAX_SEED = 4_294_967_295

const MAX_REFERENCE_IMAGES = 10
const MAX_REFERENCE_VIDEOS = 5
const MAX_REFERENCE_AUDIO = 5
const MAX_TOTAL_MEDIA_ITEMS = 20

const REFERENCE_ENDPOINT_MODEL_IDS = new Set<string>(['magi-2-reference'])

export function isSandAiReferenceModel(modelId: string): boolean {
  return REFERENCE_ENDPOINT_MODEL_IDS.has(modelId)
}

export interface SandAiVideoBuilderInput {
  prompt: string
  modelId: string
  externalModelId: string
  aspectRatio?: string
  duration?: number | 'auto'
  referenceImage?: string
  referenceImages?: string[]
  videoUrls?: string[]
  audioUrls?: string[]
  resolution?: string
  videoDefaults?: Record<string, unknown>
  generateAudio?: boolean
  seed?: number
}

function readVideoDefault(
  videoDefaults: Record<string, unknown> | undefined,
  key: string,
): unknown {
  return videoDefaults ? videoDefaults[key] : undefined
}

export function buildSandAiVideoRequest(
  input: SandAiVideoBuilderInput,
): Record<string, unknown> {
  const content: Record<string, unknown>[] = [
    { type: 'text', text: input.prompt },
  ]

  const referenceImageUrls =
    input.referenceImages && input.referenceImages.length > 0
      ? input.referenceImages
      : input.referenceImage
        ? [input.referenceImage]
        : []
  const referenceVideoUrls = (input.videoUrls ?? []).slice(
    0,
    MAX_REFERENCE_VIDEOS,
  )
  const referenceAudioUrls = (input.audioUrls ?? []).slice(
    0,
    MAX_REFERENCE_AUDIO,
  )

  const useReferenceMode =
    isSandAiReferenceModel(input.modelId) ||
    referenceVideoUrls.length > 0 ||
    referenceAudioUrls.length > 0

  if (useReferenceMode) {
    let remaining = MAX_TOTAL_MEDIA_ITEMS
    const pushCapped = (items: Record<string, unknown>[]) => {
      for (const item of items) {
        if (remaining <= 0) break
        content.push(item)
        remaining -= 1
      }
    }

    pushCapped(
      referenceImageUrls.slice(0, MAX_REFERENCE_IMAGES).map((url) => ({
        type: 'image_url',
        image_url: { url },
        role: 'reference_image',
      })),
    )
    pushCapped(
      referenceVideoUrls.map((url) => ({
        type: 'video_url',
        video_url: { url },
        role: 'reference_video',
      })),
    )
    // MAGI-2 allows audio references with or without visual assets.
    pushCapped(
      referenceAudioUrls.map((url) => ({
        type: 'audio_url',
        audio_url: { url },
        role: 'reference_audio',
      })),
    )
  } else if (referenceImageUrls.length >= 2) {
    content.push({
      type: 'image_url',
      image_url: { url: referenceImageUrls[0] },
      role: 'first_frame',
    })
    content.push({
      type: 'image_url',
      image_url: { url: referenceImageUrls[1] },
      role: 'last_frame',
    })
  } else if (referenceImageUrls.length === 1) {
    content.push({
      type: 'image_url',
      image_url: { url: referenceImageUrls[0] },
      role: 'first_frame',
    })
  }

  const duration =
    typeof input.duration === 'number' && Number.isFinite(input.duration)
      ? Math.min(
          MAX_DURATION,
          Math.max(MIN_DURATION, Math.round(input.duration)),
        )
      : DEFAULT_DURATION

  const generateAudio =
    input.generateAudio ??
    (readVideoDefault(input.videoDefaults, 'generateAudio') as
      | boolean
      | undefined) ??
    true

  const body: Record<string, unknown> = {
    model: input.externalModelId,
    content,
    ratio: input.aspectRatio || DEFAULT_ASPECT_RATIO,
    duration,
    resolution: FIXED_RESOLUTION,
    generate_audio: generateAudio,
  }

  if (
    typeof input.seed === 'number' &&
    Number.isFinite(input.seed) &&
    input.seed >= 0
  ) {
    body.seed = Math.min(Math.floor(input.seed), MAX_SEED)
  }

  // Deliberately omit `watermark` (HTTP 400 on Sand AI) and `return_last_frame`.
  return body
}

/** Sand AI Ark-compatible task status → worker unified queue status. */
export function mapSandAiStatus(
  raw: string,
): 'IN_QUEUE' | 'IN_PROGRESS' | 'COMPLETED' | 'FAILED' {
  switch (raw) {
    case 'succeeded':
      return 'COMPLETED'
    case 'running':
      return 'IN_PROGRESS'
    case 'failed':
    case 'expired':
    case 'cancelled':
    case 'canceled':
      return 'FAILED'
    default:
      // 'queued' and any undocumented transitional state — keep polling.
      return 'IN_QUEUE'
  }
}
