// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { ApiKeysResponse, UserApiKeyRecord } from '@/types'

const auth = vi.hoisted(() => ({
  isLoaded: true,
  isSignedIn: true as boolean | undefined,
  userId: 'user-1' as string | null,
}))
vi.mock('@clerk/nextjs', () => ({ useAuth: () => auth }))

// ⚠ `t` 必须是同一个引用：它在加载 effect 的依赖里，每次渲染换一个会反复重启加载。
const t = vi.hoisted(() => (key: string) => key)
vi.mock('next-intl', () => ({ useTranslations: () => t }))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

// 浏览器「空闲时」回调（真 `deferToIdle` 用它）：默认**同步**立刻跑；`manual` = 攒着，由用例放行。
const idle = vi.hoisted(() => ({
  mode: 'sync' as 'sync' | 'manual',
  pending: null as (() => void) | null,
  cancelled: 0,
}))
vi.stubGlobal('requestIdleCallback', (task: () => void) => {
  if (idle.mode === 'sync') task()
  else idle.pending = task
  return 1
})
vi.stubGlobal('cancelIdleCallback', () => {
  idle.cancelled += 1
  idle.pending = null
})

vi.mock('@/lib/api-client', () => ({
  listApiKeys: vi.fn(),
  createApiKey: vi.fn(),
  updateApiKey: vi.fn(),
  deleteApiKey: vi.fn(),
  verifyApiKey: vi.fn(),
}))

import { deleteApiKey, listApiKeys, verifyApiKey } from '@/lib/api-client'
import {
  AI_ADAPTER_TYPES,
  getDefaultProviderConfig,
} from '@/constants/providers'
import { requestApiKeysNow, useApiKeys } from './use-api-keys'

function keyRecord(id: string): UserApiKeyRecord {
  return {
    id,
    modelId: 'nai-diffusion-4-5-curated',
    adapterType: AI_ADAPTER_TYPES.NOVELAI,
    providerConfig: getDefaultProviderConfig(AI_ADAPTER_TYPES.NOVELAI),
    label: 'NovelAI',
    maskedKey: 'pst-…abcd',
    isActive: true,
    isDefault: false,
    createdAt: new Date('2026-10-01T00:00:00Z'),
  }
}

/** 一次手动放行的名单请求 —— 用来停在「请求在飞」那一刻断言。 */
function pendingList() {
  let resolve!: (response: ApiKeysResponse) => void
  vi.mocked(listApiKeys).mockReturnValueOnce(
    new Promise<ApiKeysResponse>((done) => {
      resolve = done
    }),
  )
  return (response: ApiKeysResponse) => resolve(response)
}

beforeEach(() => {
  idle.mode = 'sync'
  idle.pending = null
  idle.cancelled = 0
  vi.mocked(listApiKeys).mockReset()
  auth.isLoaded = true
  auth.isSignedIn = true
})

// ⚠ 名单缓存是模块级、按用户存的 —— 每个用例用自己的 userId，免得读到上一个的缓存。
describe('useApiKeys · hasLoaded（名单到没到）', () => {
  it('请求在飞时是 false（空名单 ≠ 没有 key），回来之后是 true', async () => {
    auth.userId = 'user-pending'
    const release = pendingList()
    const { result } = renderHook(() => useApiKeys())

    expect(result.current.keys).toEqual([])
    expect(result.current.hasLoaded).toBe(false)

    release({ success: true, data: [keyRecord('k-1')] })
    await waitFor(() => expect(result.current.hasLoaded).toBe(true))
    expect(result.current.keys).toHaveLength(1)
  })

  it('换了一个用户：上一位的名单不算，等这一位的回来', async () => {
    auth.userId = 'user-a'
    vi.mocked(listApiKeys).mockResolvedValueOnce({
      success: true,
      data: [keyRecord('k-a')],
    })
    const { result, rerender } = renderHook(() => useApiKeys())
    await waitFor(() => expect(result.current.hasLoaded).toBe(true))

    auth.userId = 'user-b'
    const release = pendingList()
    rerender()
    expect(result.current.hasLoaded).toBe(false)

    release({ success: true, data: [] })
    await waitFor(() => expect(result.current.hasLoaded).toBe(true))
    expect(result.current.keys).toEqual([])
  })

  it('请求失败：仍是 false —— 不知道，不是没有', async () => {
    auth.userId = 'user-failed'
    vi.mocked(listApiKeys).mockResolvedValueOnce({
      success: false,
      error: 'boom',
    })
    const { result } = renderHook(() => useApiKeys())
    // 原话 'boom' ⛔ 进界面：只给本地化的「加载失败」。
    await waitFor(() => expect(result.current.error).toBe('apiKeyLoadFailed'))
    expect(result.current.hasLoaded).toBe(false)
  })

  it('Clerk 还没认出人：false，也不发请求', () => {
    auth.isLoaded = false
    auth.userId = null
    const { result } = renderHook(() => useApiKeys())
    expect(result.current.hasLoaded).toBe(false)
    expect(listApiKeys).not.toHaveBeenCalled()
  })

  it('未登录：名单确定为空，true', () => {
    auth.isSignedIn = false
    auth.userId = null
    const { result } = renderHook(() => useApiKeys())
    expect(result.current.hasLoaded).toBe(true)
    expect(result.current.keys).toEqual([])
  })
})

