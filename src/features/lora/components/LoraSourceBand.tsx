'use client'

import { useTranslations } from 'next-intl'

import { ChevronRight } from '@/components/icons'
import { formatLoraDisplayName } from '@/features/lora/lib/lora-display-name'
import { cn } from '@/lib/utils'

export type LoraSourceBandMode = 'hidden' | 'line' | 'open'

export interface LoraSourceBandGroup {
  readonly id: string
  readonly name: string
  /** 这把 LoRA 的封面；没有时画一格占位。 */
  readonly cover: string | null
}

interface LoraSourceBandProps {
  /** `hidden` = 没挂 LoRA；`line` = 顶上那颗入口药丸；`open` = 右侧舞台正展开样例面板。 */
  mode: LoraSourceBandMode
  onExpand: () => void
  onFold: () => void
  groups: readonly LoraSourceBandGroup[]
  activeGroupId: string | null
  /** 当前那组出过几张；还在取的时候是 `null`。 */
  count: number | null
  /** 药丸左边的三张小圆图。 */
  lineThumbs: readonly string[]
}

/**
 * 桌面 LoRA 台顶栏的「{LoRA} 出过的图 N ›」入口药丸。
 *
 * 点它不再从左上角弹窄浮层（会遮住画布且横滚截断多 LoRA），而是在右侧全高舞台展开
 * `LoraSourceStagePanel`（自动换行切 LoRA + 每卡标出实际叠挂的 LoRA + 右栏「常与它同挂」点击筛选）。
 */
export function LoraSourceBand({
  mode,
  onExpand,
  onFold,
  groups,
  activeGroupId,
  count,
  lineThumbs,
}: LoraSourceBandProps) {
  const t = useTranslations('LoraWorkbench.generate.band')

  if (mode === 'hidden') return null

  const active = mode === 'open'
  const activeName = formatLoraDisplayName(
    groups.find((group) => group.id === activeGroupId)?.name ??
      groups[0]?.name ??
      '',
  )

  return (
    <div
      data-testid="lora-source-band"
      data-mode={mode}
      className="relative min-w-0"
    >
      <button
        type="button"
        onClick={active ? onFold : onExpand}
        aria-expanded={active}
        className={cn(
          'touch-target-y flex h-9 max-w-full items-center gap-2 rounded-full bg-muted pr-3 pl-1.5 text-2sm text-ink-2 transition-colors duration-fast ease-standard hover:tint-hover focus-visible:outline-none focus-visible:shadow-focus',
          active && 'bg-fill-strong font-semibold text-foreground shadow-ring',
        )}
      >
        {lineThumbs.length > 0 ? (
          <span className="flex shrink-0 items-center">
            {lineThumbs.slice(0, 3).map((url, index) => (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                key={url}
                src={url}
                alt=""
                loading="lazy"
                className={cn(
                  'size-6 shrink-0 rounded-full bg-muted object-cover ring-2 ring-muted',
                  index > 0 && '-ml-2',
                )}
              />
            ))}
          </span>
        ) : null}
        <span className="min-w-0 truncate">
          {count === 0
            ? t('lineEmpty', { name: activeName })
            : t('lineTitle', { name: activeName })}
        </span>
        {count ? (
          <b className="shrink-0 font-semibold tabular-nums text-foreground">
            {count}
          </b>
        ) : null}
        <ChevronRight
          className={cn(
            'size-3 shrink-0 transition-transform duration-base ease-standard motion-reduce:transition-none',
            active && 'rotate-90',
          )}
          aria-hidden
        />
      </button>
    </div>
  )
}
