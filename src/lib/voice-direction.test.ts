import { describe, expect, it } from 'vitest'

import {
  applyBaselineVoiceCue,
  buildBaselineVoiceCue,
  hasExplicitVoiceCues,
  isValidDirectedSpeech,
  VOICE_DIRECTOR_LIMITS,
} from './voice-direction'

const NOW = new Date('2026-12-02T12:00:00.000Z')

describe('buildBaselineVoiceCue', () => {
  it('returns no cue and calm temperature when calm or faded out', () => {
    expect(buildBaselineVoiceCue({ mood: null, now: NOW })).toEqual({
      cue: null,
      temperature: VOICE_DIRECTOR_LIMITS.calmTemperature,
    })
    expect(
      buildBaselineVoiceCue({
        mood: {
          mood: '低落',
          intensity: 1,
          why: '太久了',
          at: '2026-12-01T00:00:00.000Z',
        },
        now: NOW,
      }),
    ).toEqual({
      cue: null,
      temperature: VOICE_DIRECTOR_LIMITS.calmTemperature,
    })
  })

  it('produces restrained natural conversational cues matching mood script', () => {
    expect(
      buildBaselineVoiceCue({
        mood: {
          mood: '低落',
          intensity: 1,
          why: '看到难过的新闻',
          at: NOW.toISOString(),
        },
        now: NOW,
      }),
    ).toEqual({
      cue: '微微低落，自然口语',
      temperature: VOICE_DIRECTOR_LIMITS.expressiveTemperature,
    })

    expect(
      buildBaselineVoiceCue({
        mood: {
          mood: '優しい',
          intensity: 2,
          why: '励ましたい',
          at: NOW.toISOString(),
        },
        now: NOW,
      }),
    ).toEqual({
      cue: '優しい、自然な話し方',
      temperature: VOICE_DIRECTOR_LIMITS.expressiveTemperature,
    })

    expect(
      buildBaselineVoiceCue({
        mood: {
          mood: 'warm',
          intensity: 1,
          why: 'nice chat',
          at: NOW.toISOString(),
        },
        now: NOW,
      }),
    ).toEqual({
      cue: 'slightly warm, natural conversational tone',
      temperature: VOICE_DIRECTOR_LIMITS.expressiveTemperature,
    })
  })

  it('blocks theatrical sound words from baseline mood cues', () => {
    expect(
      buildBaselineVoiceCue({
        mood: {
          mood: 'laughing',
          intensity: 2,
          why: 'joke',
          at: NOW.toISOString(),
        },
        now: NOW,
      }),
    ).toEqual({
      cue: null,
      temperature: VOICE_DIRECTOR_LIMITS.calmTemperature,
    })
  })
})

describe('applyBaselineVoiceCue & hasExplicitVoiceCues', () => {
  it('prepends cue with script-appropriate spacing and never double-annotates', () => {
    expect(
      applyBaselineVoiceCue('别太难过了，我在这儿。', '微微低落，自然口语'),
    ).toBe('[微微低落，自然口语]别太难过了，我在这儿。')
    expect(
      applyBaselineVoiceCue(
        'Take it slow tonight.',
        'slightly warm, natural conversational tone',
      ),
    ).toBe('[slightly warm, natural conversational tone] Take it slow tonight.')
    expect(
      applyBaselineVoiceCue('[soft tone] 已经标过了。', '微微低落，自然口语'),
    ).toBe('[soft tone] 已经标过了。')
    expect(hasExplicitVoiceCues('<soft>轻声说</soft>')).toBe(true)
    expect(hasExplicitVoiceCues('普通一句话。')).toBe(false)
  })
})

describe('isValidDirectedSpeech', () => {
  it('accepts subtle Drama 3 annotations that preserve every spoken character', () => {
    const original = '你难过不是你的错，想说就慢慢说。'
    expect(
      isValidDirectedSpeech(
        original,
        '[轻声，自然口语]你难过不是你的错，<soft>想说就慢慢说。</soft>',
      ),
    ).toBe(true)
    expect(isValidDirectedSpeech(original, original)).toBe(true)
  })

  it('rejects any altered words, theatrical sound cues, unclosed tags, or tag spam', () => {
    const original = '我查到了，是东京那边的事。'
    expect(
      isValidDirectedSpeech(original, '[轻声]我查到了，是东京那边的事情。'),
    ).toBe(false)
    expect(
      isValidDirectedSpeech(original, '[sighing]我查到了，是东京那边的事。'),
    ).toBe(false)
    expect(
      isValidDirectedSpeech(original, '<whisper>我查到了，是东京那边的事。'),
    ).toBe(false)
    expect(
      isValidDirectedSpeech(
        original,
        '[轻声]我[缓慢]查到了，[低落]是东京那边的事。',
      ),
    ).toBe(false)
  })
})
