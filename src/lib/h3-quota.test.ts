import { describe, expect, it } from 'vitest'

import {
  computeH3QuotaUnits,
  computeH3QuotaUnitsForSpec,
  resolveH3QuotaMode,
} from '@/lib/h3-quota'

describe('h3-quota compute-unit weights', () => {
  it('charges 1 / 2 / 3 units for 3s–5s clips and maintains pass1 + refine === two_pass', () => {
    for (const duration of [3, 5, undefined, null]) {
      const p1 = computeH3QuotaUnits({ mode: 'pass1', duration })
      const refine = computeH3QuotaUnits({ mode: 'pass2_refine', duration })
      const twoPass = computeH3QuotaUnits({ mode: 'two_pass', duration })

      expect(p1).toBe(1)
      expect(refine).toBe(2)
      expect(twoPass).toBe(3)
      expect(p1 + refine).toBe(twoPass)
    }
  })

  it('doubles compute units for 7s–10s clips (2 / 4 / 6) while keeping pass1 + refine === two_pass', () => {
    for (const duration of [7, 10]) {
      const p1 = computeH3QuotaUnits({ mode: 'pass1', duration })
      const refine = computeH3QuotaUnits({ mode: 'pass2_refine', duration })
      const twoPass = computeH3QuotaUnits({ mode: 'two_pass', duration })

      expect(p1).toBe(2)
      expect(refine).toBe(4)
      expect(twoPass).toBe(6)
      expect(p1 + refine).toBe(twoPass)
    }
  })

  it('resolves mode and units from Studio/Canvas specs', () => {
    expect(resolveH3QuotaMode({ resolution: '480p' })).toBe('pass1')
    expect(resolveH3QuotaMode({ resolution: '1080p' })).toBe('two_pass')
    expect(resolveH3QuotaMode({ resolution: '480p', isRefine: true })).toBe(
      'pass2_refine',
    )
    expect(
      computeH3QuotaUnitsForSpec({ resolution: '480p', duration: 5 }),
    ).toBe(1)
    expect(
      computeH3QuotaUnitsForSpec({ resolution: '1080p', duration: 10 }),
    ).toBe(6)
    expect(
      computeH3QuotaUnitsForSpec({ resolution: '1080p', duration: '10' }),
    ).toBe(6)
    expect(
      computeH3QuotaUnitsForSpec({ resolution: '1080p', duration: 'auto' }),
    ).toBe(3)
    expect(
      computeH3QuotaUnitsForSpec({
        resolution: '1080p',
        duration: 7,
        isRefine: true,
      }),
    ).toBe(4)
  })
})
