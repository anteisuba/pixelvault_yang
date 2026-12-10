import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))

import { db } from '@/lib/db'
import { createTestUser, resetDatabase } from '@/test/int/db'

import {
  loadAssistantLastTime,
  loadConversationLastMessageAt,
  renderAssistantLastTime,
} from './assistant-last-time.service'

/** 上次停在哪（第 3 批）——真库（L2a）：上一段对话、之后记下的偏好都是库里的行。 */
const LEFT_OFF_AT = new Date('2026-10-27T10:00:00.000Z')

async function setup() {
  const user = await createTestUser()
  const previous = await db.assistantConversation.create({
    data: {
      userId: user.id,
      surface: 'IMAGE_STUDIO',
      title: '逆光的猫',
      updatedAt: LEFT_OFF_AT,
      messages: [
        { kind: 'user', id: 'u1', text: '先这样', attachments: [] },
        { kind: 'user', id: 'u2', text: '手还是糊', attachments: [] },
        { kind: 'message', id: 'm1', text: '下次我只重画手那一块' },
        { kind: 'domainMark', id: 'd1', domain: 'image' },
      ],
    },
  })
  const memory = (text: string, createdAt: Date, extra: object = {}) =>
    db.assistantMemory.create({
      data: {
        userId: user.id,
        scope: 'GLOBAL',
        kind: 'PREFERENCE',
        source: 'ASSISTANT',
        text,
        createdAt,
        ...extra,
      },
    })
  await memory('偏好柔和逆光', new Date('2026-10-28T00:00:00.000Z'))
  // 停下之前就有的、创作者自己写的：都不算「从那以后新记下的」。
  await memory('早就知道的', new Date('2026-10-01T00:00:00.000Z'))
  await memory('自己写的', new Date('2026-10-28T00:00:00.000Z'), {
    source: 'CREATOR',
  })
  return { user, previous }
}

describe('上次停在哪（第 3 批，真库）', () => {
  beforeEach(resetDatabase)

  it('读上一段（不含这一段）最后的一问一答，和从那以后新记下的偏好', async () => {
    const { user, previous } = await setup()
    const now = await db.assistantConversation.create({
      data: {
        userId: user.id,
        surface: 'IMAGE_STUDIO',
        title: '这一段',
        messages: [{ kind: 'user', id: 'x', text: '新的', attachments: [] }],
      },
    })

    const lastTime = await loadAssistantLastTime(user.id, now.id)

    expect(lastTime).toEqual({
      conversationId: previous.id,
      title: '逆光的猫',
      day: '2026-10-27',
      updatedAt: '2026-10-27T10:00:00.000Z',
      lastAsked: '手还是糊',
      lastReply: '下次我只重画手那一块',
      newTaste: ['偏好柔和逆光'],
    })
  })

  it('按角色隔离：角色 A 只读和 A 的上一段且不混入全局口味；无角色不串读私聊', async () => {
    const { user, previous } = await setup()
    const chatA = await db.assistantConversation.create({
      data: {
        userId: user.id,
        surface: 'IMAGE_STUDIO',
        title: '和铃聊画画',
        updatedAt: new Date('2026-10-28T10:00:00.000Z'),
        messages: [
          {
            kind: 'user',
            id: 'a1',
            text: '周末一起画新 OC',
            attachments: [],
            chatCharacterId: 'card-a',
          },
          { kind: 'message', id: 'a2', text: '好呀，别又鸽了' },
        ],
        historySummary: [
          {
            through: 'fp-1',
            turns: 12,
            decisions: ['约定周末一起画新 OC'],
            preferences: [],
            openItems: ['还没定新 OC 发色'],
            names: [],
          },
        ],
      },
    })
    await db.assistantConversation.create({
      data: {
        userId: user.id,
        surface: 'IMAGE_STUDIO',
        title: '和另一个角色',
        updatedAt: new Date('2026-10-29T10:00:00.000Z'),
        messages: [
          {
            kind: 'user',
            id: 'b1',
            text: '这是角色 B 的私聊',
            attachments: [],
            chatCharacterId: 'card-b',
          },
        ],
      },
    })

    const forA = await loadAssistantLastTime(user.id, undefined, 'card-a')
    expect(forA).toEqual({
      conversationId: chatA.id,
      title: '和铃聊画画',
      day: '2026-10-28',
      updatedAt: '2026-10-28T10:00:00.000Z',
      lastAsked: '周末一起画新 OC',
      lastReply: '好呀，别又鸽了',
      summary: '约定周末一起画新 OC; Open: 还没定新 OC 发色',
      newTaste: [],
      isCharacterChat: true,
    })

    const forDefault = await loadAssistantLastTime(user.id, undefined, null)
    expect(forDefault?.conversationId).toBe(previous.id)
    expect(forDefault?.lastAsked).toBe('手还是糊')

    const ts = await loadConversationLastMessageAt(user.id, chatA.id)
    expect(ts?.toISOString()).toBe('2026-10-28T10:00:00.000Z')
    expect(await loadConversationLastMessageAt(user.id, undefined)).toBeNull()
  })

  it('没有上一段就当没有；别人的对话不算我的上一段', async () => {
    const lonely = await createTestUser()
    expect(await loadAssistantLastTime(lonely.id, undefined)).toBeNull()

    await setup()
    expect(await loadAssistantLastTime(lonely.id, undefined)).toBeNull()
  })

  it('读不出来（库报错）也当没有，⛔ 不抛', async () => {
    const { user } = await setup()
    // 让查询本身真报错：Postgres 的文本收不下 `\u0000`。
    expect(await loadAssistantLastTime(user.id, 'bad\u0000id')).toBeNull()
  })

  it('渲染：有内容才出这一段，并写明只提一次', async () => {
    const { user } = await setup()
    expect(renderAssistantLastTime(null)).toBe('')
    const text = renderAssistantLastTime(
      await loadAssistantLastTime(user.id, undefined),
    )
    expect(text).toContain('WHERE YOU LEFT OFF')
    expect(text).toContain('手还是糊')
    expect(text).toContain('偏好柔和逆光')
    expect(text).toContain('Never repeat it')
  })
})
