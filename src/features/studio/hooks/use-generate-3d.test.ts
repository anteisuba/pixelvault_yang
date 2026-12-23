// @vitest-environment jsdom
import { act } from '@testing-library/react'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { API_ENDPOINTS, GENERATION_POLL } from '@/constants/config'
import { GENERATION_ERROR_CODES } from '@/constants/generation-errors'
import { AI_MODELS } from '@/constants/models'
import {
  fakeServer,
  message as text,
  renderHookWithApp,
} from '@/test/app-harness'
import type { Generate3DRequest } from '@/types'

import { useGenerate3D } from './use-generate-3d'

const auth = vi.hoisted(() => ({ userId: 'user-0', n: 0 }))
vi.mock('@clerk/nextjs', () => ({
  useAuth: () => ({ isLoaded: true, isSignedIn: true, userId: auth.userId }),
}))
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}))

const T = (key: string) => text(`Model3DGenerate.${key}`)
const ok = (data: unknown) => Response.json({ success: true, data })
const refused = (errorCode: string, status: number) =>
  Response.json({ success: false, error: 'x', errorCode }, { status })

const POLL_MS = 6_000
const REQUEST: Generate3DRequest = {
  modelId: AI_MODELS.RODIN_GEN_2_5,
  prompt: 'A ceramic vase',
}
const model = (id: string) => ({
  id,
  outputType: 'MODEL_3D',
  modelUrl: `https://cdn.test/${id}.glb`,
})
const running = () => ok({ jobId: 'job-1', status: 'IN_PROGRESS' })
const done = (id = 'gen-1') =>
  ok({ jobId: 'job-1', status: 'COMPLETED', generation: model(id) })

let server: ReturnType<typeof fakeServer>
let submit: () => Response | Promise<Response>
let status: () => Response
let cancel: () => Response
const count = (method: string, path: string) =>
  server.requests.filter((r) => r.method === method && r.path === path).length

