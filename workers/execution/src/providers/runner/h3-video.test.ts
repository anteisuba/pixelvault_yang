import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  cancelProviderJob,
  parseWorkerRunContext,
  type ExecutionEnv,
  type WorkerVideoRunContext,
} from '../../index'
import { buildQueueMediaDriver } from '../queue-drivers'
import {
  buildRunnerH3RequestBody,
  cancelRunnerH3VideoJob,
  H3_PROVIDER_JOB_ID_PREFIX,
  pollRunnerH3VideoJob,
  submitRunnerH3VideoJob,
  translateH3PromptTokens,
} from './h3-video'

function makeEnv(overrides: Partial<ExecutionEnv> = {}): ExecutionEnv {
  return {
    RUNNER_MODAL_URL: 'https://runner.modal.test',
    RUNNER_H3_MODAL_URL: 'https://h3.modal.test',
    RUNNER_MODAL_TOKEN: 'secret-token',
    INTERNAL_CALLBACK_SECRET: 'cb-secret',
    R2_PUBLIC_URL: 'https://cdn.anteisuba.com',
    GENERATION_BUCKET: {
      head: vi.fn(async () => ({ size: 4_200_000 })),
      get: vi.fn(async () => null),
      put: vi.fn(async () => ({ key: 'video.mp4' })),
    },
    CINEMATIC_SHORT_VIDEO_WORKFLOW:
      {} as ExecutionEnv['CINEMATIC_SHORT_VIDEO_WORKFLOW'],
    HYPER3D_RODIN_WORKFLOW: {} as ExecutionEnv['HYPER3D_RODIN_WORKFLOW'],
    HUNYUAN3D_WORKFLOW: {} as ExecutionEnv['HUNYUAN3D_WORKFLOW'],
    IMAGE_QUEUE_WORKFLOW: {} as ExecutionEnv['IMAGE_QUEUE_WORKFLOW'],
    ...overrides,
  }
}

function makeH3Context(
  overrides: Partial<WorkerVideoRunContext['providerInput']> = {},
): WorkerVideoRunContext {
  return {
    runId: 'job-h3-1',
    workflowId: 'FAL_QUEUE',
    outputType: 'VIDEO',
    providerId: 'runner',
    callbackUrl: 'https://app.test/api/internal/execution/callback',
    resolveKeyUrl: 'https://app.test/api/internal/execution/resolve-key',
    timeoutMs: 900_000,
    maxAttempts: 180,
    pollIntervalMs: 5_000,
    providerInput: {
      prompt: 'A girl dancing in Tokyo rain',
      modelId: 'minimax-h3-prism-runner',
      externalModelId: 'prism_uncensored',
      aspectRatio: '16:9',
      duration: 5,
      generateAudio: true,
      resolution: '1080p',
      outputStorageKey: 'videos/u1/out.mp4',
      width: 1344,
      height: 768,
      h3Runner: {
        mode: 'two_pass',
        checkpointId: 'prism_uncensored',
        posterKey: 'videos/u1/out-poster.jpg',
        pass1LatentKey: 'runner-h3-latents/u1/job-h3-1/pass1.safetensors',
        pass2LatentKey: 'runner-h3-latents/u1/job-h3-1/pass2.safetensors',
        outputUploads: {
          video: {
            url: 'https://r2.test/put/video',
            contentType: 'video/mp4',
            cacheControl: 'public, max-age=31536000, immutable',
          },
          poster: {
            url: 'https://r2.test/put/poster',
            contentType: 'image/jpeg',
          },
          pass1Latent: {
            url: 'https://r2.test/put/p1',
            contentType: 'application/octet-stream',
          },
          pass2Latent: {
            url: 'https://r2.test/put/p2',
            contentType: 'application/octet-stream',
          },
        },
      },
      ...overrides,
    },
  }
}

describe('translateH3PromptTokens', () => {
  it('translates @ImageN, @图N, @画像N, and Image N to <Picture N>', () => {
    expect(
      translateH3PromptTokens(
        'The girl in @Image1 meets @图2 and @画像3 beside Image 4 and <Picture 5>.',
      ),
    ).toBe(
      'The girl in <Picture 1> meets <Picture 2> and <Picture 3> beside <Picture 4> and <Picture 5>.',
    )
  })
})

