'use client'

import { useMemo, useRef, useState, type ReactNode } from 'react'
import { motion, useReducedMotion } from 'motion/react'
import { useTranslations } from 'next-intl'

import { Check, ChevronDown } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { STUDIO_BENCH_CARD_BODY_CLASS } from '@/components/business/studio-shared/chrome/StudioBenchColumns'
import {
  StudioToolSurface,
  StudioToolSurfaceTrigger,
  studioToolPopoverBaseClass,
  studioToolSurfaceMobileClass,
  useStudioChipPopoverMotion,
} from '@/components/business/studio-shared/primitives/tool-surface'
import { ResponsivePopoverContent } from '@/components/ui/responsive-popover'
import { EASE_STANDARD, LIQUID_TIMING } from '@/constants/motion'
import { getCapabilityConfig } from '@/constants/provider-capabilities'
import { studioTagLibraryDetailPath } from '@/constants/studio-shell'
import { useStudioForm } from '@/contexts/studio-context'
import { useNovelAiCharacters } from '@/hooks/use-novelai-characters'
import { useStudioRunModels } from '@/hooks/use-studio-run-models'
import { useTagMetaLookup } from '@/hooks/use-tag-meta-lookup'
import { useTagTargetFlash } from '@/hooks/use-tag-target-flash'
import { useRouter } from '@/i18n/navigation'
import {
  getCapabilityChipValue,
  getModelCapabilityChips,
} from '@/lib/model-capability-chips'
import { parseTagChips, serializeTagChips } from '@/lib/tag-composer'
import { danbooruTagFromChip } from '@/lib/tag-lookup'
import { cn } from '@/lib/utils'
import type { AdvancedParams } from '@/types'
import type { TagChip } from '@/types/tag-composer'
import {
  StudioTagCharacterExtras,
  StudioTagCountHint,
  StudioTagSceneTexts,
  useStudioTagCountMarks,
} from './StudioTagCast'
import {
  StudioTagTextField,
  type StudioTagTextFieldHandle,
} from './StudioTagTextField'
import { StudioTagTranslationStrip } from './StudioTagTranslationStrip'
import { StudioTagActiveBlocksBar } from './StudioTagBlocksPanel'
import { StudioTagPageTabs } from './StudioTagPageTabs'
import { StudioTagAddCharacter } from './StudioTagAddCharacter'
import {
  StudioTagCharacterMenuExtra,
  sameTags,
} from './StudioTagCharacterMenuExtra'

const WHOLE = 'whole'
const TRANSLATION_STRIP_STORAGE_KEY = 'antei.tagStudio.showTranslations'

function readSavedTranslationStripPreference(): boolean {
  if (typeof window === 'undefined') return false
  try {
    return window.localStorage.getItem(TRANSLATION_STRIP_STORAGE_KEY) === '1'
  } catch {
    return false
  }
}

/**
 * 标签台桌面输入卡的正文（owner 2026-12-24 共用左栏；满高双栏 2026-11-27）：
 *
 * 1. 页签行 `整体 n · 角色 1 n ⋯ · ＋ 加角色 ▾` —— 只有支持角色的型号才有这一行。
 * 2. 正向占满剩下的高，点哪都能写；负向在一条细线底下，两块都随当前页签联动。⛔ 块上不写
 *    「正向 · 整体」这类小标题：在写哪一页看页签。支持 `1.3::tag::` / `-2::blurry::`。
 * 3. 写了东西之后，各自底下右端才出一行小字：质量 / UC 预设（就地切）· 译 · 个数。预设是
 *    我们替她拼进去的字，能出图的时候必须看得见。
 * 4. 当前页的扩展行（整体 = 画面文字；角色 = 互动 · 台词）。
 *
 * 挂着的图（`references`）排在最上面，和别的台一样在字的上面（owner 2026-12-25）。
 */
