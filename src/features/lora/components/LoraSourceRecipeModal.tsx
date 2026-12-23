'use client'

import { useCallback, useEffect, useState, type ReactNode } from 'react'
import {
  ArrowUpRight,
  ChevronLeft,
  ChevronRight,
  Sparkles,
  Users,
  Wand2,
  X,
} from '@/components/icons'
import { useTranslations } from 'next-intl'

import {
  CIVITAI_MODEL_SEARCH_URL,
  LORA_DETAIL_IMAGE_WIDTH,
} from '@/constants/lora'
import { civitaiDisplayImageUrl } from '@/features/lora/lib/civitai-image-url'
import { toCivitaiModelSearchQuery } from '@/lib/civitai-lora-reference'
import {
  extraLoraKey,
  extraLoraLabel,
  isRecipeExtraResolvable,
} from '@/features/lora/lib/lora-recipe-extra-mount'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { CopyButton } from '@/components/ui/copy-button'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog'
import { Switch } from '@/components/ui/switch'
import type { CivitaiImageRecipe, CivitaiRecipeExtraLora } from '@/types'

// R2 共享来源配方 modal（docs/references/pages/lora-generate.md §4 +
// lora-library.md §3）：手机上 Library 样例图与 Generate 来源图共用的底部弹层
// （桌面是 `LoraRecipeViewer`）—— 上面大图（可 prev/next），下面独立滚动的结构化
// 配方（提示词/负面/底模与执行/参数/标签 + 复制）。Esc / 遮罩 / 关闭退出，关闭后焦点回到触发图片
// （Radix Dialog 默认恢复上一个焦点，未覆盖 onCloseAutoFocus）。
//
// - Library variant：只查看 + 复制 + 打开来源，不承担「做同款」。
// - Generate variant：追加「做同款」——只把真实可用配方应用到主台并关闭
//   modal，不直接付费生成（由 onApplyRecipe 决定后续，已有输入进搭配提醒）。
//
// 复用现有 `CivitaiImageRecipe` 数据，不新建配方 API。

export type LoraSourceRecipeModalVariant = 'library' | 'generate'

interface LoraSourceRecipeModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  recipes: readonly CivitaiImageRecipe[]
  index: number
  onIndexChange: (index: number) => void
  variant: LoraSourceRecipeModalVariant
  /** 触发该配方的 LoRA 名称（modal 标题 / 上下文）。 */
  assetName: string
  /** LoRA 家族/底模（右侧「基础模型」行）。 */
  baseModelFamily: string
  /** 来源模型页 URL（「打开来源」外链）。 */
  sourceUrl: string
  /** 可选标签（来自 LoRA 资产，非逐图配方；无则不渲染标签区）。 */
  tags?: readonly string[]
  /**
   * Generate variant「做同款」：应用真实可用配方到主台，不直接生成。
   * G3b-seed：includeSeed = 是否锁原图 seed（modal 内「用原图 seed」勾选）。
   */
  /**
   * `extraLoras` = 用户在下面「额外挂载」区块里**勾中**的那些（默认全选）。
   * 做同款只补挂这批，不再无条件用 recipe.extraLoras 全量。
   */
  onApplyRecipe?: (
    recipe: CivitaiImageRecipe,
    includeSeed: boolean,
    extraLoras: readonly CivitaiRecipeExtraLora[],
  ) => void
}

export function formatSize(recipe: CivitaiImageRecipe): string | null {
  if (recipe.sizeRaw) return recipe.sizeRaw
  if (recipe.width && recipe.height) return `${recipe.width} × ${recipe.height}`
  return null
}