describe('buildRunnerH3RequestBody', () => {
  it('builds two_pass with first+last frame guides and LoRAs', () => {
    const ctx = makeH3Context({
      referenceImages: ['https://cdn.test/a.png', 'https://cdn.test/b.jpg'],
      h3Runner: {
        ...makeH3Context().providerInput.h3Runner!,
        loras: [
          {
            filename: 'dance_h3.safetensors',
            url: 'https://r2.test/get/dance_h3',
            source: 'r2',
            strength: 0.85,
          },
        ],
      },
    })
    const body = buildRunnerH3RequestBody(ctx)
    const input = body.input as Record<string, unknown>
    const spec = input.h3_spec as Record<string, unknown>
    expect(spec.mode).toBe('two_pass')
    expect(spec.checkpoint_id).toBe('prism_uncensored')
    expect(spec.first_frame_file).toBe('first_frame.png')
    expect(spec.last_frame_file).toBe('last_frame.jpg')
    expect(spec.ref_image_files).toBeUndefined()
    expect(spec.loras).toEqual([
      { filename: 'dance_h3.safetensors', strength: 0.85, pass: 'both' },
    ])
    expect(input.loras_to_fetch).toEqual([
      {
        filename: 'dance_h3.safetensors',
        url: 'https://r2.test/get/dance_h3',
        source: 'r2',
      },
    ])
    const uploads = input.output_uploads as Record<string, unknown>
    expect(Object.keys(uploads).sort()).toEqual([
      'pass1_latent',
      'pass2_latent',
      'poster',
      'video',
    ])
  })

  it('builds Ref2VA request on *-reference model with translated <Picture N> tokens', () => {
    const ctx = makeH3Context({
      prompt: 'Animate @Image1 dancing with @图2',
      modelId: 'minimax-h3-official-runner-reference',
      externalModelId: 'official_ref2va',
      referenceImages: [
        'https://cdn.test/char.webp',
        'https://cdn.test/bg.png',
      ],
      h3Runner: {
        ...makeH3Context().providerInput.h3Runner!,
        mode: 'pass1',
        checkpointId: 'official_ref2va',
      },
    })
    const body = buildRunnerH3RequestBody(ctx)
    const input = body.input as Record<string, unknown>
    const spec = input.h3_spec as Record<string, unknown>
    expect(spec.mode).toBe('pass1')
    expect(spec.prompt).toBe('Animate <Picture 1> dancing with <Picture 2>')
    expect(spec.ref_image_files).toEqual(['ref_1.webp', 'ref_2.png'])
    expect(spec.ref_image_size).toBe('max')
    const uploads = input.output_uploads as Record<string, unknown>
    expect(uploads.pass1_latent).toBeDefined()
    expect(uploads.pass2_latent).toBeUndefined()
  })

  it('builds pass2_refine request fetching parent pass1 latent and omitting pass1_latent upload', () => {
    const ctx = makeH3Context({
      h3Runner: {
        ...makeH3Context().providerInput.h3Runner!,
        mode: 'pass2_refine',
        parentPass1LatentUrl: 'https://r2.test/get/parent-p1',
        frames: 124,
        pass1Width: 768,
        pass1Height: 448,
        pass2Width: 1344,
        pass2Height: 768,
      },
    })
    const body = buildRunnerH3RequestBody(ctx)
    const input = body.input as Record<string, unknown>
    const spec = input.h3_spec as Record<string, unknown>
    expect(spec.mode).toBe('pass2_refine')
    expect(spec.parent_pass1_latent_file).toBe(
      'parent_pass1_latent.safetensors',
    )
    expect(spec.frames).toBe(124)
    expect(input.input_files_to_fetch).toEqual([
      {
        filename: 'parent_pass1_latent.safetensors',
        url: 'https://r2.test/get/parent-p1',
      },
    ])
    const uploads = input.output_uploads as Record<string, unknown>
    expect(uploads.pass1_latent).toBeUndefined()
    expect(uploads.pass2_latent).toBeDefined()
  })
})

