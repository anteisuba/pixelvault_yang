import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  AI_MODELS,
  MODEL_OPTIONS,
  getModelFamily,
  getModelVariant,
} from '@/constants/models'
import { getVideoUnitPricePerSecond } from '@/constants/models/unit-prices'
import { AI_PROVIDER_ENDPOINTS } from '@/constants/config'
import {
  AI_ADAPTER_TYPES,
  getSandAiStation,
  isBytedanceArkAdapter,
  isSandAiOfficialEndpoint,
} from '@/constants/providers'
import {
  getVideoModelCapabilities,
  videoModelSupportsSeed,
} from '@/constants/video-model-capabilities'
import { getVideoModelSendContract } from '@/constants/video-model-send-plan'
import { getStudioVideoTokenFormat } from '@/lib/studio/video-workbench-slots'
import { getProviderAdapter } from '@/services/providers/registry'
import { sandAiAdapter } from '@/services/providers/sand-ai.adapter'

const MAGI_IDS = [AI_MODELS.MAGI_2, AI_MODELS.MAGI_2_REFERENCE] as const

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('Sand AI MAGI-2 catalog & adapter wiring', () => {
  it('routes both endpoints to the dedicated SAND_AI adapter, separate from ByteDance Ark', () => {
    const byId = new Map(MODEL_OPTIONS.map((model) => [model.id, model]))

    expect(isBytedanceArkAdapter(AI_ADAPTER_TYPES.SAND_AI)).toBe(false)
    expect(getProviderAdapter(AI_ADAPTER_TYPES.SAND_AI)).toBe(sandAiAdapter)

    for (const id of MAGI_IDS) {
      const model = byId.get(id)
      expect(model?.adapterType).toBe(AI_ADAPTER_TYPES.SAND_AI)
      expect(model?.externalModelId).toBe('magi-2')
      expect(model?.providerConfig.baseUrl).toBe(
        'https://api.sand.ai/compatible/ark/api/v3',
      )
      expect(model?.maxPromptChars).toBe(15_000)
      expect(getModelFamily(id)).toBe('MAGI')
      expect(getModelVariant(id)).toBe('magi-2')
    }
  })

  it('declares fixed 1080p, 4-30s duration, seed support, and $0.08/s pricing', () => {
    for (const id of MAGI_IDS) {
      const capabilities = getVideoModelCapabilities(id)
      expect(capabilities.supportedResolutions).toEqual(['1080p'])
      expect(capabilities.supportedDurations?.[0]).toBe(4)
      expect(
        capabilities.supportedDurations?.[
          (capabilities.supportedDurations?.length ?? 0) - 1
        ],
      ).toBe(30)
      expect(capabilities.supportedAspectRatios).toEqual([
        '16:9',
        '9:16',
        '1:1',
        '4:3',
        '3:4',
      ])
      expect(videoModelSupportsSeed(id, false)).toBe(true)
      expect(videoModelSupportsSeed(id, true)).toBe(true)
      expect(getVideoUnitPricePerSecond(id, '1080p')).toBe(0.08)
    }

    expect(getVideoModelCapabilities(AI_MODELS.MAGI_2_REFERENCE).audio).toEqual(
      {
        mode: 'reference',
        maxReferences: 5,
      },
    )
  })

  it('exposes ready worker execution and accurate send contracts for both endpoints', () => {
    const base = getVideoModelSendContract(
      AI_MODELS.MAGI_2,
      AI_ADAPTER_TYPES.SAND_AI,
    )
    expect(base).toMatchObject({
      family: 'magi',
      referenceMode: 'text-or-first-frame',
      execution: 'ready',
      keyframeSlots: 2,
      positionalImageTokens: false,
      slots: { images: 2, videos: 0, audio: 0 },
      parameters: {
        duration: true,
        aspectRatio: true,
        resolution: false,
        negativePrompt: false,
        generateAudio: true,
        seed: true,
      },
    })

    const reference = getVideoModelSendContract(
      AI_MODELS.MAGI_2_REFERENCE,
      AI_ADAPTER_TYPES.SAND_AI,
    )
    expect(reference).toMatchObject({
      family: 'magi',
      referenceMode: 'multimodal-reference',
      execution: 'ready',
      positionalImageTokens: true,
      slots: {
        images: 10,
        videos: 5,
        audio: 5,
        total: 20,
        audioRequiresVisual: false,
      },
    })

    const tokenFormat = getStudioVideoTokenFormat(
      AI_MODELS.MAGI_2_REFERENCE,
      AI_ADAPTER_TYPES.SAND_AI,
    )
    expect(tokenFormat.image(1)).toBe('Image 1')
    expect(tokenFormat.video(2)).toBe('Video 2')
    expect(tokenFormat.audio(3)).toBe('Audio 3')
    expect(tokenFormat.prefixed).toBe(false)
  })

  it('probes Ark-compatible task lookup for healthCheck (404 = valid auth, 401/403/5xx = unavailable)', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response('not found', { status: 404 }))
      .mockResolvedValueOnce(new Response('unauthorized', { status: 401 }))
      .mockResolvedValueOnce(new Response('bad gateway', { status: 502 }))
    vi.stubGlobal('fetch', fetchMock)

    const okResult = await sandAiAdapter.healthCheck!({
      modelId: 'magi-2',
      apiKey: 'sand-valid-key',
      baseUrl: 'https://api.sand.ai/compatible/ark/api/v3/',
      timeoutMs: 5_000,
    })
    expect(okResult.status).toBe('available')
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      'https://api.sand.ai/compatible/ark/api/v3/contents/generations/tasks/healthcheck-probe',
      expect.objectContaining({
        method: 'GET',
        headers: { Authorization: 'Bearer sand-valid-key' },
      }),
    )

    const badResult = await sandAiAdapter.healthCheck!({
      modelId: 'magi-2',
      apiKey: 'sand-bad-key',
      baseUrl: 'https://api.sand.ai/compatible/ark/api/v3',
      timeoutMs: 5_000,
    })
    expect(badResult).toMatchObject({
      status: 'unavailable',
      error: 'HTTP 401',
    })

    const upstreamErr = await sandAiAdapter.healthCheck!({
      modelId: 'magi-2',
      apiKey: 'sand-any-key',
      baseUrl: 'https://api.sandai.cn/compatible/ark/api/v3',
      timeoutMs: 5_000,
    })
    expect(upstreamErr).toMatchObject({
      status: 'unavailable',
      error: 'HTTP 502',
    })
  })

  it('classifies Sand AI official endpoints and stations accurately', () => {
    expect(isSandAiOfficialEndpoint(AI_PROVIDER_ENDPOINTS.SAND_AI)).toBe(true)
    expect(isSandAiOfficialEndpoint(AI_PROVIDER_ENDPOINTS.SAND_AI_CN)).toBe(
      true,
    )
    expect(
      isSandAiOfficialEndpoint(`${AI_PROVIDER_ENDPOINTS.SAND_AI_CN}/`),
    ).toBe(true)
    expect(isSandAiOfficialEndpoint('https://proxy.example.com/v3')).toBe(false)

    expect(getSandAiStation(AI_PROVIDER_ENDPOINTS.SAND_AI_CN)).toBe('cn')
    expect(getSandAiStation(AI_PROVIDER_ENDPOINTS.SAND_AI)).toBe('global')
    expect(getSandAiStation('https://evil-sandai.cn.example.com/v3')).toBe(
      'global',
    )
    expect(getSandAiStation(undefined)).toBe('global')
  })
})