/** 「复制配方」的纯文本装配：只拼真实存在的字段（查看器与本弹窗共用）。 */
export function buildRecipeClipboardText(recipe: CivitaiImageRecipe): string {
  const lines: string[] = [recipe.prompt]
  if (recipe.negativePrompt) {
    lines.push(`Negative prompt: ${recipe.negativePrompt}`)
  }
  const params: string[] = []
  if (recipe.steps !== undefined) params.push(`Steps: ${recipe.steps}`)
  if (recipe.sampler) params.push(`Sampler: ${recipe.sampler}`)
  if (recipe.scheduler) params.push(`Scheduler: ${recipe.scheduler}`)
  if (recipe.cfgScale !== undefined)
    params.push(`CFG scale: ${recipe.cfgScale}`)
  if (recipe.seed !== undefined) params.push(`Seed: ${recipe.seed}`)
  const size = formatSize(recipe)
  if (size) params.push(`Size: ${size}`)
  if (recipe.checkpoint) params.push(`Model: ${recipe.checkpoint}`)
  if (params.length > 0) lines.push(params.join(', '))
  if (recipe.extraLoras && recipe.extraLoras.length > 0) {
    const extras = recipe.extraLoras
      .map((extra) => {
        const label = extraLoraLabel(extra)
        return extra.weight !== undefined ? `${label}:${extra.weight}` : label
      })
      .join(', ')
    lines.push(`Extra LoRAs: ${extras}`)
  }
  return lines.join('\n')
}

function hasStrongLocator(extra: CivitaiRecipeExtraLora): boolean {
  return extra.hash !== undefined || extra.modelVersionId !== undefined
}

/** 「一个也没取消」的稳定空集——每次 render 新建会让下游 memo 白失效。 */
const EMPTY_KEYS: ReadonlySet<string> = new Set()

