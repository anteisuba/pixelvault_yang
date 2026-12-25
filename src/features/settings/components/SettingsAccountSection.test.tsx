/** L2b：账号分区连真 api-client、真弹窗，只假网络与 Clerk。 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ROUTES } from '@/constants/routes'
import {
  fakeServer,
  hydrateWithApp,
  message,
  renderWithApp,
} from '@/test/app-harness'

import { SettingsAccountSection } from './SettingsAccountSection'

const EMAIL = 'Me@example.test'
const clerk = vi.hoisted(() => ({
  signOut: vi.fn(),
  user: null as { primaryEmailAddress: { emailAddress: string } } | null,
}))
vi.mock('@clerk/nextjs', () => ({
  useUser: () => ({ user: clerk.user }),
  useClerk: () => ({ signOut: clerk.signOut }),
}))
const toast = vi.hoisted(() => ({ error: vi.fn() }))
vi.mock('sonner', () => ({ toast }))

const text = (key: string) => message(`Settings.account.${key}`)

// 注销后整页回首页；jsdom 的真 `assign` 只报「Not implemented」（同 AccountMenu.test.tsx）。
const navigate = vi.fn()
const realLocation = window.location
beforeEach(() => {
  vi.clearAllMocks()
  clerk.user = { primaryEmailAddress: { emailAddress: EMAIL } }
  clerk.signOut.mockResolvedValue(undefined)
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: Object.assign(new URL(realLocation.href), { assign: navigate }),
  })
})
afterEach(() => {
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: realLocation,
  })
  vi.unstubAllGlobals()
})

function openCloseDialog() {
  fireEvent.click(screen.getByRole('button', { name: text('closeAction') }))
  const dialog = within(screen.getByRole('alertdialog'))
  return {
    dialog,
    input: dialog.getByRole('textbox'),
    confirm: dialog.getByRole('button', { name: text('closeDialog.confirm') }),
  }
}

describe('SettingsAccountSection', () => {
  it('⭐ 照着登录邮箱输对了才能按注销；注销后退出登录、回首页', async () => {
    const bodies: unknown[] = []
    fakeServer().on('DELETE', '/api/account', async (request) => {
      bodies.push(await request.json())
      return Response.json({ success: true, data: null })
    })
    // Clerk 那边的登录已经没了，退出时说找不到：照样回首页。
    clerk.signOut.mockRejectedValue(new Error('session not found'))
    renderWithApp(<SettingsAccountSection />)
    expect(screen.getByText(EMAIL)).toBeInTheDocument()

    const { input, confirm } = openCloseDialog()
    expect(confirm).toBeDisabled()
    fireEvent.change(input, { target: { value: 'someone@example.test' } })
    expect(confirm).toBeDisabled()
    fireEvent.change(input, { target: { value: 'me@example.test' } })
    expect(confirm).toBeEnabled()
    fireEvent.click(confirm)

    await waitFor(() => expect(navigate).toHaveBeenCalledWith(ROUTES.HOME))
    expect(bodies).toEqual([{ email: EMAIL }])
    expect(clerk.signOut).toHaveBeenCalledTimes(1)
  })

  it('没注销成：说一句原因，人还在这一页，可以再来', async () => {
    fakeServer().on('DELETE', '/api/account', () =>
      Response.json({ success: false }, { status: 500 }),
    )
    renderWithApp(<SettingsAccountSection />)

    const { input, confirm } = openCloseDialog()
    fireEvent.change(input, { target: { value: EMAIL } })
    fireEvent.click(confirm)

    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
    expect(navigate).not.toHaveBeenCalled()
    expect(clerk.signOut).not.toHaveBeenCalled()
    expect(
      screen.getByRole('button', { name: text('closeAction') }),
    ).toBeEnabled()
  })

  it('邮箱还没读到：注销键按不动', () => {
    clerk.user = null
    renderWithApp(<SettingsAccountSection />)

    expect(
      screen.getByRole('button', { name: text('closeAction') }),
    ).toBeDisabled()
  })

  it('导出：整份收完才存成文件；半路断了就说没导出成功', async () => {
    const saved: string[] = []
    vi.stubGlobal(
      'URL',
      class extends URL {
        static createObjectURL = () => 'blob:data'
        static revokeObjectURL = () => {}
      },
    )
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(function (this: HTMLAnchorElement) {
        saved.push(this.download)
      })
    const server = fakeServer().on(
      'GET',
      '/api/account/export',
      () =>
        new Response('{}', {
          headers: {
            'Content-Disposition': 'attachment; filename="antei-data-x.json"',
          },
        }),
    )
    renderWithApp(<SettingsAccountSection />)

    fireEvent.click(screen.getByRole('button', { name: text('exportAction') }))
    await screen.findByRole('button', { name: text('exported') })
    expect(saved).toEqual(['antei-data-x.json'])

    server.on(
      'GET',
      '/api/account/export',
      () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('{"works": ['))
              controller.error(new TypeError('network error'))
            },
          }),
        ),
    )
    fireEvent.click(
      await screen.findByRole('button', { name: text('exportAction') }),
    )
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
    expect(saved).toHaveLength(1)
    click.mockRestore()
  })

  it('登录信息比页面接管更早到：接管时与服务端画的对得上，随后出邮箱', () => {
    const { user } = clerk
    clerk.user = null
    const mismatches = hydrateWithApp(<SettingsAccountSection />, () => {
      clerk.user = user
    })
    expect(mismatches).toEqual([])
    expect(screen.getByText(EMAIL)).toBeInTheDocument()
  })
})
