import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import type { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { API_ENDPOINTS } from '@/constants/config'
import { STUDIO_OPERATOR_HISTORY } from '@/constants/studio-assistant-operator'
import { STUDIO_SHELL_RAIL } from '@/constants/studio-shell'
import { SidebarProvider } from '@/components/ui/sidebar'
import { TooltipProvider } from '@/components/ui/tooltip'
import { setMobileDrawerOpen } from '@/hooks/use-mobile-drawer'
import {
  fakeServer,
  hydrateWithApp,
  message,
  renderWithApp,
} from '@/test/app-harness'
import type { AssistantConversationSummary } from '@/types/assistant-conversation'

import { MobileChatDrawer } from './MobileChatDrawer'
import { StudioConversationList } from './StudioConversationList'
import { StudioShellHistoryKey } from './StudioShellHistoryKeys'

const nav = vi.hoisted(() => ({
  isSignedIn: true as boolean | undefined,
  push: vi.fn(),
}))
vi.mock('@clerk/nextjs', () => ({
  useAuth: () => ({
    isLoaded: true,
    isSignedIn: nav.isSignedIn,
    userId: nav.isSignedIn ? 'user-a' : null,
  }),
  useUser: () => ({ user: null }),
  useClerk: () => ({ signOut: vi.fn() }),
}))
vi.mock('@/i18n/navigation', () => ({
  usePathname: () => '/gallery',
  useRouter: () => ({ push: nav.push, prefetch: vi.fn() }),
  Link: ({
    href,
    children,
    prefetch: _prefetch,
    replace: _replace,
    ...props
  }: {
    href: string
    children: React.ReactNode
    prefetch?: boolean
    replace?: boolean
  }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}))

const PAGE = STUDIO_OPERATOR_HISTORY.listLimit

/** 库里一共这么多段，标题「第 N 段」，越小越新。 */
function conversations(count: number): AssistantConversationSummary[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `c${index + 1}`,
    surface: 'IMAGE_STUDIO',
    projectId: null,
    title: `第 ${index + 1} 段`,
    updatedAt: new Date(Date.UTC(2026, 0, 31) - index * 60_000).toISOString(),
    messageCount: 2,
    operatorThread: true,
    workspaceKey: 'image-natural',
    chatCharacter: null,
    bench: null,
  }))
}

/** 假的列表接口：真的按页长、书签、搜索词回一页。 */
function pageOf(all: AssistantConversationSummary[], request: NextRequest) {
  const params = request.nextUrl.searchParams
  const q = params.get('q') ?? ''
  const matched = all.filter((item) => (item.title ?? '').includes(q))
  const start = Number(params.get('cursor') ?? 0)
  const end = start + Number(params.get('limit'))
  return Response.json({
    success: true,
    data: {
      items: matched.slice(start, end),
      nextCursor: end < matched.length ? String(end) : null,
    },
  })
}

/** 列表最底下那个哨兵进视野。 */
let scrollToEnd: () => void
class FakeIntersectionObserver {
  constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
    scrollToEnd = () => callback([{ isIntersecting: true }])
  }
  observe() {}
  disconnect() {}
}

const rows = () => screen.queryAllByTestId('operator-session-item')
const listRequests = (server: ReturnType<typeof fakeServer>) =>
  server.requests.filter(
    ({ path }) => path === API_ENDPOINTS.ASSISTANT_CONVERSATION,
  ).length

function openMenu() {
  renderWithApp(
    <TooltipProvider>
      <StudioShellHistoryKey />
    </TooltipProvider>,
  )
  fireEvent.pointerDown(screen.getByTestId('studio-shell-history'), {
    button: 0,
    ctrlKey: false,
    pointerType: 'mouse',
  })
}
const searchBox = () =>
  screen.getByRole('searchbox', { name: message('StudioShell.historySearch') })

beforeEach(() => {
  nav.isSignedIn = true
  nav.push.mockReset()
  setMobileDrawerOpen(false)
  vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver)
})
afterEach(() => vi.unstubAllGlobals())

