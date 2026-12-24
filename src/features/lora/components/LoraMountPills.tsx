'use client'

import { useRef, useState } from 'react'
import { useTranslations } from 'next-intl'

import { ImageIcon, Plus } from '@/components/icons'
import { Button } from '@/components/ui/button'
import type { LoraBaseModel } from '@/features/lora/constants/lora-base-models'
import type { NumericRange } from '@/constants/provider-capabilities'
import type { LoraAssetRecord } from '@/types'
import {
  ResponsivePopover,
  ResponsivePopoverContent,
  ResponsivePopoverTrigger,
} from '@/components/ui/responsive-popover'
import { Slider } from '@/components/ui/slider'
import { Switch } from '@/components/ui/switch'
import { studioOutlineChipOpenClass } from '@/components/ui/chip'
import {
  studioToolPopoverBaseClass,
  useStudioChipPopoverMotion,
} from '@/components/business/studio-shared/primitives/tool-surface'
import { LORA_CHIP_THUMBNAIL_WIDTH } from '@/constants/lora'
import { getRunnerCheckpointById } from '@/constants/runner-checkpoints'
import { useActiveLoraStack } from '@/features/lora/hooks/use-active-lora-stack'
import { civitaiDisplayImageUrl } from '@/features/lora/lib/civitai-image-url'
import { formatLoraDisplayName } from '@/features/lora/lib/lora-display-name'
import { isLoraBaseModelMountCompatible } from '@/features/lora/lib/lora-model-compatibility'
import { useEdgeFade } from '@/hooks/use-edge-fade'
import { cn } from '@/lib/utils'

/** 家族 slug → `LoraWorkbench.familyLabel.*`；表外的原样显示。 */
export const FAMILY_LABEL_KEYS: Record<string, string> = {
  illustrious: 'illustrious',
  flux: 'flux',
  sdxl: 'sdxl',
  pony: 'pony',
  sd15: 'sd15',
  anima: 'anima',
  'anima-dit': 'anima',
  krea2: 'krea2',
  'Krea 2': 'krea2',
  'Krea 2 Turbo': 'krea2',
  'moss-image': 'mossImage',
  'MOSS Image': 'mossImage',
  qwen: 'qwen',
  'z-image': 'zImage',
  chroma: 'chroma',
}

const SOURCE_LABEL_KEYS: Record<LoraAssetRecord['source'], string> = {
  trained: 'sourceTrained',
  imported: 'sourceImported',
  curated: 'sourceCurated',
}

/**
 * 小卡里那一格「来源」。从库里直接挂上的（条目 id `civitai:` / `huggingface:` 开头）也是
 * `imported`，但没进收藏 —— 写来源站名，⛔ 写「你的收藏」（挂载不会把它加进收藏）。
 */
function sourceLabelKey(asset: LoraAssetRecord): string {
  if (asset.id.startsWith('civitai:')) return 'librarySourceCivitai'
  if (asset.id.startsWith('huggingface:')) return 'librarySourceHuggingFace'
  return `pill.${SOURCE_LABEL_KEYS[asset.source]}`
}

interface LoraMountPillsProps {
  selectedBase: LoraBaseModel | null
  /** 底模给的权重值域；不给时小卡里只写权重、没有滑杆。 */
  loraScaleConfig: NumericRange | undefined
  /** 「+ LoRA」：弹挑 LoRA 的框（锁「和当前底模装得上」）。 */
  onAddLora: () => void
  /** 小卡里「看详情」：回到「+ LoRA」那块面板、直接开这一把的详情（11-18 工作台里开库）。 */
  onOpenDetail?: (asset: LoraAssetRecord) => void
  /** 点开某颗胶囊时顺带切到它的来源图分组（手机端多挂载时无需另找入口）。 */
  onFocusLora?: (asset: LoraAssetRecord) => void
  disabled?: boolean
  className?: string
}

/**
 * LoRA 收进输入框（ui-spec ㊲ `LoraBench`）：挂上的每把一颗药丸 —— 小图 + 名字 + 权重
 * （等宽灰字），关掉的变淡、⛔ 藏；最后一颗「+ LoRA」是这一行唯一的描边药丸。
 * 点一颗在桌面从上方弹出小卡、在手机弹出半屏底部抽屉（`LoraPill`）：开关、权重、触发词、卸下。
 * ⚠ 挂载栈自取（`useActiveLoraStack`）。
 */
