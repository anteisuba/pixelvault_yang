import { afterEach, describe, expect, it, vi } from 'vitest'

import { RUNNER_NATIVE_DIMENSIONS } from '../../../../../src/constants/runner-dimensions'
import type { ExecutionEnv, WorkerImageRunContext } from '../../index'
import {
  getRunnerCheckpointSpec,
  getRunnerDimensions,
  getRunnerLoraSpecs,
  pollAndPersistRunnerImageJob,
  readRunnerClipSkip,
  submitRunnerImageJob,
} from './image'

describe('getRunnerDimensions (default per aspect ratio)', () => {
  it('gives SDXL the ~1MP training bucket, not 1792×1024', () => {
    expect(getRunnerDimensions({}, '16:9', 'sdxl')).toEqual({
      width: 1344,
      height: 768,
    })
    expect(getRunnerDimensions({}, '9:16', 'sdxl')).toEqual({
      width: 768,
      height: 1344,
    })
  })

  it('reads the same table the LoRA workbench preview reads, for every architecture', () => {
    for (const architecture of [
      'sdxl',
      'anima',
      'zimage',
      'krea2',
      'moss',
    ] as const) {
      for (const [ratio, size] of Object.entries(RUNNER_NATIVE_DIMENSIONS)) {
        expect(getRunnerDimensions({}, ratio, architecture)).toEqual(size)
      }
    }
  })

  it('enforces multiples of 16 for MOSS Image (FLUX.2 16x VAE)', () => {
    expect(
      getRunnerDimensions(
        { runnerWidth: 1024, runnerHeight: 1280 },
        '1:1',
        'moss',
      ),
    ).toEqual({ width: 1024, height: 1280 })
    expect(() =>
      getRunnerDimensions(
        { runnerWidth: 1032, runnerHeight: 1024 },
        '1:1',
        'moss',
      ),
    ).toThrow(/multiples of 16/i)
  })

  it('still honours exact dimensions', () => {
    expect(
      getRunnerDimensions(
        { runnerWidth: 832, runnerHeight: 1216 },
        '16:9',
        'sdxl',
      ),
    ).toEqual({ width: 832, height: 1216 })
  })
})

describe('readRunnerClipSkip', () => {
  it('returns the recipe clip skip when present', () => {
    expect(readRunnerClipSkip({ runnerClipSkip: 2 })).toBe(2)
    expect(readRunnerClipSkip({ runnerClipSkip: 1 })).toBe(1)
  })

  it('leaves it to the checkpoint when absent', () => {
    expect(readRunnerClipSkip({})).toBeUndefined()
  })

  it('rejects a clip skip ComfyUI cannot apply', () => {
    for (const value of [0, -2, 1.5, 13, 'two']) {
      expect(() => readRunnerClipSkip({ runnerClipSkip: value })).toThrow(
        /clip skip/i,
      )
    }
  })
})

describe('getRunnerCheckpointSpec', () => {
  function contextWith(runnerCheckpoint: Record<string, unknown>) {
    return {
      providerInput: { advancedParams: { runnerCheckpoint } },
    } as unknown as WorkerImageRunContext
  }
  const base = {
    filename: 'civitai-ckpt-2753273.safetensors',
    downloadUrl: 'https://civitai.com/api/download/models/2753273',
  }

  it('passes a known prediction type through', () => {
    expect(
      getRunnerCheckpointSpec(contextWith({ ...base, predictionType: 'flow' })),
    ).toMatchObject({ predictionType: 'flow' })
    expect(
      getRunnerCheckpointSpec(
        contextWith({ ...base, predictionType: 'v_prediction' }),
      ),
    ).toMatchObject({ predictionType: 'v_prediction' })
  })

  it('drops an unknown one rather than inventing a sampling node', () => {
    expect(
      getRunnerCheckpointSpec(contextWith({ ...base, predictionType: 'edm' })),
    ).not.toHaveProperty('predictionType')
  })
})

describe('getRunnerLoraSpecs', () => {
  it('preserves direct source, sha256, and r2CachePutUrl for Modal offload', () => {
    const sha = 'ab'.repeat(32)
    const context = {
      providerInput: {
        advancedParams: {
          runnerLoras: [
            {
              filename: 'civitai-42.safetensors',
              downloadUrl: 'https://civitai.com/api/download/models/42',
              scale: 0.8,
              source: 'civitai',
              sha256: sha.toUpperCase(),
              r2CachePutUrl: 'https://r2.test/put/civitai-42',
            },
          ],
        },
      },
    } as unknown as WorkerImageRunContext
    expect(getRunnerLoraSpecs(context)).toEqual([
      {
        filename: 'civitai-42.safetensors',
        downloadUrl: 'https://civitai.com/api/download/models/42',
        scale: 0.8,
        source: 'civitai',
        sha256: sha,
        r2CachePutUrl: 'https://r2.test/put/civitai-42',
      },
    ])
  })
})

