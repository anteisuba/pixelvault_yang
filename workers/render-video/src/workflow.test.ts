import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  RenderVideoWorkflow,
  type RenderEnv,
  type RenderRunContext,
} from './index'

const PLAN: RenderRunContext['plan'] = {
  version: 1,
  name: 'cut',
  projectId: 'project-1',
  output: {
    aspect: '16:9',
    resolution: '720p',
    width: 1280,
    height: 720,
    fps: 30,
  },
  video: [
    {
      id: 'v1',
      src: 'https://cdn.example.com/a.mp4',
      in: 0,
      out: 5,
      speed: 1,
      muted: false,
      transitionOut: 'crossfade',
      durationSec: 5,
      sourceNodeId: 'n1',
    },
    {
      id: 'v2',
      src: 'https://cdn.example.com/b.mp4',
      in: 0,
      out: 5,
      speed: 1,
      muted: false,
      transitionOut: 'none',
      durationSec: 5,
      sourceNodeId: 'n2',
    },
  ],
  audio: [],
  music: [
    {
      id: 'm1',
      src: 'https://cdn.example.com/m.mp3',
      in: 0,
      out: 10,
      speed: 1,
      gain: 1,
      startSec: 0,
      durationSec: 10,
      sourceNodeId: 'n3',
    },
  ],
  totalDurationSec: 10,
}

function setup(options: { readonly failingPath?: string } = {}) {
  /** 每一次容器调用发生在哪个 step 里。 */
  const containerCalls: { path: string; step: string | null }[] = []
  const steps: string[] = []
  let currentStep: string | null = null

  const env: RenderEnv = {
    RENDER_CONTAINER: {
      idFromName: (name: string) => name,
      get: () => ({
        fetch: async (input: Request | string) => {
          const url = new URL(typeof input === 'string' ? input : input.url)
          containerCalls.push({ path: url.pathname, step: currentStep })
          if (url.pathname === options.failingPath)
            return Response.json(
              { error: `${'x'.repeat(5000)}Error initializing filter` },
              { status: 500 },
            )
          if (url.pathname === '/file') return new Response('bytes')
          return Response.json({ ok: true })
        },
      }),
    },
    RENDER_WORKFLOW: {} as RenderEnv['RENDER_WORKFLOW'],
    GENERATION_BUCKET: { put: vi.fn(async () => ({})) },
    INTERNAL_CALLBACK_URL: 'https://app.example.com/api/studio/render/callback',
    INTERNAL_CALLBACK_SECRET: 'secret',
    R2_PUBLIC_URL: 'https://cdn.example.com',
  }

  const step = {
    do: async (
      name: string,
      configOrCallback: unknown,
      maybeCallback?: () => Promise<unknown>,
    ) => {
      const callback = (maybeCallback ??
        configOrCallback) as () => Promise<unknown>
      steps.push(name)
      currentStep = name
      try {
        return await callback()
      } finally {
        currentStep = null
      }
    },
    sleep: async () => undefined,
  }

  // `env` 在运行时由引擎注入（类型上是 protected）。
  const workflow = Object.assign(new RenderVideoWorkflow(), { env })

  const run = (extra: Partial<RenderRunContext> = {}) =>
    workflow.run(
      {
        payload: {
          runId: 'run-1',
          jobId: 'job-1',
          userId: 'u1',
          plan: PLAN,
          ...extra,
        },
        timestamp: new Date(),
        instanceId: 'job-1',
      },
      step as never,
    )

  return { run, steps, containerCalls, env }
}

