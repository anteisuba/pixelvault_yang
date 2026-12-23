// @vitest-environment jsdom
/**
 * 收藏一件（真 next-intl、真 api-client，只假网络与登录状态）：说清要不要、同一件在飞时
 * 不接第二下、没登录去登录页再回来、没做成说一句为什么。
 */
import { act } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { fakeServer, message, renderHookWithApp } from '@/test/app-harness'

import { useLike } from './use-like'

const session = vi.hoisted(() => ({ isSignedIn: true }))
const push = vi.hoisted(() => vi.fn())
const toastError = vi.hoisted(() => vi.fn())

vi.mock('@clerk/nextjs', () => ({ useAuth: () => session }))
vi.mock('@/i18n/navigation', () => ({ useRouter: () => ({ push }) }))
vi.mock('sonner', () => ({ toast: { error: toastError } }))

const SIGN_IN_AND_BACK = `/sign-in?redirect_url=${encodeURIComponent(
  'http://localhost:3000/zh/u/mika',
)}`

/** `/api/likes` 收到的每一句；`reply` 换掉回答。 */
function likesServer(
  reply: () => Response | Promise<Response> = () =>
    Response.json({ success: true, data: { liked: true, likeCount: 42 } }),
) {
  const sent: unknown[] = []
  fakeServer().on('POST', '/api/likes', async (request) => {
    sent.push(await request.json())
    return reply()
  })
  return sent
}

beforeEach(() => {
  vi.clearAllMocks()
  session.isSignedIn = true
  window.history.replaceState(null, '', '/zh/u/mika')
})

describe('useLike', () => {
  it('要就发 true、不要就发 false，落库后把数交回去', async () => {
    const sent = likesServer()
    const onSuccess = vi.fn()
    const { result } = renderHookWithApp(() => useLike(onSuccess))

    await act(async () => {
      expect(await result.current.toggle('gen-1', true)).toBe(true)
      expect(await result.current.toggle('gen-1', false)).toBe(true)
    })

    expect(sent).toEqual([
      { generationId: 'gen-1', liked: true },
      { generationId: 'gen-1', liked: false },
    ])
    expect(onSuccess).toHaveBeenCalledWith('gen-1', true, 42)
    expect(result.current.isPending).toBe(false)
  })

  it('同一件在飞时不接第二下', async () => {
    let release!: (response: Response) => void
    const sent = likesServer(
      () => new Promise((resolve) => (release = resolve)),
    )
    const { result } = renderHookWithApp(() => useLike())

    await act(async () => {
      for (let i = 0; i < 5; i += 1) void result.current.toggle('gen-1', true)
    })
    expect(sent).toHaveLength(1)
    expect(result.current.isPending).toBe(true)

    await act(async () =>
      release(
        Response.json({ success: true, data: { liked: true, likeCount: 1 } }),
      ),
    )
    expect(result.current.isPending).toBe(false)
  })

  it('没登录：不发请求，带着这一页的地址去登录', async () => {
    session.isSignedIn = false
    const sent = likesServer()
    const { result } = renderHookWithApp(() => useLike())

    await act(async () => {
      expect(await result.current.toggle('gen-1', true)).toBe(false)
    })

    expect(sent).toHaveLength(0)
    expect(push).toHaveBeenCalledWith(SIGN_IN_AND_BACK)
    expect(toastError).not.toHaveBeenCalled()
  })

  it('登录过期（服务端回 401）：一样去登录', async () => {
    likesServer(() =>
      Response.json(
        { success: false, error: 'Unauthorized', errorCode: 'UNAUTHORIZED' },
        { status: 401 },
      ),
    )
    const { result } = renderHookWithApp(() => useLike())

    await act(async () => {
      await result.current.toggle('gen-1', true)
    })

    expect(push).toHaveBeenCalledWith(SIGN_IN_AND_BACK)
  })

  it('没做成说一句为什么：断网说断网，说不清的说「没改成，再试一次」', async () => {
    const server = fakeServer().on('POST', '/api/likes', () =>
      Response.json({ success: false, error: 'boom' }, { status: 500 }),
    )
    const onSuccess = vi.fn()
    const { result } = renderHookWithApp(() => useLike(onSuccess))

    await act(async () => {
      expect(await result.current.toggle('gen-1', true)).toBe(false)
    })
    expect(toastError).toHaveBeenLastCalledWith(
      message('GalleryCard.likeFailed'),
    )

    server.goOffline()
    await act(async () => {
      await result.current.toggle('gen-1', true)
    })
    expect(toastError).toHaveBeenLastCalledWith(
      message('Errors.transport.network'),
    )
    expect(onSuccess).not.toHaveBeenCalled()
    expect(push).not.toHaveBeenCalled()
  })
})