describe('pollAndPersistRunnerImageJob (direct R2 upload)', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('verifies R2 head without touching image bytes when Modal reports uploaded=true', async () => {
    const evidence = {
      version: 1,
      evidence: 'loader-output',
      imageSha256: 'c'.repeat(64),
      models: [
        {
          kind: 'diffusion_model',
          filename: 'moss_image_sft_bf16.safetensors',
          sha256: 'd'.repeat(64),
          sizeBytes: 10_000,
        },
      ],
    }
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json({
          status: 'COMPLETED',
          output: {
            uploaded: true,
            width: 1024,
            height: 1024,
            contentType: 'image/png',
            runnerExecution: evidence,
          },
        }),
      ),
    )
    const head = vi.fn(async () => ({ size: 512_000 }))
    const put = vi.fn()
    const env = {
      RUNNER_MODAL_URL: 'https://modal.test',
      RUNNER_MODAL_TOKEN: 'tok',
      R2_PUBLIC_URL: 'https://cdn.test',
      GENERATION_BUCKET: { head, put },
    } as unknown as ExecutionEnv

    const result = await pollAndPersistRunnerImageJob(
      'fc-123',
      env,
      'image/u1/out.png',
      false,
    )

    expect(head).toHaveBeenCalledWith('image/u1/out.png')
    expect(put).not.toHaveBeenCalled()
    expect(result).toEqual({
      status: 'COMPLETED',
      artifactUrl: 'https://cdn.test/image/u1/out.png',
      imageR2Key: 'image/u1/out.png',
      mimeType: 'image/png',
      width: 1024,
      height: 1024,
      runnerExecution: evidence,
    })
  })

  it('throws if Modal claims uploaded=true but the R2 object is missing', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json({
          status: 'COMPLETED',
          output: { uploaded: true, width: 1024, height: 1024 },
        }),
      ),
    )
    const env = {
      RUNNER_MODAL_URL: 'https://modal.test',
      RUNNER_MODAL_TOKEN: 'tok',
      R2_PUBLIC_URL: 'https://cdn.test',
      GENERATION_BUCKET: { head: vi.fn(async () => null) },
    } as unknown as ExecutionEnv

    await expect(
      pollAndPersistRunnerImageJob(
        'fc-missing',
        env,
        'image/u1/missing.png',
        false,
      ),
    ).rejects.toThrow(/missing in R2/i)
  })

  it('forwards FaceDetailer detectors_to_fetch, pixel hires, referenceFit, and SDXL clipScale', async () => {
    let submittedBody: Record<string, unknown> | null = null
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (
          url === 'https://modal.test/run' &&
          typeof init?.body === 'string'
        ) {
          submittedBody = JSON.parse(init.body) as Record<string, unknown>
        }
        return Response.json({ id: 'fc-v3', ok: true })
      }),
    )
    const env = {
      RUNNER_MODAL_URL: 'https://modal.test',
      RUNNER_MODAL_TOKEN: 'tok',
      R2_PUBLIC_URL: 'https://cdn.test',
      INTERNAL_CALLBACK_SECRET: 'sec',
    } as unknown as ExecutionEnv
    const context = {
      runId: 'job-v3',
      callbackUrl: 'https://app.test/cb',
      providerInput: {
        prompt: '1girl, full body',
        modelId: 'illustrious-wai-runner',
        externalModelId: 'waiIllustriousSDXL_v150',
        aspectRatio: '2:3',
        referenceImages: ['https://cdn.test/ref.png'],
        advancedParams: {
          runnerLoras: [
            {
              filename: 'civitai-77.safetensors',
              downloadUrl: 'https://r2.test/civitai-77.safetensors',
              scale: 0.9,
              clipScale: 0.5,
            },
          ],
          runnerHires: { scale: 1.5, denoise: 0.4, mode: 'pixel' },
          runnerFaceDetailer: { enabled: true, denoise: 0.35, mode: 'auto' },
          runnerReferenceFit: 'preserve',
        },
      },
    } as unknown as WorkerImageRunContext

    await submitRunnerImageJob(context, env)
    const input = (
      submittedBody as unknown as { input: Record<string, unknown> }
    ).input
    expect(input.detectors_to_fetch).toHaveLength(2)
    const wf = input.workflow as Record<
      string,
      { class_type: string; inputs: Record<string, unknown> }
    >
    expect(wf['lora-0'].inputs.strength_clip).toBe(0.5)
    expect(wf['image-scale'].class_type).toBe('ImageScaleToTotalPixels')
    expect(wf['hires-scale'].class_type).toBe('ImageScaleToTotalPixels')
    expect(wf['face-detailer'].class_type).toBe('PixelVaultFaceDetailer')
  })

  it('classifies Modal gateway 401 as model_unavailable rather than user invalid_api_key', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ detail: 'Unauthorized' }), {
          status: 401,
          headers: { 'content-type': 'application/json' },
        }),
      ),
    )
    const env = {
      RUNNER_MODAL_URL: 'https://modal.test',
      RUNNER_MODAL_TOKEN: 'wrong-token',
      R2_PUBLIC_URL: 'https://cdn.test',
      INTERNAL_CALLBACK_SECRET: 'sec',
    } as unknown as ExecutionEnv
    const context = {
      runId: 'job-401',
      callbackUrl: 'https://app.test/cb',
      providerInput: {
        prompt: '1girl',
        modelId: 'anima-dit-runner',
        externalModelId: 'animaBase_v10',
        aspectRatio: '1:1',
        advancedParams: {},
      },
    } as unknown as WorkerImageRunContext

    await expect(submitRunnerImageJob(context, env)).rejects.toMatchObject({
      errorCode: 'model_unavailable',
    })
  })
})
