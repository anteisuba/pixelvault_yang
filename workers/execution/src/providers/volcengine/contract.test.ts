/**
 * 火山 / BytePlus 契约测试（o-worker 第 7 步）：官方文档的示例返回喂解析代码。
 * 样本见 `contract-fixtures.json`；有真实返回时直接替换。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

import { parseImageRunContext } from '../../index'
import fixtures from './contract-fixtures.json'
import { generateVolcEngineImage } from './image'
import { mapVolcEngineStatus } from './video-request-builder'
import { pollVolcEngineQueue } from './video'

afterEach(() => vi.unstubAllGlobals())

describe('火山视频契约', () => {
  it('官方列出的任务状态都能对上（取消了就别再轮询）', () => {
    expect(fixtures.videoTaskStatuses.map(mapVolcEngineStatus)).toEqual([
      'IN_QUEUE',
      'IN_PROGRESS',
      'FAILED',
      'COMPLETED',
      'FAILED',
      'FAILED',
    ])
  })

  it('成功：读出视频地址和实际种子', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json(fixtures.videoTaskSucceeded)),
    )
    const queue = {
      requestId: fixtures.videoTaskSucceeded.id,
      statusUrl: 'https://ark.cn-beijing.volces.com/api/v3/tasks/x',
      responseUrl: 'https://ark.cn-beijing.volces.com/api/v3/tasks/x',
    }
    expect(await pollVolcEngineQueue(queue, 'k', 'volcengine')).toMatchObject({
      status: 'COMPLETED',
      artifactUrl: fixtures.videoTaskSucceeded.content.video_url,
      seed: fixtures.videoTaskSucceeded.seed,
    })
  })
})

describe('火山出图契约', () => {
  it('图层返回：底图取 z_index 0，图层带尺寸和框', async () => {
    const put = vi.fn(async (..._args: unknown[]) => undefined)
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        url.endsWith('/images/generations')
          ? Response.json(fixtures.imageLayered)
          : new Response('pixels', {
              headers: { 'content-type': 'image/png' },
            }),
      ),
    )
    const context = parseImageRunContext({
      runId: 'job',
      workflowId: 'IMAGE_QUEUE',
      providerId: 'volcengine',
      apiKeyId: 'key',
      callbackUrl: 'https://app.example/callback',
      resolveKeyUrl: 'https://app.example/key',
      timeoutMs: 600000,
      maxAttempts: 1,
      pollIntervalMs: 3000,
      providerInput: {
        prompt: 'split layers',
        modelId: 'seedream-5-pro',
        externalModelId: fixtures.imageLayered.model,
        aspectRatio: '1:1',
        referenceImages: ['https://cdn.example/source.png'],
        advancedParams: { layerDecomposition: true },
        outputStorageKey: 'image/result.png',
      },
    })!
    const env = {
      R2_PUBLIC_URL: 'https://cdn.example',
      GENERATION_BUCKET: { put },
    } as unknown as Parameters<typeof generateVolcEngineImage>[0]

    const result = await generateVolcEngineImage(env, context, 'k')

    expect(result).toMatchObject({ width: 2048, height: 2048 })
    expect(result.layers).toEqual([
      expect.objectContaining({
        zIndex: 1,
        width: 1273,
        height: 265,
        name: 'Seedream title',
      }),
    ])
    expect(put).toHaveBeenCalledTimes(2)
  })
})

async function sentBody(
  externalModelId: string,
  referenceImages: string[],
  advancedParams: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const fetchMock = vi.fn(async (url: string, _init?: RequestInit) =>
    url.endsWith('/images/generations')
      ? Response.json({ data: [{ url: 'https://ark.example/out.png' }] })
      : new Response('pixels', { headers: { 'content-type': 'image/png' } }),
  )
  vi.stubGlobal('fetch', fetchMock)
  const context = parseImageRunContext({
    runId: 'job',
    workflowId: 'IMAGE_QUEUE',
    providerId: 'volcengine',
    apiKeyId: 'key',
    callbackUrl: 'https://app.example/callback',
    resolveKeyUrl: 'https://app.example/key',
    timeoutMs: 600000,
    maxAttempts: 1,
    pollIntervalMs: 3000,
    providerInput: {
      prompt: 'a sticker',
      modelId: 'seedream-5.5-volcengine',
      externalModelId,
      aspectRatio: '1:1',
      referenceImages,
      advancedParams,
      outputStorageKey: 'image/result.png',
    },
  })!
  const env = {
    R2_PUBLIC_URL: 'https://cdn.example',
    GENERATION_BUCKET: { put: vi.fn(async () => undefined) },
  } as unknown as Parameters<typeof generateVolcEngineImage>[0]
  await generateVolcEngineImage(env, context, 'k')
  const call = fetchMock.mock.calls.find(([url]) =>
    url.endsWith('/images/generations'),
  )!
  return JSON.parse(String(call[1]!.body)) as Record<string, unknown>
}

/**
 * 请求体照 Ark 图片接口的参数表（2026-12-11 核实）：输入图字段是 `image`
 * （`string | string[]`）；`content` 数组是 Seedance 视频任务的格式，
 * `n` / `guidance_scale` 不在 4.x / 5.x 的参数表里。
 * https://docs.byteplus.com/docs/en/modelark/image-generation-api.md
 */
