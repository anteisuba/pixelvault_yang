'use client'

import { useTranslations } from 'next-intl'

import {
  getCapabilityChipValue,
  getRunCapabilityChips,
  isCapabilityChipVisible,
  isCapabilityChipSet,
  type CapabilityChip,
} from '@/lib/model-capability-chips'
import type { AI_ADAPTER_TYPES } from '@/constants/providers'
import { cn } from '@/lib/utils'
import { getTranslatedModelLabel } from '@/lib/model-options'
import { useStudioForm, useStudioData } from '@/contexts/studio-context'
import { useStudioRunModels } from '@/hooks/use-studio-run-models'
import type { AdvancedParams } from '@/types'
import { BlurSwap } from '@/components/ui/blur-swap'
import { Input } from '@/components/ui/input'
import { Slider } from '@/components/ui/slider'
import { Switch } from '@/components/ui/switch'
import { SlidersHorizontal } from '@/components/icons'
import { useStudioChipClasses } from '@/components/ui/chip'
import {
  StudioToolSurface,
  StudioToolSurfaceTrigger,
  studioToolSurfaceMobileClass,
  studioToolPopoverBaseClass,
  studioToolPopoverPaddingClass,
  studioToolPopoverWidthClass,
  useStudioChipPopoverMotion,
} from '@/components/business/studio-shared/primitives/tool-surface'
import { ResponsivePopoverContent } from '@/components/ui/responsive-popover'
import { CapabilitySelectControl } from '@/features/studio/components/CapabilitySelectControl'

/**
 * StudioModelCapabilityChips —— 工具行里那**一颗**「专属」药丸（owner 2026-09-26）：
 * 药丸上写改过的那一项，点开一个弹层逐项调。名单**只从能力表派生**
 * （`getModelCapabilityChips`），⛔ 组件里没有任何模型名或 adapter 分支。
 * ⚠ 这一轮没有可调的专属能力时整颗不渲染。
 *
 * 切模型时这一组跟着换，不兼容的值静默回默认（批注 36，落在
 * `pruneIncompatibleCapabilityValues`，宿主是 `useImageModelOptions`）。
 *
 * 一轮多个模型时列的是**这一轮所有模型**专属能力的并集（`getRunCapabilityChips`），
 * ⛔ 不只看主模型；不是每个模型都认的那一项注明只对谁生效。
 */
interface StudioModelCapabilityChipsProps {
  disabled?: boolean
  /**
   * 只画图标（名字照旧给读屏）：手机输入条那一行窄，⛔ 让「Model extras」这类长名字把模型名
   * 挤成一个字母（2026-11-12 英文实测）。
   */
  iconOnly?: boolean
}

export function StudioModelCapabilityChips({
  disabled = false,
  iconOnly = false,
}: StudioModelCapabilityChipsProps) {
  const { state, dispatch } = useStudioForm()
  const { imageUpload } = useStudioData()
  const { runModels } = useStudioRunModels()
  const t = useTranslations('StudioCapabilityChips')
  const tModels = useTranslations('Models')

  const hasReferenceImage = imageUpload.referenceImages.length > 0
  const chips = getRunCapabilityChips(runModels).filter((chip) =>
    isCapabilityChipVisible(chip, state.advancedParams, hasReferenceImage),
  )
  if (chips.length === 0) return null

  const modelLabels = (indexes: readonly number[]) =>
    [
      ...new Set(
        indexes.map((index) =>
          getTranslatedModelLabel(tModels, runModels[index].modelId),
        ),
      ),
    ].join(' · ')

  return (
    <CapabilitySingleChip
      chips={chips}
      params={state.advancedParams}
      disabled={disabled}
      hasReferenceImage={hasReferenceImage}
      sectionLabel={t('sectionLabel', {
        model: modelLabels(runModels.map((_, index) => index)),
      })}
      // 不是这一轮每个模型都认的那一项 —— 说清只对谁生效。
      scopeNotes={
        new Map(
          chips
            .filter((chip) => chip.modelIndexes.length < runModels.length)
            .map((chip) => [
              chip.capability,
              t('onlyFor', { models: modelLabels(chip.modelIndexes) }),
            ]),
        )
      }
      iconOnly={iconOnly}
      onParamsChange={(next) =>
        dispatch({ type: 'SET_ADVANCED_PARAMS', payload: next })
      }
    />
  )
}

