import { beforeEach, describe, expect, it, vi } from 'vitest'

const auth = vi.hoisted(() => vi.fn<() => Promise<{ userId: string | null }>>())
vi.mock('@clerk/nextjs/server', () => ({ auth }))

import { RATE_LIMIT_CONFIGS } from '@/constants/config'
import {
  assertSameOrigin,
  guardUserRoute,
  limitViewer,
} from '@/lib/api-route-guard'

const SITE = 'https://www.example.com'
const ONCE = { limit: 1, windowSeconds: 30 }

function request(headers: Record<string, string> = {}, method = 'POST') {
  return new Request(`${SITE}/api/thing`, { method, headers })
}

beforeEach(() => {
  auth.mockResolvedValue({ userId: 'user_1' })
})

describe('assertSameOrigin', () => {
  it.each<[string, Record<string, string>]>([
    ['没带 Origin（手机 App、脚本）', {}],
    ['来自本站', { origin: SITE }],
    [
      '本站在代理后面，主机名看 x-forwarded-host',
      {
        origin: 'https://studio.example.com',
        host: 'internal:3000',
        'x-forwarded-host': 'studio.example.com',
      },
    ],
    [
      '本地开发带端口',
      { origin: 'http://localhost:3000', host: 'localhost:3000' },
    ],
  ])('放行：%s', (_name, headers) => {
    expect(() => assertSameOrigin(request(headers))).not.toThrow()
  })

  it.each([
    ['别的站', 'https://example.org'],
    ['同一个主域的另一个子域', 'https://cdn.example.com'],
    ['没有来源的页面', 'null'],
  ])('拒绝：%s', (_name, origin) => {
    expect(() => assertSameOrigin(request({ origin }))).toThrow(
      expect.objectContaining({
        errorCode: 'ORIGIN_NOT_ALLOWED',
        httpStatus: 403,
      }),
    )
  })
})

describe('limitViewer', () => {
  it('登录了按人限：一个人用完，不影响别人', async () => {
    const limited = (who: string) =>
      limitViewer(request(), 'GET /api/per-user', who, ONCE)

    expect((await limited('user_1')).response).toBeNull()
    expect((await limited('user_1')).response?.status).toBe(429)
    expect((await limited('user_2')).response).toBeNull()
  })

  it('路由没写上限就用默认值', async () => {
    const { headers } = await limitViewer(request(), 'GET /api/none', 'user_1')
    expect(headers).toEqual({
      'X-RateLimit-Limit': String(RATE_LIMIT_CONFIGS.signedInDefault.limit),
      'X-RateLimit-Remaining': String(
        RATE_LIMIT_CONFIGS.signedInDefault.limit - 1,
      ),
    })
  })

  it('没登录按 IP 限，不用路由给登录用户写的上限', async () => {
    const from = (ip: string) =>
      limitViewer(request({ 'x-real-ip': ip }), 'GET /api/open', null, ONCE)

    for (let i = 0; i < RATE_LIMIT_CONFIGS.anonymousRead.limit; i++) {
      expect((await from('203.0.113.7')).response).toBeNull()
    }
    expect((await from('203.0.113.7')).response?.status).toBe(429)
    expect((await from('203.0.113.8')).response).toBeNull()
  })

  it('超了回 429，带上多久后再试', async () => {
    await limitViewer(request(), 'GET /api/retry', 'user_1', ONCE)
    const { response } = await limitViewer(
      request(),
      'GET /api/retry',
      'user_1',
      ONCE,
    )
    expect(response?.headers.get('X-RateLimit-Limit')).toBe('1')
    expect(response?.headers.get('X-RateLimit-Remaining')).toBe('0')
    expect(response?.headers.get('Retry-After')).toBe('30')
    await expect(response?.json()).resolves.toMatchObject({
      success: false,
      errorCode: 'RATE_LIMIT_EXCEEDED',
    })
  })
})

describe('guardUserRoute', () => {
  const config = { routeName: 'POST /api/thing' }

  it('都过了就给出登录的人', async () => {
    await expect(guardUserRoute(request(), config)).resolves.toEqual({
      clerkId: 'user_1',
      response: null,
    })
  })

  it('没登录 401', async () => {
    auth.mockResolvedValue({ userId: null })
    const { response } = await guardUserRoute(request(), config)
    expect(response?.status).toBe(401)
  })

  it('写请求来自别的站 403', async () => {
    const { response } = await guardUserRoute(
      request({ origin: 'https://example.org' }),
      config,
    )
    expect(response?.status).toBe(403)
  })

  it('读请求不看来源', async () => {
    const { response } = await guardUserRoute(
      request({ origin: 'https://example.org' }, 'GET'),
      config,
    )
    expect(response).toBeNull()
  })

  it('超了 429', async () => {
    const once = { routeName: 'POST /api/once', rateLimit: ONCE }
    expect((await guardUserRoute(request(), once)).response).toBeNull()
    expect((await guardUserRoute(request(), once)).response?.status).toBe(429)
  })
})
