import { act, fireEvent, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { CANVAS_SHELL_SIDEBAR_ENTRY_ATTR } from '@/constants/canvas-shell'
import {
  resetCanvasShellPanelStore,
  useCanvasShellPanelHost,
} from '@/features/canvas/hooks'

import { SidebarProvider } from '@/components/ui/sidebar'
import { message as M, renderWithApp } from '@/test/app-harness'

import { AppSidebar } from './AppSidebar'

const auth = vi.hoisted(() => ({ isSignedIn: true }))
afterEach(() => {
  auth.isSignedIn = true
})
vi.mock('@clerk/nextjs', () => ({
  useUser: () => ({ isLoaded: true }),
  useAuth: () => ({
    isLoaded: true,
    isSignedIn: auth.isSignedIn,
    userId: auth.isSignedIn ? 'user-a' : null,
  }),
  useClerk: () => ({ signOut: vi.fn() }),
  SignedIn: ({ children }: { children: React.ReactNode }) =>
    auth.isSignedIn ? <>{children}</> : null,
  SignedOut: ({ children }: { children: React.ReactNode }) =>
    auth.isSignedIn ? null : <>{children}</>,
}))

// 只假网络：真 `useMyProfile` 去拉「我的资料」；`current = null` = 还没回来。
const mockProfile = vi.hoisted(() => ({
  current: { username: 'fulina', displayName: 'fulina', avatarUrl: null } as {
    username: string
    displayName: string
    avatarUrl: string | null
  } | null,
}))
const getMyProfileAPI = vi.hoisted(() => vi.fn())
vi.mock('@/lib/api-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api-client')>()),
  getMyProfileAPI,
}))
beforeEach(() => {
  getMyProfileAPI.mockImplementation(() =>
    mockProfile.current
      ? Promise.resolve({ success: true, data: mockProfile.current })
      : new Promise(() => {}),
  )
})

const mockPathname = vi.hoisted(() => ({ current: '/studio/image' }))
const push = vi.hoisted(() => vi.fn())

