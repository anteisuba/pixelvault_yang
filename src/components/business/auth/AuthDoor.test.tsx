import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { renderWithApp } from '@/test/app-harness'
import { DESKTOP_WIDTH, setViewport } from '@/test/viewport'

import { AuthDoor } from './AuthDoor'

// ─── 边界：Clerk（登录服务）与 Next 路由 ───────────────────────────
// 真 `useEmailCodeAuth` 跑在中间，界面上每一步都是它真走出来的。

class FakeClerkError extends Error {
  errors: Array<{ code: string }>
  constructor(code: string) {
    super(code)
    this.errors = [{ code }]
  }
}

const clerk = vi.hoisted(() => ({
  lastAuthenticationStrategy: null as string | null,
  signIn: {
    create: vi.fn(),
    prepareFirstFactor: vi.fn(),
    attemptFirstFactor: vi.fn(),
    authenticateWithRedirect: vi.fn(),
  },
  signUp: {
    create: vi.fn(),
    prepareEmailAddressVerification: vi.fn(),
    attemptEmailAddressVerification: vi.fn(),
  },
  setActive: vi.fn(),
}))

vi.mock('@clerk/nextjs', () => ({
  useClerk: () => ({
    client: { lastAuthenticationStrategy: clerk.lastAuthenticationStrategy },
    buildAfterSignInUrl: () => '/zh/studio/image',
    buildAfterSignUpUrl: () => '/zh/studio/image',
  }),
  useSignIn: () => ({
    isLoaded: true,
    signIn: clerk.signIn,
    setActive: clerk.setActive,
  }),
  useSignUp: () => ({ isLoaded: true, signUp: clerk.signUp }),
}))
vi.mock('@clerk/nextjs/errors', () => ({
  isClerkAPIResponseError: (err: unknown) => err instanceof FakeClerkError,
}))
vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/navigation')>()),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}))

// jsdom 没有 Web Animations 和 ResizeObserver：门的动画只当播过了。
Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation
Element.prototype.getAnimations ??= () => []
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver

/** 一个由用例决定什么时候兑现的 Promise（看「转圈中」那一刻）。 */
function deferred<T = unknown>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

/** 自己一页的那扇门（`/sign-in`）；首页盖上来的是同一个组件。 */
function renderDoor() {
  return renderWithApp(<AuthDoor />)
}

/** 第一步写邮箱、按「继续」，走到验证码那一步。 */
async function toCodeStep(email = 'a@b.co') {
  const view = renderDoor()
  fireEvent.change(screen.getByLabelText('邮箱地址'), {
    target: { value: email },
  })
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '继续' }))
  })
  return view
}

const codeBox = () => screen.getByRole('textbox', { name: '6 位验证码' })
const typeCode = (value: string) =>
  fireEvent.change(codeBox(), { target: { value } })
const title = () => screen.getByRole('heading', { level: 1 })

beforeEach(() => {
  vi.clearAllMocks()
  setViewport(DESKTOP_WIDTH)
  window.sessionStorage.clear()
  window.localStorage.clear()
  clerk.lastAuthenticationStrategy = null
  clerk.signIn.create.mockResolvedValue({
    supportedFirstFactors: [
      { strategy: 'email_code', emailAddressId: 'idn_1' },
    ],
  })
  clerk.signIn.prepareFirstFactor.mockResolvedValue({})
  clerk.signIn.authenticateWithRedirect.mockResolvedValue(undefined)
  clerk.setActive.mockResolvedValue(undefined)
})

afterAll(() => vi.unstubAllGlobals())

