'use client'

import { useCallback } from 'react'
import { useTranslations } from 'next-intl'

import { getModelUnitPriceByStringId } from '@/constants/models/unit-prices'
import { isFreeModelOption } from '@/hooks/use-split-model-options'

/**
 * 一条模型的单价怎么写：「免费」·「$0.14 / 秒」· 没价目 = `null`（⛔ 写猜的数）。
 * 模型选择器的行与药丸、手机画布抽屉的标题行读同一份。
 */
export function useUnitPriceText() {
  const t = useTranslations('ModelPicker')
  const tCommon = useTranslations('Common')
  return useCallback(
    (option: { modelId: string; adapterType?: string }): string | null => {
      if (isFreeModelOption(option)) return t('free')
      const price = getModelUnitPriceByStringId(option.modelId)
      return price
        ? tCommon(`unitPrice.${price.unit}`, { amount: price.amount })
        : null
    },
    [t, tCommon],
  )
}