describe('火山出图请求 · 字段契约', () => {
  it('参考图走 `image`：一张发字符串，多张发数组', async () => {
    const single = await sentBody(
      'doubao-seedream-5-0-pro-260628',
      ['https://cdn.example/a.png'],
      {},
    )
    expect(single.image).toBe('https://cdn.example/a.png')

    const multi = await sentBody(
      'doubao-seedream-5-0-pro-260628',
      ['https://cdn.example/a.png', 'https://cdn.example/b.png'],
      {},
    )
    expect(multi.image).toEqual([
      'https://cdn.example/a.png',
      'https://cdn.example/b.png',
    ])
  })

  it('文生图不带 `image`；不发 content / n / guidance_scale', async () => {
    const body = await sentBody('doubao-seedream-5-5-261028', [], {
      guidanceScale: 8,
    })
    expect(body).toMatchObject({
      model: 'doubao-seedream-5-5-261028',
      prompt: 'a sticker',
      response_format: 'url',
      watermark: false,
    })
    for (const field of ['image', 'content', 'n', 'guidance_scale']) {
      expect(body, field).not.toHaveProperty(field)
    }
  })

  it.each([
    'doubao-seedream-5-0-pro-260628',
    'doubao-seedream-5-0-lite-260128',
    'dola-seedream-5-5-261028',
    'seedream-5-0-lite-260128',
  ])('5.x 一律要 png 输出（%s）', async (model) => {
    expect((await sentBody(model, [], {})).output_format).toBe('png')
  })

  it('4.x 只有 jpeg，不发 output_format', async () => {
    const body = await sentBody('doubao-seedream-4-5-251128', [], {})
    expect(body).not.toHaveProperty('output_format')
  })

  it('图层拆分和透明底互斥：只发图层拆分', async () => {
    const body = await sentBody(
      'doubao-seedream-5-0-pro-260628',
      ['https://cdn.example/source.png'],
      { layerDecomposition: true, background: 'transparent' },
    )
    expect(body.layer_decomposition).toBe(true)
    expect(body).not.toHaveProperty('background')
  })
})

describe('火山出图请求 · Seedream 5.5', () => {
  it('5.5 文生图也发透明底，5.0 Pro 没有参考图就不发', async () => {
    const v55 = await sentBody('doubao-seedream-5-5-261028', [], {
      background: 'transparent',
    })
    expect(v55).toMatchObject({
      background: 'transparent',
      output_format: 'png',
    })

    const pro = await sentBody('dola-seedream-5-0-pro-260628', [], {
      background: 'transparent',
    })
    expect(pro.background).toBeUndefined()
  })

  it('5.5 图层拆分钉住 max_images，图层数不超过 16', async () => {
    const body = await sentBody(
      'dola-seedream-5-5-261028',
      ['https://cdn.example/source.png'],
      { layerDecomposition: true },
    )
    expect(body).toMatchObject({
      layer_decomposition: true,
      layer_decomposition_options: { max_images: 17 },
    })
  })

  it('5.5 参考图上限 10、像素上限同 Pro', async () => {
    const refs = Array.from(
      { length: 12 },
      (_, i) => `https://cdn.example/${i}.png`,
    )
    const body = await sentBody('doubao-seedream-5-5-261028', refs, {
      resolution: '4K',
    })
    expect(body.image).toEqual(refs.slice(0, 10))
    const [w, h] = String(body.size).split('x').map(Number)
    expect(w * h).toBeLessThanOrEqual(4_624_220)
  })
})
