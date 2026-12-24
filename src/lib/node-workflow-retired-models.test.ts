import { describe, expect, it } from 'vitest'

import { AI_MODELS } from '@/constants/models'
import {
  AI_ADAPTER_TYPES,
  getDefaultProviderConfig,
} from '@/constants/providers'
import { upgradeNodeWorkflowStateToV4 } from '@/lib/node-workflow-v4-upgrade'

async function openWithModel(modelId: string, optionId: string) {
  const { state } = await upgradeNodeWorkflowStateToV4({
    projectId: 'p1',
    rawState: {
      version: 4,
      nodes: [
        {
          id: 'n1',
          position: { x: 0, y: 0 },
          data: {
            kind: 'image',
            subtype: 'shot',
            name: 'img-1',
            status: 'idle',
            createdAt: '2026-12-24T00:00:00.000Z',
            model: {
              optionId,
              modelId,
              adapterType: AI_ADAPTER_TYPES.OPENAI,
              providerConfig: getDefaultProviderConfig(AI_ADAPTER_TYPES.OPENAI),
              apiKeyId: 'key-1',
            },
          },
        },
      ],
      edges: [],
    },
    backup: async () => null,
  })
  const data = state?.nodes[0]?.data
  return data && 'model' in data ? data.model : undefined
}

describe('opening a project whose cards use a retired model', () => {
  it('switches the card to the successor', async () => {
    expect(
      await openWithModel(AI_MODELS.OPENAI_GPT_IMAGE_2, 'key:key-1'),
    ).toEqual({
      optionId: `workspace:${AI_MODELS.OPENAI_GPT_IMAGE_26_FLARE}`,
      modelId: AI_MODELS.OPENAI_GPT_IMAGE_26_FLARE,
      adapterType: AI_ADAPTER_TYPES.OPENAI,
      providerConfig: getDefaultProviderConfig(AI_ADAPTER_TYPES.OPENAI),
    })
  })

  it.each([
    ['a current model', AI_MODELS.OPENAI_GPT_IMAGE_25_FLARE],
    ['a retired model without a successor', AI_MODELS.IDEOGRAM_3],
  ])('leaves %s alone', async (_label, modelId) => {
    expect(await openWithModel(modelId, `workspace:${modelId}`)).toMatchObject({
      modelId,
      apiKeyId: 'key-1',
    })
  })
})
