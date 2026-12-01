import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))

const mockLlm = vi.hoisted(() => vi.fn())
vi.mock('@/services/llm-text.service', () => ({
  llmTextCompletion: mockLlm,
}))

import { AI_ADAPTER_TYPES } from '@/constants/providers'
import { db } from '@/lib/db'
import { createTestUser, resetDatabase } from '@/test/int/db'

import {
  bumpCharacterChatCounters,
  hydrateCrossSessionCharacterMessages,
} from './character-chat-counters.service'
import {
  distillConversationEpisodeIfNeeded,
  readCharacterEpisodes,
} from './character-episodes.service'

const ASSISTANT = {
  route: {
    adapterType: AI_ADAPTER_TYPES.OPENAI,
    apiKey: 'sk-test',
    providerConfig: {},
  },
  modelId: 'gpt-6-luna',
} as unknown as Parameters<
  typeof distillConversationEpisodeIfNeeded
>[0]['assistant']

describe('跨会话连续感（真库）：累计计数 · 跨段补料 · Episode 懒收口', () => {
  beforeEach(async () => {
    await resetDatabase()
    mockLlm.mockReset()
  })

  it('累计计数不碰 updatedAt，且按角色隔离跨段补齐历史消息', async () => {
    const user = await createTestUser()
    const pinnedAt = new Date('2026-10-01T00:00:00.000Z')
    const card = await db.characterCard.create({
      data: { userId: user.id, name: '铃', updatedAt: pinnedAt },
    })

    let last = null
    for (let i = 0; i < 8; i += 1) {
      last = await bumpCharacterChatCounters({
        userId: user.id,
        cardId: card.id,
      })
    }
    expect(last).toEqual({
      userLines: 8,
      shouldLearn: true,
      shouldReflect: false,
    })

    const afterCard = await db.characterCard.findUniqueOrThrow({
      where: { id: card.id },
      select: { updatedAt: true },
    })
    expect(afterCard.updatedAt.getTime()).toBe(pinnedAt.getTime())

    await db.assistantConversation.create({
      data: {
        userId: user.id,
        surface: 'IMAGE_STUDIO',
        updatedAt: new Date('2026-11-28T10:00:00.000Z'),
        messages: [
          {
            kind: 'user',
            id: 'u1',
            text: '和铃聊的第一句',
            attachments: [],
            chatCharacterId: card.id,
          },
          { kind: 'message', id: 'm1', text: '铃的回复' },
        ],
      },
    })
    await db.assistantConversation.create({
      data: {
        userId: user.id,
        surface: 'IMAGE_STUDIO',
        updatedAt: new Date('2026-11-29T10:00:00.000Z'),
        messages: [
          {
            kind: 'user',
            id: 'o1',
            text: '别的角色的私聊',
            attachments: [],
            chatCharacterId: 'other-card',
          },
        ],
      },
    })

    const hydrated = await hydrateCrossSessionCharacterMessages({
      userId: user.id,
      cardId: card.id,
      currentMessages: [{ role: 'user', content: '今天继续' }],
      targetMessages: 10,
    })
    expect(hydrated.map((m) => m.content)).toEqual([
      '和铃聊的第一句',
      '铃的回复',
      '今天继续',
    ])
  })

  it('Episode 懒收口：少于 3 句跳过；达标时压缩落盘且不碰 updatedAt；已收口不重复调模型', async () => {
    const user = await createTestUser()
    const pinnedAt = new Date('2026-10-01T00:00:00.000Z')
    const card = await db.characterCard.create({
      data: { userId: user.id, name: '铃', updatedAt: pinnedAt },
    })

    const shortConv = await db.assistantConversation.create({
      data: {
        userId: user.id,
        surface: 'IMAGE_STUDIO',
        messages: [
          { kind: 'user', id: 's1', text: '嗨', attachments: [] },
          { kind: 'user', id: 's2', text: '走了', attachments: [] },
        ],
      },
    })
    expect(
      await distillConversationEpisodeIfNeeded({
        userId: user.id,
        cardId: card.id,
        characterName: '铃',
        conversationId: shortConv.id,
        assistant: ASSISTANT,
      }),
    ).toBeNull()
    expect(mockLlm).not.toHaveBeenCalled()

    const chatConv = await db.assistantConversation.create({
      data: {
        userId: user.id,
        surface: 'IMAGE_STUDIO',
        updatedAt: new Date('2026-11-30T12:00:00.000Z'),
        messages: [
          { kind: 'user', id: 'c1', text: '周末想画新 OC', attachments: [] },
          { kind: 'message', id: 'r1', text: '好呀什么主题' },
          { kind: 'user', id: 'c2', text: '雪夜咖啡馆', attachments: [] },
          { kind: 'message', id: 'r2', text: '听起来很暖' },
          { kind: 'user', id: 'c3', text: '周六一起定配色', attachments: [] },
        ],
      },
    })
    mockLlm.mockResolvedValueOnce(
      JSON.stringify({
        summary: '约定周六一起画雪夜咖啡馆主题的新 OC',
        aftermath: '很期待',
        openLoops: ['周六定配色'],
      }),
    )

    const ep = await distillConversationEpisodeIfNeeded({
      userId: user.id,
      cardId: card.id,
      characterName: '铃',
      conversationId: chatConv.id,
      assistant: ASSISTANT,
    })
    expect(ep).toEqual({
      conversationId: chatConv.id,
      day: '2026-11-30',
      summary: '约定周六一起画雪夜咖啡馆主题的新 OC',
      aftermath: '很期待',
      openLoops: ['周六定配色'],
    })
    expect(mockLlm).toHaveBeenCalledTimes(1)

    const reloaded = await db.characterCard.findUniqueOrThrow({
      where: { id: card.id },
      select: { extensions: true, updatedAt: true },
    })
    expect(reloaded.updatedAt.getTime()).toBe(pinnedAt.getTime())
    expect(readCharacterEpisodes(reloaded.extensions)).toEqual([ep])

    // 第二次调用直接去重跳过，不额外花模型调用。
    expect(
      await distillConversationEpisodeIfNeeded({
        userId: user.id,
        cardId: card.id,
        characterName: '铃',
        conversationId: chatConv.id,
        assistant: ASSISTANT,
      }),
    ).toBeNull()
    expect(mockLlm).toHaveBeenCalledTimes(1)
  })
})
