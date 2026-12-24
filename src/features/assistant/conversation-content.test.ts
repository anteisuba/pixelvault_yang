import { describe, expect, it } from 'vitest'

import {
  pendingFromOperatorState,
  toStoredOperatorMessages,
} from '@/lib/studio-operator-history'
import type { StudioOperatorHistoryEntry } from '@/types/studio-operator-history'

import { sameConversationContent } from './conversation-content'

const ASKED: StudioOperatorHistoryEntry[] = [
  { kind: 'user', id: 'u1', text: '画一张雨夜的街', attachments: [] },
  { kind: 'message', id: 'a1', text: '要冷一点还是暖一点？' },
]
const MOVED: StudioOperatorHistoryEntry = {
  kind: 'domainMark',
  id: 'domain-1',
  domain: 'video',
}
/** 她还在等你答的那道题 —— 存的时候挂在最后一条消息上。 */
const UNANSWERED = pendingFromOperatorState(
  {
    questions: [
      {
        id: 'q1',
        header: '色温',
        question: '要冷一点还是暖一点？',
        multiSelect: false,
        allowOther: true,
        options: [
          { id: 'cold', label: '冷' },
          { id: 'warm', label: '暖' },
        ],
      },
    ],
  } as unknown as Parameters<typeof pendingFromOperatorState>[0],
  null,
)

describe('这一次保存算不算「用过这段对话」', () => {
  it('只是换了个台：不算', () => {
    expect(
      sameConversationContent(
        toStoredOperatorMessages(ASKED),
        toStoredOperatorMessages([...ASKED, MOVED]),
      ),
    ).toBe(true)
  })

  it('又说了一句：算', () => {
    expect(
      sameConversationContent(
        toStoredOperatorMessages(ASKED),
        toStoredOperatorMessages([
          ...ASKED,
          MOVED,
          { kind: 'user', id: 'u2', text: '冷一点', attachments: [] },
        ]),
      ),
    ).toBe(false)
  })

  it('改了以前的一条（撤了一步、换了一版回复）：算', () => {
    expect(
      sameConversationContent(
        toStoredOperatorMessages(ASKED),
        toStoredOperatorMessages([
          ASKED[0]!,
          { kind: 'message', id: 'a1', text: '换一版：偏冷的街。' },
        ]),
      ),
    ).toBe(false)
  })

  it('带着没答的反问换台（那一格跟着搬到新的最后一条）：不算', () => {
    expect(UNANSWERED).not.toBeNull()
    const before = toStoredOperatorMessages(ASKED, UNANSWERED)
    const after = toStoredOperatorMessages([...ASKED, MOVED], UNANSWERED)
    expect(before.at(-1)?.operatorPending).toBeDefined()
    expect(after.at(-1)?.operatorPending).toBeDefined()

    expect(sameConversationContent(before, after)).toBe(true)
  })

  it('库里取回来键的先后变了、空格子没了，内容一样：不算', () => {
    const after = toStoredOperatorMessages(ASKED).map((message) => ({
      ...message,
      createdAt: undefined,
    }))
    const before = after.map(({ createdAt: _gone, ...message }) => {
      void _gone
      return Object.fromEntries(
        Object.entries(message).reverse(),
      ) as unknown as (typeof after)[number]
    })
    expect(JSON.stringify(before)).not.toBe(JSON.stringify(after))

    expect(sameConversationContent(before, after)).toBe(true)
  })
})
