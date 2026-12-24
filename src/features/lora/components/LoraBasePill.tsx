'use client'

import { useState, type ReactNode } from 'react'
import { useTranslations } from 'next-intl'

import { Check, ChevronDown } from '@/components/icons'
import {
  LORA_BASE_MODELS,
  getLoraBaseArchitectureGroup,
  type LoraBaseArchitectureGroup,
  type LoraBaseModel,
} from '@/features/lora/constants/lora-base-models'
import {
  ResponsivePopover,
  ResponsivePopoverContent,
  ResponsivePopoverTrigger,
} from '@/components/ui/responsive-popover'
import { Switch } from '@/components/ui/switch'
import {
  studioOutlineChipClass,
  studioOutlineChipOpenClass,
} from '@/components/ui/chip'
import {
  studioToolPopoverBaseClass,
  useStudioChipPopoverMotion,
} from '@/components/business/studio-shared/primitives/tool-surface'
import { cn } from '@/lib/utils'

const GROUP_ORDER: readonly LoraBaseArchitectureGroup[] = ['sdxl', 'dit']

interface LoraBasePillProps {
  /** 兼容当前挂载的底模子集（没挂 LoRA 时 = 纯底模能出图的那一份）。 */
  compatibleBases: readonly LoraBaseModel[]
  selectedBase: LoraBaseModel | null
  onSelect: (id: string) => void
  /** 有挂载才有家族约束，「只看兼容的」开关才有意义。 */
  hasMountedLora: boolean
  /** 界面上那个名字（`spine.<translationKey>` 优先）。 */
  baseLabel: (base: LoraBaseModel) => string
  /** 关闭态药丸上显示的文字（未应用配方时展示真实回落底模名，如「Anima Base v1.0（自动）」）。 */
  triggerLabel?: string | null
  /** 列表最底下那一行（本月 Runner 剩余）。 */
  footer?: ReactNode
  /** `ghost` = 贴底 44px 单行栏里的无框紧凑底模触发器。 */
  variant?: 'pill' | 'ghost'
  /** 弹层对齐，默认 `end`；底模在左端时传 `start` 防止贴出左边界。 */
  popoverAlign?: 'start' | 'end'
  /** 受控开合：LoRA 台的生成键在没有底模时打开这张列表。 */
  open?: boolean
  onOpenChange?: (open: boolean) => void
  disabled?: boolean
  className?: string
}

/**
 * 底模就是模型药丸（ui-spec ㊲）：点开和模型选择器同一种列表 —— 分 SDXL 系 / DiT 系，
 * 顶上「只看兼容的」开关，装不上的变淡写「装不上」，快出的标「快出」；兼容 = 同一家族
 * （`lora-base-models.ts`）。每行一张样图 + 名字，选中那一行浅灰底 + 勾（㉓）。
 * 桌面为锚定弹层，手机自动切换为底部抽屉（`ResponsivePopover`）。
 */
