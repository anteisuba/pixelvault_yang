import { describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))

import { CARD_EXTENSIONS, CHARACTER_EPISODES } from '@/constants/cards'

import {
  episodeFromStorySummary,
  parseEpisodeDraft,
  readCharacterEpisodes,
  upsertEpisodeList,
  type CharacterEpisode,
} from './character-episodes.service'

describe('character-episodes pure helpers', () => {
  it('reads valid episodes and drops malformed items', () => {
    const episodes = readCharacterEpisodes({
      [CARD_EXTENSIONS.KEYS.episodes]: [
        {
          conversationId: 'c1',
          day: '2026-11-30',
          summary: '聊了新 OC 的设定',
          aftermath: '很开心',
          openLoops: ['周末试画立绘'],
        },
        { bad: true },
      ],
    })
    expect(episodes).toEqual([
      {
        conversationId: 'c1',
        day: '2026-11-30',
        summary: '聊了新 OC 的设定',
        aftermath: '很开心',
        openLoops: ['周末试画立绘'],
      },
    ])
  })

  it('dedupes by conversationId and enforces rolling keep limit', () => {
    let list: CharacterEpisode[] = []
    for (let i = 1; i <= CHARACTER_EPISODES.keep + 2; i += 1) {
      list = upsertEpisodeList(list, {
        conversationId: `c-${i}`,
        day: '2026-11-30',
        summary: `episode ${i}`,
      })
    }
    expect(list).toHaveLength(CHARACTER_EPISODES.keep)
    expect(list[0]?.conversationId).toBe('c-3')

    const updated = upsertEpisodeList(list, {
      conversationId: 'c-5',
      day: '2026-12-01',
      summary: 'updated 5',
    })
    expect(updated).toHaveLength(CHARACTER_EPISODES.keep)
    expect(updated.at(-1)?.summary).toBe('updated 5')
  })

  it('parses fenced JSON draft and clips openLoops', () => {
    const parsed = parseEpisodeDraft(
      '```json\n{"summary":"约好一起看动画","aftermath":"有点期待","openLoops":["挑片单","买零食","第三条被截掉"]}\n```',
    )
    expect(parsed).toEqual({
      summary: '约好一起看动画',
      aftermath: '有点期待',
      openLoops: ['挑片单', '买零食'],
    })
  })

  it('derives an episode deterministically from a story history summary', () => {
    const ep = episodeFromStorySummary('c-story', '2026-12-01', {
      through: 'fp-9',
      turns: 16,
      decisions: ['聊了雨夜老街的分镜', '决定改成暖色路灯'],
      preferences: ['两人更默契了'],
      openItems: ['下次补画第三镜'],
      names: [],
    })
    expect(ep).toEqual({
      conversationId: 'c-story',
      day: '2026-12-01',
      summary: '聊了雨夜老街的分镜; 决定改成暖色路灯',
      aftermath: '两人更默契了',
      openLoops: ['下次补画第三镜'],
    })
  })
})
