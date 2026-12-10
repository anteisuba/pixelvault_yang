import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))

const llmTextCompletionMock = vi.fn()

vi.mock('@/services/llm-text.service', () => ({
  llmTextCompletion: (...args: unknown[]) => llmTextCompletionMock(...args),
}))

import { ASSISTANT_AUTO_REVIEW_MARK } from '@/constants/assistant-operator'
import { formatMessageGap, timeContextFor } from '@/lib/memory-until'
import type { AssistantOperatorSnapshot } from '@/types/assistant-operator'

import {
  isHomeDraftActive,
  resolveDeterministicIntent,
  runTurnTriage,
  shouldProjectHomeDraft,
} from './assistant-triage.service'

const NOW = new Date('2026-12-01T17:35:00Z') // 2026-12-02 02:35 Asia/Tokyo

describe('时间与间隔感知（方案 B 切片 4）', () => {
  it('有效时区输出本地时刻与时段；缺时区不拿 UTC 错判成凌晨', () => {
    const tokyo = timeContextFor({
      timeZone: 'Asia/Tokyo',
      lastMessageAt: new Date(NOW.getTime() - 3 * 24 * 60 * 60 * 1000),
      now: NOW,
    })
    expect(tokyo.localClock).toBe('02:35')
    expect(tokyo.timeOfDay).toBe('late night')
    expect(tokyo.gapLabel).toBe('3 days ago')
    expect(tokyo.line).toBe(
      'TODAY: 2026-12-02 (Wednesday) · 02:35 (late night) · Last message: 3 days ago',
    )

    const noTz = timeContextFor({
      lastMessageAt: new Date(NOW.getTime() - 45 * 60 * 1000),
      now: NOW,
    })
    expect(noTz.localClock).toBeNull()
    expect(noTz.timeOfDay).toBeNull()
    expect(noTz.gapLabel).toBe('45 minutes ago')
    expect(noTz.line).toBe(
      'TODAY: 2026-12-01 (Tuesday) · Last message: 45 minutes ago',
    )
  })

  it('5 分钟内连续对话不刷 Last message；分钟/小时/天/周/月分档清晰', () => {
    expect(
      formatMessageGap(new Date(NOW.getTime() - 2 * 60 * 1000), NOW),
    ).toBeNull()
    expect(
      formatMessageGap(new Date(NOW.getTime() - 15 * 60 * 1000), NOW),
    ).toBe('15 minutes ago')
    expect(
      formatMessageGap(new Date(NOW.getTime() - 4 * 60 * 60 * 1000), NOW),
    ).toBe('4 hours ago')
    expect(
      formatMessageGap(new Date(NOW.getTime() - 14 * 24 * 60 * 60 * 1000), NOW),
    ).toBe('2 weeks ago')
    expect(
      formatMessageGap(new Date(NOW.getTime() - 62 * 24 * 60 * 60 * 1000), NOW),
    ).toBe('2 months ago')
  })
})