/**
 * 专属那几项的**面板本体**，不带触发器（画布图片卡的 `⚙` 弹层下半段，spec §3
 * B1：chip `专属` 并进 ⚙ 之后由那一颗弹层来装）。没有可显示的项返回 null。
 */
export function ModelCapabilityControlPanel({
  models,
  params,
  onParamsChange,
  hasReferenceImage,
  disabled = false,
}: {
  models: readonly { adapterType: AI_ADAPTER_TYPES; modelId: string }[]
  params: AdvancedParams
  onParamsChange: (next: AdvancedParams) => void
  hasReferenceImage: boolean
  disabled?: boolean
}) {
  const t = useTranslations('StudioCapabilityChips')
  const tModels = useTranslations('Models')
  const visibleChips = getRunCapabilityChips(models).filter((chip) =>
    isCapabilityChipVisible(chip, params, hasReferenceImage),
  )
  if (visibleChips.length === 0) return null
  const sectionLabel = t('sectionLabel', {
    model: [
      ...new Set(
        models.map((model) => getTranslatedModelLabel(tModels, model.modelId)),
      ),
    ].join(' · '),
  })
  return (
    <CapabilityControlList
      chips={visibleChips}
      params={params}
      disabled={disabled}
      hasReferenceImage={hasReferenceImage}
      sectionLabel={sectionLabel}
      scopeNotes={new Map()}
      onParamsChange={onParamsChange}
    />
  )
}

type Translate = (
  key: string,
  values?: Record<string, string | number>,
) => string

/** chip 上「画质 · 高」后半截那个值；开关档没有值可写。 */
function capabilityValueLabel(
  chip: CapabilityChip,
  value: string | number | boolean,
  t: Translate,
  tAdvanced: Translate,
): string | null {
  if (chip.kind === 'select') {
    return tAdvanced(`${chip.capability}Option.${String(value)}`)
  }
  if (chip.kind === 'slider') {
    return chip.capability === 'referenceStrength'
      ? `${Math.round(Number(value) * 100)}%`
      : String(value)
  }
  if (chip.kind === 'text') {
    // 文本档不把整串塞进 chip —— 只报「填了多少字」，正文在弹层里读。
    return t('textFilled', { count: String(value).length })
  }
  return null
}

/**
 * 改过的那几项写成一句：第一项「名 值」，再多写「+N」；一项都没改返回 null。
 */
function capabilitySetSummary(
  setChips: readonly CapabilityChip[],
  params: AdvancedParams,
  t: Translate,
  tAdvanced: Translate,
): string | null {
  const first = setChips[0]
  if (!first) return null
  const label = t(`capability.${first.capability}`)
  const valueLabel = capabilityValueLabel(
    first,
    getCapabilityChipValue(first, params),
    t,
    tAdvanced,
  )
  const firstText = valueLabel ? `${label} ${valueLabel}` : label
  return `${firstText}${setChips.length > 1 ? ` +${setChips.length - 1}` : ''}`
}

/**
 * 一项专属能力的**控件本体**（分段 / 下拉 / 文本 / 滑条）—— 只画控件，名字与说明由
 * 外面那一行画（说明挂在名字的悬停上）。开关档不走这里（它就是一颗 Switch）。
 */
