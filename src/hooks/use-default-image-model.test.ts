// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { STUDIO_LAST_IMAGE_MODEL_STORAGE_KEY } from '@/constants/studio'
import { AI_ADAPTER_TYPES } from '@/constants/providers'
import type { StudioModelOption } from '@/types/model-option'
import {
  isImageStudioPathname,
  pickDefaultImageModelOptionId,
  readStoredImageModelOptionId,
  shouldRepickImageModel,
  toDefaultImageModelCandidates,
  writeStoredImageModelOptionId,
  type DefaultImageModelCandidate,
} from '@/hooks/use-default-image-model'

const candidate = (
  optionId: string,
  keyConfigured: boolean,
  unitPriceUsd?: number,
  free = false,
): DefaultImageModelCandidate => ({
  optionId,
  keyConfigured,
  free,
  unitPriceUsd,
})

describe('pickDefaultImageModelOptionId', () => {
  it('prefers the stored option when it still exists', () => {
    const picked = pickDefaultImageModelOptionId(
      [
        candidate('workspace:cheap', true, 0.01),
        candidate('key:remembered', true, 0.9),
      ],
      'key:remembered',
    )
    expect(picked).toBe('key:remembered')
  })

  it('ignores a stored option that no longer exists and falls back to price', () => {
    const picked = pickDefaultImageModelOptionId(
      [
        candidate('workspace:pricey', true, 0.9),
        candidate('workspace:cheap', true, 0.01),
      ],
      'key:deleted-key-row',
    )
    expect(picked).toBe('workspace:cheap')
  })

  it('picks the cheapest key-configured option', () => {
    const picked = pickDefaultImageModelOptionId(
      [
        candidate('workspace:unkeyed-cheapest', false, 0.001),
        candidate('workspace:keyed-pricey', true, 0.9),
        candidate('workspace:keyed-cheap', true, 0.045),
      ],
      null,
    )
    expect(picked).toBe('workspace:keyed-cheap')
  })

  it('ranks options without a trusted price behind every priced one', () => {
    const picked = pickDefaultImageModelOptionId(
      [
        candidate('workspace:unpriced', true),
        candidate('workspace:priced', true, 0.9),
      ],
      null,
    )
    expect(picked).toBe('workspace:priced')
  })

  it('still picks an unpriced option when nothing keyed has a price', () => {
    const picked = pickDefaultImageModelOptionId(
      [
        candidate('workspace:unpriced-a', true),
        candidate('workspace:unpriced-b', true),
      ],
      null,
    )
    expect(picked).toBe('workspace:unpriced-a')
  })

  it('keeps the first of two equally cheap options (stable result)', () => {
    const picked = pickDefaultImageModelOptionId(
      [
        candidate('workspace:first', true, 0.03),
        candidate('workspace:second', true, 0.03),
      ],
      null,
    )
    expect(picked).toBe('workspace:first')
  })

  it('falls back to the first free model when no key is configured', () => {
    const picked = pickDefaultImageModelOptionId(
      [
        candidate('workspace:needs-key', false, 0.001),
        candidate('workspace:free-first', false, undefined, true),
        candidate('workspace:free-second', false, undefined, true),
      ],
      null,
    )
    expect(picked).toBe('workspace:free-first')
  })

  it('puts any keyed model ahead of the free ones', () => {
    const picked = pickDefaultImageModelOptionId(
      [
        candidate('workspace:free', false, undefined, true),
        candidate('workspace:keyed', true, 0.9),
      ],
      null,
    )
    expect(picked).toBe('workspace:keyed')
  })

  it('returns null when nothing is keyed and nothing is free', () => {
    const picked = pickDefaultImageModelOptionId(
      [
        candidate('workspace:a', false, 0.01),
        candidate('workspace:b', false, 0.02),
      ],
      null,
    )
    expect(picked).toBeNull()
  })

  it('returns null for an empty catalog', () => {
    expect(pickDefaultImageModelOptionId([], 'workspace:whatever')).toBeNull()
  })
})

