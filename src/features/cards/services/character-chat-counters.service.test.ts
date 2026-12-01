import { describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))

import { CARD_EXTENSIONS } from '@/constants/cards'

import {
  advanceCharacterChatCounters,
  EMPTY_CHARACTER_CHAT_COUNTERS,
  readCharacterChatCounters,
} from './character-chat-counters.service'

describe('character-chat-counters', () => {
  it('reads stored counters and falls back to zeros on missing/bad data', () => {
    expect(readCharacterChatCounters(null)).toEqual(
      EMPTY_CHARACTER_CHAT_COUNTERS,
    )
    expect(
      readCharacterChatCounters({
        [CARD_EXTENSIONS.KEYS.chatCounters]: {
          userLines: 14,
          lastLearnAtLine: 8,
          lastReflectAtLine: 0,
        },
      }),
    ).toEqual({
      userLines: 14,
      lastLearnAtLine: 8,
      lastReflectAtLine: 0,
    })
  })

  it('triggers learn at 8/16 and reflect at 20 cumulatively across short sessions', () => {
    let counters = { ...EMPTY_CHARACTER_CHAT_COUNTERS }
    const learnAt: number[] = []
    const reflectAt: number[] = []

    for (let i = 1; i <= 25; i += 1) {
      const step = advanceCharacterChatCounters(counters)
      counters = step.next
      if (step.shouldLearn) learnAt.push(counters.userLines)
      if (step.shouldReflect) reflectAt.push(counters.userLines)
    }

    expect(learnAt).toEqual([8, 16, 24])
    expect(reflectAt).toEqual([20])
    expect(counters).toEqual({
      userLines: 25,
      lastLearnAtLine: 24,
      lastReflectAtLine: 20,
    })
  })
})
