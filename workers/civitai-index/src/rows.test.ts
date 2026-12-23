import { describe, expect, it } from 'vitest'

import { cjkGrams, indexTerms, mapModel, type IndexRow } from './rows'
import { imageUuid } from './test/fake-civitai'

const image = (id: number, nsfwLevel: number | null, type = 'image') => ({
  id,
  url: `https://image.civitai.com/bucket/${imageUuid(id)}/original=true/${id}.jpeg`,
  nsfwLevel,
  type,
  hash: null,
})

const baseVersion = {
  id: 70,
  name: 'v2',
  baseModel: ' Illustrious ',
  publishedAt: '2026-02-03T00:00:00.000Z',
  trainedWords: ['sample_trigger'],
  files: [
    { type: 'Training Data', hashes: { AutoV3: 'WRONG' } },
    { type: 'Model', primary: true, hashes: { AutoV3: 'ABC123' } },
  ],
  images: [] as ReturnType<typeof image>[],
}

const baseModel = {
  id: 7,
  name: 'Sample',
  type: 'LoCon',
  nsfw: true,
  nsfwLevel: 1 | 16,
  tags: ['style'],
  stats: { downloadCount: 3, thumbsUpCount: 1 },
  creator: { username: 'maker', image: 'https://image.civitai.com/avatar' },
  allowCommercialUse: ['Image'],
  allowDerivatives: true,
  allowNoCredit: false,
  modelVersions: [baseVersion],
}

function mapped(model: unknown): IndexRow {
  const row = mapModel(model, 5)
  if (typeof row === 'string') throw new Error(row)
  return row
}

describe('mapModel', () => {
  it('reads everything a library card needs from one REST model', () => {
    expect(mapped(baseModel)).toMatchObject({
      modelId: 7,
      versionId: 70,
      versionName: 'v2',
      creator: 'maker',
      creatorImage: 'https://image.civitai.com/avatar',
      modelType: 'LoCon',
      nsfw: true,
      nsfwLevelMin: 1,
      nsfwLevelMax: 16,
      baseModel: 'Illustrious',
      hashAutoV3: 'abc123',
      downloadCount: 3,
      thumbsUpCount: 1,
      permissions: {
        allowCommercialUse: ['Image'],
        allowDerivatives: true,
        allowNoCredit: false,
      },
      refreshedAt: 5,
    })
  })

  it('keeps safe images even when the first six are all explicit', () => {
    const explicit = Array.from({ length: 8 }, (_, index) =>
      image(index + 1, 16),
    )
    const row = mapped({
      ...baseModel,
      modelVersions: [
        { ...baseVersion, images: [...explicit, image(50, null)] },
        {
          ...baseVersion,
          id: 69,
          images: [image(1, 16), image(99, 1, 'video')],
        },
      ],
    })
    // 没评级的那张（50）不收，两版重复的（1）只留一张。
    expect(row.images.map((entry) => entry.id)).toEqual([1, 2, 3, 4, 5, 6, 99])
    expect(row.images.at(-1)).toEqual({
      id: 99,
      url: imageUuid(99),
      type: 'video',
      nsfwLevel: 1,
    })
  })

  it("keeps every version and indexes the other versions' base models and trigger words", () => {
    const row = mapped({
      ...baseModel,
      modelVersions: [
        baseVersion,
        {
          ...baseVersion,
          id: 71,
          name: 'anima',
          baseModel: 'Anima',
          publishedAt: '2026-03-01T00:00:00.000Z',
          trainedWords: ['@anima_tag'],
          files: [],
        },
        {
          ...baseVersion,
          id: 69,
          name: 'il old',
          publishedAt: '2026-01-02T00:00:00.000Z',
        },
      ],
    })
    expect(row.versionId).toBe(70)
    expect(row.versions.map((version) => version.id)).toEqual([70, 71, 69])
    expect(row.versions[1]).toEqual({
      id: 71,
      name: 'anima',
      baseModel: 'Anima',
      trainedWords: ['@anima_tag'],
      hashAutoV3: null,
    })
    expect(row.trainedWords).toEqual(['sample_trigger', '@anima_tag'])
    expect(row.terms).toContain('b:Anima')
    expect(row.terms).not.toContain('b:Illustrious')
    expect(row.createdAt).toBe(Date.parse('2026-01-02T00:00:00.000Z'))
    expect(row.lastVersionAt).toBe(Date.parse('2026-03-01T00:00:00.000Z'))
  })

  it('changes the fingerprint with the content, not with counts or order', () => {
    const second = { ...baseVersion, id: 71, baseModel: 'Anima' }
    const model = {
      ...baseModel,
      tags: ['style', 'anime'],
      modelVersions: [baseVersion, second],
    }
    const fp = mapped(model).lightFp
    expect(
      mapped({
        ...model,
        tags: ['anime', 'style'],
        stats: { downloadCount: 999, thumbsUpCount: 9 },
        modelVersions: [second, baseVersion],
      }).lightFp,
    ).toBe(fp)
    for (const change of [
      { name: 'Renamed' },
      { nsfwLevel: 1 },
      { tags: ['style'] },
      { modelVersions: [baseVersion] },
      {
        modelVersions: [{ ...baseVersion, trainedWords: ['new'] }, second],
      },
    ]) {
      expect(mapped({ ...model, ...change }).lightFp).not.toBe(fp)
    }
  })

  it('tells a model without a version from one it cannot read', () => {
    expect(mapModel({ ...baseModel, modelVersions: [] }, 1)).toBe('no-version')
    expect(mapModel({ name: 'no id' }, 1)).toBe('unreadable')
    expect(mapModel({ ...baseModel, nsfwLevel: undefined }, 1)).toBe(
      'unreadable',
    )
    expect(
      mapModel(
        {
          ...baseModel,
          modelVersions: [{ ...baseVersion, publishedAt: null }],
        },
        1,
      ),
    ).toBe('unreadable')
  })
})

describe('cjkGrams', () => {
  it('splits each CJK run into single characters and adjacent pairs', () => {
    expect(cjkGrams('鸣潮 珂莱塔 (Wuthering Waves)').split(' ')).toEqual([
      '鸣',
      '鸣潮',
      '潮',
      '珂',
      '珂莱',
      '莱',
      '莱塔',
      '塔',
    ])
  })

  it('is empty for names without CJK characters', () => {
    expect(cjkGrams('Silver Hair')).toBe('')
  })
})

describe('indexTerms', () => {
  it('writes base models, lowercased tags, whole name words and CJK grams', () => {
    expect(indexTerms('My OC 银发 v2.0', ['Character'], ['Anima'])).toEqual([
      'b:Anima',
      't:character',
      'w:my',
      'w:oc',
      'w:v2',
      'w:0',
      'w:银',
      'w:银发',
      'w:发',
    ])
  })
})