vi.mock('@/i18n/navigation', () => ({
  usePathname: () => mockPathname.current,
  useRouter: () => ({ push }),
  Link: ({
    href,
    children,
    ...props
  }: {
    href: string
    children: React.ReactNode
  }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}))

function renderSidebar() {
  return renderWithApp(
    <SidebarProvider>
      <AppSidebar />
    </SidebarProvider>,
  )
}

describe('AppSidebar 入口收口（D11 ④）', () => {
  it('顶端不再有头像 —— 只剩品牌与折叠钮', () => {
    mockProfile.current = {
      username: 'fulina',
      displayName: 'fulina',
      avatarUrl: null,
    }
    const { container } = renderSidebar()

    const header = container.querySelector('[data-slot="sidebar-header"]')
    expect(header?.querySelector('img')).toBeNull()
  })

  it('最底一行是账号入口：一颗真 button，点开菜单，⛔ 不是链接', () => {
    mockProfile.current = {
      username: 'fulina',
      displayName: 'fulina',
      avatarUrl: null,
    }
    const { container } = renderSidebar()

    const trigger = screen.getByLabelText(M('Navbar.account'))
    expect(trigger.tagName).toBe('BUTTON')
    expect(trigger.getAttribute('aria-haspopup')).toBe('menu')
    // 「设置」那一行收进了菜单，底部不再有第二个常驻入口。
    expect(
      container.querySelector(
        '[data-slot="sidebar-footer"] a[href^="/settings"]',
      ),
    ).toBeNull()
  })

  it('没登录时最底一行只有「登录」，带着这一页的地址去登录', () => {
    auth.isSignedIn = false
    renderSidebar()

    expect(screen.queryByLabelText(M('Navbar.account'))).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: M('Navbar.signIn') }))
    expect(push).toHaveBeenCalledWith(
      `/sign-in?${new URLSearchParams({ redirect_url: window.location.href })}`,
    )
  })

  it('引导锚点跟着搬到账号触发器上，⛔ 不留死锚点', () => {
    mockProfile.current = {
      username: 'fulina',
      displayName: 'fulina',
      avatarUrl: null,
    }
    const { container } = renderSidebar()

    const anchor = container.querySelector('[data-onboarding="apiKey"]')
    expect(anchor).not.toBeNull()
    expect(anchor).toBe(screen.getByLabelText(M('Navbar.account')))
  })

  it('「我的主页」的地址是静态的 /u/me —— username 由服务端解析', () => {
    mockProfile.current = {
      username: 'fulina',
      displayName: 'fulina',
      avatarUrl: null,
    }
    const { container } = renderSidebar()

    const item = container.querySelector(
      '[data-slot="sidebar-menu-button"][href="/u/me"]',
    )
    expect(item?.textContent).toContain(M('Navbar.links.profile'))
    // ⛔ 壳里不许再出现按 username 拼出来的地址。
    expect(container.querySelector('a[href="/u/fulina"]')).toBeNull()
  })

  it('username 还没回来也照常渲染 —— ⛔ 侧边栏不得当着用户的面回流', () => {
    mockProfile.current = null
    const { container } = renderSidebar()

    expect(
      container.querySelector(
        '[data-slot="sidebar-menu-button"][href="/u/me"]',
      ),
    ).not.toBeNull()
    expect(container.querySelector('a[href="/u/undefined"]')).toBeNull()
  })

  it('停在 /u/me 时「我的主页」是激活的，同段其它项不是', () => {
    mockProfile.current = {
      username: 'fulina',
      displayName: 'fulina',
      avatarUrl: null,
    }
    mockPathname.current = '/u/me'
    const { container } = renderSidebar()

    // 激活态成立的**前提**就是地址栏停在 /u/me —— `/u/me` 那条路由就地渲染、
    // ⛔ 不跳 `/u/<username>`，否则静态清单认不出那是不是「我的」。
    const profileItem = container.querySelector(
      '[data-slot="sidebar-menu-button"][href="/u/me"]',
    )
    expect(profileItem?.getAttribute('data-active')).toBe('true')

    const gallery = container.querySelector(
      '[data-slot="sidebar-menu-button"][href="/gallery"]',
    )
    expect(gallery?.getAttribute('data-active')).toBe('false')

    mockPathname.current = '/studio/image'
  })

  /**
   * 收起 40 档的命中区闸（owner 2026-09-20 真机：收起时「我的主页」点不动）。
   *
   * 根因是 shadcn 自带的：分组标题收起态只 `opacity-0` + `-mt-8`，仍然
   * `pointer-events: auto`，于是那块看不见的 28px 压在**上一组最后一项**身上
   * （实测重叠 24px）。⛔ jsdom 没有布局也没有 CSS，命中测试只能上真机；
   * 这里钉的是**原则**：收起态被藏起来的东西，一律不许还能接住鼠标。
   */
  it('收起态里看不见的东西一律不接鼠标', () => {
    mockProfile.current = {
      username: 'fulina',
      displayName: 'fulina',
      avatarUrl: null,
    }
    const { container } = renderSidebar()

    const label = container.querySelector(
      '[data-slot="sidebar-group-label"]',
    ) as HTMLElement | null
    expect(label?.className).toContain(
      'group-data-[collapsible=icon]:pointer-events-none',
    )

    // 同一个病扫一遍：收起态靠 opacity 藏起来的，都得一起收走命中区。
    const offenders = Array.from(container.querySelectorAll<HTMLElement>('*'))
      .filter((el) =>
        el.className
          ?.toString()
          .includes('group-data-[collapsible=icon]:opacity-0'),
      )
      .filter((el) => {
        const className = el.className.toString()
        return (
          !className.includes(
            'group-data-[collapsible=icon]:pointer-events-none',
          ) && !className.includes('pointer-events-none')
        )
      })
      .map((el) => el.getAttribute('data-slot') ?? el.tagName)
    expect(offenders).toEqual([])
  })

  it('账号行的三档底色只过渡颜色，且带 motion-reduce 降级', () => {
    mockProfile.current = {
      username: 'fulina',
      displayName: 'fulina',
      avatarUrl: null,
    }
    renderSidebar()

    const row = screen.getByLabelText(M('Navbar.account'))
    // 反极性三档：hover 往暗 → pressed / 菜单打开更暗（app-shell.md §5.1）。
    expect(row.className).toContain('hover:tint-hover')
    expect(row.className).toContain('active:bg-sidebar-accent-strong')
    expect(row.className).toContain(
      'data-[state=open]:bg-sidebar-accent-strong',
    )
    // ⛔ 只过渡颜色：动字重或尺寸这行就会抖。
    expect(row.className).toContain('transition-colors')
    expect(row.className).toContain('motion-reduce:transition-none')
  })

  /**
   * 收展动效（owner 2026-10-08 侧栏原型 v1）。jsdom 不跑 CSS，这里钉的是
   * **结构**：轨宽走弹簧；字是原地糊掉（还在 DOM 里），⛔ 不是 `display:none`；
   * 图标所在的按钮两档同尺寸同内距 —— 收展全程不动。
   */
  it('收起时字原地糊掉、图标不动，轨宽走弹簧', async () => {
    mockProfile.current = {
      username: 'fulina',
      displayName: 'fulina',
      avatarUrl: null,
    }
    const { container } = renderSidebar()

    // 默认收起（刷新后重新收起）。
    const rail = container.querySelector('[data-slot="sidebar"]')
    expect(rail?.getAttribute('data-collapsible')).toBe('icon')

    const gap = container.querySelector('[data-slot="sidebar-gap"]')
    const shell = container.querySelector('[data-slot="sidebar-container"]')
    for (const el of [gap, shell]) {
      expect(el?.className).toContain('duration-spring-expand')
      expect(el?.className).toContain('ease-spring-expand')
    }

    const button = container.querySelector<HTMLElement>(
      '[data-slot="sidebar-menu-button"][href="/gallery"]',
    )
    const className = button?.className ?? ''
    // 标签糊掉而不是藏掉。
    expect(className).toContain(
      'group-data-[collapsible=icon]:[&>span:last-child]:blur-xs',
    )
    expect(className).toContain(
      'group-data-[collapsible=icon]:[&>span:last-child]:opacity-0',
    )
    expect(className).not.toContain('[&>span:last-child]:hidden')
    // 图标不动：收起档不换尺寸、不换内距。
    expect(className).not.toContain('group-data-[collapsible=icon]:size-8')
    expect(className).not.toContain('group-data-[collapsible=icon]:p-0')
    expect(button?.querySelector('span')?.textContent).toBe(
      M('Navbar.links.gallery'),
    )

    // 段标题保留，收起时原地糊掉；那一行走弹簧收成细线（⛔ 不用 -mt-8 瞬间收走）。
    const label = container.querySelector<HTMLElement>(
      '[data-slot="sidebar-group-label"]',
    )
    expect(label?.className).toContain('group-data-[collapsible=icon]:blur-xs')
    expect(label?.className).not.toContain('-mt-8')
    const row = label?.parentElement
    expect(row?.className).toContain('group-data-[collapsible=icon]:h-3')
    expect(row?.className).toContain('ease-spring-expand')
    expect(
      row?.querySelector('[data-slot="sidebar-group-divider"]')?.className,
    ).toContain('group-data-[collapsible=icon]:opacity-100')

    // 账号名同样糊掉。
    const name = await within(
      screen.getByLabelText(M('Navbar.account')),
    ).findByText('fulina')
    expect(name.className).toContain('group-data-[collapsible=icon]:blur-xs')
  })

  it('⛔ 底部不读任何账户数字，也不挂红点 / 角标', () => {
    mockProfile.current = {
      username: 'fulina',
      displayName: 'fulina',
      avatarUrl: null,
    }
    renderSidebar()
  })
})