beforeEach(() => {
  auth.n += 1
  auth.userId = `user-${auth.n}`
  vi.useFakeTimers()
  submit = () => ok({ jobId: 'job-1', requestId: 'job-1' })
  status = running
  cancel = () => ok({ jobId: 'job-1', status: 'CANCELLED' })
  server = fakeServer()
    .on('POST', API_ENDPOINTS.GENERATE_3D, () => submit())
    .on('GET', API_ENDPOINTS.GENERATE_3D_STATUS, () => status())
    .on('POST', API_ENDPOINTS.GENERATE_3D_CANCEL, () => cancel())
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

const advance = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
async function mount(showLastMesh = true) {
  const view = renderHookWithApp(() => useGenerate3D({ showLastMesh }))
  await advance(0)
  return view
}
async function start(
  view: Awaited<ReturnType<typeof mount>>,
  request: Generate3DRequest = REQUEST,
) {
  await act(async () => {
    void view.result.current.generate(request)
    await vi.advanceTimersByTimeAsync(0)
  })
}

describe('useGenerate3D', () => {
  it('查进度一直查不到 ⛔ 报失败：照样在等，查到了就出来', async () => {
    const view = await mount()
    await start(view)
    status = () => refused('INTERNAL_ERROR', 500)
    await advance(POLL_MS + 8_000)
    expect(view.result.current).toMatchObject({
      isGenerating: true,
      error: null,
    })

    status = done
    await advance(GENERATION_POLL.BACKOFF_MAX_MS)
    expect(view.result.current).toMatchObject({
      isGenerating: false,
      generatedGeneration: { id: 'gen-1' },
    })
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('一直问不到：台面放开、说还在后台，之后出完了照样放上来', async () => {
    const view = await mount()
    await start(view)
    status = () => refused('INTERNAL_ERROR', 500)
    await advance(3 * 60_000)
    expect(view.result.current).toMatchObject({
      isGenerating: false,
      error: null,
    })
    expect(toast.info).toHaveBeenCalledWith(T('stillProcessing'))

    status = done
    await advance(GENERATION_POLL.BACKOFF_MAX_MS)
    expect(view.result.current.generatedGeneration).toMatchObject({
      id: 'gen-1',
    })
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('服务端说失败才报失败', async () => {
    const view = await mount()
    await start(view)
    status = () =>
      ok({
        jobId: 'job-1',
        status: 'FAILED',
        errorCode: GENERATION_ERROR_CODES.PROVIDER_TIMEOUT,
      })
    await advance(POLL_MS)
    expect(view.result.current).toMatchObject({
      isGenerating: false,
      error: text('Errors.generation.provider_timeout'),
    })
  })

  it('任务号还没到就点停：号一到就真停；之后还能再生成', async () => {
    let arrive: (response: Response) => void = () => {}
    submit = () =>
      new Promise<Response>((resolve) => {
        arrive = resolve
      })
    const view = await mount()
    await start(view)
    await act(async () => {
      await view.result.current.cancelRun()
    })
    expect(view.result.current.isGenerating).toBe(false)
    expect(count('POST', API_ENDPOINTS.GENERATE_3D_CANCEL)).toBe(0)

    arrive(ok({ jobId: 'job-1', requestId: 'job-1' }))
    await advance(0)
    expect(count('POST', API_ENDPOINTS.GENERATE_3D_CANCEL)).toBe(1)
    expect(view.result.current.isGenerating).toBe(false)

    submit = () => ok({ jobId: 'job-2', requestId: 'job-2' })
    await start(view)
    expect(view.result.current.isGenerating).toBe(true)
    expect(count('POST', API_ENDPOINTS.GENERATE_3D)).toBe(2)
  })

  it('停没停成：不说已停，任务照旧跟着', async () => {
    cancel = () => refused('INTERNAL_ERROR', 500)
    const view = await mount()
    await start(view)
    await act(async () => {
      expect(await view.result.current.cancelRun()).toBe(false)
    })
    expect(toast.error).toHaveBeenCalled()
    status = done
    await advance(POLL_MS)
    expect(view.result.current.generatedGeneration).toMatchObject({
      id: 'gen-1',
    })
  })

  it('没出完就离开再回来：接着看同一个，⛔ 再交一次', async () => {
    const first = await mount()
    await start(first)
    await advance(POLL_MS)
    first.unmount()

    const back = await mount()
    expect(back.result.current.isGenerating).toBe(true)
    expect(back.result.current.elapsedSeconds).toBe(POLL_MS / 1000)
    status = done
    await advance(POLL_MS)
    expect(back.result.current.generatedGeneration).toMatchObject({
      id: 'gen-1',
    })
    expect(count('POST', API_ENDPOINTS.GENERATE_3D)).toBe(1)
    back.unmount()

    // 出完的不再放回来（在素材库里）。
    const later = await mount()
    expect(later.result.current).toMatchObject({
      isGenerating: false,
      generatedGeneration: null,
    })
  })

  describe('先出白模再上贴图', () => {
    async function meshReady() {
      const view = await mount()
      await start(view, { ...REQUEST, rodinMeshFirst: true })
      status = () => done('mesh')
      await advance(POLL_MS)
      expect(view.result.current.generatedGeneration).toMatchObject({
        id: 'mesh',
      })
      return view
    }

    it('白模出好后刷新：还在台上，能接着上贴图；接着做了就只跟新的那个', async () => {
      const first = await meshReady()
      first.unmount()

      const back = await mount()
      expect(back.result.current).toMatchObject({
        isGenerating: false,
        generatedGeneration: { id: 'mesh' },
      })

      submit = () => ok({ jobId: 'job-2', requestId: 'job-2' })
      status = running
      await start(back, { ...REQUEST, parentGenerationId: 'mesh' })
      back.unmount()

      const again = await mount()
      expect(again.result.current.isGenerating).toBe(true)
      status = () => done('textured')
      await advance(POLL_MS)
      expect(again.result.current.generatedGeneration).toMatchObject({
        id: 'textured',
      })
    })

    it('从素材库点进来看别的模型：⛔ 拿上回的白模盖住它', async () => {
      const first = await meshReady()
      first.unmount()
      const other = await mount(false)
      expect(other.result.current.generatedGeneration).toBeNull()
    })

    it('换了来源图：上回的白模不再放回来', async () => {
      const first = await meshReady()
      act(() => first.result.current.reset())
      first.unmount()
      const back = await mount()
      expect(back.result.current.generatedGeneration).toBeNull()
    })
  })
})