export function LoraMountPills({
  selectedBase,
  loraScaleConfig,
  onAddLora,
  onOpenDetail,
  onFocusLora,
  disabled = false,
  className,
}: LoraMountPillsProps) {
  const t = useTranslations('LoraWorkbench')
  const stack = useActiveLoraStack()
  // 刚挂上的那一颗弹一下：只认这一行在场之后才发生的挂载，⛔ 刷新读回的也跟着弹。
  const [seenMountAt] = useState(() => stack.mountEvent?.at ?? 0)
  const freshId =
    stack.mountEvent && stack.mountEvent.at > seenMountAt
      ? stack.mountEvent.assetId
      : null
  const supportsClipScale = Boolean(
    selectedBase?.runnerCheckpointId &&
    (getRunnerCheckpointById(selectedBase.runnerCheckpointId)?.architecture ??
      'sdxl') === 'sdxl',
  )
  // 手机单行横滑（`className` 给的）：放不下时右缘淡出；桌面换行排，量不出溢出。
  const rowRef = useRef<HTMLDivElement>(null)
  const fade = useEdgeFade(rowRef)
  return (
    <div
      ref={rowRef}
      data-assistant-field="loras"
      data-testid="lora-mount-pills"
      className={cn(
        'flex min-w-0 flex-wrap items-center gap-1.5',
        className,
        fade,
      )}
    >
      {stack.items.map((item) => (
        <LoraPill
          key={item.asset.id}
          asset={item.asset}
          fresh={item.asset.id === freshId}
          scale={item.scale ?? item.asset.defaultScale}
          clipScale={item.clipScale}
          supportsClipScale={supportsClipScale}
          enabled={item.enabled !== false}
          compatible={
            selectedBase
              ? isLoraBaseModelMountCompatible(
                  item.asset.baseModelFamily,
                  selectedBase.family,
                )
              : null
          }
          loraScaleConfig={loraScaleConfig}
          disabled={disabled}
          onEnabledChange={(value) => stack.setEnabled(item.asset.id, value)}
          onScaleChange={(value) => stack.setScale(item.asset.id, value)}
          onClipScaleChange={(value) =>
            stack.setClipScale(item.asset.id, value)
          }
          onRemove={() => stack.remove(item.asset.id)}
          onOpenDetail={
            onOpenDetail ? () => onOpenDetail(item.asset) : undefined
          }
          onFocus={onFocusLora ? () => onFocusLora(item.asset) : undefined}
        />
      ))}
      <button
        type="button"
        disabled={disabled}
        onClick={onAddLora}
        aria-label={t('pill.addLabel')}
        className="touch-target-y inline-flex h-8 shrink-0 items-center gap-1 rounded-full border border-border px-3 text-2sm text-ink-2 transition-colors duration-fast ease-standard hover:tint-hover hover:text-foreground focus-visible:outline-none focus-visible:shadow-focus disabled:pointer-events-none disabled:opacity-45"
      >
        <Plus className="size-3.5" aria-hidden />
        {t('pill.add')}
      </button>
    </div>
  )
}

interface LoraPillProps {
  asset: LoraAssetRecord
  fresh: boolean
  scale: number
  clipScale: number | undefined
  supportsClipScale: boolean
  enabled: boolean
  /** `null` = 底模未定，不说装不装得上。 */
  compatible: boolean | null
  loraScaleConfig: NumericRange | undefined
  disabled: boolean
  onEnabledChange: (enabled: boolean) => void
  onScaleChange: (scale: number) => void
  onClipScaleChange: (clipScale: number | undefined) => void
  onRemove: () => void
  onOpenDetail?: () => void
  onFocus?: () => void
}

