'use client'

import { memo, useMemo } from 'react'
import { useTranslations } from 'next-intl'

import { formatUnitPriceAmount } from '@/constants/models/unit-prices'
import {
  estimateGenerationCost,
  type CostPreviewBasis,
} from '@/lib/generation-cost'

export type { CostPreviewBasis }

/**
 * 只要 id —— 不收整个 `SelectedModelOption`。这颗组件唯一需要知道的是「这一轮跑
 * 哪些模型」，把整个选项对象收进来会让它跟着模型面板的形状一起变。
 */
interface CostPreviewModel {
  optionId: string
  modelId: string
}

/** 计价口径由调用方声明，不由组件猜（形状见 `lib/generation-cost.ts`）。 */
interface StudioCostPreviewProps {
  /** 这一轮要跑的模型名单（主模型 + 额外模型）。 */
  models: readonly CostPreviewModel[]
  basis: CostPreviewBasis
}

/**
 * 成本预览 —— 输入框里的**一行** mono 文本（`约 $0.12 · 5s × $0.024/s`）。
 *
 * ## 两条底线
 *
 * 1. **缺价的模型绝不折进那个数**。`MODEL_UNIT_PRICES` 的策略是宁可留空不填猜的
 *    数（一个错的数比没有数更糟），预览这一侧必须把这条守住：有价的照加，有缺价的
 *    就把合计从「约 $X」降级成「约 $X 起」——
 *    ⭐ 少一个加数的和是**下限**，不是等号。写成等号就等于替缺价模型填了个 0。
 * 2. **单位必须与档位对上**。图片档只加 `unit: 'image'`，视频档只加
 *    `unit: 'second'`；对不上的当缺价，不当 0。按秒的和按张的相加没有意义。
 *
 * ## 视频档为什么会出现「起」
 *
 * 单价表的视频口径钉死在 720p（见 `unit-prices.ts` 文件头）。用户选了别的档时，
 * 只有逐档核过 `resolutionAmounts` 的模型给得出精确数，其余按缺价处理 ——
 * 拿 720p 的数去顶 1080p 会把 Seedance 2.0 说便宜 2.25 倍。**报「起」是诚实的，
 * 报一个腰斩的等号不是。**
 *
 * ⚠ 单价是**参考价不是计费依据**（见 `unit-prices.ts` 文件头）：口径按产品实际
 * 发出去的尺寸取档，扣费走服务端 credit policy。所以永远带「约」，即使算式是精确的。
 */
export const StudioCostPreview = memo(function StudioCostPreview({
  models,
  basis,
}: StudioCostPreviewProps) {
  const t = useTranslations('StudioV2')

  const { total, pricedCount, unpricedCount, rangeBounds, videoPerSecond } =
    useMemo(() => estimateGenerationCost(models, basis), [models, basis])

  // 没选模型、或者一个价都报不出时不占位：拿一条空信息去挤别的没有意义。
  if (pricedCount === 0 && !rangeBounds) return null

  const amount = rangeBounds
    ? t(unpricedCount > 0 ? 'costApproxRangeFrom' : 'costApproxRange', {
        min: formatUnitPriceAmount(total + rangeBounds.min),
        max: formatUnitPriceAmount(total + rangeBounds.max),
      })
    : t(unpricedCount > 0 ? 'costApproxFrom' : 'costApprox', {
        amount: formatUnitPriceAmount(total),
      })
  // 后半段的 `Ns × $Y/s` 是**算式本身**，让「这个数怎么来的」在一行里说得清。
  const rate =
    basis.kind === 'video' && videoPerSecond !== null
      ? t('costVideoRate', {
          duration: basis.durationSeconds,
          rate: formatUnitPriceAmount(videoPerSecond),
        })
      : null
  return (
    <p
      data-testid="studio-mobile-cost-line"
      className="truncate font-mono text-2xs tabular-nums text-muted-foreground"
    >
      {rate ? `${amount} · ${rate}` : amount}
    </p>
  )
})