export function LoraSourceRecipeModal({
  open,
  onOpenChange,
  recipes,
  index,
  onIndexChange,
  variant,
  assetName,
  baseModelFamily,
  sourceUrl,
  tags,
  onApplyRecipe,
}: LoraSourceRecipeModalProps) {
  const t = useTranslations('LoraWorkbench')
  const recipe = recipes[index] ?? null
  const total = recipes.length
  const hasMultiple = total > 1
  // G3b-seed：做同款是否锁原图 seed（仅当当前配方带 seed 时才有意义）。
  const [includeSeed, setIncludeSeed] = useState(false)
  // owner 2026-08-07：额外 LoRA 可以逐个取消勾选，做同款只挂勾中的。存「排除集」
  // 而不是「选中集」——默认全挂是既有行为，空集就等于什么都不用初始化；而且
  // prev/next 换图时 extras 整批换掉，选中集会残留上一张的 key。
  //
  // 排除集**连着它属于哪一张图**一起存：只要翻了图就重置回「全挂」——翻走再翻
  // 回来也算，回到哪一张都是干净的，上一张的取消不会跟着走。
  // 这是 React 官方的「render 期按 props 调整 state」写法，不是 useEffect——用
  // effect 重置会级联渲染，react-hooks/set-state-in-effect 也会拦下来。
  const [excluded, setExcluded] = useState<{
    index: number
    keys: ReadonlySet<string>
  }>(() => ({ index, keys: EMPTY_KEYS }))
  if (excluded.index !== index) {
    setExcluded({ index, keys: EMPTY_KEYS })
  }
  const excludedExtraKeys =
    excluded.index === index ? excluded.keys : EMPTY_KEYS
  const toggleExtra = useCallback(
    (key: string) => {
      setExcluded((prev) => {
        const base = prev.index === index ? prev.keys : EMPTY_KEYS
        const keys = new Set(base)
        if (keys.has(key)) keys.delete(key)
        else keys.add(key)
        return { index, keys }
      })
    },
    [index],
  )

  const goPrev = useCallback(() => {
    if (total <= 1) return
    onIndexChange((index - 1 + total) % total)
  }, [index, total, onIndexChange])
  const goNext = useCallback(() => {
    if (total <= 1) return
    onIndexChange((index + 1) % total)
  }, [index, total, onIndexChange])

  // 键盘左右切图（modal 打开且有多张时）。
  useEffect(() => {
    if (!open || !hasMultiple) return
    const handler = (event: KeyboardEvent) => {
      if (event.key === 'ArrowLeft') {
        event.preventDefault()
        goPrev()
      } else if (event.key === 'ArrowRight') {
        event.preventDefault()
        goNext()
      }
    }
    document.addEventListener('keydown', handler)
    return () => document.removeEventListener('keydown', handler)
  }, [open, hasMultiple, goPrev, goNext])

  const size = recipe ? formatSize(recipe) : null
  // S6（CD 配方-modal）：还原摘要卡的关键参数一行——只拼真实存在的字段。
  const restoreParamsLine = recipe
    ? [
        recipe.steps !== undefined
          ? t('viewer.steps', { steps: recipe.steps })
          : null,
        recipe.cfgScale !== undefined ? `CFG ${recipe.cfgScale}` : null,
        recipe.sampler ?? null,
      ]
        .filter(Boolean)
        .join(' · ') || null
    : null
  // 该图叠加的其它 LoRA——做同款前必须可见（Library 详情与 Generate 共用）。
  const extraLoras = recipe?.extraLoras ?? []
  const hasExtraLoras = extraLoras.length > 0
  // 做同款实际会补挂的那批 = 勾中的。摘要行按它计数，全不勾时整行不出——
  // 不做「还将尝试挂载 0 个」这种假承诺。
  const selectedExtraLoras = extraLoras.filter(
    (extra) => !excludedExtraKeys.has(extraLoraKey(extra)),
  )
  const hasNameOnlyExtras = extraLoras.some(
    (extra) => isRecipeExtraResolvable(extra) && !hasStrongLocator(extra),
  )

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="lora-recipe-modal inset-x-0 top-auto bottom-0 left-0 flex translate-x-0 translate-y-0 flex-col gap-0 overflow-hidden rounded-t-24 rounded-b-none border-0 bg-bubble p-0 dark:bg-background"
        showCloseButton={false}
      >
        <DialogDescription className="sr-only">
          {t('sourceRecipeDescription')}
        </DialogDescription>

        {/* 顶栏：左标题 + 计数、右 ×，⛔ 浮层按钮互压。 */}
        <div className="flex h-13 shrink-0 items-center gap-2 border-b border-border bg-card px-4">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            {recipe ? <RecipeSourceBadge source={recipe.source} /> : null}
            <DialogTitle className="min-w-0 truncate text-md font-semibold text-foreground">
              {assetName}
            </DialogTitle>
          </div>
          {hasMultiple ? (
            <span className="shrink-0 font-mono text-2xs tabular-nums text-muted-foreground">
              {index + 1} / {total}
            </span>
          ) : null}
          <DialogClose asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={t('sourceRecipeClose')}
            >
              <X aria-hidden />
            </Button>
          </DialogClose>
        </div>

        {/* 来源图：固定适中高度，⛔ 横图上下大片留白。 */}
        <div className="relative flex h-64 shrink-0 items-center justify-center overflow-hidden bg-muted">
          {recipe ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={civitaiDisplayImageUrl(
                recipe.imageUrl,
                LORA_DETAIL_IMAGE_WIDTH,
              )}
              alt={assetName}
              className="max-h-full max-w-full object-contain"
            />
          ) : null}
          {hasMultiple ? (
            <>
              <Button
                type="button"
                variant="secondary"
                size="icon"
                onClick={goPrev}
                aria-label={t('sourceRecipePrev')}
                className="absolute top-1/2 left-3 -translate-y-1/2"
              >
                <ChevronLeft aria-hidden />
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="icon"
                onClick={goNext}
                aria-label={t('sourceRecipeNext')}
                className="absolute top-1/2 right-3 -translate-y-1/2"
              >
                <ChevronRight aria-hidden />
              </Button>
            </>
          ) : null}
        </div>

        {recipe ? (
          <div className="flex min-h-0 flex-1 flex-col">
            <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
              {/* 前置「做同款会带上哪些」摘要卡。 */}
              {variant === 'generate' && onApplyRecipe ? (
                <RecipeCard title={t('sourceRecipeRestoreTitle')}>
                  <dl className="space-y-1.5 text-2sm">
                    <RecipeRow
                      label="LoRA"
                      value={
                        recipe.loraWeight !== undefined
                          ? `${assetName} · ${recipe.loraWeight}`
                          : assetName
                      }
                    />
                    {selectedExtraLoras.length > 0 ? (
                      <RecipeRow
                        label={t('sourceRecipeExtraLorasLabel')}
                        value={t('sourceRecipeExtraLorasSummary', {
                          count: selectedExtraLoras.length,
                        })}
                      />
                    ) : null}
                    <RecipeRow
                      label={t('sourceRecipeBaseModel')}
                      value={recipe.checkpoint ?? baseModelFamily}
                    />
                    {restoreParamsLine ? (
                      <RecipeRow
                        label={t('sourceRecipeParamsSection')}
                        value={restoreParamsLine}
                      />
                    ) : null}
                  </dl>
                </RecipeCard>
              ) : null}

              <RecipeCard
                title={t('sourceRecipePromptLabel')}
                action={<CopyButton text={recipe.prompt} variant="ghost" />}
              >
                <p className="whitespace-pre-wrap break-words text-2sm leading-normal text-foreground">
                  {recipe.prompt}
                </p>
              </RecipeCard>
              {recipe.negativePrompt ? (
                <RecipeCard
                  title={t('sourceRecipeNegativeLabel')}
                  action={
                    <CopyButton text={recipe.negativePrompt} variant="ghost" />
                  }
                >
                  <p className="whitespace-pre-wrap break-words text-2sm leading-normal text-ink-2">
                    {recipe.negativePrompt}
                  </p>
                </RecipeCard>
              ) : null}

              <RecipeCard title={t('sourceRecipeParamsSection')}>
                <dl className="space-y-1.5 text-2sm">
                  <RecipeRow
                    label={t('sourceRecipeBaseModel')}
                    value={baseModelFamily}
                  />
                  {recipe.checkpoint ? (
                    <RecipeRow
                      label={t('sourceRecipeCheckpoint')}
                      value={recipe.checkpoint}
                    />
                  ) : null}
                  {size ? (
                    <RecipeRow label={t('sourceRecipeSize')} value={size} />
                  ) : null}
                  {recipe.sampler ? (
                    <RecipeRow
                      label={t('sourceRecipeSampler')}
                      value={recipe.sampler}
                    />
                  ) : null}
                  {recipe.scheduler ? (
                    <RecipeRow
                      label={t('sourceRecipeScheduler')}
                      value={recipe.scheduler}
                    />
                  ) : null}
                  {recipe.steps !== undefined ? (
                    <RecipeRow
                      label={t('sourceRecipeSteps')}
                      value={String(recipe.steps)}
                    />
                  ) : null}
                  {recipe.cfgScale !== undefined ? (
                    <RecipeRow
                      label={t('sourceRecipeCfg')}
                      value={String(recipe.cfgScale)}
                    />
                  ) : null}
                  {recipe.seed !== undefined ? (
                    <RecipeRow
                      label={t('sourceRecipeSeed')}
                      value={String(recipe.seed)}
                    />
                  ) : null}
                </dl>
              </RecipeCard>

              {hasExtraLoras ? (
                <RecipeCard
                  title={t('sourceRecipeExtraLorasSection', {
                    count: extraLoras.length,
                  })}
                >
                  <ul className="space-y-1.5">
                    {extraLoras.map((extra) => {
                      const label = extraLoraLabel(extra)
                      const strong = hasStrongLocator(extra)
                      const key = extraLoraKey(extra)
                      const included = !excludedExtraKeys.has(key)
                      return (
                        <li key={key} className="rounded-lg bg-muted px-3 py-2">
                          <div className="flex items-center gap-2.5">
                            <span
                              className={cn(
                                'min-w-0 flex-1 break-all text-2sm leading-snug',
                                included
                                  ? 'text-foreground'
                                  : 'text-muted-foreground line-through',
                              )}
                            >
                              {label}
                            </span>
                            {extra.weight !== undefined ? (
                              <span className="shrink-0 font-mono text-2xs tabular-nums text-muted-foreground">
                                {extra.weight}
                              </span>
                            ) : null}
                            <Switch
                              checked={included}
                              onCheckedChange={() => toggleExtra(key)}
                              aria-label={t('sourceRecipeExtraLoraInclude', {
                                name: label,
                              })}
                            />
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-2xs text-muted-foreground">
                            <span>
                              {strong
                                ? t('sourceRecipeExtraLoraLocateStrong')
                                : t('sourceRecipeExtraLoraLocateNameOnly')}
                            </span>
                            {!strong && isRecipeExtraResolvable(extra) ? (
                              <a
                                href={`${CIVITAI_MODEL_SEARCH_URL}?query=${encodeURIComponent(
                                  toCivitaiModelSearchQuery(label),
                                )}`}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="touch-target-y underline underline-offset-2 transition-colors duration-fast ease-standard hover:text-foreground focus-visible:outline-none focus-visible:shadow-focus"
                              >
                                {t('sourceRecipeExtraLoraSearchLink')}
                              </a>
                            ) : null}
                          </div>
                        </li>
                      )
                    })}
                  </ul>
                  {hasNameOnlyExtras ? (
                    <p className="text-2xs leading-normal text-muted-foreground">
                      {t('sourceRecipeExtraLoraNameOnlyHint')}
                    </p>
                  ) : null}
                </RecipeCard>
              ) : null}

              {tags && tags.length > 0 ? (
                <RecipeCard title={t('sourceRecipeTags')}>
                  <div className="flex flex-wrap gap-1.5">
                    {tags.slice(0, 8).map((tag) => (
                      <span
                        key={tag}
                        className="rounded-full bg-muted px-2.5 py-0.5 text-2xs text-ink-2"
                      >
                        {tag}
                      </span>
                    ))}
                  </div>
                </RecipeCard>
              ) : null}

              {/* 次级动作留在滚动区（做同款在固定底栏）。 */}
              <div className="flex flex-wrap items-center gap-2 pt-0.5">
                <CopyButton
                  text={buildRecipeClipboardText(recipe)}
                  label={t('sourceRecipeCopyRecipe')}
                />
                <Button variant="secondary" size="sm" asChild>
                  <a href={sourceUrl} target="_blank" rel="noreferrer">
                    <ArrowUpRight aria-hidden />
                    {t('communityOpenSource')}
                  </a>
                </Button>
              </div>
            </div>
            {/* 常驻底栏：主动作撑宽 + 「用原图 seed」开关。 */}
            {variant === 'generate' && onApplyRecipe ? (
              <div className="shrink-0 space-y-1.5 border-t border-border bg-card px-4 pt-3 pb-safe-bottom">
                <div className="flex items-center gap-3">
                  <Button
                    type="button"
                    size="lg"
                    className="flex-1"
                    onClick={() => {
                      onApplyRecipe(recipe, includeSeed, selectedExtraLoras)
                      onOpenChange(false)
                    }}
                  >
                    <Wand2 aria-hidden />
                    {t('sourceRecipeRemake')}
                  </Button>
                  {recipe.seed !== undefined ? (
                    <label className="inline-flex h-10 shrink-0 cursor-pointer items-center gap-2 text-2sm text-ink-2">
                      <Switch
                        checked={includeSeed}
                        onCheckedChange={setIncludeSeed}
                      />
                      {t('sourceRecipeUseSeed')}
                    </label>
                  ) : null}
                </div>
                <p className="text-2xs leading-normal text-muted-foreground">
                  {t('sourceRecipeApplyHint')}
                </p>
              </div>
            ) : null}
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}

const RECIPE_SOURCE_BADGES = {
  ai_inferred: { icon: Wand2, labelKey: 'sourceRecipeInferredBadge' },
  community_image: { icon: Users, labelKey: 'sourceRecipeCommunityBadge' },
  model_image: { icon: Sparkles, labelKey: 'sourceRecipeModelBadge' },
} as const

function RecipeSourceBadge({
  source,
}: {
  source: CivitaiImageRecipe['source']
}) {
  const t = useTranslations('LoraWorkbench')
  const { icon: Icon, labelKey } =
    source === 'ai_inferred' || source === 'community_image'
      ? RECIPE_SOURCE_BADGES[source]
      : RECIPE_SOURCE_BADGES.model_image
  return (
    <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-2xs text-ink-2">
      <Icon className="size-3" aria-hidden />
      {t(labelKey)}
    </span>
  )
}

/** 一组配方：白卡 + 一行小标题，右上可带一颗键（复制）。 */
function RecipeCard({
  title,
  action,
  children,
}: {
  title: string
  action?: ReactNode
  children: ReactNode
}) {
  return (
    <section className="space-y-2 rounded-20 bg-card p-4 shadow-ring">
      <div className="flex min-h-5 items-center justify-between gap-2">
        <h3 className="text-2xs text-muted-foreground">{title}</h3>
        {action ? <span className="-my-1.5 -mr-1.5">{action}</span> : null}
      </div>
      {children}
    </section>
  )
}

function RecipeRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className="shrink-0 text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words text-right text-foreground">
        {value}
      </dd>
    </div>
  )
}
