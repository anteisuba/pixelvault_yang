export type H3QuotaMode = 'pass1' | 'pass2_refine' | 'two_pass'

/**
 * Duration threshold (seconds) at which H3 H200 compute cost approximately
 * doubles relative to 3s/5s clips (7s ≈ 172 frames, 10s ≈ 244 frames vs 5s ≈ 124).
 */
export const H3_LONG_DURATION_THRESHOLD_S = 7

/**
 * Base compute-unit weights for 3s/5s MiniMax H3 clips.
 *
 * Economic invariant: `pass1 (1) + pass2_refine (2) === two_pass (3)`, so
 * drafting at 480p and refining only winners never costs more than blind 1080p.
 */
export const H3_BASE_QUOTA_UNITS: Readonly<Record<H3QuotaMode, number>> = {
  pass1: 1,
  pass2_refine: 2,
  two_pass: 3,
}

export function resolveH3QuotaMode(params: {
  resolution?: string | null
  isRefine?: boolean
}): H3QuotaMode {
  if (params.isRefine) return 'pass2_refine'
  return params.resolution === '480p' ? 'pass1' : 'two_pass'
}

/**
 * Single source of truth for MiniMax H3 compute-unit deduction (shared between
 * server-side quota enforcement and client-side cost preview badges).
 *
 * | Operation | 3s / 5s | 7s / 10s |
 * | --- | --- | --- |
 * | 480p draft (`pass1`) | 1 | 2 |
 * | Pass 2 refine (`pass2_refine`) | 2 | 4 |
 * | 1080p two-pass (`two_pass`) | 3 | 6 |
 */
function parseDurationSeconds(duration?: number | string | null): number {
  if (typeof duration === 'number' && Number.isFinite(duration)) {
    return duration
  }
  if (typeof duration === 'string') {
    const parsed = Number.parseFloat(duration)
    if (Number.isFinite(parsed)) return parsed
  }
  return 5
}

export function computeH3QuotaUnits(params: {
  mode: H3QuotaMode
  duration?: number | string | null
}): number {
  const base = H3_BASE_QUOTA_UNITS[params.mode]
  const duration = parseDurationSeconds(params.duration)
  const multiplier = duration >= H3_LONG_DURATION_THRESHOLD_S ? 2 : 1
  return base * multiplier
}

export function computeH3QuotaUnitsForSpec(params: {
  resolution?: string | null
  duration?: number | string | null
  isRefine?: boolean
}): number {
  return computeH3QuotaUnits({
    mode: resolveH3QuotaMode({
      resolution: params.resolution,
      isRefine: params.isRefine,
    }),
    duration: params.duration,
  })
}
