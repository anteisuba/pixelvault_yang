import { describe, expect, it } from 'vitest'

import { AI_MODELS } from '@/constants/models/enum'
import {
  findSkill,
  renderSkill,
  skillsSection,
} from '@/features/assistant/skills'
import { libraryCategoryFromPath } from '@/lib/studio-shell-route'
import en from '@/messages/common/en.json'
import ja from '@/messages/common/ja.json'
import zh from '@/messages/common/zh.json'
import {
  KLING_OMNI,
  TUTORIAL_MODELS,
  WEB_MODELS,
  tutorialLessons,
} from './catalog'
import prompts from './prompts.json'

describe('creative tutorials', () => {
  it('separates web modes and handles unknown or retired IDs', () => {
    expect(libraryCategoryFromPath('/library/tutorials')).toBe('tutorials')
    expect(tutorialLessons(AI_MODELS.KLING_45_PREVIEW)).toContain('fight')
    expect(tutorialLessons(AI_MODELS.KLING_45_PREVIEW)).not.toContain('omni')
    expect(tutorialLessons(KLING_OMNI)).toEqual(['omni'])
    expect(tutorialLessons('unknown')).toEqual([])
    expect(tutorialLessons(AI_MODELS.FLUX_2_PRO)).toEqual([])
    expect(tutorialLessons(AI_MODELS.NOVELAI_V45_FULL)).toContain('inkTags')
    expect(tutorialLessons(AI_MODELS.OPENAI_GPT_IMAGE_26_SUNBURST)).toContain(
      'turnaround',
    )
    expect(tutorialLessons(AI_MODELS.OPENAI_GPT_IMAGE_26_FLARE)).toContain(
      'styleRecipe',
    )
    expect(tutorialLessons(AI_MODELS.KLING_45_PREVIEW)).toContain('keypose')
    expect(tutorialLessons(AI_MODELS.KLING_O3_PRO_V2V_EDIT)).toEqual(['vEdit'])
    expect(tutorialLessons(AI_MODELS.MINIMAX_H3_REFERENCE)[0]).toBe('follow')
    expect(tutorialLessons(AI_MODELS.SEEDANCE_25_VOLCENGINE)[0]).toBe(
      'matchCut',
    )
    expect(tutorialLessons(AI_MODELS.MAGI_2)[0]).toBe('dialogue')
  })
  it('lists each model once: what the site runs is not also "website only"', () => {
    const ids = [...TUTORIAL_MODELS, ...WEB_MODELS].map((m) => m.id)
    expect(new Set(ids).size).toBe(ids.length)
  })
  it('pairs every live catalog option with localized practice and the same assistant reference', () => {
    const skill = findSkill('创作教程')
    expect(skill?.autoRead).toBe(true)
    expect(skillsSection()).toContain('技能·创作教程')
    expect(renderSkill('创作教程')).toContain('不能只放尾图')
    const body = renderSkill('创作教程/references/exercises.md')
    expect(TUTORIAL_MODELS.length).toBeGreaterThan(0)
    const keys = new Set(
      TUTORIAL_MODELS.flatMap((m) => {
        const entries = tutorialLessons(m.id)
        expect(entries.length, m.id).toBeGreaterThan(0)
        return entries
      }),
    )
    for (const key of [...keys, ...tutorialLessons(KLING_OMNI)]) {
      for (const locale of [en, ja, zh]) {
        expect(locale.Tutorials.lessons[key].input).toBeTruthy()
        expect(locale.Tutorials.lessons[key].step).toBeTruthy()
        expect(locale.Tutorials.lessons[key].fix).toBeTruthy()
      }
      expect(body).toContain(prompts[key])
      expect(body).toContain(zh.Tutorials.lessons[key].step)
    }
  })
})