function CapabilityControlBody({
  chip,
  value,
  label,
  disabled,
  update,
}: {
  chip: CapabilityChip
  value: string | number | boolean
  label: string
  disabled: boolean
  update: (patch: Partial<AdvancedParams>) => void
}) {
  const tAdvanced = useTranslations('AdvancedSettings')
  if (chip.kind === 'select' && chip.options) {
    return (
      <CapabilitySelectControl
        chip={chip}
        value={String(value)}
        label={label}
        disabled={disabled}
        onChange={(next) =>
          update({ [chip.capability]: next } as AdvancedParams)
        }
      />
    )
  }
  if (chip.kind === 'text' && chip.maxLength) {
    return (
      <div className="flex min-w-0 flex-col gap-1">
        <Input
          value={String(value)}
          maxLength={chip.maxLength}
          disabled={disabled}
          aria-label={label}
          placeholder={tAdvanced(`${chip.capability}Placeholder`)}
          onChange={(event) =>
            update({
              [chip.capability]: event.target.value,
            } as AdvancedParams)
          }
        />
        <span className="text-right font-mono text-2xs text-muted-foreground tabular-nums">
          {String(value).length} / {chip.maxLength}
        </span>
      </div>
    )
  }
  if (chip.kind === 'slider' && chip.range) {
    const shown =
      chip.capability === 'referenceStrength'
        ? `${Math.round(Number(value) * 100)}%`
        : String(value)
    return (
      <div className="flex min-w-0 items-center gap-2.5">
        <Slider
          min={chip.range.min}
          max={chip.range.max}
          step={chip.range.step}
          value={[Number(value)]}
          onValueChange={([next]) =>
            update({ [chip.capability]: next } as AdvancedParams)
          }
          disabled={disabled}
          aria-label={label}
          className="min-w-0 flex-1"
        />
        <span className="w-9 shrink-0 text-right font-mono text-2sm text-muted-foreground tabular-nums">
          {shown}
        </span>
      </div>
    )
  }
  return null
}

/**
 * 专属的**一行**（owner 2026-10-07「专属」A1）：名字在左（说明挂在悬停上），控件在右；
 * 开关档整行就是「名字 + Switch」。⛔ 不再把说明常驻成一段灰字 —— 弹层高度因此
 * 大约是原来的一半。
 */
function CapabilityRow({
  chip,
  params,
  disabled,
  hasReferenceImage,
  scopeNote,
  update,
}: {
  chip: CapabilityChip
  params: AdvancedParams
  disabled: boolean
  hasReferenceImage: boolean
  scopeNote?: string
  update: (patch: Partial<AdvancedParams>) => void
}) {
  const t = useTranslations('StudioCapabilityChips')
  const tAdvanced = useTranslations('AdvancedSettings')
  const label = t(`capability.${chip.capability}`)
  const value = getCapabilityChipValue(chip, params)
  const unavailable = chip.requiresReferenceImage && !hasReferenceImage
  const hint = tAdvanced(`${chip.capability}Hint`)
  // 开关那一行整行能点。
  const Line = chip.kind === 'toggle' ? 'label' : 'div'

  return (
    <div
      data-testid="capability-row"
      data-capability={chip.capability}
      className="flex min-w-0 flex-col gap-0.5"
    >
      <Line className="flex min-h-9 min-w-0 items-center gap-3">
        <span
          title={hint}
          className="w-16 shrink-0 cursor-help text-2sm leading-tight text-foreground"
        >
          {label}
        </span>
        <div className="flex min-w-0 flex-1 justify-end">
          {chip.kind === 'toggle' ? (
            <Switch
              checked={value === true}
              disabled={disabled || unavailable}
              aria-label={label}
              onCheckedChange={(checked) =>
                update({ [chip.capability]: checked } as AdvancedParams)
              }
            />
          ) : unavailable ? (
            <span className="min-w-0 flex-1 text-2xs text-muted-foreground">
              {t('needsReference')}
            </span>
          ) : (
            <div className="min-w-0 flex-1">
              <CapabilityControlBody
                chip={chip}
                value={value}
                label={label}
                disabled={disabled}
                update={update}
              />
            </div>
          )}
        </div>
      </Line>
      {scopeNote ? (
        <span className="pl-19 text-2xs text-muted-foreground">
          {scopeNote}
        </span>
      ) : null}
    </div>
  )
}