export function StudioTagsDesktopEditor({
  tagModelId,
  disabled,
  carry,
  onOpenBlocks,
  references,
}: {
  tagModelId?: string
  /** 正在出图：只锁预设（质量 / UC）；写的字照改 —— 改的是下一张。 */
  disabled: boolean
  /** 从自然语言台带过来的那一句「正在翻成标签…」（只挂整体页）。 */
  carry: ReactNode
  /** 展开右侧「提示词积木」面板（用于正向/负向写词卡内嵌的前置/后置积木条）。 */
  onOpenBlocks?: () => void
  /** 挂着的图（`StudioTagReferenceRows`）：整张图的，换页签时不动。 */
  references: ReactNode
}) {
  const t = useTranslations('StudioTags')
  const tAdvanced = useTranslations('AdvancedSettings')
  const router = useRouter()
  const lookup = (chip: TagChip) => {
    const tag = danbooruTagFromChip(chip.text)
    if (tag)
      router.push(
        studioTagLibraryDetailPath(tag.name, tag.artist ? 'artist' : undefined),
      )
  }
  const reducedMotion = useReducedMotion()
  const { state, dispatch } = useStudioForm()
  const { runModels } = useStudioRunModels()
  const characters = useNovelAiCharacters()
  const flashing = useTagTargetFlash()

  const activeIndex =
    characters.mode &&
    state.activeTagCharacterIndex !== null &&
    state.activeTagCharacterIndex < characters.characters.length
      ? state.activeTagCharacterIndex
      : null
  const character =
    activeIndex === null ? null : characters.characters[activeIndex]
  const characterDisabled = character?.enabled === false
  const marks = useStudioTagCountMarks(activeIndex)

  const positiveOf = (index: number | null): readonly TagChip[] => {
    if (index === null) return state.tagChips
    const who = characters.characters[index]
    return who ? parseTagChips(who.prompt) : []
  }
  const negativeOf = (index: number | null): readonly TagChip[] => {
    if (index === null) return state.tagNegativeChips
    const who = characters.characters[index]
    return who ? parseTagChips(who.negativePrompt) : []
  }
  const people = characters.mode ? characters.characters : []

  const positiveChips = positiveOf(activeIndex)
  const negativeChips = negativeOf(activeIndex)

  const positiveFieldRef = useRef<StudioTagTextFieldHandle>(null)
  const negativeFieldRef = useRef<StudioTagTextFieldHandle>(null)
  const [showTranslations, setShowTranslations] = useState(
    readSavedTranslationStripPreference,
  )
  const toggleTranslations = () => {
    setShowTranslations((current) => {
      const next = !current
      try {
        window.localStorage.setItem(
          TRANSLATION_STRIP_STORAGE_KEY,
          next ? '1' : '0',
        )
      } catch {
        // Ignore storage errors in restricted contexts
      }
      return next
    })
  }
  const allVisibleTagTexts = useMemo(
    () => [
      ...positiveChips.map((chip) => chip.text),
      ...negativeChips.map((chip) => chip.text),
    ],
    [negativeChips, positiveChips],
  )
  const sharedTagMeta = useTagMetaLookup(allVisibleTagTexts, showTranslations)

  /** 这一页写了东西：预设 · 译 · 个数那两行才出来。 */
  const written = positiveChips.length > 0 || negativeChips.length > 0

  const setChips = (polarity: 'positive' | 'negative', next: TagChip[]) => {
    if (activeIndex === null) {
      dispatch({ type: 'SET_TAG_CHIPS', payload: { polarity, chips: next } })
      return
    }
    characters.update(
      activeIndex,
      polarity === 'positive'
        ? { prompt: serializeTagChips(next) }
        : { negativePrompt: serializeTagChips(next) },
    )
  }

  const who =
    activeIndex === null
      ? null
      : people[activeIndex]?.label ||
        t('workbench.characterNumber', { number: activeIndex + 1 })

  const positiveLabel = who
    ? t('characterPositiveLabel', { number: (activeIndex ?? 0) + 1 })
    : t('positiveLabel')
  const negativeLabel = who
    ? `${t('tabs.negative')} · ${who}`
    : t('tabs.negative')
  const positivePlaceholder =
    activeIndex === null
      ? t('tabs.wholePlaceholder')
      : t('tabs.characterPlaceholder', { number: activeIndex + 1 })

  // 当前所选模型是否支持自定义负向提示词（V5 Medium 锁定 Heavy UC、忽略自定义负向）。
  const supportsCustomNegative =
    runModels.length === 0 ||
    runModels.some((model) =>
      getCapabilityConfig(
        model.adapterType,
        model.modelId,
      ).capabilities.includes('negativePrompt'),
    )
  const capabilityChips = runModels.flatMap((model) =>
    getModelCapabilityChips(model.adapterType, model.modelId),
  )
  const qualityPresetChip = capabilityChips.find(
    (entry) => entry.capability === 'qualityToggle',
  )
  const qualityPresetValue = qualityPresetChip
    ? String(getCapabilityChipValue(qualityPresetChip, state.advancedParams))
    : null
  const ucPresetChip = capabilityChips.find(
    (entry) => entry.capability === 'ucPreset',
  )
  const ucPresetValue = ucPresetChip
    ? String(getCapabilityChipValue(ucPresetChip, state.advancedParams))
    : null
  // UC 预设是整张图的，只在整体页给。
  const ucPresetSwitchable =
    activeIndex === null && Boolean(ucPresetChip?.options)

  return (
    <>
      {characters.mode ? (
        <div className="flex min-w-0 shrink-0 items-center px-4.5 pt-4.5">
          <StudioTagPageTabs
            whole={{
              count: state.tagChips.length,
              preview: serializeTagChips(state.tagChips),
            }}
            characters={people.map((person, index) => ({
              count: parseTagChips(person.prompt).length,
              enabled: person.enabled !== false,
              flashing: flashing === index,
              preview: person.prompt,
              label: person.label,
              dirty: person.origin
                ? !sameTags(person.prompt, person.origin.tags)
                : false,
              menuExtra: (
                <StudioTagCharacterMenuExtra
                  index={index}
                  character={person}
                  fallbackName={t('workbench.characterNumber', {
                    number: index + 1,
                  })}
                  onUpdate={characters.update}
                />
              ),
            }))}
            activeIndex={activeIndex}
            addControl={
              <StudioTagAddCharacter
                full={characters.characters.length >= characters.max}
                onAdd={({ prompt, ...extra }) => {
                  characters.add(prompt, extra)
                }}
              />
            }
            onSelect={(index) => characters.select(index)}
            onEnabledChange={(index, enabled) =>
              characters.update(index, { enabled })
            }
            onRemove={characters.remove}
          />
        </div>
      ) : null}

      <div
        className={cn(STUDIO_BENCH_CARD_BODY_CLASS, characters.mode && 'pt-3')}
      >
        {references}
        <motion.div
          key={activeIndex ?? WHOLE}
          initial={
            reducedMotion
              ? false
              : { opacity: 0, filter: `blur(${LIQUID_TIMING.blurPx}px)` }
          }
          animate={{ opacity: 1, filter: 'blur(0px)' }}
          transition={{
            delay: LIQUID_TIMING.swapInDelayS,
            duration: LIQUID_TIMING.swapInS,
            ease: EASE_STANDARD,
          }}
          className="flex min-w-0 shrink-0 grow flex-col gap-3"
        >
          <div
            data-assistant-field="prompt"
            className="flex min-w-0 grow flex-col gap-1.5"
          >
            {activeIndex === null && onOpenBlocks ? (
              <StudioTagActiveBlocksBar
                target="positive"
                position="prefix"
                variant="inline"
                onOpenBlocks={onOpenBlocks}
              />
            ) : null}
            <StudioTagTextField
              fieldRef={positiveFieldRef}
              variant="panel"
              showWeightControls
              enableCooccurrence
              tagMeta={showTranslations ? sharedTagMeta.items : undefined}
              modelId={tagModelId}
              label={positiveLabel}
              placeholder={positivePlaceholder}
              polarity="positive"
              chips={positiveChips}
              markedTags={marks}
              disabled={characterDisabled}
              onChange={(next) => setChips('positive', next)}
              status={activeIndex === null ? carry : undefined}
              onLookup={lookup}
            />
            {activeIndex === null && onOpenBlocks ? (
              <StudioTagActiveBlocksBar
                target="positive"
                position="suffix"
                variant="inline"
                onOpenBlocks={onOpenBlocks}
              />
            ) : null}
            {showTranslations ? (
              <StudioTagTranslationStrip
                chips={positiveChips}
                tagMeta={sharedTagMeta.items}
                loading={sharedTagMeta.loading}
                disabled={characterDisabled}
                onSelectIndex={(index) =>
                  positiveFieldRef.current?.focusTagAt(index)
                }
                onLookup={lookup}
                onRemove={(index) =>
                  setChips(
                    'positive',
                    positiveChips.filter((_, i) => i !== index),
                  )
                }
              />
            ) : null}
            {written ? (
              <TagLine>
                {activeIndex === null &&
                qualityPresetChip?.options &&
                qualityPresetValue ? (
                  <InlinePresetSwitcher
                    options={qualityPresetChip.options}
                    value={qualityPresetValue}
                    disabled={disabled}
                    triggerLabel={t('qualityPresetTrigger', {
                      preset: tAdvanced(
                        `qualityToggleOption.${qualityPresetValue}`,
                      ),
                    })}
                    shortLabel={t('qualityPresetShort', {
                      preset: tAdvanced(
                        `qualityToggleOption.${qualityPresetValue}`,
                      ),
                    })}
                    menuLabel={t('qualityPresetMenuLabel')}
                    labelFor={(option) =>
                      tAdvanced(`qualityToggleOption.${option}`)
                    }
                    onChange={(next) =>
                      dispatch({
                        type: 'SET_ADVANCED_PARAMS',
                        payload: {
                          ...state.advancedParams,
                          qualityToggle:
                            next as AdvancedParams['qualityToggle'],
                        },
                      })
                    }
                  />
                ) : null}
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  aria-pressed={showTranslations}
                  onClick={toggleTranslations}
                  className="aria-pressed:bg-fill-strong aria-pressed:text-foreground"
                >
                  {t('translationStrip.toggle')}
                </Button>
                {/* 有页签时个数写在页签上，⛔ 同一个数说两遍。 */}
                {characters.mode ? null : (
                  <TagCount value={positiveChips.length} />
                )}
              </TagLine>
            ) : null}
            {characters.mode ? (
              <StudioTagCountHint
                activeIndex={activeIndex}
                mobile={false}
                disabled={characterDisabled}
              />
            ) : null}
          </div>

          {supportsCustomNegative ? (
            <div
              data-assistant-field="negativePrompt"
              className="flex min-w-0 flex-col gap-1.5 border-t border-border pt-3"
            >
              {activeIndex === null && onOpenBlocks ? (
                <StudioTagActiveBlocksBar
                  target="negative"
                  position="prefix"
                  variant="inline"
                  onOpenBlocks={onOpenBlocks}
                />
              ) : null}
              <StudioTagTextField
                fieldRef={negativeFieldRef}
                variant="panel-compact"
                showWeightControls
                enableCooccurrence
                tagMeta={showTranslations ? sharedTagMeta.items : undefined}
                modelId={tagModelId}
                label={negativeLabel}
                placeholder={t('tabs.negativePlaceholder')}
                polarity="negative"
                chips={negativeChips}
                disabled={characterDisabled}
                onChange={(next) => setChips('negative', next)}
                onLookup={lookup}
              />
              {activeIndex === null && onOpenBlocks ? (
                <StudioTagActiveBlocksBar
                  target="negative"
                  position="suffix"
                  variant="inline"
                  onOpenBlocks={onOpenBlocks}
                />
              ) : null}
              {showTranslations ? (
                <StudioTagTranslationStrip
                  chips={negativeChips}
                  tagMeta={sharedTagMeta.items}
                  loading={sharedTagMeta.loading}
                  disabled={characterDisabled}
                  onSelectIndex={(index) =>
                    negativeFieldRef.current?.focusTagAt(index)
                  }
                  onLookup={lookup}
                  onRemove={(index) =>
                    setChips(
                      'negative',
                      negativeChips.filter((_, i) => i !== index),
                    )
                  }
                />
              ) : null}
              {written && (ucPresetSwitchable || negativeChips.length > 0) ? (
                <TagLine>
                  {ucPresetSwitchable && ucPresetValue ? (
                    <InlinePresetSwitcher
                      options={ucPresetChip?.options ?? []}
                      value={ucPresetValue}
                      disabled={disabled}
                      triggerLabel={t('ucPresetTrigger', {
                        preset: tAdvanced(`ucPresetOption.${ucPresetValue}`),
                      })}
                      shortLabel={t('ucPresetShort', {
                        preset: tAdvanced(`ucPresetOption.${ucPresetValue}`),
                      })}
                      menuLabel={t('ucPresetMenuLabel')}
                      labelFor={(option) =>
                        tAdvanced(`ucPresetOption.${option}`)
                      }
                      onChange={(next) =>
                        dispatch({
                          type: 'SET_ADVANCED_PARAMS',
                          payload: {
                            ...state.advancedParams,
                            ucPreset: next as AdvancedParams['ucPreset'],
                          },
                        })
                      }
                    />
                  ) : null}
                  {negativeChips.length > 0 ? (
                    <TagCount value={negativeChips.length} />
                  ) : null}
                </TagLine>
              ) : null}
            </div>
          ) : (
            <p
              role="status"
              data-testid="novelai-medium-negative-notice"
              className="border-t border-border pt-3 text-2xs text-muted-foreground"
            >
              {t('negativeLockedMediumHint')}
            </p>
          )}
        </motion.div>

        {characters.mode ? (
          <div className="-ml-2.5 flex min-w-0 shrink-0 flex-wrap items-center gap-1">
            {activeIndex === null ? (
              <StudioTagSceneTexts mobile={false} />
            ) : (
              <StudioTagCharacterExtras
                index={activeIndex}
                mobile={false}
                disabled={characterDisabled}
              />
            )}
          </div>
        ) : null}

        {activeIndex !== null && onOpenBlocks ? (
          <StudioTagActiveBlocksBar onOpenBlocks={onOpenBlocks} />
        ) : null}
      </div>
    </>
  )
}

