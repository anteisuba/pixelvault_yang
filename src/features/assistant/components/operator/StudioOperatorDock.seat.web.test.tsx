/**
 * 首页「她的话 + 输入框成一组居中 ↔ 输入框沉底」（owner 2026-12-24）：什么时候换位、
 * 换位途中输入框是不是同一个、空着时该不该摆话。真 Dock + 真面板，只假网络。
 */
import { act, fireEvent, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { API_ENDPOINTS } from '@/constants/config'
import { QUERY_KEYS } from '@/constants/query'
import {
  appendOperatorEntry,
  loadOperatorThread,
  requestOperatorAttachment,
  resetOperatorThread,
} from '@/hooks/use-studio-operator-store'
import { queryClient } from '@/lib/query-client'
import {
  DOCK_HOST,
  dockDraft,
  dockInput,
  fakeDockServer,
  renderDock,
  resetDockHost,
  settleDock,
  typeDockDraft,
} from '@/test/operator-dock'
import { DOCK_USER } from '@/test/operator-dock-user'
import { DESKTOP_WIDTH, setViewportWidth } from '@/test/viewport'

vi.mock('@clerk/nextjs', async () =>
  (await import('@/test/operator-dock-user')).clerkDockMock(),
)
vi.mock('@/i18n/navigation', () => ({
  usePathname: () => '/studio',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a>,
}))

const seat = () => screen.getByTestId('operator-body').dataset.seat
const say = (id: string, text: string) =>
  act(() =>
    appendOperatorEntry({ kind: 'user', id, text, attachments: [] } as never),
  )

beforeEach(() => {
  resetDockHost()
  resetOperatorThread()
  setViewportWidth(DESKTOP_WIDTH)
  fakeDockServer()
  DOCK_HOST.column = 'home'
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('首页空着', () => {
  it('她的话和输入框成一组居中：默认助手只有一行字，⛔ 头像', async () => {
    renderDock()
    await settleDock()
    expect(seat()).toBe('center')
    const empty = screen.getByTestId('operator-empty')
    expect(empty).toHaveTextContent('说你想要的画面。')
    expect(empty.querySelector('img, svg, [data-testid*="avatar"]')).toBeNull()
  })

  it('挂上的图长在输入框里头：框往下长，⛔ 摆在框外把它的上沿往下推', async () => {
    renderDock()
    await settleDock()
    act(() =>
      requestOperatorAttachment({
        id: 'image-1',
        kind: 'image',
        url: 'https://cdn.test/image-1.png',
        label: 'image-1',
      }),
    )
    expect(seat()).toBe('center')
    expect(
      within(screen.getByTestId('operator-input-area')).getByTestId(
        'operator-attachment-chip',
      ),
    ).toBeInTheDocument()
  })

  it('台旁边的窄栏照旧：头像 + 一句话，输入框在底部', async () => {
    DOCK_HOST.column = 'bench'
    renderDock()
    await settleDock()
    expect(seat()).toBe('bottom')
    expect(
      screen.getByTestId('operator-empty').children.length,
    ).toBeGreaterThan(2)
  })

  it('长开场白从头读：内容变高也 ⛔ 滚到末尾；有了对话才跟着滚到底', async () => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(private readonly notify: () => void) {}
        observe() {
          this.notify()
        }
        unobserve() {}
        disconnect() {}
      },
    )
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(900)
    renderDock()
    await settleDock()
    const thread = screen.getByTestId('operator-thread')
    expect(thread.scrollTop).toBe(0)
    say('user-1', '出一张橘猫')
    expect(thread.scrollTop).toBe(900)
  })
})

describe('换位', () => {
  it('发第一句、新对话、翻开旧对话、进台：输入框是同一个，草稿和焦点都在', async () => {
    const view = renderDock()
    await settleDock()
    const input = dockInput()

    say('user-1', '出一张橘猫')
    expect(seat()).toBe('bottom')
    typeDockDraft('还没写完的半句')

    act(() => resetOperatorThread())
    expect(seat()).toBe('center')
    expect(dockInput()).toBe(input)
    expect(document.activeElement).toBe(input)
    expect(dockDraft()).toBe('还没写完的半句')

    act(() =>
      loadOperatorThread({
        sessionId: 'conv-1',
        sessionSurface: 'IMAGE_STUDIO',
        history: [{ kind: 'message', id: 'message-1', text: '上次说到这儿。' }],
      }),
    )
    expect(seat()).toBe('bottom')
    expect(dockInput()).toBe(input)
    expect(document.activeElement).toBe(input)

    act(() => resetOperatorThread())
    DOCK_HOST.column = 'bench'
    view.rerender()
    expect(seat()).toBe('bottom')
    expect(dockInput()).toBe(input)
    expect(document.activeElement).toBe(input)
    expect(dockDraft()).toBe('还没写完的半句')
  })
})

describe('还不知道该说什么', () => {
  it('地址带着一段对话、还没载到：输入框已在底部、能打字、发不出去，⛔ 摆开场白', async () => {
    let arrive: (response: Response) => void = () => {}
    const server = fakeDockServer().on(
      'GET',
      API_ENDPOINTS.ASSISTANT_CONVERSATION,
      (request) =>
        request.nextUrl.searchParams.get('list')
          ? Response.json({
              success: true,
              data: { items: [], nextCursor: null },
            })
          : new Promise<Response>((resolve) => {
              arrive = resolve
            }),
    )
    // 每个账号一次页面加载只载回一次：换一个还没载过的。
    DOCK_USER.id = 'user-restoring'
    DOCK_HOST.restore = { id: 'conv-7' }
    renderDock()
    await settleDock()
    expect(seat()).toBe('bottom')
    expect(screen.getByTestId('chat-page-skeleton')).toBeInTheDocument()
    expect(screen.queryByTestId('operator-empty')).toBeNull()

    typeDockDraft('接着上次的')
    fireEvent.keyDown(dockInput(), { key: 'Enter' })
    expect(dockDraft()).toBe('接着上次的')
    expect(server.requests.some((request) => request.method === 'POST')).toBe(
      false,
    )

    const input = dockInput()
    await act(async () => {
      arrive(Response.json({ success: true, data: null }))
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    expect(screen.queryByTestId('chat-page-skeleton')).toBeNull()
    expect(seat()).toBe('center')
    expect(dockInput()).toBe(input)
  })

  it('人设还没读回来：⛔ 先摆默认那句再换成她的，读回来（哪怕失败）才摆', async () => {
    queryClient.removeQueries({ queryKey: QUERY_KEYS.assistantPersona })
    let arrive: (response: Response) => void = () => {}
    fakeDockServer().on(
      'GET',
      API_ENDPOINTS.ASSISTANT_PERSONA,
      () =>
        new Promise<Response>((resolve) => {
          arrive = resolve
        }),
    )
    renderDock()
    await settleDock()
    expect(seat()).toBe('center')
    expect(screen.queryByTestId('operator-empty')).toBeNull()
    expect(dockInput()).toBeInTheDocument()

    await act(async () => {
      arrive(Response.json({ success: true, data: null }))
    })
    expect(await screen.findByTestId('operator-empty')).toBeInTheDocument()
  })

  it('地址是台、台还没登记：线程空着什么都不画，输入框在、能打字', async () => {
    DOCK_HOST.column = 'bench'
    DOCK_HOST.benchExpected = true
    renderDock()
    await settleDock()
    expect(screen.queryByTestId('operator-empty')).toBeNull()
    expect(screen.queryByTestId('operator-greeting')).toBeNull()
    typeDockDraft('先写着')
    expect(dockDraft()).toBe('先写着')
  })
})