describe('parseWorkerRunContext + submit/poll/cancel + zero-memory R2 head upload', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('parses runner video context without apiKeyId or useSystemKey', () => {
    const parsed = parseWorkerRunContext(makeH3Context())
    expect(parsed).not.toBeNull()
    expect(parsed?.outputType).toBe('VIDEO')
    if (parsed?.outputType === 'VIDEO') {
      expect(parsed.providerInput.h3Runner?.mode).toBe('two_pass')
      expect(parsed.providerInput.h3Runner?.outputUploads.video.url).toBe(
        'https://r2.test/put/video',
      )
    }
  })

  it('submits, polls COMPLETED with h3Latents metadata, and verifies R2 via HEAD without downloading', async () => {
    const env = makeEnv()
    const ctx = makeH3Context({
      h3Runner: {
        ...makeH3Context().providerInput.h3Runner!,
        mode: 'pass1',
      },
    })

    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      // 1. POST /run
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 'fc-h3-99' }), { status: 200 }),
      )
      // 2. reportProviderJobId callback
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: true }), { status: 200 }),
      )
      // 3. GET /status/fc-h3-99
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            status: 'COMPLETED',
            output: {
              uploaded: true,
              promptId: 'prompt-1',
              width: 768,
              height: 448,
              duration: 5.17,
              artifacts: {
                video: { uploaded: true, sizeBytes: 1_500_000 },
                poster: { uploaded: true, sizeBytes: 42_000 },
                pass1_latent: { uploaded: true, sizeBytes: 4_600_000 },
              },
              metadata: {
                seed: 777,
                frames: 124,
                pass1_width: 768,
                pass1_height: 448,
                pass2_width: 1344,
                pass2_height: 768,
              },
            },
          }),
          { status: 200 },
        ),
      )

    const submitted = await submitRunnerH3VideoJob(ctx, '', env)
    expect(submitted.requestId).toBe('fc-h3-99')
    expect(fetchMock).toHaveBeenCalledWith(
      'https://h3.modal.test/run',
      expect.objectContaining({ method: 'POST' }),
    )

    const polled = await pollRunnerH3VideoJob(submitted, '', ctx, env)
    expect(polled.status).toBe('COMPLETED')
    expect(polled.artifactUrl).toBe(
      'https://cdn.anteisuba.com/videos/u1/out.mp4',
    )
    expect(polled.thumbnailUrl).toBe(
      'https://cdn.anteisuba.com/videos/u1/out-poster.jpg',
    )
    expect(polled.width).toBe(768)
    expect(polled.height).toBe(448)
    expect(polled.duration).toBe(5.17)
    expect(polled.seed).toBe(777)
    const meta = polled.providerMetadata as {
      directUploaded: boolean
      h3Latents: Record<string, unknown>
    }
    expect(meta.directUploaded).toBe(true)
    expect(meta.h3Latents.mode).toBe('pass1')
    expect(meta.h3Latents.pass1Key).toBe(
      'runner-h3-latents/u1/job-h3-1/pass1.safetensors',
    )
    expect(meta.h3Latents.pass2Key).toBeUndefined()

    const driver = buildQueueMediaDriver(ctx)
    const uploaded = await driver.upload!.run(
      { env, context: ctx, readApiKey: async () => '' },
      submitted,
      polled as typeof polled & { artifactUrl: string },
    )
    expect(env.GENERATION_BUCKET.head).toHaveBeenCalledWith('videos/u1/out.mp4')
    expect(uploaded.videoR2Key).toBe('videos/u1/out.mp4')
    const finalResult = driver.toResult(
      submitted,
      polled as typeof polled & { artifactUrl: string },
      uploaded,
      ctx,
    )
    expect(finalResult.width).toBe(768)
    expect(finalResult.height).toBe(448)
    expect(finalResult.duration).toBe(5.17)
  })

  it('routes h3:-prefixed runner cancels to RUNNER_H3_MODAL_URL', async () => {
    const env = makeEnv()
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: true }), { status: 200 }),
      )

    const res = await cancelProviderJob(
      env,
      'job-h3-1',
      'runner',
      `${H3_PROVIDER_JOB_ID_PREFIX}fc-h3-99`,
    )
    expect(res.ok).toBe(true)
    expect(fetchMock).toHaveBeenCalledWith(
      'https://h3.modal.test/cancel/fc-h3-99',
      expect.objectContaining({ method: 'POST' }),
    )
  })

  it('cancelRunnerH3VideoJob swallows network errors and returns false', async () => {
    const env = makeEnv()
    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new Error('boom'))
    expect(await cancelRunnerH3VideoJob('fc-err', env)).toBe(false)
  })
})