/** 一块提示词底下右端那行小字。 */
function TagLine({ children }: { children: ReactNode }) {
  return (
    <div className="flex h-6 shrink-0 items-center justify-end gap-0.5 text-2xs text-muted-foreground animate-in fade-in-0 duration-base motion-reduce:animate-none">
      {children}
    </div>
  )
}

function TagCount({ value }: { value: number }) {
  return <span className="px-1 font-mono tabular-nums">{value}</span>
}

function InlinePresetSwitcher({
  options,
  value,
  disabled,
  triggerLabel,
  shortLabel,
  menuLabel,
  labelFor,
  onChange,
}: {
  options: readonly string[]
  value: string
  disabled: boolean
  triggerLabel: string
  shortLabel: string
  menuLabel: string
  labelFor: (option: string) => string
  onChange: (next: string) => void
}) {
  const [open, setOpen] = useState(false)
  const popoverMotion = useStudioChipPopoverMotion({
    side: 'bottom',
    align: 'end',
    sideOffset: 6,
  })
  return (
    <StudioToolSurface open={open} onOpenChange={setOpen}>
      <StudioToolSurfaceTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          disabled={disabled}
          aria-label={triggerLabel}
          className="data-[state=open]:bg-fill-strong data-[state=open]:text-foreground"
        >
          {shortLabel}
          <ChevronDown aria-hidden />
        </Button>
      </StudioToolSurfaceTrigger>
      <ResponsivePopoverContent
        label={menuLabel}
        side="bottom"
        align="end"
        sideOffset={6}
        style={popoverMotion.style}
        className={cn(
          studioToolPopoverBaseClass,
          'w-44 p-1.5',
          popoverMotion.className,
        )}
        mobileClassName={studioToolSurfaceMobileClass.small}
      >
        <div className="flex flex-col gap-0.5">
          {options.map((option) => {
            const selected = option === value
            return (
              <button
                key={option}
                type="button"
                aria-pressed={selected}
                onClick={() => {
                  onChange(option)
                  setOpen(false)
                }}
                className={cn(
                  'touch-target-y flex h-8 items-center justify-between gap-2 rounded-md px-2.5 text-left text-2sm text-foreground transition-colors duration-fast ease-standard hover:tint-hover focus-visible:shadow-focus focus-visible:outline-none coarse:h-11',
                  selected && 'font-semibold',
                )}
              >
                <span className="truncate">{labelFor(option)}</span>
                {selected ? (
                  <Check className="size-3.5 shrink-0" aria-hidden />
                ) : null}
              </button>
            )
          })}
        </div>
      </ResponsivePopoverContent>
    </StudioToolSurface>
  )
}