describe('对话记录', () => {
  it('先摊最近十几段，「全部对话记录」放开之后往下滚能翻到最早那一段', async () => {
    const all = conversations(PAGE * 2 + 1)
    const server = fakeServer().on(
      'GET',
      API_ENDPOINTS.ASSISTANT_CONVERSATION,
      (request) => pageOf(all, request),
    )
    openMenu()
    await waitFor(() =>
      expect(rows()).toHaveLength(STUDIO_SHELL_RAIL.historyRecentLimit),
    )
    expect(listRequests(server)).toBe(1)

    fireEvent.click(screen.getByText(message('StudioShell.historyAll')))
    expect(rows()).toHaveLength(PAGE)

    act(() => scrollToEnd())
    await waitFor(() => expect(rows()).toHaveLength(PAGE * 2))
    act(() => scrollToEnd())
    await waitFor(() => expect(rows()).toHaveLength(all.length))
    expect(screen.getByText(`第 ${all.length} 段`)).toBeInTheDocument()
    expect(screen.getByText(message('Feedback.endOfList'))).toBeInTheDocument()

    fireEvent.click(screen.getByText(`第 ${all.length} 段`))
    expect(nav.push).toHaveBeenCalledWith(
      expect.stringContaining(`c${all.length}`),
    )
  })

  it('搜索问的是整份：不在最近那一页的也搜得到；真没有才说没有', async () => {
    const all = conversations(PAGE + 5)
    fakeServer().on('GET', API_ENDPOINTS.ASSISTANT_CONVERSATION, (request) =>
      pageOf(all, request),
    )
    openMenu()
    await waitFor(() => expect(rows().length).toBeGreaterThan(0))

    fireEvent.change(searchBox(), { target: { value: `第 ${all.length} 段` } })
    // 服务端还没答：⛔ 先说「没有」。
    expect(
      screen.queryByText(message('StudioShell.historyNoMatch')),
    ).not.toBeInTheDocument()
    await waitFor(() => expect(rows()).toHaveLength(1))
    expect(rows()[0]).toHaveTextContent(`第 ${all.length} 段`)

    fireEvent.change(searchBox(), { target: { value: '没聊过的事' } })
    expect(
      await screen.findByText(message('StudioShell.historyNoMatch')),
    ).toBeInTheDocument()
  })

  it('台上没开助手面板时，改名与删除直接写库，列表跟着变', async () => {
    const all = conversations(3)
    const server = fakeServer()
      .on('GET', API_ENDPOINTS.ASSISTANT_CONVERSATION, (request) =>
        pageOf(all, request),
      )
      .on('PATCH', `${API_ENDPOINTS.ASSISTANT_CONVERSATION}/:id`, () =>
        Response.json({ success: true, data: { title: '换个名字' } }),
      )
      .on('DELETE', `${API_ENDPOINTS.ASSISTANT_CONVERSATION}/:id`, () =>
        Response.json({ success: true, data: null }),
      )
    openMenu()
    await waitFor(() => expect(rows()).toHaveLength(3))

    fireEvent.keyDown(screen.getAllByTestId('operator-session-row')[0], {
      key: 'F2',
    })
    const input = screen.getByTestId('operator-session-rename-input')
    fireEvent.change(input, { target: { value: '换个名字' } })
    fireEvent.blur(input)
    await waitFor(() => expect(rows()[0]).toHaveTextContent('换个名字'))

    fireEvent.contextMenu(screen.getAllByTestId('operator-session-row')[1])
    fireEvent.click(await screen.findByTestId('operator-session-delete'))
    fireEvent.click(
      await screen.findByRole('button', {
        name: message('Feedback.deleteDialog.confirm'),
      }),
    )
    await waitFor(() =>
      expect(
        server.requests.filter(({ method }) => method !== 'GET'),
      ).toMatchObject([
        {
          method: 'PATCH',
          path: `${API_ENDPOINTS.ASSISTANT_CONVERSATION}/c1`,
        },
        {
          method: 'DELETE',
          path: `${API_ENDPOINTS.ASSISTANT_CONVERSATION}/c2`,
        },
      ]),
    )
    await waitFor(() =>
      expect(screen.queryByText('第 2 段')).not.toBeInTheDocument(),
    )
  })

  it('没拿到：灰块收掉，说一句中文、给重试；⛔ 服务端英文原话', async () => {
    const all = conversations(3)
    let broken = true
    fakeServer().on('GET', API_ENDPOINTS.ASSISTANT_CONVERSATION, (request) =>
      broken
        ? Response.json(
            { success: false, error: 'Internal server error' },
            { status: 500 },
          )
        : pageOf(all, request),
    )
    openMenu()
    const retry = await screen.findByRole('menuitem', {
      name: new RegExp(message('Feedback.batchFailed')),
    })
    expect(
      screen.queryByText(message('Feedback.loadingMore')),
    ).not.toBeInTheDocument()
    expect(document.body.textContent).not.toContain('Internal server error')

    broken = false
    fireEvent.click(retry)
    await waitFor(() => expect(rows()).toHaveLength(3))
    expect(retry).not.toBeInTheDocument()
  })
})

describe('没登录的访客', () => {
  beforeEach(() => {
    nav.isSignedIn = false
    window.history.replaceState(null, '', '/zh/gallery?sort=new')
  })
  const signInUrl = () => {
    const [to] = nav.push.mock.calls.at(-1) as [string]
    const url = new URL(to, window.location.origin)
    return [url.pathname, url.searchParams.get('redirect_url')]
  }

  it('手机抽屉：⛔ 去要对话记录，最底下是「登录」，登完回到这一页', async () => {
    const server = fakeServer()
    renderWithApp(<MobileChatDrawer />)
    act(() => setMobileDrawerOpen(true))

    expect(
      screen.queryByTestId('studio-mobile-drawer-history'),
    ).not.toBeInTheDocument()
    expect(
      screen.queryByTestId('studio-mobile-drawer-me'),
    ).not.toBeInTheDocument()
    fireEvent.click(
      screen.getByRole('button', { name: message('Navbar.signIn') }),
    )
    expect(signInUrl()).toEqual(['/sign-in', window.location.href])
    expect(server.requests).toEqual([])
  })

  it('电脑左栏：账号那一格是「登录」，⛔ 头像菜单', () => {
    const server = fakeServer()
    renderWithApp(
      <SidebarProvider>
        <StudioConversationList />
      </SidebarProvider>,
    )
    expect(screen.queryByTestId('studio-rail-account')).not.toBeInTheDocument()
    fireEvent.click(
      screen.getByRole('button', { name: message('Navbar.signIn') }),
    )
    expect(signInUrl()).toEqual(['/sign-in', window.location.href])
    expect(server.requests).toEqual([])
  })

  // 登录服务的脚本常比页面接管更早到：第一拍就知道没登录，服务端画的却是头像菜单。
  it('电脑左栏：登录态先到，接管时与服务端画的对得上，随后换成「登录」', () => {
    fakeServer()
    nav.isSignedIn = undefined
    const mismatches = hydrateWithApp(
      <SidebarProvider>
        <StudioConversationList />
      </SidebarProvider>,
      () => (nav.isSignedIn = false),
    )
    expect(mismatches).toEqual([])
    expect(
      screen.getByRole('button', { name: message('Navbar.signIn') }),
    ).toBeInTheDocument()
  })
})
