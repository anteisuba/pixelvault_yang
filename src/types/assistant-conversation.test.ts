import { describe, expect, it } from 'vitest'

import {
  AssistantConversationMessageSchema,
  ListAssistantConversationsQuerySchema,
  SharedAssistantConversationMessageSchema,
  UpdateAssistantConversationRoundRequestSchema,
} from '@/types/assistant-conversation'

/**
 * `PATCH /api/assistant/conversation` 的**入口闸**（v2 §7.7，commit #13）。
 *
 * ⚠ 路由那三件事里的第二件就是这一张 schema —— 它拦得住的东西，service 里不必
 * 再判一次（⛔ 也别在 service 里重判：两份判据会分叉）。
 */
const VALID = {
  id: '11111111-2222-4333-8444-555555555555',
  workspaceKey: 'image-natural',
  roundIndex: 0,
  facts: ['参考图是冷蓝夜景'],
  decisions: ['用 16:9'],
  todos: [],
}

describe('UpdateAssistantConversationRoundRequestSchema', () => {
  it('收下三栏 + 会话 id + 轮次号', () => {
    expect(
      UpdateAssistantConversationRoundRequestSchema.safeParse(VALID).success,
    ).toBe(true)
  })

  it('非法 roundIndex 一律拒（负数 / 小数 / 非数）', () => {
    for (const roundIndex of [-1, 1.5, '0', null, undefined]) {
      expect(
        UpdateAssistantConversationRoundRequestSchema.safeParse({
          ...VALID,
          roundIndex,
        }).success,
      ).toBe(false)
    }
  })

  it('会话 id 必须是 uuid', () => {
    expect(
      UpdateAssistantConversationRoundRequestSchema.safeParse({
        ...VALID,
        id: 'not-a-uuid',
      }).success,
    ).toBe(false)
  })

  it('每栏最多 3 条、每条最多 60 字 —— 与协议那一份逐字同源', () => {
    expect(
      UpdateAssistantConversationRoundRequestSchema.safeParse({
        ...VALID,
        facts: ['一', '二', '三', '四'],
      }).success,
    ).toBe(false)
    expect(
      UpdateAssistantConversationRoundRequestSchema.safeParse({
        ...VALID,
        facts: ['长'.repeat(61)],
      }).success,
    ).toBe(false)
  })

  it('⛔ 不收 evidenceRefs / editedByUser —— 它们不是用户能改的东西', () => {
    const parsed = UpdateAssistantConversationRoundRequestSchema.safeParse({
      ...VALID,
      evidenceRefs: ['#e9'],
      editedByUser: false,
    })
    expect(parsed.success).toBe(true)
    expect(parsed.success && 'evidenceRefs' in parsed.data).toBe(false)
    expect(parsed.success && 'editedByUser' in parsed.data).toBe(false)
  })
})

describe('ListAssistantConversationsQuerySchema', () => {
  const id = '11111111-1111-4111-8111-111111111111'

  it('地址栏里的一页：页长转成数、书签拆成时间与编号、搜索词去掉两头空格', () => {
    expect(
      ListAssistantConversationsQuerySchema.parse({
        limit: '20',
        q: ' 冬装 ',
        cursor: `2026-12-01T00:00:00.123Z_${id}`,
      }),
    ).toEqual({
      limit: 20,
      q: '冬装',
      cursor: { updatedAt: new Date('2026-12-01T00:00:00.123Z'), id },
    })
  })

  it.each(['', id, `昨天_${id}`, '2026-12-01T00:00:00.123Z_1'])(
    '认不出的书签不收：%s',
    (cursor) => {
      expect(
        ListAssistantConversationsQuerySchema.safeParse({ cursor }).success,
      ).toBe(false)
    },
  )
})

describe('SharedAssistantConversationMessageSchema', () => {
  it('只留分享页画的那几格', () => {
    const stored = AssistantConversationMessageSchema.parse({
      id: 'm1',
      role: 'user',
      content: '照这张再来一版',
      createdAt: '2026-12-01T00:00:00.000Z',
      mediaReferences: [
        {
          id: 'ref-1',
          nodeId: 'node-1',
          source: 'canvas',
          kind: 'image',
          url: 'https://cdn.example.test/a.png',
          label: '图1',
        },
      ],
      researchRunId: 'run-1',
      workspaceKey: 'image-natural',
      chatCharacterId: '11111111-1111-4111-8111-111111111111',
      operator: { kind: 'user' },
    })

    expect(SharedAssistantConversationMessageSchema.parse(stored)).toEqual({
      id: 'm1',
      role: 'user',
      content: '照这张再来一版',
      createdAt: '2026-12-01T00:00:00.000Z',
      mediaReferences: [
        {
          id: 'ref-1',
          kind: 'image',
          url: 'https://cdn.example.test/a.png',
          label: '图1',
        },
      ],
    })
  })
})
