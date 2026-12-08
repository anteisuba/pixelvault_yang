'use client'

import { useCallback, useMemo } from 'react'

import {
  getAvailableAudioModels,
  getAvailableImageModels,
  getAvailableVideoModels,
  IMAGE_KIND,
  isH3RunnerModel,
  VIDEO_KIND,
  type ModelOption,
} from '@/constants/models'
import {
  NODE_AUDIO_MODEL_NODE_TYPES,
  NODE_IMAGE_MODEL_NODE_TYPES,
  NODE_VIDEO_MODEL_NODE_TYPES,
} from '@/constants/node-types'
import { useApiKeysContext } from '@/contexts/api-keys-context'
import {
  buildSavedModelOptionsForModels,
  mergeModelOptionsWithPreferredSavedRoutes,
  withProviderKeyCoverage,
} from '@/lib/model-options'
import type {
  NodeWorkflowModelOption,
  NodeWorkflowModelOptionsByType,
} from '@/types/node-workflow'

function toNodeWorkflowModelOption(
  option: ReturnType<typeof mergeModelOptionsWithPreferredSavedRoutes>[number],
): NodeWorkflowModelOption {
  return {
    optionId: option.optionId,
    modelId: option.modelId,
    adapterType: option.adapterType,
    providerConfig: option.providerConfig,
    requestCount: option.requestCount,
    sourceType: option.sourceType,
    apiKeyId: option.keyId,
    keyLabel: option.keyLabel,
    maskedKey: option.maskedKey,
    providerKeyId: option.providerKeyId,
  }
}

export function useWorkflowModelOptions(): NodeWorkflowModelOptionsByType {
  const { keys, healthMap, isAdmin, h3PublicEnabled } = useApiKeysContext()
  const imageModels = useMemo(
    () =>
      getAvailableImageModels(IMAGE_KIND.GENERATE).filter(
        (model) => !model.adminOnly || isAdmin,
      ),
    [isAdmin],
  )
  const videoModels = useMemo(
    () =>
      getAvailableVideoModels(VIDEO_KIND.GENERATE).filter(
        (model) =>
          (!model.adminOnly || isAdmin) &&
          (!isH3RunnerModel(model.id) || h3PublicEnabled || isAdmin),
      ),
    [h3PublicEnabled, isAdmin],
  )
  const audioModels = useMemo(() => getAvailableAudioModels(), [])

  const buildOptionsForModels = useCallback(
    (models: ModelOption[]): NodeWorkflowModelOption[] => {
      const workspaceOptions = models.map((model) => ({
        optionId: `workspace:${model.id}`,
        modelId: model.id,
        adapterType: model.adapterType,
        providerConfig: model.providerConfig,
        requestCount: model.cost,
        isBuiltIn: true,
        sourceType: 'workspace' as const,
      }))
      const activeKeys = keys.filter((key) => key.isActive)
      const savedOptions = buildSavedModelOptionsForModels(activeKeys, models)
      const mergedOptions = withProviderKeyCoverage(
        mergeModelOptionsWithPreferredSavedRoutes(
          savedOptions,
          workspaceOptions,
          healthMap,
        ),
        activeKeys,
      )

      // Surface ALL workspace + saved options so the picker can group them
      // into 已配置 / 平台免费 / 需要 key — locked options route through
      // QuickSetupDialog instead of going disabled (CLAUDE.md Hard Rule #8).
      return mergedOptions.map(toNodeWorkflowModelOption)
    },
    [healthMap, keys],
  )

  const imageOptions = useMemo<NodeWorkflowModelOption[]>(
    () => buildOptionsForModels(imageModels),
    [buildOptionsForModels, imageModels],
  )
  const videoOptions = useMemo<NodeWorkflowModelOption[]>(
    () => buildOptionsForModels(videoModels),
    [buildOptionsForModels, videoModels],
  )
  const audioOptions = useMemo<NodeWorkflowModelOption[]>(
    () => buildOptionsForModels(audioModels),
    [audioModels, buildOptionsForModels],
  )

  return useMemo(() => {
    const optionsByType: NodeWorkflowModelOptionsByType = {}

    for (const type of NODE_IMAGE_MODEL_NODE_TYPES) {
      optionsByType[type] = imageOptions
    }

    for (const type of NODE_VIDEO_MODEL_NODE_TYPES) {
      optionsByType[type] = videoOptions
    }

    for (const type of NODE_AUDIO_MODEL_NODE_TYPES) {
      optionsByType[type] = audioOptions
    }

    return optionsByType
  }, [audioOptions, imageOptions, videoOptions])
}