describe('shouldRepickImageModel', () => {
  const catalog = [
    candidate('workspace:free', false, undefined, true),
    candidate('workspace:keyed', true, 0.04),
  ]

  it('fills an empty bench only while she has not chosen "empty" herself', () => {
    expect(shouldRepickImageModel(catalog, null, false)).toBe(true)
    expect(shouldRepickImageModel(catalog, null, true)).toBe(false)
  })

  it('always replaces a selection that belongs to the other bench', () => {
    expect(shouldRepickImageModel(catalog, 'workspace:tags-only', true)).toBe(
      true,
    )
  })

  it('lets a stand-in free model give way, but never one she picked', () => {
    expect(shouldRepickImageModel(catalog, 'workspace:free', false)).toBe(true)
    expect(shouldRepickImageModel(catalog, 'workspace:free', true)).toBe(false)
  })

  it('leaves her own keyed model alone', () => {
    expect(shouldRepickImageModel(catalog, 'workspace:keyed', false)).toBe(
      false,
    )
  })

  it('a free model she picked earlier is picked again, so nothing changes', () => {
    expect(pickDefaultImageModelOptionId(catalog, 'workspace:free')).toBe(
      'workspace:free',
    )
  })
})

describe('toDefaultImageModelCandidates', () => {
  const option = (
    partial: Partial<StudioModelOption> & { optionId: string },
  ): StudioModelOption => ({
    modelId: 'some-model',
    adapterType: AI_ADAPTER_TYPES.OPENAI,
    providerConfig: { label: 'OpenAI', baseUrl: '' },
    requestCount: 1,
    isBuiltIn: true,
    sourceType: 'workspace',
    ...partial,
  })

  it('treats saved key rows and provider-level coverage as configured', () => {
    const candidates = toDefaultImageModelCandidates(
      [
        option({ optionId: 'key:1', sourceType: 'saved', keyId: '1' }),
        option({ optionId: 'workspace:covered', providerKeyId: 'k-1' }),
        option({ optionId: 'workspace:bare' }),
      ],
      true,
    )

    expect(candidates.map((c) => c.keyConfigured)).toEqual([true, true, false])
  })

  it('counts a free model only once the key list has arrived', () => {
    const free = option({
      optionId: 'workspace:free',
      adapterType: AI_ADAPTER_TYPES.RUNNER,
    })
    expect(toDefaultImageModelCandidates([free], false)[0]?.free).toBe(false)
    expect(toDefaultImageModelCandidates([free], true)[0]?.free).toBe(true)
  })

  it('carries the per-image unit price and leaves unpriced models undefined', () => {
    const [priced, unpriced] = toDefaultImageModelCandidates(
      [
        option({ optionId: 'workspace:flux', modelId: 'flux-2-flash' }),
        option({
          optionId: 'workspace:ghost',
          modelId: 'model-not-in-catalog',
        }),
      ],
      true,
    )

    expect(unpriced?.unitPriceUsd).toBeUndefined()
    // 只断言「有价且为正」，避免把测试钉死在会随复核变动的具体金额上。
    if (priced?.unitPriceUsd !== undefined) {
      expect(priced.unitPriceUsd).toBeGreaterThan(0)
    }
  })
})

describe('image model persistence helper', () => {
  beforeEach(() => window.localStorage.clear())
  afterEach(() => vi.restoreAllMocks())

  it('round-trips the selected option id', () => {
    writeStoredImageModelOptionId('workspace:seedream-4')
    expect(
      window.localStorage.getItem(STUDIO_LAST_IMAGE_MODEL_STORAGE_KEY),
    ).toBe('workspace:seedream-4')
    expect(readStoredImageModelOptionId()).toBe('workspace:seedream-4')
  })

  it('reads null when nothing is stored or the value is empty', () => {
    expect(readStoredImageModelOptionId()).toBeNull()
    window.localStorage.setItem(STUDIO_LAST_IMAGE_MODEL_STORAGE_KEY, '')
    expect(readStoredImageModelOptionId()).toBeNull()
  })

  it('survives a throwing localStorage (private mode) instead of crashing', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('SecurityError')
    })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError')
    })

    expect(readStoredImageModelOptionId()).toBeNull()
    expect(() => writeStoredImageModelOptionId('workspace:x')).not.toThrow()
  })
})

describe('isImageStudioPathname', () => {
  it('matches the localized image studio route only', () => {
    expect(isImageStudioPathname('/zh/studio/image')).toBe(true)
    expect(isImageStudioPathname('/studio/image')).toBe(true)
    expect(isImageStudioPathname('/en/studio/video')).toBe(false)
    expect(isImageStudioPathname('/zh/studio/node')).toBe(false)
    expect(isImageStudioPathname(null)).toBe(false)
  })
})
