import { describe, expect, it } from 'vitest'

import {
  REGION_NOT_SUPPORTED_ERROR,
  isCheckInconclusive,
  keyCheckReason,
} from './key-check-reason'

describe('keyCheckReason', () => {
  it.each([
    ['HTTP 401', 'rejected'],
    ['HTTP 403', 'rejected'],
    ['HTTP 402', 'noCredit'],
    ['HTTP 429', 'limited'],
    ['HTTP 503', 'unreachable'],
    ['HTTP 404', 'other'],
    [REGION_NOT_SUPPORTED_ERROR, 'region'],
    ['Cannot decrypt API key', 'unreadable'],
    [
      'API key is valid but requires a Hyper3D Business subscription ($120/mo) to use Rodin Gen-2.5.',
      'plan',
    ],
    ['The operation was aborted due to timeout', 'unreachable'],
    ['Failed to fetch', 'unreachable'],
    [undefined, 'other'],
  ])('%s → %s', (error, reason) => {
    expect(keyCheckReason(error)).toBe(reason)
  })

  it('没连上、查得太勤：不算 key 坏了', () => {
    expect(isCheckInconclusive('unreachable')).toBe(true)
    expect(isCheckInconclusive('limited')).toBe(true)
    expect(isCheckInconclusive('rejected')).toBe(false)
    expect(isCheckInconclusive('other')).toBe(false)
  })
})