// 两条入口（空闲 / `requestApiKeysNow`）汇到同一次加载：无论先后、同步异步，名单只拿一次。
describe('useApiKeys · 首次加载的两条入口', () => {
  const okList = () =>
    vi.mocked(listApiKeys).mockResolvedValue({ success: true, data: [] })

  it('⭐ 空闲回调同步触发：不抛（11-21 TDZ），只拿一次', async () => {
    auth.userId = 'user-idle-sync'
    okList()
    const { result } = renderHook(() => useApiKeys())
    await waitFor(() => expect(result.current.hasLoaded).toBe(true))
    expect(listApiKeys).toHaveBeenCalledTimes(1)
  })

  it('「现在就要」先于空闲：立刻拿、把空闲那条取消掉，之后空闲也不再拿', async () => {
    auth.userId = 'user-urgent-first'
    idle.mode = 'manual'
    okList()
    const { result } = renderHook(() => useApiKeys())
    expect(listApiKeys).not.toHaveBeenCalled()
    expect(idle.pending).not.toBeNull()

    requestApiKeysNow()
    await waitFor(() => expect(listApiKeys).toHaveBeenCalledTimes(1))
    expect(idle.cancelled).toBeGreaterThan(0)
    expect(idle.pending).toBeNull()
    await waitFor(() => expect(result.current.hasLoaded).toBe(true))
    expect(listApiKeys).toHaveBeenCalledTimes(1)
  })

  it('「现在就要」晚于空闲：空闲那条已经拿了，⛔ 第二次', async () => {
    auth.userId = 'user-idle-first'
    idle.mode = 'manual'
    okList()
    const { result } = renderHook(() => useApiKeys())
    const fire = idle.pending
    expect(fire).not.toBeNull()
    fire!()
    await waitFor(() => expect(listApiKeys).toHaveBeenCalledTimes(1))

    // 空闲那条已经拿了：这一喊只立了个旗，⛔ 再拿（旗留给下一次挂上，即下一例）。
    requestApiKeysNow()
    await waitFor(() => expect(result.current.hasLoaded).toBe(true))
    expect(listApiKeys).toHaveBeenCalledTimes(1)
  })

  it('挂上之前就喊过「现在就要」：不等空闲，直接拿一次', async () => {
    auth.userId = 'user-urgent-before-mount'
    idle.mode = 'manual'
    okList()
    requestApiKeysNow()
    const { result } = renderHook(() => useApiKeys())
    await waitFor(() => expect(listApiKeys).toHaveBeenCalledTimes(1))
    expect(idle.pending).toBeNull()
    await waitFor(() => expect(result.current.hasLoaded).toBe(true))
    expect(listApiKeys).toHaveBeenCalledTimes(1)
  })
})

describe('useApiKeys · 校验没过的原因', () => {
  async function withKey(id: string) {
    auth.userId = `user-${id}`
    vi.mocked(listApiKeys).mockResolvedValue({
      success: true,
      data: [keyRecord(id)],
    })
    const view = renderHook(() => useApiKeys())
    await waitFor(() => expect(view.result.current.hasLoaded).toBe(true))
    return view.result
  }

  it('没过：把服务端说的原因按 key 记下来，重新进页面还在', async () => {
    const result = await withKey('k-rejected')
    vi.mocked(verifyApiKey).mockResolvedValueOnce({
      success: true,
      data: { id: 'k-rejected', status: 'failed', error: 'HTTP 401' },
    })
    await act(() => result.current.verify('k-rejected'))

    expect(result.current.healthMap['k-rejected']).toBe('failed')
    expect(result.current.verifyErrorMap['k-rejected']).toBe('HTTP 401')
    expect(
      JSON.parse(localStorage.getItem('pixelvault:api-key-verify-error')!),
    ).toMatchObject({ 'k-rejected': 'HTTP 401' })
  })

  it('我们自己的接口没应声：记下来的是那句网络错误', async () => {
    const result = await withKey('k-offline')
    vi.mocked(verifyApiKey).mockResolvedValueOnce({
      success: false,
      error: 'Failed to fetch',
    })
    await act(() => result.current.verify('k-offline'))
    expect(result.current.verifyErrorMap['k-offline']).toBe('Failed to fetch')
  })

  it('再校验过了、或者删掉了：原因跟着抹掉', async () => {
    const result = await withKey('k-back')
    const fail = () =>
      vi.mocked(verifyApiKey).mockResolvedValueOnce({
        success: true,
        data: { id: 'k-back', status: 'failed', error: 'HTTP 403' },
      })
    fail()
    await act(() => result.current.verify('k-back'))
    vi.mocked(verifyApiKey).mockResolvedValueOnce({
      success: true,
      data: { id: 'k-back', status: 'available' },
    })
    await act(() => result.current.verify('k-back'))
    expect(result.current.verifyErrorMap).not.toHaveProperty('k-back')

    fail()
    await act(() => result.current.verify('k-back'))
    vi.mocked(deleteApiKey).mockResolvedValueOnce({ success: true })
    await act(() => result.current.remove('k-back'))
    expect(result.current.verifyErrorMap).not.toHaveProperty('k-back')
    expect(result.current.verifiedAtMap).not.toHaveProperty('k-back')
  })
})
