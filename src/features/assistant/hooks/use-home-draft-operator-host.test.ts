// @vitest-environment jsdom
import { act } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { API_ENDPOINTS } from '@/constants/config'
import { AI_MODELS } from '@/constants/models'
import { AI_ADAPTER_TYPES } from '@/constants/providers'
import { useHomeDraftOperatorHost } from '@/features/assistant/hooks/use-home-draft-operator-host'
import { resetOperatorThread } from '@/hooks/use-studio-operator-store'
import { apiKeyRecord, runIdleTasksImmediately } from '@/test/api-keys'
import {
  fakeStudioServer,
  renderHookWithStudio,
  settle,
} from '@/test/studio-harness'

/**
 * 首页那份小配方：确认卡按「生成」要不要先弹配 key，看的是 `generationDraft.keySetup`。
 * 真工作台里跑（真表单、真 key 名单、真型号目录），只假网络。
 */
vi.mock('@clerk/nextjs', () => ({
  useAuth: () => ({
    isLoaded: true,
    isSignedIn: true,
    userId: `draft-user-${users.seq}`,
  }),
}))
vi.mock('next/navigation', () => ({
  usePathname: () => '/zh/studio',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('@/i18n/navigation', () => ({
  usePathname: () => '/studio',
  useRouter: () => ({ push: vi.fn() }),
}))

/** 每例换一个用户：key 名单按用户缓存。免费模型只在线上那个开关开着时才列出来。 */
const users = vi.hoisted(() => {
  vi.stubEnv('NEXT_PUBLIC_FF_COMFY_RUNNER', 'true')
  return { seq: 0 }
})

let listKeys: () => Promise<Response> | Response

async function renderDraft(modelId: string) {
  const view = renderHookWithStudio(() => useHomeDraftOperatorHost())
  await settle()
  act(() =>
    view.result.current.studio.dispatch({
      type: 'SET_OPTION_ID',
      payload: `workspace:${modelId}`,
    }),
  )
  await settle()
  return () => view.result.current.value.generationDraft?.keySetup
}

beforeEach(() => {
  users.seq += 1
  window.localStorage.clear()
  resetOperatorThread()
  runIdleTasksImmediately()
  listKeys = () => Response.json({ success: true, data: [] })
  fakeStudioServer().on('GET', API_ENDPOINTS.API_KEYS, () => listKeys())
})
afterEach(() => vi.unstubAllGlobals())

describe('首页小配方 · 要不要先配 key', () => {
  it('⭐ 免费模型：一把 key 都没有也直接出，⛔ 不弹配 key（填什么都会被说成无效）', async () => {
    const keySetup = await renderDraft(AI_MODELS.QWEN_IMAGE_21_RUNNER)
    expect(keySetup()).toBeNull()
  })

  it('自带 key 的模型没配过：按生成先就地配它那一家', async () => {
    const keySetup = await renderDraft(AI_MODELS.OPENAI_GPT_IMAGE_26_FLARE)
    expect(keySetup()).toMatchObject({
      modelId: AI_MODELS.OPENAI_GPT_IMAGE_26_FLARE,
      adapterType: AI_ADAPTER_TYPES.OPENAI,
    })
  })

  it('同一家已经有 key：直接出', async () => {
    listKeys = () =>
      Response.json({
        success: true,
        data: [
          apiKeyRecord({
            id: 'k-openai',
            modelId: AI_MODELS.OPENAI_GPT_IMAGE_26_FLARE,
            adapterType: AI_ADAPTER_TYPES.OPENAI,
          }),
        ],
      })
    const keySetup = await renderDraft(AI_MODELS.OPENAI_GPT_IMAGE_26_FLARE)
    expect(keySetup()).toBeNull()
  })

  it('key 名单还没回来 = 不知道，⛔ 当成没配', async () => {
    listKeys = () => new Promise<Response>(() => {})
    const keySetup = await renderDraft(AI_MODELS.OPENAI_GPT_IMAGE_26_FLARE)
    expect(keySetup()).toBeNull()
  })
})
