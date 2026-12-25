'use client'

import { useState, type ReactNode } from 'react'
import { AnimatePresence } from 'motion/react'
import { useTranslations } from 'next-intl'

import {
  getNovelAiPreciseReferenceAnlasCost,
  type NovelAiPreciseReferenceContract,
  type NovelAiPreciseReferenceKind,
} from '@/constants/novelai'
import { useStudioData, useStudioForm } from '@/contexts/studio-context'
import { sameCharacterPick } from '@/features/cards'
import { useCharacterCardUsage } from '@/features/cards/hooks'
import { StudioInpaintMaskChip } from '@/features/studio/components/StudioInpaintMaskChip'
import {
  preciseReferenceKey,
  type NovelAiPreciseReferencesState,
} from '@/features/studio/hooks/use-novelai-precise-references'
import { useStudioCharacterOutlet } from '@/features/studio/hooks/use-studio-character-outlet'
import { useReferenceReceiverNotice } from '@/hooks/use-reference-receiver-notice'
import { useStudioRunModels } from '@/hooks/use-studio-run-models'
import { getCapabilityChipValue } from '@/lib/model-capability-chips'
import type { StudioCharacterOutletEntry } from '@/lib/studio-character-outlet'
import {
  getTagWorkbenchControls,
  isReferenceRowControl,
} from '@/lib/tag-workbench-controls'
import type { CharacterImagePick } from '@/types'
import type { NovelAiPreciseReference } from '@/types/novelai'
import { UserRound } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { LiquidSegmented } from '@/components/ui/liquid-segmented'
import { Slider } from '@/components/ui/slider'
import { Switch } from '@/components/ui/switch'
import { ImageAttachmentPreviewStrip } from '@/components/business/ImageAttachmentPreviewStrip'
import {
  StudioAttachmentList,
  StudioAttachmentPendingRow,
  StudioAttachmentRow,
} from '@/components/business/studio-shared/chrome/StudioAttachmentRow'
import { StudioTagCapabilityControl } from './StudioTagCapabilityControl'

const KIND_MESSAGE = {
  character: 'kinds.character',
  outfit: 'kinds.outfit',
  style: 'kinds.style',
  'character&style': 'kinds.characterStyle',
} as const satisfies Record<NovelAiPreciseReferenceKind, string>

const formatValue = (value: number) => String(Number(value.toFixed(2)))

/**
 * 标签台输入卡里挂着的图，排在字的上面（owner 2026-12-25）：底图一行、精确参考一张一行、
 * 从角色卡来的也在这里。加图在工具行最左的「＋」，这里只管已经挂上的 —— 名字、强度或
 * 花费、去掉；点一行展开它自己的设置（底图 = 遮罩 · 重绘强度 · 噪声；精确参考 = 类型 ·
 * 强度 · 保真度 · 同套服装）。什么都没挂时一点地方不占。
 */
