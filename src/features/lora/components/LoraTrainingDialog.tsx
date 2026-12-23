'use client'

import { useState, useCallback, useEffect, useMemo, useRef } from 'react'
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  ImagePlus,
  RefreshCw,
  Sparkles,
  Star,
  Upload,
  X,
  XCircle,
} from '@/components/icons'
import { AnimatePresence } from 'motion/react'
import { useTranslations } from 'next-intl'

import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core'
import {
  SortableContext,
  rectSortingStrategy,
  sortableKeyboardCoordinates,
  useSortable,
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'

import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { CopyButton } from '@/components/ui/copy-button'
import { LiquidSegmented } from '@/components/ui/liquid-segmented'
import { Spinner } from '@/components/ui/spinner'
import { AssetSelectorDialog } from '@/features/assets'
import { useApiKeysContext } from '@/contexts/api-keys-context'
import { useLoraTraining } from '@/features/lora/hooks/use-lora-training'
import { useSpringSortableTransition } from '@/hooks/use-spring-sortable-transition'
import { useStableDragState } from '@/hooks/use-stable-drag-state'
import { useTrainingSubmitGate } from '@/hooks/use-training-submit-gate'
import { TRAINING_CELLS } from '@/constants/motion'
import { LORA_TRAINING } from '@/constants/config'
import { USER_IMAGE_UPLOAD_ACCEPTED_MIME_TYPES } from '@/constants/uploads'
import {
  DEFAULT_LORA_TRAINING_BASE_MODEL,
  LORA_TRAINING_BASE_MODELS,
  type LoraTrainingBaseModel,
  type LoraTrainingPresetId,
  getLoraTrainingPreset,
} from '@/constants/lora'
import { AI_MODELS } from '@/constants/models'
import { AI_ADAPTER_TYPES } from '@/constants/providers'
import { KeyTip } from '@/features/lora/components/KeyTip'
import { QuickSetupDialog } from '@/components/business/studio-shared/setup/QuickSetupDialog'
import { SubmitSummaryCard } from '@/features/lora/components/training/SubmitSummaryCard'
import { CompletionCelebration } from '@/features/lora/components/training/CompletionCelebration'
import { EmptyState } from '@/features/lora/components/training/EmptyState'
import { TrainingStatusCard } from '@/features/lora/components/training/TrainingStatusCard'
import type { GenerationRecord, LoraTrainingRecord } from '@/types'
import { cn } from '@/lib/utils'

// QuickSetup target per training provider — shared by the provider picker
// buttons and the Submit-click gate (P1-2) so both open the exact same
// dialog for the exact same provider. modelId picks the inference model
// used for QuickSetup's test call (FLUX_LORA for fal, ILLUSTRIOUS_XL for
// Replicate — both share the same key as their respective trainers).
// ⚠ Both ids retired 2026-09-17 (`available: false`) — kept on purpose: the
// test call only needs a valid endpoint for that adapter's key, and training
// on fal / Replicate is unrelated to the inference catalog.
const TRAINING_PROVIDER_QUICK_SETUP: Record<
  'replicate' | 'fal',
  { adapterType: AI_ADAPTER_TYPES; modelId: string; modelLabel: string }
> = {
  replicate: {
    adapterType: AI_ADAPTER_TYPES.REPLICATE,
    modelId: AI_MODELS.ILLUSTRIOUS_XL,
    modelLabel: 'Replicate',
  },
  fal: {
    adapterType: AI_ADAPTER_TYPES.FAL,
    modelId: AI_MODELS.FLUX_LORA,
    modelLabel: 'fal.ai',
  },
}

interface LoraTrainingFormProps {
  characterCardId?: string
  /** 从角色的哪套造型发起（角色④）：训完的 LoRA 挂在这套下。 */
  characterLookId?: string
  /** 先放进训练图的几张（这套造型的参考图），用户再自己增删。 */
  initialImageUrls?: readonly string[]
  onSubmitted?: () => void
  /**
   * Currently-selected preset. When this changes (non-null), the form
   * auto-fills loraType / baseModel / suggestedTriggerWord. The parent
   * owns the preset state because EmptyState + PresetGrid live above
   * the form in the page-mode layout; in dialog mode it just stays null.
   */
  selectedPresetId?: LoraTrainingPresetId | null
  /** Notify parent that the user explicitly cleared the active preset. */
  onPresetClear?: () => void
  /**
   * S8/CD②：页面模式（/studio/lora?section=train）首次进来时，用插画空态 +
   * 双 CTA 迎接，而不是一上来就摊开一张表。弹窗模式保持原样——用户是主动
   * 点开弹窗的，已经表达了意图，再放一张「开始吧」的插画是多余的。
   */
  showEmptyState?: boolean
  /** 空态的「挑一个预设」把用户送回表单上方的预设卡（页面模式才有）。 */
  onRequestPreset?: () => void
}

const UNAVAILABLE_BASE_MODELS = LORA_TRAINING_BASE_MODELS.filter(
  (model) => !model.available,
).map((model) => model.id)

export function LoraTrainingForm({
  characterCardId,
  characterLookId,
  initialImageUrls,
  onSubmitted,
  selectedPresetId = null,
  onPresetClear,
  showEmptyState = false,
  onRequestPreset,
}: LoraTrainingFormProps) {
  const t = useTranslations('LoraTraining')
  const { keys } = useApiKeysContext()
  const {
    submit,
    isSubmitting,
    isLoading: isLoadingJobs,
    jobs,
    failed,
    uploadsInFlight,
    uploadImages,
    retryFailedUpload,
    removeUploaded,
    reorderUploaded,
    setCoverUploaded,
    clearImages,
    dismissFailed,
    adoptExistingUrls,
    imageUrls,
  } = useLoraTraining()
  const fileInputRef = useRef<HTMLInputElement>(null)
  // 造型的参考图只在打开时放一次（之后用户自己增删，⛔ 每次渲染又塞回来）。
  const seededImagesRef = useRef(false)
  useEffect(() => {
    if (seededImagesRef.current || !initialImageUrls?.length) return
    seededImagesRef.current = true
    adoptExistingUrls([...initialImageUrls])
  }, [adoptExistingUrls, initialImageUrls])

  const [name, setName] = useState('')
  const [triggerWord, setTriggerWord] = useState('')
  const [loraType, setLoraType] = useState<'subject' | 'style'>('subject')
  const [provider, setProvider] = useState<'replicate' | 'fal'>('replicate')
  const [baseModel, setBaseModel] = useState<LoraTrainingBaseModel>(
    DEFAULT_LORA_TRAINING_BASE_MODEL,
  )
  const [assetSelectorOpen, setAssetSelectorOpen] = useState(false)
  const [submitFieldError, setSubmitFieldError] = useState<string | null>(null)
  const [dismissedCelebrationId, setDismissedCelebrationId] = useState<
    string | null
  >(null)
  // 失败卡收起后就别再弹（历史列表里还留着）。与 celebration 同一套「按 job id
  // 记一次」的语义，新的失败任务会自己覆盖掉旧 id 重新出现。
  const [dismissedFailedId, setDismissedFailedId] = useState<string | null>(
    null,
  )
  const [emptyStateDismissed, setEmptyStateDismissed] = useState(false)
  // 空态的「上传图片」= 直接开文件选择器。ref flag 而非 state，避免
  // set-state-in-effect；表单本体这一帧才挂上来，所以要等 commit 之后再点。
  const openPickerAfterRevealRef = useRef(false)
  // Track which preset id we last applied so we don't re-apply on every
  // render — only on actual preset change. Re-applying every render would
  // erase the user's manual overrides whenever any unrelated state moves.
  const lastAppliedPresetRef = useRef<LoraTrainingPresetId | null>(null)

  // Apply preset values when the parent picks a new one. Triggers once
  // per change of `selectedPresetId`; user can override any field after.
  //
  // The lint rule (`react-hooks/set-state-in-effect`) flags syncing
  // local state from a prop in an effect as an anti-pattern — the
  // suggested workaround is `key={selectedPresetId}` on the form so it
  // remounts. That would blow away unrelated state (uploaded images,
  // failed retries, in-flight upload counter) every time the user
  // picks a different preset, which is much worse UX than the one
  // cascading render this effect causes. Suppressed deliberately;
  // ref-guarded so the effect doesn't re-fire when other state moves.
  useEffect(() => {
    if (selectedPresetId === lastAppliedPresetRef.current) return
    lastAppliedPresetRef.current = selectedPresetId
    if (selectedPresetId === null) return
    const preset = getLoraTrainingPreset(selectedPresetId)
    if (!preset) return
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setBaseModel(preset.baseModel)
    setLoraType(preset.loraType)
    if (preset.suggestedTriggerWord) {
      setTriggerWord(preset.suggestedTriggerWord)
    }
  }, [selectedPresetId])

  const activePreset = useMemo(
    () => (selectedPresetId ? getLoraTrainingPreset(selectedPresetId) : null),
    [selectedPresetId],
  )

  // QuickSetup target for the API Key buttons. Set when the user clicks a
  // provider without a saved key — we open the same dialog the Studio
  // model picker uses (consistent UX: any API key gate launches setup,
  // never just disables). adapterType drives which guide + verifier
  // QuickSetup runs; modelId picks the inference model used for the test
  // call (FLUX_LORA for fal, ILLUSTRIOUS_XL for Replicate — both share
  // the same key as their respective trainers).
  const [quickSetup, setQuickSetup] = useState<{
    open: boolean
    adapterType: AI_ADAPTER_TYPES
    modelId: string
    modelLabel: string
  } | null>(null)

  const providerKeys = keys.filter(
    (k) => k.adapterType === provider && k.isActive,
  )
  const selectedKeyId = providerKeys[0]?.id

  const hasProviderKey = (id: 'replicate' | 'fal') =>
    keys.some((k) => k.adapterType === id && k.isActive)
  const hasAnyKey = hasProviderKey('replicate') || hasProviderKey('fal')
  // 没配 key 的渠道先不选中，就地弹配置（Hard Rule 8）。
  const chooseProvider = (next: 'replicate' | 'fal') => {
    if (hasProviderKey(next)) setProvider(next)
    else setQuickSetup({ open: true, ...TRAINING_PROVIDER_QUICK_SETUP[next] })
  }

  const gate = useTrainingSubmitGate({
    name,
    triggerWord,
    baseModel,
    imageCount: imageUrls.length,
    uploadsInFlight,
  })

  const submitGateReasonText = gate.reasonKey
    ? t(`submitGate.${gate.reasonKey}`, {
        min: LORA_TRAINING.MIN_IMAGES,
      })
    : null

  const handleFileChange = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const files = Array.from(e.target.files ?? [])
      e.target.value = ''
      await uploadImages(files)
    },
    [uploadImages],
  )

  // Drop zone wrappers. dataTransfer.files may include non-image files
  // (folders, text drags); filter to images so we don't toast a confusing
  // "Upload failed" for the trash an OS file manager leaks in.
  const {
    isDragging: isDragOver,
    handleDragEnter,
    handleDragOver,
    handleDragLeave,
    resetDragging,
  } = useStableDragState()
  const handleDrop = useCallback(
    async (e: React.DragEvent<HTMLDivElement>) => {
      e.preventDefault()
      resetDragging()
      const files = Array.from(e.dataTransfer.files ?? []).filter((f) =>
        f.type.startsWith('image/'),
      )
      await uploadImages(files)
    },
    [resetDragging, uploadImages],
  )

  // dnd-kit drag-end: reorder the uploaded images by the active/over URL
  // ids. useSortable wants stable, unique ids — URLs work because the
  // hook dedupes on insert.
  const handleDragEnd = useCallback(
    (event: DragEndEvent) => {
      const { active, over } = event
      if (!over || active.id === over.id) return
      reorderUploaded(String(active.id), String(over.id))
    },
    [reorderUploaded],
  )

  const dndSensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  )

  // Asset-library multi-pick: dedupe against existing images + cap at
  // MAX_IMAGES. Prefer the original-quality output URL; fall back to
  // previewUrl when (e.g. legacy rows) outputUrl is missing. These URLs
  // are already R2-hosted (or external image URLs the trainer can fetch),
  // so adoptExistingUrls skips the upload pipeline entirely.
  const addImagesFromAssets = useCallback(
    (generations: GenerationRecord[]) => {
      const urls = generations
        .map((g) => g.url ?? g.previewUrl)
        .filter((u): u is string => Boolean(u))
      adoptExistingUrls(urls)
    },
    [adoptExistingUrls],
  )

  const handleSubmit = useCallback(async () => {
    if (gate.disabled) return
    // P1-2 (Hard Rule 8): missing API key never disables Submit — clicking
    // it launches the same QuickSetupDialog as the provider button instead
    // of silently no-op'ing.
    if (!selectedKeyId) {
      setQuickSetup({ open: true, ...TRAINING_PROVIDER_QUICK_SETUP[provider] })
      return
    }
    setSubmitFieldError(null)
    const result = await submit({
      name: name.trim(),
      triggerWord: triggerWord.trim(),
      loraType,
      trainingImages: imageUrls,
      characterCardId,
      characterLookId,
      apiKeyId: selectedKeyId,
      provider,
      baseModel,
    })
    if (result.job) {
      setName('')
      setTriggerWord('')
      clearImages()
      onPresetClear?.()
      onSubmitted?.()
    } else if (result.errorFieldKey) {
      setSubmitFieldError(result.errorFieldKey)
    }
  }, [
    gate.disabled,
    selectedKeyId,
    provider,
    name,
    triggerWord,
    loraType,
    baseModel,
    imageUrls,
    characterCardId,
    characterLookId,
    submit,
    clearImages,
    onPresetClear,
    onSubmitted,
  ])

  // Track the most recent COMPLETED job for the CompletionCelebration.
  // We show it for any newly-COMPLETED job that the user hasn't dismissed
  // yet. dismissedCelebrationId resets when a newer completion lands.
  const latestCompletedJob = useMemo(
    () => jobs.find((j) => j.status === 'COMPLETED'),
    [jobs],
  )
  const showCelebration =
    latestCompletedJob && latestCompletedJob.id !== dismissedCelebrationId

  // CD② 状态矩阵的中间三态：在跑的任务（排队/训练）优先，没有在跑的就看最近
  // 一次失败。jobs 按 createdAt 倒序返回，find 拿到的就是最新的那条。
  const activeJob = useMemo(
    () => jobs.find((j) => j.status === 'QUEUED' || j.status === 'TRAINING'),
    [jobs],
  )
  const latestFailedJob = useMemo(
    () => jobs.find((j) => j.status === 'FAILED'),
    [jobs],
  )
  /**
   * 刚训练完的那一拍（动效样片 AE）：状态卡多留 `TRAINING_CELLS.doneHoldMs`，进度条
   * 收成 ✓，再换完成仪式卡 —— ⛔ 两张卡同时动。「上一轮在跑的是谁」放在 state 里，
   * 在渲染中推导（与 `useState` 记上一值的写法同一种）。
   */
  const [lastActiveId, setLastActiveId] = useState<string | null>(null)
  const [finishingId, setFinishingId] = useState<string | null>(null)
  if (activeJob && activeJob.id !== lastActiveId) {
    setLastActiveId(activeJob.id)
  } else if (!activeJob && lastActiveId !== null) {
    const finished = jobs.find(
      (j) => j.id === lastActiveId && j.status === 'COMPLETED',
    )
    setLastActiveId(null)
    if (finished) setFinishingId(finished.id)
  }
  useEffect(() => {
    if (finishingId === null) return
    const id = window.setTimeout(
      () => setFinishingId(null),
      TRAINING_CELLS.doneHoldMs,
    )
    return () => window.clearTimeout(id)
  }, [finishingId])
  const finishingJob =
    finishingId === null ? undefined : jobs.find((j) => j.id === finishingId)

  const statusCardJob =
    activeJob ??
    finishingJob ??
    (latestFailedJob && latestFailedJob.id !== dismissedFailedId
      ? latestFailedJob
      : undefined)

  // 失败卡的「回到配置」：把这次任务的名字/触发词/类型填回表单。训练图不在
  // 客户端记录里（DB 有 trainingImageKeys，但没有 retry 端点），所以只还原配置。
  const handleRestoreFailedConfig = useCallback((job: LoraTrainingRecord) => {
    setName(job.name)
    setTriggerWord(job.triggerWord)
    if (job.loraType === 'subject' || job.loraType === 'style') {
      setLoraType(job.loraType)
    }
    setDismissedFailedId(job.id)
    setEmptyStateDismissed(true)
  }, [])

  // 空态门：只在页面模式、任务列表确实为空、且用户还没动过任何一栏时出现。
  // isLoadingJobs 一起看，免得老用户首帧（jobs 还没回来）闪一下插画。
  const showEmpty =
    showEmptyState &&
    !emptyStateDismissed &&
    !isLoadingJobs &&
    jobs.length === 0 &&
    imageUrls.length === 0 &&
    name.trim() === '' &&
    !activePreset

  // 空态「上传图片」揭开表单后，把文件选择器接着打开。effect 无依赖数组 +
  // ref 守卫：只在那一次 reveal 后跑一次，其余渲染直接 return。
  useEffect(() => {
    if (!openPickerAfterRevealRef.current) return
    openPickerAfterRevealRef.current = false
    fileInputRef.current?.click()
  })

  // CD② 空态：页面模式首次进来只给插画 + 双 CTA，点任一个才摊开表单。走提前
  // return 而不是把整张表包进条件 —— 空态成立时 jobs 必为空，仪式卡/状态卡本
  // 来也渲染不出来，提前 return 表达得更直白（也不必给几百行表单加一层缩进）。
  if (showEmpty) {
    return (
      <EmptyState
        className="max-md:max-w-none max-md:rounded-2xl max-md:shadow-ring"
        onSelectPreset={() => {
          setEmptyStateDismissed(true)
          onRequestPreset?.()
        }}
        onUploadImages={() => {
          openPickerAfterRevealRef.current = true
          setEmptyStateDismissed(true)
        }}
      />
    )
  }

  return (
    <TooltipProvider delayDuration={200}>
      <div
        className={cn(
          'space-y-6',
          showEmptyState &&
            'max-md:rounded-2xl max-md:bg-card max-md:p-3.5 max-md:shadow-ring',
        )}
      >
        {showCelebration && latestCompletedJob && !finishingJob ? (
          <CompletionCelebration
            job={latestCompletedJob}
            onTrainAnother={() => {
              setName('')
              setTriggerWord('')
              clearImages()
              onPresetClear?.()
              setDismissedCelebrationId(latestCompletedJob.id)
            }}
            onDismiss={() => setDismissedCelebrationId(latestCompletedJob.id)}
          />
        ) : null}

        {/* CD② 状态矩阵：排队中 / 训练中 / 失败三态搬到主列，不再只是右栏
            历史里的一行小徽章。完成态仍归上面的绿色仪式卡。 */}
        <AnimatePresence initial={false}>
          {statusCardJob ? (
            <TrainingStatusCard
              key="training-status"
              job={statusCardJob}
              onRestoreConfig={handleRestoreFailedConfig}
              onDismiss={() => setDismissedFailedId(statusCardJob.id)}
            />
          ) : null}
        </AnimatePresence>

        {activePreset ? (
          <div className="flex h-8 items-center gap-1.5 rounded-full bg-muted pr-1 pl-3 text-2sm">
            <Sparkles
              className="size-3.75 shrink-0 text-muted-foreground"
              aria-hidden
            />
            <span className="min-w-0 truncate text-foreground">
              {t('presetSelectedLabel', { name: t(activePreset.nameKey) })}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              onClick={() => onPresetClear?.()}
              className="ml-auto"
              aria-label={t('presetClear')}
            >
              <X aria-hidden />
            </Button>
          </div>
        ) : null}

        <div className="space-y-1.5">
          <label className="text-2sm font-semibold" htmlFor="lora-name">
            {t('name')}
          </label>
          <Input
            id="lora-name"
            value={name}
            onChange={(e) => {
              setName(e.target.value)
              if (submitFieldError === 'name') setSubmitFieldError(null)
            }}
            placeholder={t('namePlaceholder')}
            maxLength={LORA_TRAINING.NAME_MAX_LENGTH}
            aria-invalid={submitFieldError === 'name' || undefined}
          />
        </div>

        <div className="space-y-1.5">
          <label className="text-2sm font-semibold" htmlFor="lora-trigger">
            {t('triggerWord')}
          </label>
          <Input
            id="lora-trigger"
            value={triggerWord}
            onChange={(e) => setTriggerWord(e.target.value)}
            placeholder={t('triggerWordPlaceholder')}
            maxLength={LORA_TRAINING.TRIGGER_MAX_LENGTH}
          />
        </div>

        <div className="space-y-1.5">
          <p className="text-2sm font-semibold">{t('loraType')}</p>
          <LiquidSegmented
            fill
            size="md"
            semantics="radio"
            ariaLabel={t('loraType')}
            value={loraType}
            onChange={setLoraType}
            items={[
              { value: 'subject', label: t('subject') },
              { value: 'style', label: t('style') },
            ]}
          />
        </div>

        <div className="space-y-1.5">
          <p className="text-2sm font-semibold">{t('baseModel')}</p>
          <LiquidSegmented
            fill
            size="md"
            semantics="radio"
            ariaLabel={t('baseModel')}
            value={baseModel}
            onChange={setBaseModel}
            disabledValues={UNAVAILABLE_BASE_MODELS}
            items={LORA_TRAINING_BASE_MODELS.map((model) => ({
              value: model.id,
              label: model.label,
              hint: model.available ? undefined : t('baseModelComingSoon'),
            }))}
          />
        </div>

        <div className="space-y-1.5">
          <p className="text-2sm font-semibold">{t('selectApiKey')}</p>
          <LiquidSegmented
            fill
            reselect
            size="md"
            semantics="radio"
            ariaLabel={t('selectApiKey')}
            value={provider}
            onChange={chooseProvider}
            items={(['replicate', 'fal'] as const).map((id) => {
              const name = TRAINING_PROVIDER_QUICK_SETUP[id].modelLabel
              return {
                value: id,
                label: hasProviderKey(id)
                  ? name
                  : `${name} · ${t('configureApiKey')}`,
              }
            })}
          />
          {hasAnyKey ? null : (
            <p className="flex items-center gap-1.5 text-2xs text-ink-2">
              <AlertTriangle
                className="size-3.5 shrink-0 text-status-warning"
                aria-hidden
              />
              {t('noApiKey', {
                provider: TRAINING_PROVIDER_QUICK_SETUP[provider].modelLabel,
              })}
            </p>
          )}
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <p className="text-2sm font-semibold">{t('uploadImages')}</p>
            {(() => {
              // Real-time progress hint — green inside the recommended 15-30
              // range, amber too few, blue plenty. Drives "is my dataset
              // good enough yet?" intuition without parsing the long
              // uploadHint paragraph.
              // D7⑥: 0 is a neutral empty state, not a warning — only turn
              // red once the user has started uploading but hasn't hit the
              // minimum yet (0 < n < MIN_IMAGES).
              const n = imageUrls.length
              const tone =
                n === 0
                  ? 'text-muted-foreground'
                  : n < LORA_TRAINING.MIN_IMAGES
                    ? 'text-destructive'
                    : n < LORA_TRAINING.RECOMMENDED_MIN
                      ? 'text-status-warning'
                      : n <= LORA_TRAINING.RECOMMENDED_MAX
                        ? 'text-status-applied'
                        : 'text-primary'
              return (
                <span className={cn('text-2xs', tone)}>
                  {t('imageCountWithMax', {
                    count: n,
                    max: LORA_TRAINING.MAX_IMAGES,
                  })}
                </span>
              )
            })()}
          </div>

          {/* Drop zone wrapper — drag images directly here, or use the two
              buttons inside for explicit OS file picker / asset-library
              picker. Shrinks once the user has any image; the buttons
              alone carry the affordance from then on. */}
          <div
            onDragEnter={handleDragEnter}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
            className={cn(
              'flex flex-col items-center gap-3 rounded-16 border border-dashed px-4 transition-colors duration-fast ease-standard',
              isDragOver ? 'border-foreground bg-muted' : 'border-input',
              imageUrls.length === 0 ? 'py-6' : 'py-3',
            )}
          >
            {imageUrls.length === 0 && (
              <div className="flex flex-col items-center gap-1 text-center">
                <Upload className="size-5 text-muted-foreground" aria-hidden />
                <p className="text-2xs text-muted-foreground">
                  {t('dropZoneHint', {
                    min: LORA_TRAINING.MIN_IMAGES,
                    max: LORA_TRAINING.MAX_IMAGES,
                  })}
                </p>
              </div>
            )}
            <div className="flex w-full gap-2">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => fileInputRef.current?.click()}
                disabled={
                  imageUrls.length >= LORA_TRAINING.MAX_IMAGES ||
                  uploadsInFlight > 0
                }
                className="min-w-0 flex-1"
              >
                {uploadsInFlight > 0 ? (
                  <Spinner size="sm" />
                ) : (
                  <Upload aria-hidden />
                )}
                {uploadsInFlight > 0
                  ? t('uploadInProgress', { count: uploadsInFlight })
                  : t('uploadFromLocal')}
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => setAssetSelectorOpen(true)}
                disabled={imageUrls.length >= LORA_TRAINING.MAX_IMAGES}
                className="min-w-0 flex-1"
              >
                <ImagePlus aria-hidden />
                {t('uploadFromAssetLibrary')}
              </Button>
            </div>
          </div>

          <DndContext
            sensors={dndSensors}
            collisionDetection={closestCenter}
            onDragEnd={handleDragEnd}
          >
            <SortableContext items={imageUrls} strategy={rectSortingStrategy}>
              <div className="grid grid-cols-4 gap-2">
                {imageUrls.map((url, i) => (
                  <TrainingImageTile
                    key={url}
                    url={url}
                    isCover={i === 0}
                    onRemove={() => removeUploaded(url)}
                    onSetAsCover={() => setCoverUploaded(url)}
                    coverBadgeLabel={t('coverBadge')}
                    setAsCoverLabel={t('setAsCover')}
                    removeLabel={t('removeImage')}
                  />
                ))}
              </div>
            </SortableContext>
          </DndContext>

          <input
            ref={fileInputRef}
            type="file"
            // Narrower than `image/*` on purpose: the presigned-PUT flow only
            // signs these MIME types, so a HEIC/AVIF pick would fail at the
            // prepare step instead of at the OS picker.
            accept={USER_IMAGE_UPLOAD_ACCEPTED_MIME_TYPES.join(',')}
            multiple
            onChange={handleFileChange}
            className="hidden"
          />
        </div>

        {failed.length > 0 ? (
          <div className="space-y-1.5 rounded-12 bg-muted px-3 py-2.5">
            <div className="flex items-center gap-1.5 text-2sm text-foreground">
              <AlertTriangle
                className="size-4 shrink-0 text-status-risk"
                aria-hidden
              />
              {t('failedUploadsTitle', { count: failed.length })}
            </div>
            <ul className="space-y-1.5">
              {failed.map((entry) => (
                <li key={entry.id} className="flex items-center gap-2">
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-2sm text-foreground">
                      {entry.filename}
                    </span>
                    <span className="truncate text-2xs text-muted-foreground">
                      {entry.error}
                    </span>
                  </span>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => void retryFailedUpload(entry.id)}
                    disabled={uploadsInFlight > 0}
                  >
                    <RefreshCw aria-hidden />
                    {t('failedUploadRetry')}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    onClick={() => dismissFailed(entry.id)}
                    aria-label={t('failedUploadDismiss')}
                  >
                    <X aria-hidden />
                  </Button>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {!gate.disabled ? (
          <SubmitSummaryCard
            imageCount={imageUrls.length}
            baseModel={baseModel}
            presetName={activePreset ? t(activePreset.nameKey) : null}
          />
        ) : null}

        <div className="space-y-1.5">
          {gate.disabled ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <span className="block w-full">
                  <Button onClick={handleSubmit} disabled className="w-full">
                    <Upload aria-hidden />
                    {t('submit')}
                  </Button>
                </span>
              </TooltipTrigger>
              {submitGateReasonText ? (
                <TooltipContent side="top" className="max-w-xs">
                  {submitGateReasonText}
                </TooltipContent>
              ) : null}
            </Tooltip>
          ) : (
            <Button
              onClick={handleSubmit}
              disabled={isSubmitting}
              className="w-full"
            >
              {isSubmitting ? (
                <>
                  <Spinner size="md" />
                  {t('submitting')}
                </>
              ) : (
                <>
                  <Upload aria-hidden />
                  {t('submit')}
                </>
              )}
            </Button>
          )}
          {/* Gate reason already shown via the disabled-state tooltip
              above; redundant centered hint removed to keep the form
              short. */}
        </div>

        {/* Asset library picker — lives outside the form flow because it's a
            full-screen modal. Restricts to images (the only thing trainers
            consume) and respects the same MAX_IMAGES cap as local uploads. */}
        <AssetSelectorDialog
          open={assetSelectorOpen}
          onOpenChange={setAssetSelectorOpen}
          title={t('assetSelectorTitle')}
          description={t('assetSelectorDescription')}
          mediaType="image"
          multiSelect
          maxSelection={LORA_TRAINING.MAX_IMAGES - imageUrls.length}
          onConfirmMany={addImagesFromAssets}
        />

        {/* API key gate — opened by either provider button when the user
            has no saved key for that provider. After QuickSetup verifies
            and refreshes useApiKeysContext the form unlocks. */}
        {quickSetup && (
          <QuickSetupDialog
            open={quickSetup.open}
            onOpenChange={(open) =>
              setQuickSetup((prev) => (prev ? { ...prev, open } : prev))
            }
            modelId={quickSetup.modelId}
            modelLabel={quickSetup.modelLabel}
            adapterType={quickSetup.adapterType}
            optionId={`workspace:${quickSetup.modelId}`}
          />
        )}
      </div>
    </TooltipProvider>
  )
}

/**
 * Sidebar variant of the training-jobs panel — used by the Studio
 * /lora?section=train two-column page layout where history lives in a
 * persistent left rail instead of below the form. Shares useLoraTraining
 * with the adjacent LoraTrainingForm; both hooks talk to the same API
 * and the small list payload makes the extra fetch a non-issue.
 */
export function LoraTrainingHistorySidebar() {
  const t = useTranslations('LoraTraining')
  const { jobs, isLoading } = useLoraTraining()

  return (
    <aside className="flex h-full min-h-0 flex-col gap-3">
      <h3 className="text-md font-semibold">{t('historyTitle')}</h3>

      <div className="min-h-0 flex-1 overflow-y-auto pr-1">
        {isLoading ? (
          <div className="flex items-center justify-center py-8 text-muted-foreground">
            <Spinner size="md" />
          </div>
        ) : jobs.length === 0 ? (
          <p className="px-2.5 py-3 text-2xs text-muted-foreground">
            {t('historyEmpty')}
          </p>
        ) : (
          jobs.map((job) => (
            // 一行一条（小样 6 选 B「平铺」）：状态图标 · 名字 · 状态 · 复制链接，⛔ 每条一张染色小卡。
            <div
              key={job.id}
              className="flex h-11 items-center gap-2.5 rounded-lg px-2.5 transition-colors duration-fast hover:tint-hover"
            >
              {job.status === 'COMPLETED' && (
                <CheckCircle2 className="size-3.5 shrink-0 text-status-applied" />
              )}
              {(job.status === 'QUEUED' || job.status === 'TRAINING') && (
                <Spinner size="sm" className="shrink-0" />
              )}
              {job.status === 'FAILED' && (
                <XCircle className="size-3.5 shrink-0 text-status-risk" />
              )}
              {job.status === 'CANCELED' && (
                <Clock className="size-3.5 shrink-0 text-muted-foreground" />
              )}
              <span className="min-w-0 flex-1 truncate text-2sm">
                {job.name}
              </span>
              <span className="shrink-0 text-2xs text-muted-foreground">
                {job.status === 'COMPLETED'
                  ? t('statusCompleted')
                  : job.status === 'FAILED'
                    ? t('statusFailed')
                    : job.status === 'CANCELED'
                      ? t('statusCanceled')
                      : job.status === 'QUEUED'
                        ? t('statusQueued')
                        : t('statusTraining')}
              </span>
              {job.status === 'COMPLETED' && job.loraUrl && (
                <CopyButton
                  text={job.loraUrl}
                  label={t('copyLoraUrl')}
                  variant="ghost"
                />
              )}
            </div>
          ))
        )}
      </div>
    </aside>
  )
}

/** 图上的键（ui-spec §5：28）。触屏没有悬停，一直露着。 */
const TILE_KEY =
  'absolute top-1.5 size-7 bg-black/55 text-white opacity-0 hover:text-white focus-visible:opacity-100 group-hover:opacity-100 coarse:opacity-100'

interface TrainingImageTileProps {
  url: string
  isCover: boolean
  onRemove: () => void
  onSetAsCover: () => void
  coverBadgeLabel: string
  setAsCoverLabel: string
  removeLabel: string
}

/**
 * Sortable thumbnail for the training image grid. URL doubles as the
 * dnd-kit item id since training images are deduped on insert. Cover-slot
 * (index 0) gets the persistent ⭐ badge; every other tile gets a hover-
 * revealed "set as cover" action. Pointer activation distance keeps a
 * regular click on the remove/cover buttons from being mistaken for the
 * start of a drag.
 */
function TrainingImageTile({
  url,
  isCover,
  onRemove,
  onSetAsCover,
  coverBadgeLabel,
  setAsCoverLabel,
  removeLabel,
}: TrainingImageTileProps) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: url, transition: useSpringSortableTransition() })

  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : 1,
    zIndex: isDragging ? 10 : undefined,
  }

  return (
    <div
      ref={setNodeRef}
      style={style}
      {...attributes}
      {...listeners}
      className={cn(
        'group relative aspect-square cursor-grab overflow-hidden rounded-12 bg-muted focus-visible:outline-none focus-visible:shadow-focus active:cursor-grabbing',
      )}
    >
      {/* eslint-disable-next-line @next/next/no-img-element -- mixed base64 + R2 URLs */}
      <img
        src={url}
        alt=""
        className="size-full object-cover"
        draggable={false}
      />
      {isCover && (
        <span
          className="pointer-events-none absolute bottom-1.5 left-1.5 inline-flex items-center gap-1 rounded-full bg-black/55 px-1.5 py-0.5 text-2xs text-white"
          aria-label={coverBadgeLabel}
        >
          <Star weight="fill" className="size-2.5" aria-hidden />
          {coverBadgeLabel}
        </span>
      )}
      {!isCover && (
        <KeyTip label={setAsCoverLabel}>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            // Stop propagation so the dnd-kit pointer listener doesn't claim
            // the click as a drag-start gesture.
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation()
              onSetAsCover()
            }}
            aria-label={setAsCoverLabel}
            className={cn(TILE_KEY, 'left-1.5')}
          >
            <Star className="size-3.5" aria-hidden />
          </Button>
        </KeyTip>
      )}
      <KeyTip label={removeLabel}>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation()
            onRemove()
          }}
          aria-label={removeLabel}
          className={cn(TILE_KEY, 'right-1.5')}
        >
          <X className="size-3.5" aria-hidden />
        </Button>
      </KeyTip>
    </div>
  )
}