describe('首页草稿活跃度与 L3 按态投影判定（方案 B 切片 4）', () => {
  const emptyDraft = {
    prompt: '',
    negativePrompt: '',
    availableModels: [],
    specs: {
      aspectRatio: '1:1',
      resolution: 'auto',
      aspectRatioOptions: ['1:1', '16:9'],
      resolutionOptions: ['1K', '2K'],
    },
    count: { value: 1, options: [1, 2, 4] },
  } as unknown as AssistantOperatorSnapshot

  it('空草稿返回 false；有提示词 / 参考图 / 结果 / 明确清晰度返回 true', () => {
    expect(isHomeDraftActive(emptyDraft)).toBe(false)
    expect(isHomeDraftActive({ ...emptyDraft, prompt: 'a cat' })).toBe(true)
    expect(
      isHomeDraftActive({
        ...emptyDraft,
        references: {
          items: [{ id: 'r1', url: 'https://example.com/1.png' }],
          max: 4,
        },
      } as unknown as AssistantOperatorSnapshot),
    ).toBe(true)
    expect(
      isHomeDraftActive({
        ...emptyDraft,
        specs: { ...emptyDraft.specs!, resolution: '2K' },
      }),
    ).toBe(true)
  })

  it('纯 chat / lookup 且空草稿折叠；craft / mixed / 活跃草稿 / 自动复核展开', () => {
    expect(
      shouldProjectHomeDraft({
        intent: 'chat',
        draftActive: false,
        isAutoReview: false,
      }),
    ).toBe(false)
    expect(
      shouldProjectHomeDraft({
        intent: 'lookup',
        draftActive: false,
        isAutoReview: false,
      }),
    ).toBe(false)
    expect(
      shouldProjectHomeDraft({
        intent: 'craft',
        draftActive: false,
        isAutoReview: false,
      }),
    ).toBe(true)
    expect(
      shouldProjectHomeDraft({
        intent: 'mixed',
        draftActive: false,
        isAutoReview: false,
      }),
    ).toBe(true)
    expect(
      shouldProjectHomeDraft({
        intent: 'chat',
        draftActive: true,
        isAutoReview: false,
      }),
    ).toBe(true)
    expect(
      shouldProjectHomeDraft({
        intent: 'chat',
        draftActive: false,
        isAutoReview: false,
        fallbackWithAttachments: true,
      }),
    ).toBe(true)
  })

  it('工作台与自动复核确定性直通 craft，首页普通发言进入前哨', () => {
    expect(
      resolveDeterministicIntent({ isHome: false, latestUserText: '改 16:9' }),
    ).toBe('craft')
    expect(
      resolveDeterministicIntent({
        isHome: true,
        latestUserText: `${ASSISTANT_AUTO_REVIEW_MARK} 1/2`,
      }),
    ).toBe('craft')
    expect(
      resolveDeterministicIntent({ isHome: true, latestUserText: '今天好累' }),
    ).toBeNull()
  })
})

describe('runTurnTriage 编排（方案 B 切片 4）', () => {
  const baseAssistant = {
    route: {
      adapterType: 'openai',
      apiKey: 'sk-test',
      providerConfig: { label: 'OpenAI', baseUrl: 'https://api.openai.com' },
    },
    modelId: 'gpt-6-luna',
  } as unknown as Parameters<typeof runTurnTriage>[0]['assistant']

  beforeEach(() => {
    llmTextCompletionMock.mockReset()
  })

  it('具体工作台走确定性直通，零 LLM 调用', async () => {
    const res = await runTurnTriage({
      userId: 'u1',
      isHome: false,
      latestUserText: '把比例改成 16:9',
      messages: [{ role: 'user', content: '把比例改成 16:9' }],
      character: null,
      assistant: baseAssistant,
      signal: new AbortController().signal,
      save: true,
      hasActiveDraft: false,
      hasAttachments: false,
    })
    expect(res).toEqual({
      intent: 'craft',
      memoryQuery: '',
      mood: null,
      source: 'deterministic',
    })
    expect(llmTextCompletionMock).not.toHaveBeenCalled()
  })

  it('首页无角色调用轻量前哨，失败/超时优雅降级不抛错', async () => {
    llmTextCompletionMock.mockResolvedValueOnce(
      '{"intent":"lookup","memoryQuery":"上次收藏的厚涂画师"}',
    )
    const ok = await runTurnTriage({
      userId: 'u1',
      isHome: true,
      latestUserText: '帮我找下之前那个厚涂画师',
      messages: [{ role: 'user', content: '帮我找下之前那个厚涂画师' }],
      character: null,
      assistant: baseAssistant,
      signal: new AbortController().signal,
      save: true,
      hasActiveDraft: false,
      hasAttachments: false,
    })
    expect(ok).toEqual({
      intent: 'lookup',
      memoryQuery: '上次收藏的厚涂画师',
      mood: null,
      source: 'home',
    })

    llmTextCompletionMock.mockRejectedValueOnce(new Error('timeout'))
    const degraded = await runTurnTriage({
      userId: 'u1',
      isHome: true,
      latestUserText: '嗨',
      messages: [{ role: 'user', content: '嗨' }],
      character: null,
      assistant: baseAssistant,
      signal: new AbortController().signal,
      save: true,
      hasActiveDraft: false,
      hasAttachments: false,
    })
    expect(degraded).toEqual({
      intent: 'chat',
      memoryQuery: '',
      mood: null,
      source: 'fallback',
    })
  })
})
