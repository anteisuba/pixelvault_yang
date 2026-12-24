import { fireEvent, screen, waitFor } from '@testing-library/react'
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

import { ROUTES } from '@/constants/routes'
import { message, renderWithApp } from '@/test/app-harness'
import { DESKTOP_WIDTH, setViewport } from '@/test/viewport'

import { HomeV6Door } from './HomeV6Door'
import { HomeV6Topbar } from './HomeV6Topbar'

// 边界：Clerk（登录态 + 门上那套流程）、路由跳转。门本身是真的。
const mockAuth = vi.hoisted(() => ({ isLoaded: true, isSignedIn: true }))
const push = vi.hoisted(() => vi.fn())

vi.mock('@clerk/nextjs', () => ({
  useAuth: () => mockAuth,
  useClerk: () => ({
    client: { lastAuthenticationStrategy: null },
    buildAfterSignInUrl: () => '/zh/studio/image',
    buildAfterSignUpUrl: () => '/zh/studio/image',
  }),
  useSignIn: () => ({ isLoaded: true, signIn: {}, setActive: vi.fn() }),
  useSignUp: () => ({ isLoaded: true, signUp: {} }),
  GoogleOneTap: () => null,
}))
vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/navigation')>()),
  useRouter: () => ({ push: vi.fn() }),
}))

vi.mock('@/i18n/navigation', () => ({
  usePathname: () => '/',
  useRouter: () => ({ push }),
  getPathname: ({ locale, href }: { locale: string; href: string }) =>
    `/${locale}${href}`,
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

beforeEach(() => push.mockClear())

// jsdom 没有 Web Animations：门的动画只当播过了。
Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation
Element.prototype.getAnimations ??= () => []

beforeAll(() => {
  setViewport(DESKTOP_WIDTH)
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
})
afterAll(() => vi.unstubAllGlobals())

function renderTopbar() {
  return renderWithApp(
    <HomeV6Door locale="zh">
      <HomeV6Topbar />
    </HomeV6Door>,
  )
}

/**
 * 首页顶栏**不承载应用壳的 chrome**（owner 2026-09-20）：没有齿轮、没有头像，
 * 右端有且只有一颗入口按钮，文案随登录态变。
 */
describe('HomeV6Topbar 浮岛胶囊：一颗门', () => {
  it('已登录：唯一的按钮是「进入工作台」', () => {
    mockAuth.isLoaded = true
    mockAuth.isSignedIn = true
    const { container } = renderTopbar()

    const buttons = container.querySelectorAll('header button')
    expect(buttons).toHaveLength(1)
    expect(buttons[0]?.textContent).toBe(message('Auth.enterStudio'))
    fireEvent.click(buttons[0]!)
    expect(push).toHaveBeenCalledWith(ROUTES.STUDIO_IMAGE)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('未登录：按「登录」门关上，浏览器返回门拉开，焦点回到那颗键', async () => {
    mockAuth.isLoaded = true
    mockAuth.isSignedIn = false
    const { container } = renderTopbar()

    const buttons = container.querySelectorAll<HTMLElement>('header button')
    expect(buttons).toHaveLength(1)
    expect(buttons[0]?.textContent).toBe(message('Auth.open'))

    buttons[0]!.focus()
    fireEvent.click(buttons[0]!)
    expect(screen.getByRole('dialog')).toHaveTextContent('是哪位？')
    expect(container.querySelector('.home-v6')).toHaveProperty('inert', true)
    expect(window.history.state).toEqual({ door: 1 })

    fireEvent.keyDown(document.body, { key: 'Escape' })
    await waitFor(() => expect(buttons[0]).toHaveFocus())
    expect(container.querySelector('.home-v6')).toHaveProperty('inert', false)
    expect(document.querySelector('.auth-door')).toHaveAttribute('data-off')
  })

  it('两态都没有设置入口、没有头像', () => {
    for (const signedIn of [true, false]) {
      mockAuth.isLoaded = true
      mockAuth.isSignedIn = signedIn
      const { container, unmount } = renderTopbar()

      expect(screen.queryByLabelText(message('Navbar.settings'))).toBeNull()
      expect(container.querySelector('.settings')).toBeNull()
      expect(container.querySelector('.avatar')).toBeNull()
      unmount()
    }
  })
})