describe('AppSidebar · 画布子图标（owner 2026-10-08 画布换皮）', () => {
  function CanvasHost() {
    useCanvasShellPanelHost()
    return null
  }

  afterEach(() => {
    mockPathname.current = '/studio/image'
    act(() => resetCanvasShellPanelStore())
  })

  it('画布挂着、停在画布路由：「画布」下面长出六颗（原型四颗 + 角色 / 素材库，按顺序），点一颗开、再点收', () => {
    mockPathname.current = '/studio/node'
    renderWithApp(
      <SidebarProvider>
        <AppSidebar />
        <CanvasHost />
      </SidebarProvider>,
    )

    const group = screen.getByTestId('sidebar-canvas-entries')
    expect(
      within(group)
        .getAllByRole('button')
        .map((button) => button.getAttribute('aria-label')),
    ).toEqual([
      M('StudioNode.shell.panels.addNode'),
      M('StudioNode.shell.panels.nodes'),
      M('StudioNode.shell.panels.project'),
      M('StudioNode.shell.panels.history'),
      M('StudioNode.shell.panels.cards'),
      M('StudioNode.shell.panels.library'),
    ])

    const nodes = within(group).getByLabelText(
      M('StudioNode.shell.panels.nodes'),
    )
    const history = within(group).getByLabelText(
      M('StudioNode.shell.panels.history'),
    )
    expect(nodes.getAttribute('aria-pressed')).toBe('false')
    expect(nodes.getAttribute(CANVAS_SHELL_SIDEBAR_ENTRY_ATTR)).toBe('nodes')

    fireEvent.click(nodes)
    expect(nodes.getAttribute('aria-pressed')).toBe('true')

    fireEvent.click(history)
    expect(nodes.getAttribute('aria-pressed')).toBe('false')
    expect(history.getAttribute('aria-pressed')).toBe('true')

    fireEvent.click(history)
    expect(history.getAttribute('aria-pressed')).toBe('false')
  })

  it('子项装在一整块浅灰里，开着的那一个是白底 —— ⛔ 不借路由的激活白浮片', () => {
    mockPathname.current = '/studio/node'
    renderWithApp(
      <SidebarProvider>
        <AppSidebar />
        <CanvasHost />
      </SidebarProvider>,
    )

    const group = screen.getByTestId('sidebar-canvas-entries')
    const block = within(group).getByRole('group')
    expect(block.className).toContain('bg-sidebar-accent')

    const project = within(group).getByLabelText(
      M('StudioNode.shell.panels.project'),
    )
    // 每行带名字（展开时显示，收起时糊掉）。
    expect(project.textContent).toContain(M('StudioNode.shell.panels.project'))
    expect(project.className).not.toContain('bg-sidebar-active-surface')

    fireEvent.click(project)
    expect(project.className).toContain('bg-sidebar-active-surface')
    expect(project.getAttribute('data-active')).toBe('false')
  })

  it('画布没挂（或不在画布路由）就不长出来', () => {
    mockPathname.current = '/studio/node'
    const { unmount } = renderSidebar()
    expect(screen.queryByTestId('sidebar-canvas-entries')).toBeNull()
    unmount()

    mockPathname.current = '/studio/image'
    renderWithApp(
      <SidebarProvider>
        <AppSidebar />
        <CanvasHost />
      </SidebarProvider>,
    )
    expect(screen.queryByTestId('sidebar-canvas-entries')).toBeNull()
  })
})