describe('RenderVideoWorkflow', () => {
  const callbacks: Record<string, unknown>[] = []

  beforeEach(() => {
    callbacks.length = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: RequestInit) => {
        callbacks.push(JSON.parse(String(init.body)))
        return new Response('{}')
      }),
    )
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('runs every file-producing container call inside one step', async () => {
    // 2026-09-28 线上实跑：下载在一台容器上、规格化换到另一台，盘上的素材没了。
    const { run, steps, containerCalls } = setup()

    await run()

    expect(steps).toEqual(['render', 'callback-result'])
    expect(containerCalls.every((call) => call.step === 'render')).toBe(true)
    expect(containerCalls.map((call) => call.path)).toEqual([
      '/download',
      '/download',
      '/download',
      '/run',
      '/run',
      '/run',
      '/run',
      '/file',
      '/file',
      '/cleanup',
    ])
  })

  it('reports progress and then the result', async () => {
    const { run } = setup()

    await run()

    expect(callbacks.map((body) => body.step)).toEqual([
      'download',
      'normalize',
      'compose',
      'encode',
      'poster',
      'upload',
    ])
    expect(callbacks.at(-1)).toMatchObject({
      kind: 'result',
      url: 'https://cdn.example.com/renders/project-1/job-1.mp4',
      thumbnailUrl: 'https://cdn.example.com/renders/project-1/job-1.jpg',
    })
  })
})

describe('RenderVideoWorkflow · server-chosen output and landing echo', () => {
  const callbacks: Record<string, unknown>[] = []

  beforeEach(() => {
    callbacks.length = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: RequestInit) => {
        callbacks.push(JSON.parse(String(init.body)))
        return new Response('{}')
      }),
    )
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('writes where the server said and hands the landing context back untouched', async () => {
    const { run, env } = setup()
    const landing = {
      draft: true,
      toCanvas: false,
      canvasProjectId: 'project-1',
      sourceNodeIds: ['n1', 'n2'],
      sourceLabel: '来自剪辑台 · cut',
    }

    await run({ outputKeyBase: 'renders/drafts/project-1/abc', landing })

    const keys = vi
      .mocked(env.GENERATION_BUCKET.put)
      .mock.calls.map((call) => call[0])
    expect(keys).toEqual([
      'renders/drafts/project-1/abc.mp4',
      'renders/drafts/project-1/abc.jpg',
    ])
    expect(callbacks.at(-1)).toMatchObject({
      kind: 'result',
      url: 'https://cdn.example.com/renders/drafts/project-1/abc.mp4',
      landing,
    })
  })

  it('keeps the old key and sends no landing for an old payload', async () => {
    const { run } = setup()

    await run()

    expect(callbacks.at(-1)).not.toHaveProperty('landing')
    expect(callbacks.at(-1)).toMatchObject({
      url: 'https://cdn.example.com/renders/project-1/job-1.mp4',
    })
  })
})

describe('RenderVideoWorkflow · 回调送不到', () => {
  const callbacks: Record<string, unknown>[] = []
  let status: number

  beforeEach(() => {
    callbacks.length = 0
    status = 200
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: RequestInit) => {
        callbacks.push(JSON.parse(String(init.body)))
        return new Response('{}', { status })
      }),
    )
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('成片已经渲好、应用没收下 → 这一步抛错交给引擎重送，⛔ 不报成渲染失败', async () => {
    status = 503
    const { run, steps } = setup()

    await expect(run()).rejects.toThrow('render callback rejected (503)')

    // 进度帧同样被拒，但没有拖垮渲染那一步。
    expect(steps).toEqual(['render', 'callback-result'])
    expect(callbacks.filter((body) => body.status === 'failed')).toEqual([])
  })

  it('渲染失败 → 单独一步报失败，原因不超过应用收得下的长度、保留末尾', async () => {
    const { run, steps } = setup({ failingPath: '/run' })

    await expect(run()).rejects.toThrow('Error initializing filter')

    expect(steps).toEqual(['render', 'callback-failure'])
    const { error } = callbacks.at(-1) as { error: string }
    expect(callbacks.at(-1)).toMatchObject({ kind: 'result', status: 'failed' })
    expect(error.length).toBeLessThanOrEqual(2000)
    expect(error).toMatch(/Error initializing filter$/)
  })
})