function LoraPill({
  asset,
  fresh,
  scale,
  clipScale,
  supportsClipScale,
  enabled,
  compatible,
  loraScaleConfig,
  disabled,
  onEnabledChange,
  onScaleChange,
  onClipScaleChange,
  onRemove,
  onOpenDetail,
  onFocus,
}: LoraPillProps) {
  const t = useTranslations('LoraWorkbench')
  const [open, setOpen] = useState(false)
  const motion = useStudioChipPopoverMotion({
    side: 'top',
    align: 'start',
    sideOffset: 8,
  })
  const bad = compatible === false
  const displayName = formatLoraDisplayName(asset.name)
  const familyKey = FAMILY_LABEL_KEYS[asset.baseModelFamily]
  const family = familyKey
    ? t(`familyLabel.${familyKey}`)
    : asset.baseModelFamily
  const incompatibleLine = t('spine.incompatibleLine', { family })
  const triggers = asset.triggerWord
    .split(',')
    .map((word) => word.trim())
    .filter(Boolean)

  const cover = (sizeClass: string) =>
    asset.coverImageUrl ? (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={civitaiDisplayImageUrl(
          asset.coverImageUrl,
          LORA_CHIP_THUMBNAIL_WIDTH,
        )}
        alt=""
        loading="lazy"
        decoding="async"
        className={cn(sizeClass, 'shrink-0 bg-muted object-cover')}
      />
    ) : (
      <span
        aria-hidden
        className={cn(
          sizeClass,
          'grid shrink-0 place-items-center bg-muted text-muted-foreground',
        )}
      >
        <ImageIcon className="size-3" />
      </span>
    )

  const handleOpenChange = (next: boolean) => {
    setOpen(next)
    if (next) onFocus?.()
  }

  return (
    <ResponsivePopover open={open} onOpenChange={handleOpenChange}>
      <ResponsivePopoverTrigger asChild>
        <button
          type="button"
          disabled={disabled}
          aria-label={
            bad
              ? `${t('pill.openLabel', {
                  name: displayName,
                  scale: scale.toFixed(1),
                })} · ${incompatibleLine}`
              : t('pill.openLabel', {
                  name: displayName,
                  scale: scale.toFixed(1),
                })
          }
          className={cn(
            'touch-target-y inline-flex h-8 min-w-0 max-w-44 shrink-0 items-center gap-1.5 rounded-full bg-muted pr-3 pl-1 text-2sm text-foreground transition-[background-color,opacity] duration-fast ease-standard hover:tint-hover focus-visible:outline-none focus-visible:shadow-focus disabled:pointer-events-none md:max-w-56',
            open && studioOutlineChipOpenClass,
            !enabled && 'opacity-45',
            fresh &&
              'animate-in fade-in zoom-in-75 duration-spring-slot ease-spring-slot motion-reduce:animate-none',
          )}
        >
          {cover('size-6 rounded-full')}
          <span className="min-w-0 truncate">{displayName}</span>
          <span className="shrink-0 font-mono text-2xs tabular-nums text-muted-foreground">
            {supportsClipScale && clipScale !== undefined
              ? `${scale.toFixed(1)} / ${clipScale.toFixed(1)}`
              : scale.toFixed(1)}
          </span>
          {bad ? (
            <span
              aria-hidden
              className="size-1.5 shrink-0 rounded-full bg-status-warning"
            />
          ) : null}
        </button>
      </ResponsivePopoverTrigger>
      <ResponsivePopoverContent
        label={displayName}
        side="top"
        align="start"
        sideOffset={8}
        collisionPadding={12}
        style={motion.style}
        mobileClassName="flex flex-col gap-3.5 px-4 pt-2 pb-6"
        className={cn(
          studioToolPopoverBaseClass,
          'flex w-75 flex-col gap-3 p-3.5',
          motion.className,
        )}
      >
        <div className="flex min-w-0 items-center gap-2.5">
          {cover('size-9 rounded-md')}
          <div className="min-w-0 flex-1">
            <p className="truncate text-md font-semibold text-foreground">
              {displayName}
            </p>
            <p className="truncate text-2xs text-muted-foreground">
              {t(sourceLabelKey(asset))} · {family}
            </p>
          </div>
          <Switch
            checked={enabled}
            onCheckedChange={onEnabledChange}
            aria-label={t(enabled ? 'spine.disableLora' : 'spine.enableLora', {
              name: displayName,
            })}
          />
        </div>
        {bad ? (
          <p className="text-2xs text-status-warning">{incompatibleLine}</p>
        ) : null}
        <div className="flex flex-col gap-2">
          <div className="flex items-center gap-3 text-2sm">
            <span className="w-12 shrink-0 text-muted-foreground">
              {t('pill.weight')}
            </span>
            {loraScaleConfig ? (
              <Slider
                aria-label={t('spine.weightBarLabel', { name: displayName })}
                min={loraScaleConfig.min}
                max={loraScaleConfig.max}
                step={loraScaleConfig.step}
                value={[scale]}
                onValueChange={([value]) => {
                  if (value !== undefined) onScaleChange(value)
                }}
                disabled={!enabled}
              />
            ) : (
              <span className="flex-1" />
            )}
            <span className="w-9 shrink-0 text-right font-mono text-2xs tabular-nums text-foreground">
              {scale.toFixed(2)}
            </span>
          </div>
          {supportsClipScale && loraScaleConfig ? (
            clipScale !== undefined ? (
              <>
                <div className="flex items-center gap-3 text-2sm">
                  <span className="w-12 shrink-0 text-muted-foreground">
                    {t('pill.clipWeight')}
                  </span>
                  <Slider
                    aria-label={t('pill.clipWeightBarLabel', {
                      name: displayName,
                    })}
                    min={0}
                    max={loraScaleConfig.max}
                    step={loraScaleConfig.step}
                    value={[clipScale]}
                    onValueChange={([value]) => {
                      if (value !== undefined) onClipScaleChange(value)
                    }}
                    disabled={!enabled}
                  />
                  <span className="w-9 shrink-0 text-right font-mono text-2xs tabular-nums text-foreground">
                    {clipScale.toFixed(2)}
                  </span>
                </div>
                <div className="flex justify-end">
                  <button
                    type="button"
                    disabled={!enabled}
                    onClick={() => onClipScaleChange(undefined)}
                    className="touch-target-y rounded-sm text-2xs text-muted-foreground underline underline-offset-2 transition-colors duration-fast hover:text-foreground focus-visible:outline-none focus-visible:shadow-focus disabled:pointer-events-none disabled:opacity-45"
                  >
                    {t('pill.clipSplitReset')}
                  </button>
                </div>
              </>
            ) : (
              <div className="flex justify-end">
                <button
                  type="button"
                  disabled={!enabled}
                  onClick={() => onClipScaleChange(scale)}
                  className="touch-target-y rounded-sm text-2xs text-muted-foreground underline underline-offset-2 transition-colors duration-fast hover:text-foreground focus-visible:outline-none focus-visible:shadow-focus disabled:pointer-events-none disabled:opacity-45"
                >
                  {t('pill.clipSplitAdd')}
                </button>
              </div>
            )
          ) : null}
        </div>
        {triggers.length > 0 ? (
          <div className="flex items-start gap-3 text-2sm">
            <span className="w-12 shrink-0 pt-0.5 text-muted-foreground">
              {t('pill.triggers')}
            </span>
            <div className="flex min-w-0 flex-1 flex-wrap gap-1">
              {triggers.map((word) => (
                <span
                  key={word}
                  className="max-w-full truncate rounded-sm bg-highlight-soft px-1.5 py-0.5 font-mono text-2xs text-highlight"
                >
                  {word}
                </span>
              ))}
            </div>
          </div>
        ) : null}
        <div className="flex items-center justify-end gap-1">
          {onOpenDetail ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="touch-target-y mr-auto"
              onClick={() => {
                setOpen(false)
                onOpenDetail()
              }}
            >
              {t('benchLibrary.openDetail')}
            </Button>
          ) : null}
          <button
            type="button"
            onClick={() => {
              setOpen(false)
              onRemove()
            }}
            className="touch-target-y inline-flex h-8 items-center rounded-full px-3 text-2sm text-ink-2 transition-colors duration-fast hover:tint-hover hover:text-foreground focus-visible:outline-none focus-visible:shadow-focus"
          >
            {t('pill.remove')}
          </button>
        </div>
      </ResponsivePopoverContent>
    </ResponsivePopover>
  )
}
