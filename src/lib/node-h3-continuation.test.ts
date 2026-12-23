import { describe, expect, it } from 'vitest'

import { AI_MODELS } from '@/constants/models'
import {
  applyInverseV4,
  applyNodeAssistantOpV4,
} from '@/lib/node-assistant-op-apply-v4'
import { planH3Continuation } from '@/lib/node-h3-continuation'
import {
  applyMediaPatchOutputs,
  selectOutputVersion,
} from '@/lib/node-output-versions'
import {
  NodeV4VideoDataSchema,
  type NodeWorkflowStateV4,
} from '@/types/node-workflow'

const now = '2026-12-20T00:00:00Z'
const draft = NodeV4VideoDataSchema.parse({
  kind: 'video',
  subtype: 'shot',
  status: 'done',
  name: 'A',
  label: 'A',
  createdAt: now,
  generationId: 'draft',
  url: 'https://cdn.test/draft.mp4',
  h3Latents: {
    mode: 'pass1',
    checkpointId: 'official_ref2va',
    pass1Key: 'key1',
    pass1Width: 800,
    pass1Height: 608,
    pass2Width: 1600,
    pass2Height: 1216,
    expiresAt: '2099-01-01T00:00:00Z',
  },
})
const context = { now, mintId: () => 'new' }

describe('H3 continuation', () => {
  it('keeps the generation and pass count paired when switching from a refine back to a draft', () => {
    const refined = applyMediaPatchOutputs(
      draft,
      {
        url: 'https://cdn.test/refined.mp4',
        generationId: 'refined',
        h3Latents: {
          ...draft.h3Latents!,
          mode: 'pass2_refine',
          pass2Key: 'key2',
        },
      },
      context,
    )
    expect(planH3Continuation('v1', refined)).toMatchObject({
      modelId: AI_MODELS.MINIMAX_H3_OFFICIAL_RUNNER,
      params: {
        resolution: '1080p',
        aspectRatio: '4:3',
        h3Continuation: { generationId: 'refined' },
      },
    })
    const first = selectOutputVersion(refined, 0)!
    expect(planH3Continuation('v1', first)).toMatchObject({
      params: {
        resolution: '480p',
        aspectRatio: '4:3',
        h3Continuation: { generationId: 'draft' },
      },
    })
    const third = applyMediaPatchOutputs(
      first,
      {
        url: 'https://cdn.test/third.mp4',
        generationId: 'third',
        h3Latents: draft.h3Latents,
      },
      context,
    )
    expect(
      planH3Continuation('v3', third)?.params.h3Continuation,
    ).toMatchObject({
      sourceNodeId: 'v3',
      generationId: 'third',
    })
  })

  it('requires both keys for two passes and never treats unknown checkpoints as a runner', () => {
    const meta = draft.h3Latents!
    expect(
      planH3Continuation('v1', {
        ...draft,
        h3Latents: { ...meta, mode: 'two_pass' },
      })?.params.h3Continuation,
    ).toBeUndefined()
    expect(
      planH3Continuation('v1', {
        ...draft,
        h3Latents: { ...meta, checkpointId: 'unknown' },
      }),
    ).toBeNull()
    expect(
      planH3Continuation('v1', {
        ...draft,
        h3Latents: { ...meta, expiresAt: 'invalid' },
      })?.params.h3Continuation,
    ).toBeUndefined()
  })

  it('enforces locks for ops, lets duration change and restores the link on undo', () => {
    const params = planH3Continuation('v1', draft)!.params
    const state: NodeWorkflowStateV4 = {
      version: 4,
      edges: [],
      nodes: [
        { id: 'v2', position: { x: 0, y: 0 }, data: { ...draft, params } },
      ],
    }
    const apply = (patch: typeof draft.params) =>
      applyNodeAssistantOpV4(
        state,
        {
          op: 'set_params',
          target: 'v2',
          params: patch!,
        },
        context,
      )
    expect(apply({ aspectRatio: '16:9' })).toMatchObject({
      ok: false,
      reason: 'h3ContinuationLocked',
    })
    expect(apply({ resolution: '1080p' })).toMatchObject({
      ok: false,
      reason: 'h3ContinuationLocked',
    })
    expect(
      applyNodeAssistantOpV4(
        state,
        {
          op: 'set_model',
          target: 'v2',
          modelId: 'different',
        },
        context,
      ),
    ).toMatchObject({ ok: false, reason: 'h3ContinuationLocked' })
    expect(apply({ duration: '7' }).ok).toBe(true)
    const unlinked = apply({ h3Continuation: undefined })
    if (!unlinked.ok || !unlinked.inverse)
      throw new Error('Expected reversible change')
    const result = unlinked.state.nodes[0]!.data
    expect(
      result.kind === 'video' && result.params?.h3Continuation,
    ).toBeUndefined()
    expect(applyInverseV4(unlinked.state, unlinked.inverse, context)).toEqual(
      state,
    )
  })
})