/** 这一轮的专属能力逐项一行（单颗 chip 的弹层身体）。 */
function CapabilityControlList({
  chips,
  params,
  disabled,
  hasReferenceImage,
  sectionLabel,
  scopeNotes,
  onParamsChange,
}: {
  chips: CapabilityChip[]
  params: AdvancedParams
  disabled: boolean
  hasReferenceImage: boolean
  sectionLabel: string
  scopeNotes: ReadonlyMap<string, string>
  onParamsChange: (next: AdvancedParams) => void
}) {
  // ⚠ 整个对象带过去，只换一个键 —— 宿主那一侧是整体替换。
  const update = (patch: Partial<AdvancedParams>) =>
    onParamsChange({ ...params, ...patch })

  return (
    <div className="flex flex-col gap-1">
      <span className="pb-1 text-2xs text-muted-foreground">
        {sectionLabel}
      </span>
      {chips.map((chip) => (
        <CapabilityRow
          key={chip.capability}
          chip={chip}
          params={params}
          disabled={disabled}
          hasReferenceImage={hasReferenceImage}
          scopeNote={scopeNotes.get(chip.capability)}
          update={update}
        />
      ))}
    </div>
  )
}

/**
 * 那一颗专属 chip 本体。chip 上写第一项改过的值（再多写「+N」），点开一个弹层，
 * 每项一行：开关就是开关，其余是控件本体。
 */
function CapabilitySingleChip({
  chips,
  params,
  disabled,
  hasReferenceImage,
  sectionLabel,
  scopeNotes,
  iconOnly,
  onParamsChange,
}: {
  chips: CapabilityChip[]
  params: AdvancedParams
  disabled: boolean
  hasReferenceImage: boolean
  sectionLabel: string
  scopeNotes: ReadonlyMap<string, string>
  iconOnly: boolean
  onParamsChange: (next: AdvancedParams) => void
}) {
  const t = useTranslations('StudioCapabilityChips')
  const tAdvanced = useTranslations('AdvancedSettings')
  const chipClasses = useStudioChipClasses()
  // `iconOnly` = 手机那一行（跟在左边一串后面），左缘对齐自己；桌面这颗在右组，往左展开。
  const align = iconOnly ? 'start' : 'end'
  const popoverMotion = useStudioChipPopoverMotion({
    side: 'top',
    align,
    sideOffset: 8,
  })

  const setChips = chips.filter((chip) => isCapabilityChipSet(chip, params))
  const setText = capabilitySetSummary(setChips, params, t, tAdvanced)
  const chipText = setText
    ? `${t('singleChipLabel')} · ${setText}`
    : t('singleChipLabel')

  return (
    <StudioToolSurface>
      <StudioToolSurfaceTrigger asChild>
        <button
          type="button"
          disabled={disabled}
          aria-label={sectionLabel}
          data-assistant-field="capabilities"
          className={cn(
            chipClasses.trigger,
            setChips.length > 0 && chipClasses.set,
            'data-[state=open]:bg-fill-strong data-[state=open]:text-foreground',
          )}
        >
          <SlidersHorizontal aria-hidden />
          {/* 换模型清回默认 / 改了某项 = 字糊一下换掉，⛔ 跳字。 */}
          {iconOnly ? null : <BlurSwap swapKey={chipText}>{chipText}</BlurSwap>}
        </button>
      </StudioToolSurfaceTrigger>
      <ResponsivePopoverContent
        style={popoverMotion.style}
        label={sectionLabel}
        align={align}
        side="top"
        sideOffset={8}
        className={cn(
          studioToolPopoverBaseClass,
          studioToolPopoverWidthClass.action,
          studioToolPopoverPaddingClass.small,
          popoverMotion.className,
        )}
        mobileClassName={studioToolSurfaceMobileClass.action}
      >
        <CapabilityControlList
          chips={chips}
          params={params}
          disabled={disabled}
          hasReferenceImage={hasReferenceImage}
          sectionLabel={sectionLabel}
          scopeNotes={scopeNotes}
          onParamsChange={onParamsChange}
        />
      </ResponsivePopoverContent>
    </StudioToolSurface>
  )
}
