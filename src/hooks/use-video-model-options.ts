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
  findOptionById,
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

  // 名单里没有的 id（图片台带过来的型号、key 名单还没回来）= 没选中。⛔ 兜成第一条：
  // 规格会被收窄成别的型号的，发出去的也不是界面上写的那个。
  const selectedModel = useMemo(
    () => findOptionById(modelOptions, selectedOptionId),
    [modelOptions, selectedOptionId],
  )

  return { modelOptions, selectedModel }
}
