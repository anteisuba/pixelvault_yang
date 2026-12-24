import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  MOBILE_NAV_LAST_CHAT_STORAGE_KEY,
  MOBILE_NAV_LAST_TOOL_STORAGE_KEY,
  MOBILE_NAV_RETURN_STORAGE_KEY,
} from '@/constants/navigation'
import { setMobileDrawerOpen } from '@/hooks/use-mobile-drawer'

import { MobileShell } from './MobileShell'

const nav = vi.hoisted(() => ({
  pathname: '/library/assets',
  push: vi.fn(),
}))

vi.mock('@clerk/nextjs', () => ({
  useAuth: () => ({ userId: null }),
}))

vi.mock('next-intl', () => ({
  useTranslations: (namespace?: string) => (key: string) =>
    namespace ? `${namespace}:${key}` : key,
  useFormatter: () => ({
    dateTime: () => '12:00',
  }),
}))

vi.mock('@/i18n/navigation', () => ({
  usePathname: () => nav.pathname,
  useRouter: () => ({ push: nav.push }),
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

const setWindowHeight = (height: number) =>
  Object.defineProperty(window, 'innerHeight', {
    configurable: true,
    writable: true,
    value: height,
  })

const openDrawer = async () => {
  render(<MobileShell />)
  await act(async () => {
    setMobileDrawerOpen(true)
  })
}

const hrefsIn = (testId: string) =>
  [...screen.getByTestId(testId).querySelectorAll('a')].map((a) =>
    a.getAttribute('href'),
  )

beforeEach(() => {
  nav.pathname = '/library/assets'
  setWindowHeight(844)
  nav.push.mockReset()
  setMobileDrawerOpen(false)
  window.localStorage.clear()
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(
    new Response(
      JSON.stringify({ success: true, data: { items: [], nextCursor: null } }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    ),
  )
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('MobileShell 手机抽屉', () => {
  it('去处照桌面左栏的顺序排：对话 · 画廊 · 素材 · 提示词 · 角色；工作台收着、点开是七个台', async () => {
    await openDrawer()
    expect(hrefsIn('studio-mobile-drawer-nav')).toEqual([
      '/studio',
      '/gallery',
      '/library/assets',
      '/library/prompts',
      '/library/cards',
    ])
    expect(
      screen.getByTestId('studio-mobile-drawer-link-assets'),
    ).toHaveAttribute('aria-current', 'page')

    const studiosToggle = screen.getByTestId(
      'studio-mobile-drawer-studios-toggle',
    )
    expect(studiosToggle).toHaveAttribute('aria-expanded', 'false')

    fireEvent.click(studiosToggle)
    expect(studiosToggle).toHaveAttribute('aria-expanded', 'true')

    expect(hrefsIn('studio-mobile-drawer-studios-grid')).toEqual([
      '/studio/image',
      '/studio/image/tags',
      '/studio/lora',
      '/studio/audio',
      '/studio/video',
      '/studio/3d',
      '/studio/node',
    ])
    expect(screen.getByTestId('studio-mobile-drawer-me')).toHaveAttribute(
      'href',
      '/settings',
    )
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalled())
  })

  it('库默认就开着，五个库一点就到；收起后再打开抽屉又是开着的（⛔ 记开合）', async () => {
    await openDrawer()
    const toggle = () =>
      screen.getByTestId('studio-mobile-drawer-library-toggle')
    expect(toggle()).toHaveAttribute('aria-expanded', 'true')
    expect(hrefsIn('studio-mobile-drawer-library-grid')).toEqual([
      '/library/tutorials',
      '/library/lora',
      '/library/tavern',
      '/library/tags',
      '/library/voices',
    ])

    fireEvent.click(toggle())
    expect(toggle()).toHaveAttribute('aria-expanded', 'false')
    await act(async () => setMobileDrawerOpen(false))
    await waitFor(() =>
      expect(screen.queryByTestId('studio-mobile-drawer')).toBeNull(),
    )
    await act(async () => setMobileDrawerOpen(true))
    expect(toggle()).toHaveAttribute('aria-expanded', 'true')
  })

  it('667 高的屏上库先收着（历史要露得出三行），那一行写着在看哪个库', async () => {
    setWindowHeight(667)
    nav.pathname = '/library/tags'
    await openDrawer()
    const toggle = screen.getByTestId('studio-mobile-drawer-library-toggle')
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(toggle).toHaveTextContent('Navbar.links.tags')
    expect(
      screen.getByTestId('studio-mobile-drawer-library-tags'),
    ).toHaveAttribute('aria-current', 'page')
    // 人在库里不再算「我的」。
    expect(screen.getByTestId('studio-mobile-drawer-me')).not.toHaveAttribute(
      'aria-current',
    )
  })

  it('侧栏「对话」回到上次那段对话，没有记录才去开新的', async () => {
    window.localStorage.setItem(
      MOBILE_NAV_LAST_CHAT_STORAGE_KEY,
      '/studio/c/abc',
    )
    await act(async () => {
      setMobileDrawerOpen(true)
      render(<MobileShell />)
    })
    expect(
      screen.getByTestId('studio-mobile-drawer-link-chat'),
    ).toHaveAttribute('href', '/studio/c/abc')
  })

  it('页面上记下最近访问与最近对话', () => {
    nav.pathname = '/studio/c/abc'
    render(<MobileShell />)
    expect(window.localStorage.getItem(MOBILE_NAV_RETURN_STORAGE_KEY)).toBe(
      '/studio/c/abc',
    )
    expect(window.localStorage.getItem(MOBILE_NAV_LAST_CHAT_STORAGE_KEY)).toBe(
      '/studio/c/abc',
    )
  })
})

describe('MobileShell 工作台顶栏与侧栏打通', () => {
  it('工作台里点左上侧栏键：工作台自动展开、库让出地方，只高亮当前台（不误亮对话）', async () => {
    nav.pathname = '/studio/lora'
    render(<MobileShell />)

    expect(
      screen.getByRole('button', { name: 'MobileNav:switchTool' }).textContent,
    ).toContain('StudioTools.tools.lora.label')

    await act(async () => {
      fireEvent.click(screen.getByTestId('studio-mobile-drawer-trigger'))
    })

    expect(
      screen.getByTestId('studio-mobile-drawer-studios-toggle'),
    ).toHaveAttribute('aria-expanded', 'true')
    expect(
      screen.getByTestId('studio-mobile-drawer-library-toggle'),
    ).toHaveAttribute('aria-expanded', 'false')
    expect(
      screen.getByTestId('studio-mobile-drawer-studios-lora'),
    ).toHaveAttribute('aria-current', 'page')
    expect(
      screen.getByTestId('studio-mobile-drawer-link-chat'),
    ).not.toHaveAttribute('aria-current')
  })

  it('667 高的屏上，人在台里工作台也先收着（历史要露得出三行），那一行写着在哪个台', async () => {
    setWindowHeight(667)
    nav.pathname = '/studio/image'
    await openDrawer()
    const studios = screen.getByTestId('studio-mobile-drawer-studios-toggle')
    expect(studios).toHaveAttribute('aria-expanded', 'false')
    expect(studios).toHaveTextContent('StudioTools.tools.image.label')
    expect(
      screen.getByTestId('studio-mobile-drawer-library-toggle'),
    ).toHaveAttribute('aria-expanded', 'false')
  })

  it('工作台里点正中台名拉起换台面板（列出七个台并高亮当前台）', () => {
    window.localStorage.setItem(MOBILE_NAV_LAST_TOOL_STORAGE_KEY, 'video')
    nav.pathname = '/studio/image'
    render(<MobileShell />)
    fireEvent.click(
      screen.getByRole('button', { name: 'MobileNav:switchTool' }),
    )

    const panel = screen.getByRole('dialog', { name: 'MobileNav:switchTool' })
    expect(
      screen.queryByRole('textbox', { name: 'MobileNav:quickPlaceholder' }),
    ).toBeNull()
    expect(panel.querySelectorAll('li a')).toHaveLength(7)
    expect(panel.querySelector('a[href="/studio/image"]')).toHaveAttribute(
      'aria-current',
      'page',
    )
  })
})