export function StudioTagReferenceRows({
  precise,
  disabled = false,
  listClassName,
}: {
  precise: NovelAiPreciseReferencesState
  disabled?: boolean
  /** 见 `StudioAttachmentList`：吃掉宿主后面那道缝。 */
  listClassName: string
}) {
  const t = useTranslations('StudioTags.references')
  const tImageChip = useTranslations('ImageChip')
  const tImageUpload = useTranslations('ImageUpload')
  const { state, dispatch } = useStudioForm()
  const { imageUpload, characters } = useStudioData()
  const { runModels } = useStudioRunModels()
  const characterOutlet = useStudioCharacterOutlet()

  const bases = imageUpload.referenceEntries
  const receiverNotice = useReferenceReceiverNotice(runModels, bases.length)
  const baseControls = getTagWorkbenchControls(runModels).filter(
    isReferenceRowControl,
  )
  const strength = baseControls.find(
    ({ chip }) =>
      chip.capability === 'img2imgStrength' ||
      chip.capability === 'referenceStrength',
  )
  const hasMask = typeof state.advancedParams.inpaintMask === 'string'

  // 刚挂上的底图自动展开（同精确参考）：遮罩和强度就在手边，不用先找那颗箭头。
  const baseUrl = bases[0]?.url ?? null
  const [seenBaseUrl, setSeenBaseUrl] = useState(baseUrl)
  const [baseOpen, setBaseOpen] = useState(false)
  if (seenBaseUrl !== baseUrl) {
    setSeenBaseUrl(baseUrl)
    setBaseOpen(baseUrl !== null)
  }

  const cards = characterOutlet.entries.filter(
    (entry) => entry.images.length > 0,
  )
  const cardsPaused =
    characters.activeCardIds.length > 0 && !characters.novelAiPreciseReference

  const clearMask = () => {
    const next = { ...state.advancedParams }
    delete next.inpaintMask
    dispatch({ type: 'SET_ADVANCED_PARAMS', payload: next })
  }

  return (
    <>
      <StudioAttachmentList className={listClassName}>
        {bases.map((entry, index) => {
          const own = index === 0
          return (
            <StudioAttachmentRow
              key={`base:${entry.url}`}
              testId="studio-tag-base-ref"
              imageUrl={entry.url}
              previewLabel={tImageChip('previewReferenceImage', {
                index: index + 1,
              })}
              name={
                own && hasMask ? t('baseInpaintLabel') : t('baseImg2ImgLabel')
              }
              detail={
                strength
                  ? t('strengthSummary', {
                      value: formatValue(
                        Number(
                          getCapabilityChipValue(
                            strength.chip,
                            state.advancedParams,
                          ),
                        ),
                      ),
                    })
                  : undefined
              }
              warning={
                entry.disabledReason === 'over_limit'
                  ? tImageChip('disabledOverLimit')
                  : entry.disabledReason === 'unsupported'
                    ? tImageChip('disabledUnsupported')
                    : undefined
              }
              inactive={entry.disabledReason !== null}
              disabled={disabled}
              removeLabel={t('removeBaseCanvas')}
              onRemove={() => imageUpload.removeReferenceImage(index)}
              {...(own
                ? {
                    open: baseOpen,
                    onOpenChange:
                      entry.disabledReason === null ? setBaseOpen : undefined,
                    settings: (
                      <>
                        <div className="flex flex-wrap items-center gap-1.5 empty:hidden">
                          <StudioInpaintMaskChip disabled={disabled} />
                        </div>
                        {baseControls.map((control) => (
                          <StudioTagCapabilityControl
                            key={control.chip.capability}
                            control={control}
                            disabled={disabled}
                            hideLabel
                            compact
                          />
                        ))}
                      </>
                    ),
                  }
                : null)}
            />
          )
        })}

        {precise.contract
          ? cards.map((entry) => (
              <CharacterCardRows
                key={`card:${entry.card.id}`}
                entry={entry}
                inactive={precise.hasInpaintConflict}
                disabled={disabled}
              />
            ))
          : null}

        {precise.contract
          ? precise.refs.map((ref) => (
              <PreciseReferenceRow
                key={`precise:${preciseReferenceKey(ref)}`}
                reference={ref}
                contract={precise.contract!}
                precise={precise}
                disabled={disabled}
              />
            ))
          : null}

        {Array.from(
          { length: imageUpload.uploadingCount + precise.uploadingCount },
          (_, index) => (
            <StudioAttachmentPendingRow
              key={`pending:${index}`}
              label={tImageUpload('uploading')}
            />
          ),
        )}
      </StudioAttachmentList>

      {precise.hasInpaintConflict ? (
        <Notice
          action={
            <Button
              type="button"
              variant="secondary"
              size="xs"
              disabled={disabled}
              onClick={clearMask}
            >
              {t('clearInpaintToUsePrecise')}
            </Button>
          }
        >
          {t('v5InpaintConflict')}
        </Notice>
      ) : null}
      {precise.contract && cardsPaused ? (
        <Notice
          action={
            <Button
              type="button"
              variant="secondary"
              size="xs"
              disabled={disabled}
              onClick={() => characters.setNovelAiPreciseReference(true)}
            >
              {t('enableCharacterCardsPrecise')}
            </Button>
          }
        >
          {t('characterCardsPausedHint')}
        </Notice>
      ) : null}
      {!precise.contract && precise.refs.length > 0 ? (
        <Notice>
          {t('preciseUnsupportedOnModel', { count: precise.refs.length })}
        </Notice>
      ) : null}
      {receiverNotice ? <Notice>{receiverNotice}</Notice> : null}
    </>
  )
}

