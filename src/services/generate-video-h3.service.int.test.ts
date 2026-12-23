/**
 * L2a 真库 + 真提交链路：MiniMax H3 Modal Runner（Plan B 四道限额闸门 + 480p Pass 1 /
 * 1080p Two-Pass 预签名 R2 多产物 + LoRA 解析 + Pass 2 Refine 父片校验 + 完成态 h3Latents 透出）。
 * 只假边界：执行 Worker（fetch）、R2 的真 I/O。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { ADMIN_CLERK_ID } = vi.hoisted(() => {
  const adminClerkId = 'clerk_h3_admin_int'
  process.env.NEXT_PUBLIC_FF_COMFY_RUNNER = 'true'
  process.env.ADMIN_USER_IDS = adminClerkId
  return { ADMIN_CLERK_ID: adminClerkId }
})

vi.mock('server-only', () => ({}))
vi.mock('@/services/storage/r2', async (importOriginal) =>
  (await import('@/test/int/fake-r2')).fakeR2Module(await importOriginal()),
)

import { EXECUTION_WORKER } from '@/constants/execution'
import { AI_MODELS } from '@/constants/models'
import { AI_ADAPTER_TYPES } from '@/constants/providers'
import { db } from '@/lib/db'
import {
  checkVideoGenerationStatusForUserId,
  submitVideoGenerationForUserId,
} from '@/services/generate-video.service'
import { resolveGenerationRoute } from '@/services/image/generate-image.service'
import { getRunnerUsage } from '@/services/usage.service'
import { createTestCard } from '@/test/int/cards'
import { createTestUser, resetDatabase, seedAssistantKey } from '@/test/int/db'
import {
  installFakeExecutionWorker,
  type FakeExecutionWorker,
} from '@/test/int/execution-worker'
import { FAKE_CDN, fakeBucket } from '@/test/int/fake-r2'
import { seedGeneration } from '@/test/int/seed-generation'
import { GenerateVideoRequestSchema } from '@/types'

let adminUser: Awaited<ReturnType<typeof createTestUser>>
let regularUser: Awaited<ReturnType<typeof createTestUser>>
let worker: FakeExecutionWorker

type DispatchedH3 = Record<string, unknown> & {
  providerId: string
  timeoutMs: number
  maxAttempts: number
  pollIntervalMs: number
  providerInput: {
    modelId: string
    aspectRatio: string
    duration: number
    resolution: string
    h3Runner: {
      mode: string
      pass1LatentKey?: string
      pass2LatentKey?: string
      parentPass1LatentUrl?: string
      parentPass2LatentUrl?: string
      frames?: number
      pass2Width?: number
      loras?: Array<Record<string, unknown>>
      outputUploads: {
        video?: unknown
        poster?: unknown
        pass1Latent?: unknown
        pass2Latent?: unknown
      }
    }
  }
}

function dispatched(): DispatchedH3 {
  expect(worker.requests).toHaveLength(1)
  return worker.requests[0]!.json as DispatchedH3
}

beforeEach(async () => {
  await resetDatabase()
  fakeBucket.reset()
  vi.stubEnv('ADMIN_USER_IDS', ADMIN_CLERK_ID)
  vi.stubEnv('H3_PUBLIC_ENABLED', 'true')
  vi.stubEnv('NEXT_PUBLIC_APP_URL', 'http://localhost:3000')
  adminUser = await createTestUser({ clerkId: ADMIN_CLERK_ID })
  regularUser = await createTestUser({ clerkId: 'clerk_regular_user_int' })
  worker = installFakeExecutionWorker({ instanceId: 'wf-h3-1' })
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('MiniMax H3 Runner · L2a 真库提交与精修链路', () => {
  const voiceShot = {
    modelId: AI_MODELS.MINIMAX_H3_OFFICIAL_RUNNER,
    prompt: '女工（画外）：谢谢\n厄什栗（画内）：还有几个人没出来？',
    aspectRatio: '16:9',
    duration: 5,
  } as const

  async function speaker(
    name: string,
    voice: {
      referenceAudioUrl?: string
      sampleAudioUrl?: string
      userId?: string
      isDeleted?: boolean
    },
  ) {
    const card = await db.voiceCard.create({
      data: {
        userId: adminUser.id,
        name,
        voiceId: 'provider-only-id',
        ...voice,
      },
    })
    return (await createTestCard(adminUser.id, { name, voiceCardId: card.id }))
      .id
  }

  it('角色使用本人的原声或试听，画外只取声音，命名的手动音频排在前面', async () => {
    const ashley = await speaker('厄什栗', {
      referenceAudioUrl: FAKE_CDN + '/ashley.ogg',
      sampleAudioUrl: FAKE_CDN + '/preview.wav',
    })
    const workerId = await speaker('女工', {
      sampleAudioUrl: FAKE_CDN + '/worker.wav',
    })
    await db.characterLook.create({
      data: {
        characterCardId: workerId,
        isDefault: true,
        referenceSlots: [
          {
            id: 'one',
            role: 'identity',
            url: 'https://cdn.test/unwanted.png',
            isPrimary: true,
          },
        ],
      },
    })
    const override = { url: FAKE_CDN + '/override.mp3', characterName: '女工' }
    const payload = GenerateVideoRequestSchema.parse({
      ...voiceShot,
      characterCardIds: [ashley, workerId],
      audioBindings: [override],
    })
    await submitVideoGenerationForUserId(adminUser.id, payload)
    const bindings = [
      override,
      { url: FAKE_CDN + '/ashley.ogg', characterName: '厄什栗' },
    ]
    const input = dispatched().providerInput
    expect(input).toMatchObject({
      modelId: AI_MODELS.MINIMAX_H3_OFFICIAL_RUNNER_REFERENCE,
      audioUrls: bindings.map((b) => b.url),
      audioBindings: bindings,
      prompt: voiceShot.prompt,
    })
    expect(input).not.toHaveProperty('referenceImage')
    expect(JSON.stringify(input)).not.toContain('provider-only-id')
    const job = await db.generationJob.findFirstOrThrow({
      where: { userId: adminUser.id },
    })
    expect(JSON.parse(job.externalRequestId!)).toMatchObject({
      recipe: { audioBindings: bindings, prompt: voiceShot.prompt },
    })
  })

  it('两张取景按原图顺序送入工作流并保存，越界和错位不派发', async () => {
    const pic =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFgAI/ScLzWQAAAABJRU5ErkJggg=='
    const payload = { ...voiceShot, duration: 6, referenceImages: [pic, pic] }
    expect(
      GenerateVideoRequestSchema.safeParse({
        ...payload,
        h3ReferenceRegions: [[-1, 0, 1, 1], null],
      }).success,
    ).toBe(false)
    for (const h3ReferenceRegions of [[[0, 0, 2, 1], null], [null]]) {
      await expect(
        submitVideoGenerationForUserId(
          adminUser.id,
          GenerateVideoRequestSchema.parse({ ...payload, h3ReferenceRegions }),
        ),
      ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    }
    expect(worker.requests).toHaveLength(0)
    const h3ReferenceRegions = [[0, 0, 1, 1], null]
    const req = GenerateVideoRequestSchema.parse({
      ...payload,
      h3ReferenceRegions,
    })
    await submitVideoGenerationForUserId(adminUser.id, req)
    expect(dispatched().providerInput.h3Runner).toMatchObject({
      referenceRegions: h3ReferenceRegions,
    })
    const job = await db.generationJob.findFirstOrThrow({
      where: { userId: adminUser.id },
    })
    expect(JSON.parse(job.externalRequestId!)).toMatchObject({
      recipe: { h3ReferenceRegions },
    })
  })

  it('九张图已满仍带试听，只读本人的有效音色，缺样本不调用 TTS', async () => {
    const workerId = await speaker('女工', {
      sampleAudioUrl: FAKE_CDN + '/worker.wav',
    })
    const deleted = await speaker('已删', {
      isDeleted: true,
      referenceAudioUrl: FAKE_CDN + '/deleted.wav',
    })
    const foreign = await speaker('他人', {
      userId: regularUser.id,
      referenceAudioUrl: FAKE_CDN + '/private.wav',
    })
    const missing = await speaker('无样本', {})
    const referenceImages = Array.from(
      { length: 9 },
      (_, i) => FAKE_CDN + '/' + i + '.png',
    )
    for (const url of referenceImages)
      fakeBucket.remote.set(url, {
        buffer: Buffer.from('png'),
        mimeType: 'image/png',
      })
    await submitVideoGenerationForUserId(adminUser.id, {
      ...voiceShot,
      referenceImages,
      characterCardIds: [deleted, workerId, foreign, missing],
    })
    expect(dispatched().providerInput).toMatchObject({
      audioBindings: [{ url: FAKE_CDN + '/worker.wav', characterName: '女工' }],
      audioUrls: [FAKE_CDN + '/worker.wav'],
    })
  })

  it('关闭声音时手动参考与默认音色都不传', async () => {
    const id = await speaker('女工', {
      sampleAudioUrl: FAKE_CDN + '/worker.wav',
    })
    await submitVideoGenerationForUserId(adminUser.id, {
      ...voiceShot,
      characterCardIds: [id],
      generateAudio: false,
      audioUrls: [FAKE_CDN + '/manual.wav'],
    })
    const input = dispatched().providerInput
    expect(input).not.toHaveProperty('audioUrls')
    expect(input).not.toHaveProperty('audioBindings')
  })

  it('外部试听先经站内验证并转存，角色对应正确的图号，过期链接不发给 GPU', async () => {
    const url = 'https://voice.example.org/preview?token=expiring'
    const ashley = await speaker('厄什栗', { sampleAudioUrl: url })
    const portrait = FAKE_CDN + '/ashley.png'
    await db.characterLook.create({
      data: {
        characterCardId: ashley,
        isDefault: true,
        referenceSlots: [
          { id: 'one', role: 'identity', url: portrait, isPrimary: true },
        ],
      },
    })
    fakeBucket.remote.set(portrait, {
      buffer: Buffer.from('png'),
      mimeType: 'image/png',
    })
    const shot = {
      ...voiceShot,
      characterCardIds: [ashley],
      referenceImage: portrait,
    }
    await expect(
      submitVideoGenerationForUserId(adminUser.id, shot),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    expect(worker.requests).toHaveLength(0)
    fakeBucket.remote.set(url, {
      buffer: Buffer.from('audio'),
      mimeType: 'audio/ogg; codecs=opus',
    })
    await submitVideoGenerationForUserId(adminUser.id, shot)
    const input = dispatched().providerInput
    const stored = expect.stringContaining(
      FAKE_CDN + '/audio-references/' + adminUser.id + '/',
    )
    expect(input).toMatchObject({
      audioBindings: [{ url: stored, characterName: '厄什栗' }],
      audioUrls: [stored],
      prompt: '<Picture 1> 对应厄什栗。\n' + voiceShot.prompt,
    })
    expect(JSON.stringify(input)).not.toContain('expiring')
  })

  it('声音超槽、手动归属冲突、内网样本在占用额度前拒绝', async () => {
    const id = await speaker('女工', {
      sampleAudioUrl: FAKE_CDN + '/worker.wav',
    })
    for (const input of [
      {
        characterCardIds: [id],
        audioUrls: ['a', 'b', 'c'].map((k) => FAKE_CDN + '/' + k + '.wav'),
      },
      {
        audioUrls: [FAKE_CDN + '/a.wav'],
        audioBindings: [{ url: FAKE_CDN + '/b.wav' }],
      },
      {
        audioBindings: ['a', 'b'].map((k) => ({
          url: FAKE_CDN + '/' + k + '.wav',
          characterName: '女工',
        })),
      },
      { audioUrls: ['https://127.0.0.1/voice.wav'] },
    ]) {
      await expect(
        submitVideoGenerationForUserId(adminUser.id, {
          ...voiceShot,
          ...input,
        }),
      ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    }
    expect(worker.requests).toHaveLength(0)
    expect(await db.generationJob.count()).toBe(0)
  })

  it('H3_PUBLIC_ENABLED=false 时非管理员 403 FORBIDDEN，管理员与白名单照常放行', async () => {
    vi.stubEnv('H3_PUBLIC_ENABLED', 'false')
    const friend = await createTestUser({ clerkId: 'clerk_h3_friend' })
    vi.stubEnv('H3_EXEMPT_USER_IDS', 'clerk_h3_friend')

    await expect(
      resolveGenerationRoute(regularUser.id, {
        modelId: AI_MODELS.MINIMAX_H3_PRISM_RUNNER,
      }),
    ).rejects.toMatchObject({
      code: 'FORBIDDEN',
      status: 403,
    })

    const adminRoute = await resolveGenerationRoute(adminUser.id, {
      modelId: AI_MODELS.MINIMAX_H3_PRISM_RUNNER,
    })
    expect(adminRoute.adapterType).toBe(AI_ADAPTER_TYPES.RUNNER)

    const friendRoute = await resolveGenerationRoute(friend.id, {
      modelId: AI_MODELS.MINIMAX_H3_PRISM_RUNNER,
    })
    expect(friendRoute.adapterType).toBe(AI_ADAPTER_TYPES.RUNNER)
  })

  it('480p 快抽派发 Pass 1：带 video + poster + pass1Latent（无 pass2Latent）、落库 VIDEO/1 格及缓存 LoRA', async () => {
    fakeBucket.objects.set(
      'runner-loras/civitai-999999.safetensors',
      Buffer.from('weights'),
    )

    const res = await submitVideoGenerationForUserId(adminUser.id, {
      prompt: 'Neon rainy Tokyo alley',
      modelId: AI_MODELS.MINIMAX_H3_PRISM_RUNNER,
      aspectRatio: '16:9',
      duration: 5,
      resolution: '480p',
      loras: [
        { url: 'https://civitai.com/api/download/models/12345', pass: 'pass2' },
        { url: 'https://civitai.com/api/download/models/999999', scale: 0.75 },
      ],
    })

    const jobs = await db.generationJob.findMany({
      where: { userId: adminUser.id },
    })
    expect(jobs).toHaveLength(1)
    expect(res.jobId).toBe(jobs[0]!.id)
    expect(jobs[0]!.outputType).toBe('VIDEO')
    expect(jobs[0]!.quotaUnits).toBe(1)
    expect(JSON.parse(jobs[0]!.externalRequestId!).recipe.loras).toEqual([
      { url: 'https://civitai.com/api/download/models/999999', scale: 0.75 },
    ])

    const payload = dispatched()
    expect(payload.providerId).toBe(AI_ADAPTER_TYPES.RUNNER)
    expect(payload.timeoutMs).toBe(EXECUTION_WORKER.RUNNER_VIDEO_TIMEOUT_MS)
    expect(payload.maxAttempts).toBe(EXECUTION_WORKER.RUNNER_VIDEO_MAX_ATTEMPTS)
    expect(payload.pollIntervalMs).toBe(
      EXECUTION_WORKER.RUNNER_VIDEO_POLL_INTERVAL_MS,
    )
    expect(payload.providerInput.h3Runner.mode).toBe('pass1')
    expect(payload.providerInput.h3Runner.pass1LatentKey).toBe(
      `runner-h3-latents/${adminUser.id}/${res.jobId}/pass1.safetensors`,
    )
    expect(payload.providerInput.h3Runner.pass2LatentKey).toBeUndefined()
    expect(payload.providerInput.h3Runner.outputUploads.video).toBeDefined()
    expect(payload.providerInput.h3Runner.outputUploads.poster).toBeDefined()
    expect(
      payload.providerInput.h3Runner.outputUploads.pass1Latent,
    ).toBeDefined()
    expect(
      payload.providerInput.h3Runner.outputUploads.pass2Latent,
    ).toBeUndefined()
    expect(payload.providerInput.h3Runner.loras).toEqual([
      {
        filename: 'civitai-999999.safetensors',
        url: `${FAKE_CDN}/runner-loras/civitai-999999.safetensors?signed`,
        source: 'r2',
        strength: 0.75,
        pass: 'both',
      },
    ])
  })

  it('双采保留各轮 LoRA 的顺序、来源、校验值与独立权重', async () => {
    const hfUrl =
      'https://huggingface.co/example/h3/resolve/main/style.safetensors'
    const sha256 = 'a'.repeat(64)
    worker = installFakeExecutionWorker({
      other: (url, init) =>
        url === hfUrl && init?.method === 'HEAD'
          ? new Response(null, { headers: { 'x-linked-etag': `"${sha256}"` } })
          : new Response(null, { status: 404 }),
    })
    fakeBucket.objects.set(
      'runner-loras/civitai-999999.safetensors',
      Buffer.from('weights'),
    )
    const request = GenerateVideoRequestSchema.safeParse({
      prompt: 'A slow tracking shot',
      modelId: AI_MODELS.MINIMAX_H3_OFFICIAL_RUNNER,
      duration: 5,
      resolution: '1080p',
      loras: [
        { url: hfUrl, scale: 0.8, pass: 'pass1' },
        {
          url: 'https://civitai.com/api/download/models/999999',
          scale: 0.4,
          pass: 'pass2',
        },
      ],
    })
    if (!request.success) throw request.error
    await submitVideoGenerationForUserId(adminUser.id, request.data)
    const job = await db.generationJob.findFirstOrThrow({
      where: { userId: adminUser.id },
    })
    expect(JSON.parse(job.externalRequestId!).recipe.loras).toEqual(
      request.data.loras,
    )
    expect(dispatched().providerInput.h3Runner.loras).toEqual([
      expect.objectContaining({
        source: 'huggingface',
        url: hfUrl,
        sha256,
        strength: 0.8,
        pass: 'pass1',
      }),
      expect.objectContaining({
        source: 'r2',
        filename: 'civitai-999999.safetensors',
        strength: 0.4,
        pass: 'pass2',
      }),
    ])
  })

  it('1080p 精修派发 two_pass：同时预签 pass1Latent 与 pass2Latent，10s 记 6 格', async () => {
    const res = await submitVideoGenerationForUserId(adminUser.id, {
      prompt: 'Cinematic shot',
      modelId: AI_MODELS.MINIMAX_H3_PRISM_RUNNER,
      aspectRatio: '9:16',
      duration: 10,
      resolution: '1080p',
    })

    const job = await db.generationJob.findUnique({ where: { id: res.jobId } })
    expect(job?.outputType).toBe('VIDEO')
    expect(job?.quotaUnits).toBe(6)

    const payload = dispatched()
    expect(payload.providerInput.h3Runner.mode).toBe('two_pass')
    expect(
      payload.providerInput.h3Runner.outputUploads.pass1Latent,
    ).toBeDefined()
    expect(
      payload.providerInput.h3Runner.outputUploads.pass2Latent,
    ).toBeDefined()
  })

  it('从有效 Pass 1 父片发起 pass2_refine：归一化 _REFERENCE 型号，按父片真实帧数计格（防篡改时长）', async () => {
    const pass1Key = `runner-h3-latents/${adminUser.id}/job-old/pass1.safetensors`
    fakeBucket.objects.set(pass1Key, Buffer.from('latent'))
    const futureExpiry = new Date(Date.now() + 7 * 86400 * 1000).toISOString()

    // 243 frames ≈ 10s → Pass 2 refine must charge 4 units even if request passes duration: 3
    const parent = await seedGeneration(adminUser.id, {
      outputType: 'VIDEO',
      model: AI_MODELS.MINIMAX_H3_PRISM_RUNNER_REFERENCE,
      provider: 'Runner',
      snapshot: {
        executionCallback: {
          providerMetadata: {
            h3Latents: {
              mode: 'pass1',
              checkpointId: 'prism_uncensored',
              pass1Key,
              frames: 243,
              pass1Width: 448,
              pass1Height: 768,
              pass2Width: 768,
              pass2Height: 1344,
              expiresAt: futureExpiry,
            },
          },
        },
      },
    })

    const res = await submitVideoGenerationForUserId(adminUser.id, {
      prompt: 'Anime dance scene',
      modelId: AI_MODELS.MINIMAX_H3_PRISM_RUNNER_REFERENCE,
      aspectRatio: '9:16',
      duration: 3,
      resolution: '1080p',
      h3RefineParentGenerationId: parent.id,
      loras: [
        { url: 'https://civitai.com/api/download/models/12345', pass: 'pass1' },
      ],
    })

    const job = await db.generationJob.findUnique({ where: { id: res.jobId } })
    expect(job?.quotaUnits).toBe(4)

    const payload = dispatched()
    expect(payload.providerInput.modelId).toBe(
      AI_MODELS.MINIMAX_H3_PRISM_RUNNER,
    )
    expect(payload.providerInput.h3Runner.mode).toBe('pass2_refine')
    expect(payload.providerInput.h3Runner.loras).toBeUndefined()
    expect(payload.providerInput.h3Runner.pass1LatentKey).toBe(pass1Key)
    expect(payload.providerInput.h3Runner).toMatchObject({
      pass1ExpiresAt: futureExpiry,
    })
    expect(payload.providerInput.h3Runner.parentPass1LatentUrl).toBe(
      `${FAKE_CDN}/${pass1Key}?signed`,
    )
    expect(payload.providerInput.h3Runner.frames).toBe(243)
    expect(payload.providerInput.duration).toBe(10)
    expect(payload.providerInput.h3Runner.pass2Width).toBe(768)
    expect(
      payload.providerInput.h3Runner.outputUploads.pass1Latent,
    ).toBeUndefined()
    expect(
      payload.providerInput.h3Runner.outputUploads.pass2Latent,
    ).toBeDefined()
  })

  it.each([
    ['pass1', '480p', 1],
    ['two_pass', '1080p', 3],
    ['pass2_refine', '1080p', 3],
  ] as const)(
    '从 %s 续拍沿用父片两轮尺寸，按新片时长扣格，不覆盖旧文件',
    async (mode, resolution, units) => {
      const root = `runner-h3-latents/${adminUser.id}/previous`
      const pass1Key = `${root}/pass1.safetensors`
      const pass2Key = `${root}/pass2.safetensors`
      fakeBucket.objects.set(pass1Key, Buffer.from('p1'))
      if (mode !== 'pass1') fakeBucket.objects.set(pass2Key, Buffer.from('p2'))
      const parent = await seedGeneration(adminUser.id, {
        outputType: 'VIDEO',
        model: AI_MODELS.MINIMAX_H3_OFFICIAL_RUNNER_REFERENCE,
        recipe: { aspectRatio: '9:16' },
        snapshot: {
          executionCallback: {
            providerMetadata: {
              h3Latents: {
                mode,
                checkpointId: 'official_ref2va',
                pass1Key,
                ...(mode !== 'pass1' ? { pass2Key } : {}),
                pass1Width: 544,
                pass1Height: 960,
                pass2Width: 1088,
                pass2Height: 1920,
                frames: 243,
                expiresAt: new Date(Date.now() + 3600_000).toISOString(),
              },
            },
          },
        },
      })
      const { jobId } = await submitVideoGenerationForUserId(adminUser.id, {
        prompt: 'The camera moves closer',
        ...(mode === 'two_pass'
          ? { audioUrls: [FAKE_CDN + '/ashley.ogg'] }
          : {}),
        modelId: AI_MODELS.MINIMAX_H3_OFFICIAL_RUNNER,
        aspectRatio: '16:9',
        duration: 3,
        h3ContinueParentGenerationId: parent.id,
      })
      const job = await db.generationJob.findUniqueOrThrow({
        where: { id: jobId },
      })
      expect(job.quotaUnits).toBe(units)
      const { providerInput } = dispatched()
      expect(providerInput).toMatchObject({
        aspectRatio: '9:16',
        resolution,
        duration: 3,
        h3Runner: {
          mode: mode === 'pass1' ? 'pass1' : 'two_pass',
          checkpointId: 'official_ref2va',
          pass1Width: 544,
          pass1Height: 960,
          pass2Width: 1088,
          pass2Height: 1920,
          parentPass1LatentUrl: `${FAKE_CDN}/${pass1Key}?signed`,
          pass1LatentKey: `runner-h3-latents/${adminUser.id}/${jobId}/pass1.safetensors`,
        },
      })
      expect(providerInput.h3Runner.parentPass2LatentUrl).toBe(
        mode === 'pass1' ? undefined : `${FAKE_CDN}/${pass2Key}?signed`,
      )
      if (mode === 'two_pass')
        expect(providerInput).toMatchObject({
          audioUrls: [FAKE_CDN + '/ashley.ogg'],
          modelId: AI_MODELS.MINIMAX_H3_OFFICIAL_RUNNER_REFERENCE,
        })
      expect(providerInput.h3Runner.frames).toBeUndefined()
    },
  )

  it('续拍拒绝过期、缺失、跨用户或底模不符的潜空间，不创建任务', async () => {
    const root = `runner-h3-latents/${adminUser.id}/previous`
    const pass1Key = `${root}/pass1.safetensors`
    const pass2Key = `${root}/pass2.safetensors`
    const foreignKey = `runner-h3-latents/${regularUser.id}/private/pass1.safetensors`
    fakeBucket.objects.set(pass1Key, Buffer.from('p1'))
    fakeBucket.objects.set(pass2Key, Buffer.from('p2'))
    fakeBucket.objects.set(foreignKey, Buffer.from('foreign'))
    for (const override of [
      { expiresAt: '2000-01-01T00:00:00Z' },
      { pass1Key: foreignKey },
      { pass2Key: `runner-h3-latents/${adminUser.id}/gone/pass2.safetensors` },
      { pass2Key: '' },
      { checkpointId: 'official_ref2va' },
    ]) {
      const parent = await seedGeneration(adminUser.id, {
        outputType: 'VIDEO',
        model: AI_MODELS.MINIMAX_H3_PRISM_RUNNER,
        recipe: { aspectRatio: '16:9' },
        snapshot: {
          executionCallback: {
            providerMetadata: {
              h3Latents: {
                mode: 'two_pass',
                checkpointId: 'prism_uncensored',
                pass1Key,
                pass2Key,
                pass1Width: 864,
                pass1Height: 480,
                pass2Width: 1728,
                pass2Height: 960,
                frames: 124,
                expiresAt: new Date(Date.now() + 3600_000).toISOString(),
                ...override,
              },
            },
          },
        },
      })
      await expect(
        submitVideoGenerationForUserId(adminUser.id, {
          prompt: 'Keep moving',
          modelId: AI_MODELS.MINIMAX_H3_PRISM_RUNNER,
          aspectRatio: '16:9',
          duration: 5,
          h3ContinueParentGenerationId: parent.id,
        }),
      ).rejects.toMatchObject({ status: 410 })
    }
    expect(worker.requests).toHaveLength(0)
    expect(await db.generationJob.count()).toBe(0)
  })

  it('父片潜空间在 R2 不存在时拒绝 pass2_refine（410），别人父片返回 404', async () => {
    const futureExpiry = new Date(Date.now() + 7 * 86400 * 1000).toISOString()
    const missingParent = await seedGeneration(adminUser.id, {
      outputType: 'VIDEO',
      model: AI_MODELS.MINIMAX_H3_PRISM_RUNNER,
      provider: 'Runner',
      snapshot: {
        executionCallback: {
          providerMetadata: {
            h3Latents: {
              mode: 'pass1',
              checkpointId: 'prism_uncensored',
              pass1Key: `runner-h3-latents/${adminUser.id}/job-gone/pass1.safetensors`,
              frames: 124,
              expiresAt: futureExpiry,
            },
          },
        },
      },
    })

    await expect(
      submitVideoGenerationForUserId(adminUser.id, {
        prompt: 'Anime dance',
        modelId: AI_MODELS.MINIMAX_H3_PRISM_RUNNER,
        aspectRatio: '9:16',
        duration: 5,
        h3RefineParentGenerationId: missingParent.id,
      }),
    ).rejects.toMatchObject({ status: 410 })

    const othersKey = `runner-h3-latents/${regularUser.id}/job-other/pass1.safetensors`
    fakeBucket.objects.set(othersKey, Buffer.from('latent'))
    const othersParent = await seedGeneration(regularUser.id, {
      outputType: 'VIDEO',
      model: AI_MODELS.MINIMAX_H3_PRISM_RUNNER,
      provider: 'Runner',
      snapshot: {
        executionCallback: {
          providerMetadata: {
            h3Latents: {
              mode: 'pass1',
              checkpointId: 'prism_uncensored',
              pass1Key: othersKey,
              expiresAt: futureExpiry,
            },
          },
        },
      },
    })

    await expect(
      submitVideoGenerationForUserId(adminUser.id, {
        prompt: 'Anime dance',
        modelId: AI_MODELS.MINIMAX_H3_PRISM_RUNNER,
        aspectRatio: '9:16',
        duration: 5,
        h3RefineParentGenerationId: othersParent.id,
      }),
    ).rejects.toMatchObject({ status: 404 })
  })

  it('已完成视频的状态查询把 snapshot 里的 h3Latents 透出到 generation 记录', async () => {
    const futureExpiry = new Date(Date.now() + 7 * 86400 * 1000).toISOString()
    const pass1Key = `runner-h3-latents/${adminUser.id}/job-done/pass1.safetensors`
    const generation = await seedGeneration(adminUser.id, {
      outputType: 'VIDEO',
      url: `${FAKE_CDN}/videos/out.mp4`,
      storageKey: 'videos/out.mp4',
      mimeType: 'video/mp4',
      width: 768,
      height: 448,
      duration: 5.17,
      model: AI_MODELS.MINIMAX_H3_PRISM_RUNNER,
      provider: 'Runner',
      snapshot: {
        executionCallback: {
          providerMetadata: {
            h3Latents: {
              mode: 'pass1',
              checkpointId: 'prism_uncensored',
              pass1Key,
              expiresAt: futureExpiry,
            },
          },
        },
      },
    })

    const job = await db.generationJob.create({
      data: {
        userId: adminUser.id,
        adapterType: AI_ADAPTER_TYPES.RUNNER,
        provider: 'Runner',
        modelId: AI_MODELS.MINIMAX_H3_PRISM_RUNNER,
        outputType: 'VIDEO',
        quotaUnits: 1,
        status: 'COMPLETED',
        requestCount: 1,
        generationId: generation.id,
      },
    })

    const status = await checkVideoGenerationStatusForUserId(
      adminUser.id,
      job.id,
    )
    expect(status.status).toBe('COMPLETED')
    expect(status.generation?.h3Latents?.mode).toBe('pass1')
    expect(status.generation?.h3Latents?.pass1Key).toBe(pass1Key)
  })
})

describe('Plan B 四道限额闸门（生图/H3 隔离 + 权重扣格 + 日/月全站熔断 + 并发 + BYOK 防滥用）', () => {
  it('按权重校验个人月额（15 格）：剩 2 格时拒 1080p（3 格），但放行 480p（1 格）', async () => {
    await db.generationJob.create({
      data: {
        userId: regularUser.id,
        adapterType: AI_ADAPTER_TYPES.RUNNER,
        provider: 'Runner',
        modelId: AI_MODELS.MINIMAX_H3_PRISM_RUNNER,
        outputType: 'VIDEO',
        quotaUnits: 13,
        status: 'COMPLETED',
      },
    })

    await expect(
      submitVideoGenerationForUserId(regularUser.id, {
        prompt: 'Too expensive 1080p',
        modelId: AI_MODELS.MINIMAX_H3_PRISM_RUNNER,
        aspectRatio: '16:9',
        duration: 5,
        resolution: '1080p',
      }),
    ).rejects.toMatchObject({
      errorCode: 'H3_VIDEO_USER_QUOTA_EXCEEDED',
      httpStatus: 429,
      i18nKey: 'errors.provider.h3VideoUserQuotaExceeded',
    })

    const draft = await submitVideoGenerationForUserId(regularUser.id, {
      prompt: 'Fits in remaining 2 units',
      modelId: AI_MODELS.MINIMAX_H3_PRISM_RUNNER,
      aspectRatio: '16:9',
      duration: 5,
      resolution: '480p',
    })
    expect(draft.jobId).toBeTruthy()
  })

  it('全站日漏桶与全站月硬顶防小号刷穿，且管理员消耗不占非管理员共享池', async () => {
    vi.stubEnv('H3_SITE_DAILY_UNITS', '6')
    vi.stubEnv('H3_SITE_MONTHLY_UNITS', '10')

    // Admin spends 500 units — MUST NOT eat into non-admin site pools
    await db.generationJob.create({
      data: {
        userId: adminUser.id,
        adapterType: AI_ADAPTER_TYPES.RUNNER,
        provider: 'Runner',
        modelId: AI_MODELS.MINIMAX_H3_PRISM_RUNNER,
        outputType: 'VIDEO',
        quotaUnits: 500,
        status: 'COMPLETED',
      },
    })

    const sybil1 = await createTestUser({ clerkId: 'clerk_sybil_1' })
    const sybil2 = await createTestUser({ clerkId: 'clerk_sybil_2' })

    // sybil1 consumes 5 units today (under daily=6)
    await db.generationJob.create({
      data: {
        userId: sybil1.id,
        adapterType: AI_ADAPTER_TYPES.RUNNER,
        provider: 'Runner',
        modelId: AI_MODELS.MINIMAX_H3_PRISM_RUNNER,
        outputType: 'VIDEO',
        quotaUnits: 5,
        status: 'COMPLETED',
      },
    })

    // Fresh account sybil2 trying 1080p (3 units) hits site daily cap (5+3 > 6)
    await expect(
      submitVideoGenerationForUserId(sybil2.id, {
        prompt: 'Sybil burst',
        modelId: AI_MODELS.MINIMAX_H3_PRISM_RUNNER,
        aspectRatio: '16:9',
        duration: 5,
        resolution: '1080p',
      }),
    ).rejects.toMatchObject({
      errorCode: 'H3_VIDEO_SITE_DAILY_EXCEEDED',
      httpStatus: 429,
      i18nKey: 'errors.provider.h3VideoSiteDailyExceeded',
    })

    // Raise daily cap above monthly cap to verify site monthly hard cap independently
    vi.stubEnv('H3_SITE_DAILY_UNITS', '20')
    vi.stubEnv('H3_SITE_MONTHLY_UNITS', '6')
    await expect(
      submitVideoGenerationForUserId(sybil2.id, {
        prompt: 'Sybil monthly overflow',
        modelId: AI_MODELS.MINIMAX_H3_PRISM_RUNNER,
        aspectRatio: '16:9',
        duration: 5,
        resolution: '1080p',
      }),
    ).rejects.toMatchObject({
      errorCode: 'H3_VIDEO_SITE_MONTHLY_EXCEEDED',
      httpStatus: 429,
      i18nKey: 'errors.provider.h3VideoSiteMonthlyExceeded',
    })

    // Admin is still exempt even when site daily/monthly pool is full
    const adminRes = await submitVideoGenerationForUserId(adminUser.id, {
      prompt: 'Admin bypass',
      modelId: AI_MODELS.MINIMAX_H3_PRISM_RUNNER,
      aspectRatio: '16:9',
      duration: 5,
      resolution: '1080p',
    })
    expect(adminRes.jobId).toBeTruthy()
  })

  it('H3 并发防堵车：非管理员单人限 1 条、全站非管理员排队限 3 条，管理员不拦', async () => {
    await db.generationJob.create({
      data: {
        userId: regularUser.id,
        adapterType: AI_ADAPTER_TYPES.RUNNER,
        provider: 'Runner',
        modelId: AI_MODELS.MINIMAX_H3_PRISM_RUNNER,
        outputType: 'VIDEO',
        quotaUnits: 1,
        status: 'RUNNING',
      },
    })

    await expect(
      submitVideoGenerationForUserId(regularUser.id, {
        prompt: 'Second concurrent clip',
        modelId: AI_MODELS.MINIMAX_H3_PRISM_RUNNER,
        aspectRatio: '16:9',
        duration: 5,
        resolution: '480p',
      }),
    ).rejects.toMatchObject({
      errorCode: 'H3_VIDEO_CONCURRENCY_EXCEEDED',
      httpStatus: 429,
      i18nKey: 'errors.provider.h3VideoConcurrencyExceeded',
    })

    // Add 2 more distinct non-admin running jobs → site active = 3
    for (let i = 0; i < 2; i += 1) {
      const other = await createTestUser({ clerkId: `clerk_busy_${i}` })
      await db.generationJob.create({
        data: {
          userId: other.id,
          adapterType: AI_ADAPTER_TYPES.RUNNER,
          provider: 'Runner',
          modelId: AI_MODELS.MINIMAX_H3_PRISM_RUNNER,
          outputType: 'VIDEO',
          quotaUnits: 1,
          status: 'RUNNING',
        },
      })
    }

    const fourthUser = await createTestUser({ clerkId: 'clerk_fourth_user' })
    await expect(
      submitVideoGenerationForUserId(fourthUser.id, {
        prompt: 'Fourth user in queue',
        modelId: AI_MODELS.MINIMAX_H3_PRISM_RUNNER,
        aspectRatio: '16:9',
        duration: 5,
        resolution: '480p',
      }),
    ).rejects.toMatchObject({
      errorCode: 'H3_VIDEO_QUEUE_BUSY',
      httpStatus: 429,
      i18nKey: 'errors.provider.h3VideoQueueBusy',
    })

    // Admin still gets through even when non-admin queue is full
    const adminJob = await submitVideoGenerationForUserId(adminUser.id, {
      prompt: 'Admin priority run',
      modelId: AI_MODELS.MINIMAX_H3_PRISM_RUNNER,
      aspectRatio: '16:9',
      duration: 5,
      resolution: '480p',
    })
    expect(adminJob.jobId).toBeTruthy()
  })

  it('生图 Runner 桶与 H3 视频桶完全隔离，互不踩踏', async () => {
    // Exhaust all 100 image runner jobs for regularUser
    await db.generationJob.createMany({
      data: Array.from({ length: 100 }, () => ({
        userId: regularUser.id,
        adapterType: AI_ADAPTER_TYPES.RUNNER,
        provider: 'Runner',
        modelId: 'illustrious-wai-runner',
        outputType: 'IMAGE' as const,
        quotaUnits: 1,
        status: 'COMPLETED' as const,
      })),
    })

    // H3 video MUST still work with full 15 units remaining
    const usageBefore = await getRunnerUsage(regularUser.id)
    expect(usageBefore.remaining).toBe(0)
    expect(usageBefore.video?.remaining).toBe(15)

    const h3Res = await submitVideoGenerationForUserId(regularUser.id, {
      prompt: 'H3 works despite 100 image runner jobs',
      modelId: AI_MODELS.MINIMAX_H3_PRISM_RUNNER,
      aspectRatio: '16:9',
      duration: 5,
      resolution: '480p',
    })
    expect(h3Res.jobId).toBeTruthy()

    const usageAfter = await getRunnerUsage(regularUser.id)
    expect(usageAfter.used).toBe(100)
    expect(usageAfter.video?.used).toBe(1)
    expect(usageAfter.video?.remaining).toBe(14)
  })

  it('全平台 BYOK 视频防存储滥用闸：非管理员超每日上限（VIDEO_USER_DAILY_LIMIT）被拦，管理员免拦', async () => {
    vi.stubEnv('VIDEO_USER_DAILY_LIMIT', '2')
    const userFalKey = await seedAssistantKey(
      regularUser.id,
      AI_ADAPTER_TYPES.FAL,
    )
    const adminFalKey = await seedAssistantKey(
      adminUser.id,
      AI_ADAPTER_TYPES.FAL,
    )

    // Seed 2 video jobs today for regularUser
    await db.generationJob.createMany({
      data: [0, 1].map(() => ({
        userId: regularUser.id,
        adapterType: AI_ADAPTER_TYPES.FAL,
        provider: 'fal.ai',
        modelId: AI_MODELS.KLING_V3_PRO,
        outputType: 'VIDEO' as const,
        quotaUnits: 1,
        status: 'COMPLETED' as const,
      })),
    })

    await expect(
      submitVideoGenerationForUserId(regularUser.id, {
        prompt: 'Third BYOK clip today',
        modelId: AI_MODELS.KLING_V3_PRO,
        aspectRatio: '16:9',
        duration: 5,
        apiKeyId: userFalKey.id,
      }),
    ).rejects.toMatchObject({
      errorCode: 'VIDEO_DAILY_LIMIT_EXCEEDED',
      httpStatus: 429,
      i18nKey: 'errors.provider.videoDailyLimitExceeded',
    })

    // Seed 2 video jobs today for adminUser → admin still exempt
    await db.generationJob.createMany({
      data: [0, 1].map(() => ({
        userId: adminUser.id,
        adapterType: AI_ADAPTER_TYPES.FAL,
        provider: 'fal.ai',
        modelId: AI_MODELS.KLING_V3_PRO,
        outputType: 'VIDEO' as const,
        quotaUnits: 1,
        status: 'COMPLETED' as const,
      })),
    })

    const adminByok = await submitVideoGenerationForUserId(adminUser.id, {
      prompt: 'Admin BYOK clip',
      modelId: AI_MODELS.KLING_V3_PRO,
      aspectRatio: '16:9',
      duration: 5,
      apiKeyId: adminFalKey.id,
    })
    expect(adminByok.jobId).toBeTruthy()
  })
})