describe('AuthDoor — 第一步', () => {
  it('没来过的人：她问是哪位，三家加邮箱，⛔ 密码', () => {
    const { container } = renderDoor()
    expect(title()).toHaveTextContent('来啦，是哪位？')
    for (const name of ['Google', 'GitHub', 'Apple']) {
      expect(
        screen.getByRole('button', { name: `用 ${name} 继续` }),
      ).toBeInTheDocument()
    }
    expect(screen.getByLabelText('邮箱地址')).toHaveAttribute('type', 'email')
    expect(screen.queryByText('上次用的')).toBeNull()
    expect(container.querySelector('input[type="password"]')).toBeNull()
    expect(container.textContent).not.toMatch(/密码/)
  })

  it('上次用 GitHub：她认出来，GitHub 变成一颗大键、焦点就在上面', () => {
    clerk.lastAuthenticationStrategy = 'oauth_github'
    renderDoor()
    expect(title()).toHaveTextContent('是你呀，回来啦。')
    const github = screen.getByRole('button', { name: /GitHub/ })
    expect(github).toHaveTextContent('上次用的')
    expect(github).toHaveFocus()
    // 邮箱收成一颗键，点了才出框，焦点跟过去
    expect(screen.queryByLabelText('邮箱地址')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '邮箱' }))
    expect(screen.getByLabelText('邮箱地址')).toHaveFocus()
  })

  it('上次用邮箱：邮箱框排在最上面', () => {
    clerk.lastAuthenticationStrategy = 'email_code'
    renderDoor()
    expect(screen.getByText('还是用邮箱收验证码。')).toBeInTheDocument()
    const google = screen.getByRole('button', { name: '用 Google 继续' })
    expect(
      screen.getByLabelText('邮箱地址').compareDocumentPosition(google) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
  })

  it('按下一家：去那一家，读屏听得到，别的键锁住', async () => {
    renderDoor()
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '用 Apple 继续' }))
    })
    expect(clerk.signIn.authenticateWithRedirect).toHaveBeenCalledWith(
      expect.objectContaining({ strategy: 'oauth_apple' }),
    )
    expect(screen.getByText('正在前往 Apple…')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Apple/ })).toBeEnabled()
    expect(screen.getByRole('button', { name: /Google/ })).toBeDisabled()
  })

  it('发码的时候「继续」键转圈', async () => {
    const sending = deferred()
    clerk.signIn.create.mockReturnValue(sending.promise)
    renderDoor()
    fireEvent.change(screen.getByLabelText('邮箱地址'), {
      target: { value: 'a@b.co' },
    })
    fireEvent.click(screen.getByRole('button', { name: '继续' }))
    expect(
      screen.getByRole('button', { name: '正在发送验证码…' }),
    ).toHaveAttribute('aria-busy', 'true')
    await act(async () => sending.resolve({ supportedFirstFactors: [] }))
  })

  it('邮箱没写完：框下面一行字，焦点回到框里', () => {
    renderDoor()
    const mail = screen.getByLabelText('邮箱地址')
    fireEvent.change(mail, { target: { value: 'a@' } })
    fireEvent.click(screen.getByRole('button', { name: '继续' }))
    expect(screen.getByText('邮箱好像没写完，再看一眼')).toBeInTheDocument()
    expect(mail).toHaveAttribute('aria-invalid', 'true')
    expect(mail).toHaveFocus()
  })
})

describe('AuthDoor — 验证码那一步', () => {
  it('说清楚发到哪儿，「换邮箱」回去时地址还在', async () => {
    await toCodeStep('a@b.co')
    expect(title()).toHaveTextContent('看一眼邮箱。')
    expect(
      screen.getByRole('heading', { level: 2, name: /验证码已发到 a@b.co/ }),
    ).toBeInTheDocument()
    expect(codeBox()).toHaveFocus()

    fireEvent.click(screen.getByRole('button', { name: '换邮箱' }))
    expect(screen.getByLabelText('邮箱地址')).toHaveValue('a@b.co')
  })

  it('倒计时走完才能重发，重发了说一声', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      await toCodeStep()
      expect(screen.getByText(/60 秒后可以重发/)).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: '重新发送' })).toBeNull()
      for (let i = 0; i < 60; i += 1) {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(1000)
        })
      }
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: '重新发送' }))
      })
      // 第一次发码 + 重发一次。
      expect(clerk.signIn.prepareFirstFactor).toHaveBeenCalledTimes(2)
      expect(screen.getByText('验证码已重新发到 a@b.co')).toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  it('填满自己提交，没有「验证」键；通过了她请你进来', async () => {
    const verifying = deferred<{ status: string; createdSessionId: string }>()
    clerk.signIn.attemptFirstFactor.mockReturnValue(verifying.promise)
    await toCodeStep()
    expect(screen.queryByRole('button', { name: /验证/ })).toBeNull()

    typeCode('123456')
    expect(clerk.signIn.attemptFirstFactor).toHaveBeenCalledWith({
      strategy: 'email_code',
      code: '123456',
    })
    expect(screen.getByRole('alert')).toHaveTextContent('正在核对…')
    expect(codeBox()).toHaveAttribute('readonly')

    await act(async () =>
      verifying.resolve({ status: 'complete', createdSessionId: 'sess_1' }),
    )
    expect(clerk.setActive).toHaveBeenCalledWith({ session: 'sess_1' })
    expect(title()).toHaveTextContent('请进。')
    expect(title()).toHaveFocus()
  })

  it('码不对：一行红字、清空重输、焦点还在格子里', async () => {
    clerk.signIn.attemptFirstFactor.mockRejectedValue(
      new FakeClerkError('form_code_incorrect'),
    )
    await toCodeStep()
    await act(async () => typeCode('000000'))

    expect(screen.getByRole('alert')).toHaveTextContent('验证码不对，再试一次')
    expect(codeBox()).toHaveAttribute('aria-invalid', 'true')
    expect(codeBox()).toHaveValue('')
    expect(codeBox()).toHaveFocus()
  })
})

describe('AuthDoor — 隐私提示', () => {
  it('没答过就在门板里问一次，答完收起', async () => {
    renderDoor()
    const ask = screen.getByRole('region', { name: '隐私提示' })
    fireEvent.click(within(ask).getAllByRole('button')[0]!)
    await waitFor(() =>
      expect(screen.queryByRole('region', { name: '隐私提示' })).toBeNull(),
    )
  })
})