/**
 * 手机输入框收起时的那一排小图：底图在前、精确参考在后（和展开时同一个顺序），点开看大图、
 * × 去掉；要调强度就展开输入框。
 */
export function StudioTagReferenceStrip({
  precise,
}: {
  precise: NovelAiPreciseReferencesState
}) {
  const t = useTranslations('ImageChip')
  const tImageUpload = useTranslations('ImageUpload')
  const { imageUpload } = useStudioData()
  const bases = imageUpload.referenceEntries
  return (
    <ImageAttachmentPreviewStrip
      variant="composer"
      entries={[
        ...bases,
        ...precise.refs.map((ref) => ({
          url: ref.url,
          disabledReason: precise.contract ? null : ('unsupported' as const),
        })),
      ]}
      previewAlt={t('referenceLabel')}
      previewLabel={(index) => t('previewReferenceImage', { index })}
      previewDescription={t('previewReferenceDescription')}
      previewCloseLabel={t('closeReferencePreview')}
      removeLabel={(index) => t('removeReferenceImage', { index })}
      onRemove={(index) => {
        const reference = precise.refs[index - bases.length]
        if (reference) precise.remove(preciseReferenceKey(reference))
        else imageUpload.removeReferenceImage(index)
      }}
      overLimitTooltip={t('disabledOverLimit')}
      unsupportedTooltip={t('disabledUnsupported')}
      pendingCount={imageUpload.uploadingCount + precise.uploadingCount}
      pendingLabel={tImageUpload('uploading')}
    />
  )
}

/** 一句现状 + 一颗能解决它的小键。 */
function Notice({
  action,
  children,
}: {
  action?: ReactNode
  children: ReactNode
}) {
  return (
    <div
      role="status"
      className="flex shrink-0 items-center justify-between gap-2 text-2xs text-muted-foreground"
    >
      <p className="min-w-0">{children}</p>
      {action ? <span className="shrink-0">{action}</span> : null}
    </div>
  )
}

function PreciseReferenceRow({
  reference,
  contract,
  precise,
  disabled,
}: {
  reference: NovelAiPreciseReference
  contract: NovelAiPreciseReferenceContract
  precise: NovelAiPreciseReferencesState
  disabled: boolean
}) {
  const t = useTranslations('StudioTags.references')
  const tImageChip = useTranslations('ImageChip')
  const key = preciseReferenceKey(reference)
  const kind = t(KIND_MESSAGE[reference.kind])
  const strength = Math.min(reference.strength, contract.strength.max)
  const fidelityRange = contract.fidelity
  const fidelity = reference.fidelity ?? fidelityRange?.default ?? 1
  const sameOutfit =
    reference.preferSameOutfit ?? reference.kind === 'character&style'
  const takesSameOutfit =
    contract.supportsPreferSameOutfit &&
    (reference.kind === 'character' || reference.kind === 'character&style')
  const position =
    precise.refs.findIndex((ref) => preciseReferenceKey(ref) === key) + 1

  return (
    <StudioAttachmentRow
      testId="novelai-precise-ref-card"
      imageUrl={reference.url}
      previewLabel={tImageChip('previewReferenceImage', { index: position })}
      name={`${t('preciseTitle')} · ${kind}`}
      detail={[
        t('strengthSummary', { value: formatValue(strength) }),
        ...(fidelityRange
          ? [t('fidelitySummary', { value: formatValue(fidelity) })]
          : []),
        ...(precise.hasInpaintConflict
          ? []
          : [`+${getNovelAiPreciseReferenceAnlasCost(1)} Anlas`]),
        ...(takesSameOutfit && sameOutfit ? [t('sameOutfitShort')] : []),
      ].join(' · ')}
      warning={
        contract.kinds.includes(reference.kind)
          ? undefined
          : t('unsupportedKindOnModel')
      }
      inactive={precise.hasInpaintConflict}
      disabled={disabled}
      open={precise.openKey === key}
      onOpenChange={(next) => precise.setOpenKey(next ? key : null)}
      removeLabel={t('removePrecise')}
      onRemove={() => precise.remove(key)}
      settings={
        <>
          <LiquidSegmented
            semantics="radio"
            size="xs"
            fill
            ariaLabel={t('kindLabel')}
            disabled={disabled}
            value={reference.kind}
            items={contract.kinds.map((value) => ({
              value,
              label: t(KIND_MESSAGE[value]),
            }))}
            onChange={(next) =>
              precise.update(key, {
                kind: next,
                ...(next === 'character&style'
                  ? { preferSameOutfit: true }
                  : {}),
              })
            }
          />
          <LabeledSlider
            label={t('strengthLabel')}
            range={contract.strength}
            value={strength}
            disabled={disabled}
            onChange={(next) => precise.update(key, { strength: next })}
          />
          {fidelityRange ? (
            <LabeledSlider
              label={t('fidelityLabel')}
              range={fidelityRange}
              value={fidelity}
              disabled={disabled}
              onChange={(next) => precise.update(key, { fidelity: next })}
            />
          ) : null}
          {takesSameOutfit ? (
            <label className="flex h-9 cursor-pointer items-center justify-between gap-2 text-2sm text-foreground coarse:h-11">
              <span>{t('preferSameOutfit')}</span>
              <Switch
                checked={sameOutfit}
                disabled={disabled}
                onCheckedChange={(checked) =>
                  precise.update(key, { preferSameOutfit: checked })
                }
              />
            </label>
          ) : null}
        </>
      }
    />
  )
}

