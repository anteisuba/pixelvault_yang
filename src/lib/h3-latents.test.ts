import { describe, expect, it } from 'vitest'

import {
  isH3Pass1Refinable,
  parseH3LatentsMetadata,
  readH3LatentsFromSnapshot,
} from '@/lib/h3-latents'
import {
  appendOutputVersion,
  selectOutputVersion,
} from '@/lib/node-output-versions'
import type { NodeV4VideoData } from '@/types/node-workflow'

describe('h3-latents helpers', () => {
  const future = new Date(Date.now() + 3600_000).toISOString()
  const past = new Date(Date.now() - 3600_000).toISOString()

  it('extracts valid pass1 metadata from Generation.snapshot and marks it refinable', () => {
    const snapshot = {
      executionCallback: {
        providerMetadata: {
          h3Latents: {
            mode: 'pass1',
            checkpointId: 'prism_uncensored',
            pass1Key: 'runner-h3-latents/u1/j1/pass1.safetensors',
            frames: 124,
            pass1Width: 768,
            pass1Height: 448,
            pass2Width: 1344,
            pass2Height: 768,
            expiresAt: future,
          },
        },
      },
    }
    const latents = readH3LatentsFromSnapshot(snapshot)
    expect(latents).not.toBeNull()
    expect(isH3Pass1Refinable(latents)).toBe(true)
  })

  it('does not offer refinement without the original frame count', () => {
    expect(
      isH3Pass1Refinable({
        mode: 'pass1',
        checkpointId: 'prism_uncensored',
        pass1Key: 'runner-h3-latents/u1/j1/pass1.safetensors',
        expiresAt: future,
      }),
    ).toBe(false)
  })

  it('rejects expired, pass2_refine, two_pass, or missing-key latents from refine', () => {
    expect(
      isH3Pass1Refinable(
        parseH3LatentsMetadata({
          mode: 'pass1',
          checkpointId: 'prism_uncensored',
          pass1Key: 'k1',
          frames: 124,
          expiresAt: past,
        }),
      ),
    ).toBe(false)
    expect(
      isH3Pass1Refinable(
        parseH3LatentsMetadata({
          mode: 'two_pass',
          checkpointId: 'prism_uncensored',
          pass1Key: 'k1',
          pass2Key: 'k2',
          frames: 124,
          expiresAt: future,
        }),
      ),
    ).toBe(false)
    expect(
      isH3Pass1Refinable(
        parseH3LatentsMetadata({
          mode: 'pass2_refine',
          checkpointId: 'prism_uncensored',
          pass2Key: 'k2',
          frames: 124,
          expiresAt: future,
        }),
      ),
    ).toBe(false)
    expect(
      isH3Pass1Refinable(
        parseH3LatentsMetadata({
          mode: 'pass1',
          checkpointId: 'prism_uncensored',
          frames: 124,
          expiresAt: future,
        }),
      ),
    ).toBe(false)
  })

  it('mirrors per-version h3Latents cleanly when appending refined version and switching VersionDots', () => {
    const base: NodeV4VideoData = {
      kind: 'video',
      subtype: 'shot',
      name: 'Shot 1',
      label: 'Shot 1',
      status: 'idle',
      createdAt: '2026-12-03T00:00:00Z',
    }
    const p1Latents = {
      mode: 'pass1' as const,
      checkpointId: 'prism_uncensored',
      frames: 124,
      pass1Key: 'runner-h3-latents/u1/j1/pass1.safetensors',
      expiresAt: future,
    }
    const p2Latents = {
      mode: 'pass2_refine' as const,
      checkpointId: 'prism_uncensored',
      pass2Key: 'runner-h3-latents/u1/j2/pass2.safetensors',
      expiresAt: future,
    }

    let seq = 0
    const mintId = () => `ver_${++seq}`

    const afterPass1 = appendOutputVersion(
      base,
      {
        url: 'https://cdn.test/v1.mp4',
        generationId: 'g1',
        h3Latents: p1Latents,
      },
      { now: '2026-12-03T00:01:00Z', mintId },
    )
    expect(isH3Pass1Refinable(afterPass1.h3Latents)).toBe(true)

    const afterRefine = appendOutputVersion(
      afterPass1,
      {
        url: 'https://cdn.test/v2.mp4',
        generationId: 'g2',
        h3Latents: p2Latents,
      },
      { now: '2026-12-03T00:02:00Z', mintId },
    )
    expect(afterRefine.outputs?.cur).toBe(1)
    expect(afterRefine.url).toBe('https://cdn.test/v2.mp4')
    expect(isH3Pass1Refinable(afterRefine.h3Latents)).toBe(false)

    // Switching back to Pass 1 version dot restores refinable state!
    const backToPass1 = selectOutputVersion(afterRefine, 0)!
    expect(backToPass1.url).toBe('https://cdn.test/v1.mp4')
    expect(isH3Pass1Refinable(backToPass1.h3Latents)).toBe(true)
  })
})
