'use client'

import { useCallback, useState } from 'react'
import { useTranslations } from 'next-intl'

import { Check } from '@/components/icons'
import { CIVITAI_MODEL_SEARCH_URL } from '@/constants/lora'
import { useActiveLoraStack } from '@/features/lora/hooks/use-active-lora-stack'
import { formatLoraDisplayName } from '@/features/lora/lib/lora-display-name'
import { isLoraBaseModelMountCompatible } from '@/features/lora/lib/lora-model-compatibility'
import {
  extraLoraKey,
  extraLoraLabel,
  isExtraMountedInStack,
  mountRecipeExtraLoras,
  type ExtraMountStatus,
  type OftenMountedExtra,
} from '@/features/lora/lib/lora-recipe-extra-mount'
import { resolveCivitaiLoraAPI } from '@/lib/api-client/lora-assets'
import { toCivitaiModelSearchQuery } from '@/lib/civitai-lora-reference'
import { cn } from '@/lib/utils'
import type { CivitaiRecipeExtraLora } from '@/types'

export interface LoraOftenMountedWithListProps {
  extras: readonly OftenMountedExtra[]
  /** 外部托管的状态映射（工作台传 `extraMountStatusByKey`）；缺省则本组件自管。 */
  statusByKey?: Readonly<Record<string, ExtraMountStatus>>
  /** 外部挂载回调；缺省则直接通过 `mountRecipeExtraLoras` 解析并推入当前挂载栈。 */
  onMountExtra?: (extra: CivitaiRecipeExtraLora) => void
  /** 自管挂载时的解析家族上下文（主 LoRA 的底模家族）。 */
  baseModelFamily?: string | null
  /** 自管挂载时检查与当前舞台底模是否兼容的家族（空栈或未指定则不拦）。 */
  stageBaseFamily?: string | null
  /** 顶部小标题类名（允许库详情页右栏对齐其 section 标题）。 */
  titleClassName?: string
  className?: string
}

/**
 * §4.2「常与它同挂」共现推荐列表（桌面来源图浮层 · 手机来源图卡 · 台内 `+ LoRA` 详情 ·
 * `/library/lora` 详情页共用同一份）。
 *
 * 自动检查当前 `stack.items`：即使这把 LoRA 是用户从收藏手动挂上的，也立刻显示「✓ 已挂」，
 * 避免重复挂载或误导。
 */
export function LoraOftenMountedWithList({
  extras,
  statusByKey,
  onMountExtra,
  baseModelFamily = null,
  stageBaseFamily = null,
  titleClassName,
  className,
}: LoraOftenMountedWithListProps) {
  const t = useTranslations('LoraWorkbench')
  const tExtra = useTranslations('LoraPromptControl.generate')
  const stack = useActiveLoraStack()
  const [localStatus, setLocalStatus] = useState<
    Record<string, ExtraMountStatus>
  >({})

  const handleLocalMount = useCallback(
    async (extra: CivitaiRecipeExtraLora) => {
      await mountRecipeExtraLoras({
        extras: [extra],
        stackItems: stack.items,
        baseModelFamily,
        resolveLora: resolveCivitaiLoraAPI,
        pushLora: stack.push,
        setLoraScale: stack.setScale,
        setLoraEnabled: stack.setEnabled,
        setStatus: (key, status) =>
          setLocalStatus((prev) => ({ ...prev, [key]: status })),
        isBaseCompatible:
          stageBaseFamily && stack.items.length > 0
            ? (family) =>
                isLoraBaseModelMountCompatible(family, stageBaseFamily)
            : undefined,
      })
    },
    [baseModelFamily, stack, stageBaseFamily],
  )

  if (extras.length === 0) return null

  const effectiveStatus = statusByKey ?? localStatus
  const mount = onMountExtra ?? ((extra) => void handleLocalMount(extra))

  return (
    <div className={cn('border-t border-border/50 pt-2.5', className)}>
      <p
        className={cn(
          'mb-1.5 text-2xs font-medium text-muted-foreground',
          titleClassName,
        )}
      >
        {t('generate.oftenMountedWith')}
      </p>
      <ul className="divide-y divide-border/40">
        {extras.map(({ extra, count }) => {
          const key = extraLoraKey(extra)
          const alreadyInStack = isExtraMountedInStack(extra, stack.items)
          const status = alreadyInStack ? 'mounted' : effectiveStatus[key]
          const label = formatLoraDisplayName(extraLoraLabel(extra))
          return (
            <li
              key={key}
              className="flex min-h-9 items-center gap-2 py-1 text-xs first:pt-0 last:pb-0"
            >
              <span
                title={label}
                className="min-w-0 flex-1 truncate font-medium text-foreground"
              >
                {label}
              </span>
              <span className="shrink-0 font-mono text-2xs tabular-nums text-muted-foreground">
                ×{count}
              </span>
              {status === 'mounted' ? (
                <span className="inline-flex h-7 shrink-0 items-center gap-1 rounded-full bg-status-applied-surface px-2.5 text-2xs font-medium text-status-applied">
                  <Check className="size-3" aria-hidden />
                  {tExtra('recipeExtraMounted')}
                </span>
              ) : status === 'failed' ? (
                <a
                  href={`${CIVITAI_MODEL_SEARCH_URL}?query=${encodeURIComponent(
                    toCivitaiModelSearchQuery(label),
                  )}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="touch-target-y inline-flex h-7 shrink-0 items-center rounded-full bg-muted px-2.5 text-2xs font-medium text-ink-2 transition-colors hover:text-foreground"
                >
                  {tExtra('recipeExtraSearchLink')}
                </a>
              ) : status === 'incompatible' ? (
                <span className="inline-flex h-6 shrink-0 items-center rounded-full bg-status-warning-surface px-2.5 text-2xs text-status-warning">
                  {tExtra('recipeExtraIncompatible')}
                </span>
              ) : (
                <button
                  type="button"
                  disabled={status === 'loading'}
                  onClick={() => mount(extra)}
                  className="touch-target-y inline-flex h-7 shrink-0 items-center rounded-full bg-muted px-3 text-2xs font-semibold text-foreground transition-colors duration-fast hover:tint-hover active:bg-fill-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {status === 'loading'
                    ? tExtra('recipeExtraResolving')
                    : tExtra('recipeExtraMount')}
                </button>
              )}
            </li>
          )
        })}
      </ul>
    </div>
  )
}
