/**
 * 注销账号：邮箱对不上什么都不动；对得上先删 Clerk 的登录、再下线这边。
 * 登录 / 限流 / 坏 JSON 由 api-route-factory.test.ts 统一测。
 */
import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { parseJSON } from '@/test/api-helpers'

vi.mock('@/lib/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))
const steps = vi.hoisted(() => [] as string[])
const closeUserAccount = vi.hoisted(() => vi.fn())
vi.mock('@/services/user.service', () => ({
  closeUserAccount,
  allowsAccountClosing: () => true,
}))

const deleteUser = vi.fn()
// 要在 api-helpers 之后登记：那里的 Clerk 替身只有 `auth`，这条路由还要删人。
vi.doMock('@clerk/nextjs/server', () => ({
  auth: async () => ({ userId: 'clerk_me' }),
  clerkClient: async () => ({
    users: {
      getUser: async () => ({
        primaryEmailAddress: { emailAddress: 'Me@example.test' },
      }),
      deleteUser,
    },
  }),
}))
const { DELETE } = await import('./route')

function close(email: string) {
  return DELETE(
    new NextRequest('http://localhost:3000/api/account', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email }),
    }),
  )
}

beforeEach(() => {
  steps.length = 0
  deleteUser.mockImplementation(async (id: string) => {
    steps.push(`clerk:${id}`)
  })
  closeUserAccount.mockImplementation(async (id: string) => {
    steps.push(`here:${id}`)
  })
})

describe('DELETE /api/account', () => {
  it('deletes the sign-in first, then closes the account here', async () => {
    const response = await close('me@EXAMPLE.test')

    expect(response.status).toBe(200)
    expect(await parseJSON(response)).toEqual({ success: true, data: null })
    expect(steps).toEqual(['clerk:clerk_me', 'here:clerk_me'])
  })

  it('changes nothing when the typed email is not this account’s', async () => {
    const response = await close('someone@example.test')

    expect(response.status).toBe(400)
    expect(await parseJSON(response)).toMatchObject({
      success: false,
      i18nKey: 'errors.account.emailMismatch',
    })
    expect(steps).toEqual([])
  })

  it('changes nothing here when the sign-in could not be deleted', async () => {
    deleteUser.mockRejectedValue(
      Object.assign(new Error('Clerk is down'), { status: 503 }),
    )

    const response = await close('me@example.test')

    expect(response.status).toBe(500)
    expect(steps).toEqual([])
  })

  it('still succeeds when only our side failed: the webhook closes it again', async () => {
    closeUserAccount.mockRejectedValue(new Error('database is down'))

    const response = await close('me@example.test')

    expect(response.status).toBe(200)
    expect(steps).toEqual(['clerk:clerk_me'])
  })
})