function LabeledSlider({
  label,
  range,
  value,
  disabled,
  onChange,
}: {
  label: string
  range: { min: number; max: number; step: number }
  value: number
  disabled: boolean
  onChange: (next: number) => void
}) {
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center justify-between text-2sm">
        <span>{label}</span>
        <span className="font-mono font-semibold tabular-nums text-foreground">
          {formatValue(value)}
        </span>
      </div>
      <Slider
        aria-label={label}
        min={range.min}
        max={range.max}
        step={range.step}
        value={[value]}
        disabled={disabled}
        onValueChange={([next]) => {
          if (typeof next === 'number') onChange(Number(next.toFixed(2)))
        }}
      />
    </div>
  )
}

/** 一张角色卡带来的精确参考（一张图一行；去掉 = 这一轮不用那张图，⛔ 不动卡）。 */
function CharacterCardRows({
  entry,
  inactive,
  disabled,
}: {
  entry: StudioCharacterOutletEntry
  inactive: boolean
  disabled: boolean
}) {
  const t = useTranslations('StudioTags.references')
  const { characters } = useStudioData()
  const { card } = entry
  const usage = useCharacterCardUsage(
    card.id,
    entry.images.some((image) => image.url === null),
  )

  const removeImage = (pick: CharacterImagePick) => {
    const current = entry.picked
      ? (characters.imagePicks[card.id] ?? [])
      : entry.images.map((image) => image.pick)
    characters.setImagePicks(
      card.id,
      current.filter((item) => !sameCharacterPick(item, pick)),
    )
  }

  const urlOf = ({
    url,
    pick,
  }: StudioCharacterOutletEntry['images'][number]) => {
    if (url || !('generationId' in pick)) return url
    const generation = usage.generations.find(
      (item) => item.id === pick.generationId,
    )
    return generation?.thumbnailUrl ?? generation?.url ?? null
  }

  return (
    <AnimatePresence propagate>
      {entry.images.map((image) => (
        <StudioAttachmentRow
          key={
            'slotId' in image.pick ? image.pick.slotId : image.pick.generationId
          }
          testId="novelai-card-precise-ref"
          imageUrl={urlOf(image)}
          badge={<UserRound className="size-2.5" aria-hidden />}
          name={card.name}
          detail={[
            t(KIND_MESSAGE[image.preciseKind ?? 'character']),
            t('fromCharacterCard'),
            ...(inactive
              ? []
              : [`+${getNovelAiPreciseReferenceAnlasCost(1)} Anlas`]),
          ].join(' · ')}
          inactive={inactive}
          disabled={disabled}
          removeLabel={t('removeCardPrecise', { name: card.name })}
          onRemove={() => removeImage(image.pick)}
        />
      ))}
    </AnimatePresence>
  )
}