export function LoraBasePill({
  compatibleBases,
  selectedBase,
  onSelect,
  hasMountedLora,
  baseLabel,
  triggerLabel,
  footer,
  variant = 'pill',
  popoverAlign = 'end',
  open: controlledOpen,
  onOpenChange,
  disabled = false,
  className,
}: LoraBasePillProps) {
  const t = useTranslations('LoraWorkbench')
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false)
  const open = controlledOpen ?? uncontrolledOpen
  const setOpen = (next: boolean) => {
    if (controlledOpen === undefined) setUncontrolledOpen(next)
    onOpenChange?.(next)
  }
  const [onlyCompatible, setOnlyCompatible] = useState(true)
  const motion = useStudioChipPopoverMotion({
    side: 'top',
    align: popoverAlign,
    sideOffset: 8,
  })
  const compatibleIds = new Set(compatibleBases.map((base) => base.id))
  // 挂着的 LoRA 一个能装的底模都没有时整份摆出来（都标「装不上」），⛔ 点开是空的。
  const noneCompatible = compatibleBases.length === 0
  const showAll = noneCompatible || (hasMountedLora && !onlyCompatible)
  const bases = showAll ? LORA_BASE_MODELS : compatibleBases
  const groups = GROUP_ORDER.map((group) => ({
    group,
    list: bases.filter(
      (base) => getLoraBaseArchitectureGroup(base.family) === group,
    ),
  })).filter(({ list }) => list.length > 0)

  return (
    <ResponsivePopover open={open} onOpenChange={setOpen}>
      <ResponsivePopoverTrigger asChild>
        <button
          type="button"
          disabled={disabled}
          data-assistant-field="base"
          aria-label={`${t('spine.baseModel')} · ${
            selectedBase ? baseLabel(selectedBase) : t('spine.baseModelPending')
          }`}
          className={cn(
            variant === 'ghost'
              ? 'touch-target-y relative inline-flex h-8 min-w-0 max-w-56 items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 text-2sm text-foreground transition-colors duration-fast ease-standard hover:tint-hover focus-visible:outline-none focus-visible:shadow-focus disabled:pointer-events-none disabled:opacity-45'
              : cn(
                  studioOutlineChipClass,
                  'min-w-0 max-w-48 text-foreground group-data-compact/toolrow:max-w-32',
                ),
            open &&
              (variant === 'ghost'
                ? 'bg-fill-strong text-foreground'
                : studioOutlineChipOpenClass),
            className,
          )}
        >
          <span className="min-w-0 truncate">
            {selectedBase
              ? (triggerLabel ?? baseLabel(selectedBase))
              : t('spine.baseModelPending')}
          </span>
          <ChevronDown
            aria-hidden
            className={cn(
              'size-3.5 shrink-0 text-muted-foreground transition-transform duration-base ease-standard',
              open && 'rotate-180',
            )}
          />
        </button>
      </ResponsivePopoverTrigger>
      <ResponsivePopoverContent
        label={t('spine.baseModel')}
        side="top"
        align={popoverAlign}
        sideOffset={8}
        collisionPadding={12}
        style={motion.style}
        mobileClassName="flex max-h-svh flex-col px-3 pt-1 pb-6"
        className={cn(
          studioToolPopoverBaseClass,
          'flex max-h-120 w-80 flex-col p-1.5',
          motion.className,
        )}
      >
        {hasMountedLora && !noneCompatible ? (
          <label className="flex h-9 shrink-0 cursor-pointer items-center justify-between gap-2 border-b border-border px-2.5 text-2sm text-foreground coarse:h-11">
            {t('baseModal.onlyCompatible')}
            <Switch
              checked={onlyCompatible}
              onCheckedChange={setOnlyCompatible}
              aria-label={t('baseModal.onlyCompatible')}
            />
          </label>
        ) : null}
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain py-1">
          {groups.map(({ group, list }) => (
            <section key={group} className="pt-1.5">
              <p className="px-2.5 pb-1 text-2xs text-muted-foreground">
                {group === 'dit'
                  ? t('spine.baseGroupDit')
                  : t('spine.baseGroupSdxl')}
              </p>
              {list.map((base) => {
                const selected = base.id === selectedBase?.id
                const incompatible = showAll && !compatibleIds.has(base.id)
                const name = baseLabel(base)
                return (
                  <button
                    key={base.id}
                    type="button"
                    disabled={!base.available}
                    aria-pressed={selected}
                    onClick={() => {
                      onSelect(base.id)
                      setOpen(false)
                    }}
                    className={cn(
                      'touch-target-y flex h-12 w-full items-center gap-2.5 rounded-lg px-2 text-left text-2sm transition-colors duration-fast ease-standard focus-visible:outline-none focus-visible:shadow-focus disabled:cursor-not-allowed',
                      selected ? 'bg-muted' : 'hover:tint-hover',
                      (incompatible || !base.available) &&
                        'text-muted-foreground',
                    )}
                  >
                    {/* 每行一张这个底模出的样图（用户 10-25「做成图的感觉」；与首页模型栏同一张）。 */}
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={base.coverImage}
                      alt=""
                      loading="lazy"
                      decoding="async"
                      className={cn(
                        'size-8 shrink-0 rounded-md bg-muted object-cover',
                        (incompatible || !base.available) && 'opacity-50',
                      )}
                    />
                    <span
                      className={cn(
                        'min-w-0 truncate',
                        selected && 'font-semibold',
                      )}
                    >
                      {name}
                    </span>
                    {base.distilled ? (
                      <span className="shrink-0 rounded-full bg-muted px-1.5 py-px text-2xs text-muted-foreground">
                        {t('baseModal.fast')}
                      </span>
                    ) : null}
                    <span className="ml-auto shrink-0 text-2xs text-muted-foreground">
                      {selected ? (
                        <Check
                          className="size-3.5 text-foreground"
                          aria-hidden
                        />
                      ) : !base.available ? (
                        t('spine.comingSoon')
                      ) : incompatible ? (
                        t('pill.incompatible')
                      ) : null}
                    </span>
                  </button>
                )
              })}
            </section>
          ))}
        </div>
        {footer ? (
          <div className="shrink-0 border-t border-border px-2.5 pt-2 pb-1">
            {footer}
          </div>
        ) : null}
      </ResponsivePopoverContent>
    </ResponsivePopover>
  )
}
