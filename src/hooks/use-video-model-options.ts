'use client'

import { useMemo } from 'react'

import {
  getAvailableVideoModels,
  isH3RunnerModel,
  VIDEO_KIND,
} from '@/constants/models'
import type { StudioModelOption } from '@/types/model-option'
import { useApiKeysContext } from '@/contexts/api-keys-context'
import {
  buildSavedModelOptionsForModels,
  findSelectedModel,
  mergeModelOptionsWithPreferredSavedRoutes,
  withProviderKeyCoverage,
} from '@/lib/model-options'

export interface UseVideoModelOptionsReturn {
  modelOptions: StudioModelOption[]
  selectedModel: StudioModelOption | undefined
}

/**
 * Shared hook for building video model options from available models + user API keys.
 * Mirrors use-image-model-options and use-audio-model-options patterns.
 *
 * Accepts `selectedOptionId` as a parameter so it can be reused from any
 * caller that owns its own selection state (e.g. Studio context, legacy forms).
 */
export function useVideoModelOptions(
  selectedOptionId: string,
): UseVideoModelOptionsReturn {
  const { keys, healthMap, isAdmin, h3PublicEnabled } = useApiKeysContext()

  const videoModels = useMemo(
    () =>
      getAvailableVideoModels(VIDEO_KIND.GENERATE).filter(
        (model) =>
          (!model.adminOnly || isAdmin) &&
          (!isH3RunnerModel(model.id) || h3PublicEnabled || isAdmin),
      ),
    [h3PublicEnabled, isAdmin],
  )

  const modelOptions = useMemo<StudioModelOption[]>(() => {
    const builtIn: StudioModelOption[] = videoModels.map((model) => ({
      optionId: `workspace:${model.id}`,
      modelId: model.id,
      adapterType: model.adapterType,
      providerConfig: model.providerConfig,
      requestCount: model.cost,
      isBuiltIn: true,
      sourceType: 'workspace',
    }))
    const activeKeys = keys.filter((k) => k.isActive)
    const saved = buildSavedModelOptionsForModels(activeKeys, videoModels)
    return withProviderKeyCoverage(
      mergeModelOptionsWithPreferredSavedRoutes(saved, builtIn, healthMap),
      activeKeys,
    )
  }, [healthMap, videoModels, keys])

  const selectedModel = useMemo(
    () =>
      selectedOptionId
        ? findSelectedModel(modelOptions, selectedOptionId)
        : undefined,
    [modelOptions, selectedOptionId],
  )

  return { modelOptions, selectedModel }
}
