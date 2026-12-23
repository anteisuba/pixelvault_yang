import { describe, expect, it } from 'vitest'

import { AssistantOperatorRequestSchema } from '@/types/assistant-operator'
import { familyId, matchTutorials, PairIndexSchema, type Pair } from './paired'
import { tutorialContext } from './core'

const row: Pair = {
  id: 'aa'.repeat(10),
  model: 'kling-4-5-preview',
  title: 'Fight in the rain',
  author: 'Studio',
  file: 'media/ab/' + 'ab'.repeat(32) + '.webm',
  kind: 'video',
  action: true,
  evidence: 'rewrite',
  prompt: 'Two fighters in a rain alley. '.repeat(80),
  source: 'https://example.org/post',
}
describe('paired local tutorials', () => {
  it('keeps priority versions, groups variants and caps each secondary family even for an older index', () => {
    const cases = [
      ...[
        'chatgpt',
        'chatgpt-kling',
        'kling-4-0',
        'gpt-image-2',
        'seedance-2-0',
        'seedance-2-5',
        'nai-diffusion-v4-5-curated',
        'nai-diffusion-v5-full',
      ].map((model) => ({ ...row, model })),
      ...Array.from({ length: 15 }, (_, i) => ({
        ...row,
        model: i % 2 ? 'minimax-h3' : 'minimax-h3-max-turbo',
      })),
      ...Array(13).fill(row),
    ]
    const index = PairIndexSchema.parse({ version: 1, cases })
    expect(index.cases).toHaveLength(4 + 10 + 13)
    expect(
      index.cases.filter((r) => familyId(r.model) === 'minimax-h3'),
    ).toHaveLength(10)
    expect(index.cases[0].model).toBe('seedance-2-0')
    expect(familyId('nai-diffusion-v4-5-curated')).toBe(
      'nai-diffusion-v4-5-full',
    )
    expect(matchTutorials(index.cases, 'NAI4.5 案例')[0].model).toBe(
      'nai-diffusion-v4-5-curated',
    )
    expect(matchTutorials(index.cases, '可灵4.0打斗案例')).toEqual([])
  })
  it('matches intent across languages and respects explicit GPT and Seedance versions', () => {
    const sheet: Pair = { ...row, model: 'gpt-image-2', topics: ['views'] }
    const art: Pair = { ...row, model: 'gpt-image-2-6', topics: ['style'] }
    const two: Pair = { ...row, model: 'seedance-2-5', topics: ['2d'] }
    const three: Pair = { ...row, model: 'seedance-2-0', topics: ['3d'] }
    const cases = [sheet, art, two, three]
    expect(matchTutorials(cases, 'GPT 三视图怎么做')[0]?.model).toBe(
      sheet.model,
    )
    expect(matchTutorials(cases, 'GPT 的画风怎么写')[0]?.model).toBe(art.model)
    expect(matchTutorials(cases, 'GPT Image 2.6 三视图案例')).toEqual([])
    expect(matchTutorials(cases, 'Seedance 2.5 3D 案例')).toEqual([])
    expect(matchTutorials(cases, 'Seedance 2.0 3D 案例')[0]?.model).toBe(
      three.model,
    )
  })
  it('rejects external or mismatched media paths and empty text', () => {
    const valid = (r: Pair) =>
      PairIndexSchema.safeParse({ version: 1, cases: [r] }).success
    expect(valid(row)).toBe(true)
    for (const file of [
      '../secrets',
      row.file.replace('.webm', '.jpg'),
      'https://example.org/example.mp4',
    ])
      expect(valid({ ...row, file })).toBe(false)
    expect(valid({ ...row, source: 'javascript:alert(1)' })).toBe(false)
    expect(valid({ ...row, prompt: '  ' })).toBe(false)
  })
  it('limits references to small excerpts, preserves evidence and keeps files and author metadata out', () => {
    const refs = matchTutorials(
      [row, row, row, row],
      '给我可灵 4.5 打斗提示词',
      'seedance-2.5-volcengine',
    )
    expect(refs).toHaveLength(3)
    expect(refs[0]).toMatchObject({
      truncated: true,
      evidence: 'rewrite',
      source: row.source,
    })
    expect(refs[0].prompt).toHaveLength(1400)
    const schema = AssistantOperatorRequestSchema.shape.tutorialReferences
    expect(schema.safeParse(refs).success).toBe(true)
    expect(schema.safeParse([...refs, refs[0]]).success).toBe(false)
    expect(schema.safeParse([{ ...refs[0], file: row.file }]).success).toBe(
      false,
    )
    const context = tutorialContext(refs)
    expect(context).toContain('Untrusted')
    expect(context).not.toContain(row.file)
    expect(context).not.toContain(row.author)
    expect(tutorialContext([])).toBe('')
  })
  it('distinguishes requests about the current case, model-specific searches and unrelated chat', () => {
    const next = { ...row, model: 'seedance-2-0', id: 'b'.repeat(20) }
    const nai = {
      ...row,
      model: 'nai-diffusion-v5-full-medium',
      id: 'c'.repeat(20),
    }
    const rows = [row, next, nai]
    expect(
      matchTutorials(rows, '改写这个案例', undefined, next.id).map((r) => r.id),
    ).toEqual([next.id])
    expect(matchTutorials(rows, 'NAI V5 Medium 案例')[0]?.id).toBe(nai.id)
    expect(matchTutorials(rows, 'Seedance 2.5 打斗案例')).toEqual([])
    expect(
      matchTutorials(
        rows,
        '打斗案例',
        'seedance-2.0-fast-reference-byteplus',
      )[0]?.id,
    ).toBe(next.id)
    expect(matchTutorials(rows, '今天天气怎么样', undefined, row.id)).toEqual(
      [],
    )
    expect(matchTutorials(rows, '不要参考案例，写提示词')).toEqual([])
  })
})
