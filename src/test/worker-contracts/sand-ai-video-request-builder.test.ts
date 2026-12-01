import { describe, expect, it } from 'vitest'

import { AI_MODELS } from '@/constants/models'

import {
  buildSandAiVideoRequest,
  isSandAiReferenceModel,
  mapSandAiStatus,
} from '../../../workers/execution/src/providers/sand-ai/video-request-builder'

const PROMPT =
  'Image 1 walks through neon rain as the camera tracks slowly sideways. Audio: soft rain and distant synth pad.'
const IMG = (n: number) => `https://example.com/image-${n}.png`
const VID = (n: number) => `https://example.com/clip-${n}.mp4`
const AUD = (n: number) => `https://example.com/audio-${n}.mp3`

type ContentEntry = { type: string; role?: string }

const contentOf = (body: Record<string, unknown>): ContentEntry[] =>
  body.content as ContentEntry[]

describe('buildSandAiVideoRequest', () => {
  it('builds a T2V payload pinned to 1080p and NEVER includes watermark or return_last_frame', () => {
    const body = buildSandAiVideoRequest({
      prompt: PROMPT,
      modelId: AI_MODELS.MAGI_2,
      externalModelId: 'magi-2',
      aspectRatio: '16:9',
      duration: 8,
      resolution: '720p', // ignored: MAGI-2 is fixed 1080p
      generateAudio: false,
      seed: 42,
    })

    expect(body).toEqual({
      model: 'magi-2',
      content: [{ type: 'text', text: PROMPT }],
      ratio: '16:9',
      duration: 8,
      resolution: '1080p',
      generate_audio: false,
      seed: 42,
    })
    expect('watermark' in body).toBe(false)
    expect('return_last_frame' in body).toBe(false)
  })

  it('clamps duration to 4..30s and coerces auto/undefined to 5s', () => {
    const at = (duration: number | 'auto' | undefined) =>
      buildSandAiVideoRequest({
        prompt: PROMPT,
        modelId: AI_MODELS.MAGI_2,
        externalModelId: 'magi-2',
        aspectRatio: '16:9',
        duration,
      }).duration

    expect(at(1)).toBe(4)
    expect(at(4)).toBe(4)
    expect(at(30)).toBe(30)
    expect(at(45)).toBe(30)
    expect(at(12.6)).toBe(13)
    expect(at('auto')).toBe(5)
    expect(at(undefined)).toBe(5)
  })

  it('accepts seed up to 4294967295 and omits negative or undefined seeds', () => {
    const withMax = buildSandAiVideoRequest({
      prompt: PROMPT,
      modelId: AI_MODELS.MAGI_2,
      externalModelId: 'magi-2',
      seed: 5_000_000_000,
    })
    expect(withMax.seed).toBe(4_294_967_295)

    const withNeg = buildSandAiVideoRequest({
      prompt: PROMPT,
      modelId: AI_MODELS.MAGI_2,
      externalModelId: 'magi-2',
      seed: -1,
    })
    expect('seed' in withNeg).toBe(false)
  })

  it('sends first_frame and last_frame roles on base MAGI_2', () => {
    const single = buildSandAiVideoRequest({
      prompt: PROMPT,
      modelId: AI_MODELS.MAGI_2,
      externalModelId: 'magi-2',
      referenceImage: IMG(1),
    })
    expect(contentOf(single).slice(1)).toEqual([
      { type: 'image_url', image_url: { url: IMG(1) }, role: 'first_frame' },
    ])

    const pair = buildSandAiVideoRequest({
      prompt: PROMPT,
      modelId: AI_MODELS.MAGI_2,
      externalModelId: 'magi-2',
      referenceImages: [IMG(1), IMG(2), IMG(3)],
    })
    expect(contentOf(pair).slice(1)).toEqual([
      { type: 'image_url', image_url: { url: IMG(1) }, role: 'first_frame' },
      { type: 'image_url', image_url: { url: IMG(2) }, role: 'last_frame' },
    ])
  })

  it('enforces 10 images / 5 videos / 5 audio clips (<=20 media total) on MAGI_2_REFERENCE', () => {
    expect(isSandAiReferenceModel(AI_MODELS.MAGI_2)).toBe(false)
    expect(isSandAiReferenceModel(AI_MODELS.MAGI_2_REFERENCE)).toBe(true)

    const body = buildSandAiVideoRequest({
      prompt: PROMPT,
      modelId: AI_MODELS.MAGI_2_REFERENCE,
      externalModelId: 'magi-2',
      referenceImages: Array.from({ length: 12 }, (_, i) => IMG(i + 1)),
      videoUrls: Array.from({ length: 7 }, (_, i) => VID(i + 1)),
      audioUrls: Array.from({ length: 6 }, (_, i) => AUD(i + 1)),
    })

    const media = contentOf(body).slice(1)
    expect(media).toHaveLength(20)
    expect(
      media.filter((item) => item.role === 'reference_image'),
    ).toHaveLength(10)
    expect(
      media.filter((item) => item.role === 'reference_video'),
    ).toHaveLength(5)
    expect(
      media.filter((item) => item.role === 'reference_audio'),
    ).toHaveLength(5)
  })

  it('allows audio-only references without visual assets on MAGI_2_REFERENCE', () => {
    const body = buildSandAiVideoRequest({
      prompt: PROMPT,
      modelId: AI_MODELS.MAGI_2_REFERENCE,
      externalModelId: 'magi-2',
      audioUrls: [AUD(1)],
      generateAudio: false,
    })

    expect(contentOf(body)).toEqual([
      { type: 'text', text: PROMPT },
      {
        type: 'audio_url',
        audio_url: { url: AUD(1) },
        role: 'reference_audio',
      },
    ])
    expect(body.generate_audio).toBe(false)
  })

  it('maps Sand AI Ark-compatible statuses consistently', () => {
    expect(mapSandAiStatus('queued')).toBe('IN_QUEUE')
    expect(mapSandAiStatus('running')).toBe('IN_PROGRESS')
    expect(mapSandAiStatus('succeeded')).toBe('COMPLETED')
    expect(mapSandAiStatus('failed')).toBe('FAILED')
    expect(mapSandAiStatus('cancelled')).toBe('FAILED')
    expect(mapSandAiStatus('expired')).toBe('FAILED')
  })
})
