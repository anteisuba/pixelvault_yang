import { describe, expect, it } from 'vitest'

import { AI_MODELS } from '@/constants/models'
import { EXECUTION_WORKFLOW_IDS } from '@/constants/execution'
import { VIDEO_REFERENCE_LIMITS } from '@/constants/video-reference-limits'

import { GenerateVideoRequestSchema, WorkerRunContextSchema } from '@/types'

const buildVideoRequest = () => ({
  prompt: 'A conversation in a quiet room',
  modelId: 'seedance-2.5',
})

describe('video reference request limits', () => {
  it('accepts an H3 continuation by generation ID and excludes simultaneous refinement', () => {
    const request = {
      ...buildVideoRequest(),
      modelId: AI_MODELS.MINIMAX_H3_PRISM_RUNNER,
      h3ContinueParentGenerationId: 'clip-1',
    }
    expect(GenerateVideoRequestSchema.safeParse(request)).toMatchObject({
      success: true,
      data: { h3ContinueParentGenerationId: 'clip-1' },
    })
    expect(
      GenerateVideoRequestSchema.safeParse({
        ...request,
        h3RefineParentGenerationId: 'clip-2',
      }).success,
    ).toBe(false)
  })

  it('rejects an unknown H3 LoRA pass instead of mounting it on both', () => {
    expect(
      GenerateVideoRequestSchema.safeParse({
        ...buildVideoRequest(),
        modelId: AI_MODELS.MINIMAX_H3_PRISM_RUNNER,
        loras: [
          { url: 'https://civitai.com/api/download/models/123', pass: 'pass3' },
        ],
      }).success,
    ).toBe(false)
  })

  it('accepts the H3 Max Turbo 50,000-character prompt ceiling with both keyframes', () => {
    const request = {
      modelId: AI_MODELS.MINIMAX_H3_MAX_TURBO,
      resolution: '768p',
      referenceImages: [
        'https://cdn.example.com/start.png',
        'https://cdn.example.com/end.png',
      ],
    }
    expect(
      GenerateVideoRequestSchema.safeParse({
        ...request,
        prompt: 'a'.repeat(50_000),
      }).success,
    ).toBe(true)
    expect(
      GenerateVideoRequestSchema.safeParse({
        ...request,
        prompt: 'a'.repeat(50_001),
      }).success,
    ).toBe(false)
  })

  it('keeps the image schema ceiling aligned with the shared constant', () => {
    const atLimit = GenerateVideoRequestSchema.safeParse({
      ...buildVideoRequest(),
      referenceImages: Array.from(
        { length: VIDEO_REFERENCE_LIMITS.IMAGES },
        (_, index) => `https://cdn.example.com/reference-${index}.png`,
      ),
    })
    const overLimit = GenerateVideoRequestSchema.safeParse({
      ...buildVideoRequest(),
      referenceImages: Array.from(
        { length: VIDEO_REFERENCE_LIMITS.IMAGES + 1 },
        (_, index) => `https://cdn.example.com/reference-${index}.png`,
      ),
    })

    expect(atLimit.success).toBe(true)
    expect(overLimit.success).toBe(false)
  })

  it('makes videoUrls required for the Kling O3 edit endpoints only', () => {
    for (const modelId of [
      AI_MODELS.KLING_O3_STANDARD_V2V_EDIT,
      AI_MODELS.KLING_O3_PRO_V2V_EDIT,
      AI_MODELS.KLING_O3_4K_V2V_EDIT,
    ]) {
      const missing = GenerateVideoRequestSchema.safeParse({
        ...buildVideoRequest(),
        modelId,
      })
      expect(missing.success, modelId).toBe(false)
      expect(missing.error?.issues[0]?.path).toEqual(['videoUrls'])

      expect(
        GenerateVideoRequestSchema.safeParse({
          ...buildVideoRequest(),
          modelId,
          videoUrls: ['https://cdn.example.com/source-clip.mp4'],
        }).success,
        modelId,
      ).toBe(true)
    }

    // 生成端点不受这条约束 —— 它们没有参考视频照样能发。
    expect(
      GenerateVideoRequestSchema.safeParse(buildVideoRequest()).success,
    ).toBe(true)
  })

  it('keeps audio URLs and bindings aligned with the shared constant', () => {
    const audioUrls = Array.from(
      { length: VIDEO_REFERENCE_LIMITS.AUDIO },
      (_, index) => `https://cdn.example.com/audio-${index}.mp3`,
    )
    const audioBindings = audioUrls.map((url, index) => ({
      url,
      characterName: `Character ${index}`,
    }))

    expect(
      GenerateVideoRequestSchema.safeParse({
        ...buildVideoRequest(),
        audioUrls,
        audioBindings,
      }).success,
    ).toBe(true)
    expect(
      GenerateVideoRequestSchema.safeParse({
        ...buildVideoRequest(),
        audioUrls: [...audioUrls, 'https://cdn.example.com/audio-extra.mp3'],
      }).success,
    ).toBe(false)
    expect(
      GenerateVideoRequestSchema.safeParse({
        ...buildVideoRequest(),
        audioBindings: [
          ...audioBindings,
          {
            url: 'https://cdn.example.com/audio-extra.mp3',
            characterName: 'Extra character',
          },
        ],
      }).success,
    ).toBe(false)
  })

  it.each([
    ['audioUrls', (url: string) => ({ audioUrls: [url] })],
    ['audioBindings', (url: string) => ({ audioBindings: [{ url }] })],
    ['videoUrls', (url: string) => ({ videoUrls: [url] })],
    ['loras', (url: string) => ({ loras: [{ url }] })],
  ])('%s only takes https addresses', (_field, build) => {
    const accepts = (url: string) =>
      GenerateVideoRequestSchema.safeParse({
        ...buildVideoRequest(),
        ...build(url),
      }).success

    expect(accepts('https://cdn.example.com/file')).toBe(true)
    expect(accepts('http://cdn.example.com/file')).toBe(false)
    expect(accepts('cdn.example.com/file')).toBe(false)
  })

  it('keeps the worker video payload aligned with the same constants', () => {
    const referenceImages = Array.from(
      { length: VIDEO_REFERENCE_LIMITS.IMAGES },
      (_, index) => `https://cdn.example.com/reference-${index}.png`,
    )
    const audioUrls = Array.from(
      { length: VIDEO_REFERENCE_LIMITS.AUDIO },
      (_, index) => `https://cdn.example.com/audio-${index}.mp3`,
    )
    const context = {
      runId: 'run-1',
      workflowId: EXECUTION_WORKFLOW_IDS.FAL_QUEUE,
      providerId: 'provider-1',
      useSystemKey: true,
      callbackUrl: 'https://app.example.com/callback',
      resolveKeyUrl: 'https://app.example.com/resolve-key',
      timeoutMs: 60_000,
      maxAttempts: 2,
      pollIntervalMs: 1_000,
      outputType: 'VIDEO',
      providerInput: {
        prompt: 'A conversation in a quiet room',
        modelId: 'seedance-2.5',
        externalModelId: 'seedance-2.5',
        aspectRatio: '16:9',
        referenceImages,
        audioUrls,
        audioBindings: audioUrls.map((url) => ({ url })),
        width: 1280,
        height: 720,
      },
    }

    expect(WorkerRunContextSchema.safeParse(context).success).toBe(true)
    expect(
      WorkerRunContextSchema.safeParse({
        ...context,
        providerInput: {
          ...context.providerInput,
          referenceImages: [
            ...referenceImages,
            'https://cdn.example.com/reference-extra.png',
          ],
        },
      }).success,
    ).toBe(false)
    expect(
      WorkerRunContextSchema.safeParse({
        ...context,
        providerInput: {
          ...context.providerInput,
          audioUrls: [...audioUrls, 'https://cdn.example.com/audio-extra.mp3'],
        },
      }).success,
    ).toBe(false)
  })
})
