/**
 * Pure types and helpers for self-hosted MiniMax H3 Modal Runner latent metadata.
 *
 * Shared across:
 * - Cloudflare Execution Worker (`workers/execution/src/providers/runner/h3-video.ts`)
 * - Next.js submit & status services (`src/services/generate-video.service.ts`)
 * - Video Studio & Canvas UI (`VideoNodeV4`, `GenerationPreview`)
 *
 * ⚠ Keep this module dependency-free (no `server-only`, no `@/` aliases) so
 * the standalone Execution Worker bundle can import it directly.
 */

export const H3_MODES = ['pass1', 'two_pass', 'pass2_refine'] as const
export type H3Mode = (typeof H3_MODES)[number]
export const H3_FPS = 24

/** Per-reference pixel crop after EXIF orientation, or the entire image. */
export type H3ReferenceRegions = Array<[number, number, number, number] | null>

export function isH3ReferenceRegions(
  value: unknown,
): value is H3ReferenceRegions {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.length <= 9 &&
    value.every(
      (region) =>
        region === null ||
        (Array.isArray(region) &&
          region.length === 4 &&
          region.every(
            (n, i) => Number.isSafeInteger(n) && n >= (i < 2 ? 0 : 1),
          )),
    )
  )
}

export const H3_CHECKPOINT_IDS = [
  'prism_uncensored',
  'official_ref2va',
] as const
export type H3CheckpointId = (typeof H3_CHECKPOINT_IDS)[number]

/** R2 Lifecycle retention window for intermediate AV latents (`runner-h3-latents/`). */
export const H3_LATENT_TTL_DAYS = 14
export const H3_LATENT_TTL_MS = H3_LATENT_TTL_DAYS * 24 * 60 * 60 * 1000

/** Prefix on Cloudflare R2 bucket for temporary H3 AV latents (auto-expired via R2 lifecycle). */
export const H3_LATENT_R2_PREFIX = 'runner-h3-latents'

/**
 * Metadata persisted inside `Generation.snapshot.executionCallback.providerMetadata.h3Latents`
 * and echoed on `GenerationRecord.h3Latents` + Canvas `NodeV4OutputVersion.meta.h3Latents`.
 */
export interface H3LatentsMetadata {
  readonly mode: H3Mode
  readonly checkpointId: string
  readonly pass1Key?: string
  readonly pass2Key?: string
  readonly width?: number
  readonly height?: number
  readonly pass1Width?: number
  readonly pass1Height?: number
  readonly pass2Width?: number
  readonly pass2Height?: number
  readonly frames?: number
  readonly expiresAt: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readOptionalString(
  record: Record<string, unknown>,
  key: string,
): string | undefined {
  const value = record[key]
  return typeof value === 'string' && value.trim().length > 0
    ? value.trim()
    : undefined
}

function readOptionalPositiveNumber(
  record: Record<string, unknown>,
  key: string,
): number | undefined {
  const value = record[key]
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? value
    : undefined
}

export function isH3Mode(value: unknown): value is H3Mode {
  return (
    typeof value === 'string' && (H3_MODES as readonly string[]).includes(value)
  )
}

/** Parse a raw unknown value into a validated `H3LatentsMetadata` object, or `null`. */
export function parseH3LatentsMetadata(
  value: unknown,
): H3LatentsMetadata | null {
  if (!isRecord(value)) return null
  const mode = value.mode
  if (!isH3Mode(mode)) return null
  const checkpointId = readOptionalString(value, 'checkpointId')
  const expiresAt = readOptionalString(value, 'expiresAt')
  if (!checkpointId || !expiresAt) return null
  const pass1Key = readOptionalString(value, 'pass1Key')
  const pass2Key = readOptionalString(value, 'pass2Key')
  const width = readOptionalPositiveNumber(value, 'width')
  const height = readOptionalPositiveNumber(value, 'height')
  const pass1Width = readOptionalPositiveNumber(value, 'pass1Width')
  const pass1Height = readOptionalPositiveNumber(value, 'pass1Height')
  const pass2Width = readOptionalPositiveNumber(value, 'pass2Width')
  const pass2Height = readOptionalPositiveNumber(value, 'pass2Height')
  const frames = readOptionalPositiveNumber(value, 'frames')
  return {
    mode,
    checkpointId,
    expiresAt,
    ...(pass1Key ? { pass1Key } : {}),
    ...(pass2Key ? { pass2Key } : {}),
    ...(width !== undefined ? { width } : {}),
    ...(height !== undefined ? { height } : {}),
    ...(pass1Width !== undefined ? { pass1Width } : {}),
    ...(pass1Height !== undefined ? { pass1Height } : {}),
    ...(pass2Width !== undefined ? { pass2Width } : {}),
    ...(pass2Height !== undefined ? { pass2Height } : {}),
    ...(frames !== undefined ? { frames } : {}),
  }
}

/**
 * Extract `H3LatentsMetadata` from a persisted `Generation.snapshot` JSON blob
 * (`snapshot.executionCallback.providerMetadata.h3Latents`).
 */
export function readH3LatentsFromSnapshot(
  snapshot: unknown,
): H3LatentsMetadata | null {
  if (!isRecord(snapshot)) return null
  const callback = snapshot.executionCallback
  if (!isRecord(callback)) return null
  const providerMetadata = callback.providerMetadata
  if (!isRecord(providerMetadata)) return null
  return parseH3LatentsMetadata(providerMetadata.h3Latents)
}

/**
 * True when an H3 generation is a Pass 1 fast draft whose intermediate
 * `pass1_latent.safetensors` is still within its R2 retention window and
 * eligible for one-click Pass 2 1080p refine (`精修`).
 */
export function isH3Pass1Refinable(
  latents: H3LatentsMetadata | null | undefined,
  nowMs: number = Date.now(),
): boolean {
  if (!latents) return false
  if (latents.mode !== 'pass1') return false
  // Refinement needs the original length for both the graph and quota.
  if (!latents.pass1Key || !latents.frames) return false
  const expiresMs = Date.parse(latents.expiresAt)
  if (!Number.isFinite(expiresMs)) return false
  return expiresMs > nowMs
}
