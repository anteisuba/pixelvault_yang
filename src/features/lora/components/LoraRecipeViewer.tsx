'use client'

import {
  useCallback,
  useEffect,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { useTranslations } from 'next-intl'

import {
  ArrowUpRight,
  Check,
  ChevronLeft,
  ChevronRight,
  Play,
  Wand2,
  X,
} from '@/components/icons'
import { Button } from '@/components/ui/button'
import { CopyButton } from '@/components/ui/copy-button'
import { Switch } from '@/components/ui/switch'
import {
  CIVITAI_MODEL_SEARCH_URL,
  LORA_CHIP_THUMBNAIL_WIDTH,
  LORA_DETAIL_IMAGE_WIDTH,
} from '@/constants/lora'
import { DURATION, EASE_STANDARD } from '@/constants/motion'
import {
  buildRecipeClipboardText,
  formatSize,
} from '@/features/lora/components/LoraSourceRecipeModal'
import { civitaiDisplayImageUrl } from '@/features/lora/lib/civitai-image-url'
import { toCivitaiModelSearchQuery } from '@/lib/civitai-lora-reference'
import {
  extraLoraKey,
  extraLoraLabel,
  type ExtraMountStatus,
} from '@/features/lora/lib/lora-recipe-extra-mount'
import { cn } from '@/lib/utils'
import type { CivitaiImageRecipe, CivitaiRecipeExtraLora } from '@/types'

import { KeyTip } from './KeyTip'
import { LoraViewerVideo } from './LoraViewerVideo'

/** 查看器从哪一点长出来 / 缩回去（相对查看器所在容器的 px）。 */
export interface LoraRecipeViewerOrigin {
  readonly x: number
  readonly y: number
}

interface LoraRecipeViewerProps {
  open: boolean
  origin: LoraRecipeViewerOrigin
  recipes: readonly CivitaiImageRecipe[]
  index: number
  onIndexChange: (index: number) => void
  onClose: () => void
  /** 这组配方属于哪个 LoRA（查看器标题的读屏名）。 */
  assetName: string
  /** 来源模型页（「打开来源」）。 */
  sourceUrl: string
  /** 已经在挂载栈里的额外 LoRA（`extraLoraKey`）—— 那一行写「已挂载」。 */
  mountedExtraKeys: ReadonlySet<string>
  /**
   * 生成台补挂过的结果（`extraLoraKey` → 状态）。定位不到 / 与底模不兼容的
   * 那一行不再给「一起挂」，改说原因——重试也挂不上。
   */
  extraStatusByKey?: Readonly<Record<string, ExtraMountStatus>>
  /**
   * 「做同款」：只把配方写回装配台与输入（勾中的额外 LoRA 一起挂），⛔ 不出图。
   * 生成台就地写；库里是「用这张的配方」——挂上这个 LoRA、带着配方去 LoRA 台。
   */
  applyLabel?: string
  applyHint?: string
  onApplyRecipe?: (
    recipe: CivitaiImageRecipe,
    includeSeed: boolean,
    extraLoras: readonly CivitaiRecipeExtraLora[],
  ) => void
}

const EMPTY_KEYS: ReadonlySet<string> = new Set()

/**
 * 样例查看器（lora-generate.md §5 · 库 B 画板「样例大图」）：点来源图那一张，
 * 查看器**从那一张长出来**铺满舞台右侧；左边大图 + 底部一排缩略，右边 340 宽
 * 「这张的配方」。关上缩回当前那一张。
 *
 * ⚠ 它住在舞台里、不是全屏弹窗：装配列与输入框照常可用（做同款要写回它们），
 *   所以 ⛔ 不锁焦点、⛔ 不画遮罩；Esc 关、←/→ 翻页。
 * ⚠ 额外 LoRA 的取消勾选**跟着那一张图**：翻页就回到「全挂」（与旧弹窗同一条）。
 */
export function LoraRecipeViewer({
  open,
  origin,
  recipes,
  index,
  onIndexChange,
  onClose,
  assetName,
  sourceUrl,
  mountedExtraKeys,
  extraStatusByKey,
  applyLabel,
  applyHint,
  onApplyRecipe,
}: LoraRecipeViewerProps) {
  const t = useTranslations('LoraWorkbench')
  const tExtra = useTranslations('LoraPromptControl.generate')
  const reducedMotion = useReducedMotion()
  const recipe = recipes[index] ?? null
  const total = recipes.length
  const [includeSeed, setIncludeSeed] = useState(false)
  const [excluded, setExcluded] = useState<{
    index: number
    keys: ReadonlySet<string>
  }>(() => ({ index, keys: EMPTY_KEYS }))
  if (excluded.index !== index) {
    setExcluded({ index, keys: EMPTY_KEYS })
  }
  const excludedKeys = excluded.index === index ? excluded.keys : EMPTY_KEYS

  const goPrev = useCallback(() => {
    if (total > 1) onIndexChange((index - 1 + total) % total)
  }, [index, onIndexChange, total])
  const goNext = useCallback(() => {
    if (total > 1) onIndexChange((index + 1) % total)
  }, [index, onIndexChange, total])

  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault()
        goPrev()
      } else if (event.key === 'ArrowRight') {
        event.preventDefault()
        goNext()
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [goNext, goPrev, onClose, open])

  // 大图的宽 / 高：配方记了宽高就用它，否则等图加载完按原图算，都没有先按 2:3。
  const [loadedRatio, setLoadedRatio] = useState<{
    url: string
    ratio: number
  } | null>(null)
  const imageRatio =
    recipe && loadedRatio?.url === recipe.imageUrl
      ? loadedRatio.ratio
      : recipe?.width && recipe.height
        ? recipe.width / recipe.height
        : 2 / 3

  const extras = recipe?.extraLoras ?? []
  const selectedExtras = extras.filter(
    (extra) => !excludedKeys.has(extraLoraKey(extra)),
  )
  const size = recipe ? formatSize(recipe) : null
  const sampling = recipe
    ? [
        recipe.sampler ?? null,
        recipe.scheduler ?? null,
        recipe.steps !== undefined
          ? t('viewer.steps', { steps: recipe.steps })
          : null,
        recipe.cfgScale !== undefined ? `CFG ${recipe.cfgScale}` : null,
      ]
        .filter((part): part is string => Boolean(part))
        .join(' · ')
    : ''
  const sizeLine = recipe
    ? [
        size,
        recipe.seed !== undefined
          ? t('viewer.seed', { seed: String(recipe.seed) })
          : null,
      ]
        .filter((part): part is string => Boolean(part))
        .join(' · ')
    : ''

  const row = (label: string, value: ReactNode) => (
    <div className="flex gap-3 text-2sm">
      <span className="w-14 shrink-0 text-muted-foreground">{label}</span>
      <div className="min-w-0 flex-1">{value}</div>
    </div>
  )
  const textBlock = (text: string) => (
    <div className="relative rounded-12 bg-muted py-2 pr-10 pl-3">
      <p className="max-h-40 overflow-y-auto whitespace-pre-wrap break-words text-2sm leading-5 text-foreground">
        {text}
      </p>
      <CopyButton
        text={text}
        variant="ghost"
        className="absolute top-1 right-1"
      />
    </div>
  )

  return (
    <AnimatePresence>
      {open && recipe ? (
        <motion.div
          key="lora-recipe-viewer"
          role="dialog"
          aria-label={t('viewer.label', { name: assetName })}
          initial={reducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.3 }}
          animate={{
            opacity: 1,
            scale: 1,
            transition: reducedMotion
              ? { duration: DURATION.fast }
              : { duration: DURATION.slow, ease: EASE_STANDARD },
          }}
          exit={
            reducedMotion
              ? { opacity: 0, transition: { duration: DURATION.fast } }
              : {
                  opacity: 0,
                  scale: 0.3,
                  transition: { duration: DURATION.base, ease: EASE_STANDARD },
                }
          }
          style={{ transformOrigin: `${origin.x}px ${origin.y}px` }}
          data-testid="lora-recipe-viewer"
          className="absolute inset-0 z-20 flex overflow-hidden rounded-20 border border-border/80 bg-card shadow-pop"
        >
          <div className="relative flex min-w-0 flex-1 flex-col bg-muted">
            {/* 大图按左边剩下的地方等比放到最大（与结果区同一套 `studio-fit-*`）：
                比例取配方记下的宽高，没记就等图加载完按原图算。 */}
            <div className="flex min-h-0 flex-1 flex-col px-17.5 pb-2 pt-5.5">
              <div className="studio-fit-area flex min-h-0 flex-1 items-center justify-center">
                <div
                  style={
                    {
                      '--studio-fit-ratio': imageRatio,
                    } as CSSProperties
                  }
                  className="studio-fit-box overflow-hidden rounded-xl bg-muted shadow-pop"
                >
                  {recipe.videoUrl ? (
                    <LoraViewerVideo
                      key={recipe.videoUrl}
                      src={recipe.videoUrl}
                      poster={civitaiDisplayImageUrl(
                        recipe.imageUrl,
                        LORA_DETAIL_IMAGE_WIDTH,
                      )}
                      label={t('viewer.imageAlt', {
                        name: assetName,
                        n: index + 1,
                      })}
                      onRatio={(ratio) =>
                        setLoadedRatio({ url: recipe.imageUrl, ratio })
                      }
                    />
                  ) : (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      key={recipe.imageUrl}
                      src={civitaiDisplayImageUrl(
                        recipe.imageUrl,
                        LORA_DETAIL_IMAGE_WIDTH,
                      )}
                      alt={t('viewer.imageAlt', {
                        name: assetName,
                        n: index + 1,
                      })}
                      onLoad={(event) => {
                        const { naturalWidth, naturalHeight } =
                          event.currentTarget
                        if (naturalWidth > 0 && naturalHeight > 0) {
                          setLoadedRatio({
                            url: recipe.imageUrl,
                            ratio: naturalWidth / naturalHeight,
                          })
                        }
                      }}
                      className="size-full animate-in object-cover fade-in-0 duration-base motion-reduce:animate-none"
                    />
                  )}
                </div>
              </div>
            </div>
            {total > 1 ? (
              <>
                <KeyTip label={t('sourceRecipePrev')} side="right">
                  <Button
                    type="button"
                    variant="secondary"
                    size="icon-lg"
                    onClick={goPrev}
                    aria-label={t('sourceRecipePrev')}
                    className="absolute top-1/2 left-4 -translate-y-1/2"
                  >
                    <ChevronLeft aria-hidden />
                  </Button>
                </KeyTip>
                <KeyTip label={t('sourceRecipeNext')} side="left">
                  <Button
                    type="button"
                    variant="secondary"
                    size="icon-lg"
                    onClick={goNext}
                    aria-label={t('sourceRecipeNext')}
                    className="absolute top-1/2 right-4 -translate-y-1/2"
                  >
                    <ChevronRight aria-hidden />
                  </Button>
                </KeyTip>
                <div className="flex shrink-0 justify-center gap-1.5 overflow-x-auto px-4 pb-3.5 pt-2.5">
                  {recipes.map((item, i) => (
                    <button
                      key={item.imageUrl}
                      type="button"
                      aria-label={t('viewer.imageAlt', {
                        name: assetName,
                        n: i + 1,
                      })}
                      aria-current={i === index ? 'true' : undefined}
                      onClick={() => onIndexChange(i)}
                      className={cn(
                        'touch-target relative h-12 w-9 shrink-0 overflow-hidden rounded-md bg-fill-strong transition-[opacity,box-shadow] duration-fast ease-standard focus-visible:outline-none focus-visible:shadow-focus',
                        i === index
                          ? 'opacity-100 ring-2 ring-foreground ring-offset-2 ring-offset-muted'
                          : 'opacity-55 hover:tint-hover',
                      )}
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={civitaiDisplayImageUrl(
                          item.imageUrl,
                          LORA_CHIP_THUMBNAIL_WIDTH,
                        )}
                        alt=""
                        loading="lazy"
                        className="size-full object-cover"
                      />
                      {item.videoUrl ? (
                        <Play
                          weight="fill"
                          className="absolute top-0.5 right-0.5 size-3.5 rounded-full bg-black/55 p-0.5 text-white"
                          aria-hidden
                        />
                      ) : null}
                    </button>
                  ))}
                </div>
              </>
            ) : null}
          </div>

          <aside className="flex w-85 shrink-0 flex-col gap-3.5 border-l border-border/70 px-5 py-4">
            <div className="flex items-center gap-2.5">
              <h2 className="text-md font-semibold text-foreground">
                {t('viewer.title')}
              </h2>
              <span className="font-mono text-2xs tabular-nums text-muted-foreground">
                {index + 1} / {total}
              </span>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                autoFocus
                onClick={onClose}
                aria-label={t('sourceRecipeClose')}
                className="ml-auto"
              >
                <X aria-hidden />
              </Button>
            </div>

            {/* 作者示例图没带生成参数时只看图：右栏一句话，⛔ 画一排空格子。 */}
            {recipe.prompt ? (
              <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pr-1">
                {row(t('viewer.prompt'), textBlock(recipe.prompt))}
                {recipe.negativePrompt
                  ? row(t('viewer.negative'), textBlock(recipe.negativePrompt))
                  : null}
                {recipe.checkpoint
                  ? row(
                      t('viewer.base'),
                      <span className="break-all font-mono text-2sm text-foreground">
                        {recipe.checkpoint}
                      </span>,
                    )
                  : null}
                {sampling
                  ? row(
                      t('viewer.sampling'),
                      <span className="font-mono text-2sm text-foreground">
                        {sampling}
                      </span>,
                    )
                  : null}
                {sizeLine
                  ? row(
                      t('viewer.size'),
                      <span className="font-mono text-2sm tabular-nums text-foreground">
                        {sizeLine}
                      </span>,
                    )
                  : null}

                {extras.length > 0 ? (
                  <div className="flex flex-col gap-2">
                    <h3 className="text-2xs text-muted-foreground">
                      {t('viewer.extras')}
                    </h3>
                    {extras.map((extra) => {
                      const key = extraLoraKey(extra)
                      const label = extraLoraLabel(extra)
                      const mounted = mountedExtraKeys.has(key)
                      const included = !excludedKeys.has(key)
                      const status = extraStatusByKey?.[key]
                      return (
                        <div
                          key={key}
                          className="flex items-center gap-2 rounded-lg bg-muted px-3 py-2 text-2sm"
                        >
                          <b
                            className={cn(
                              'min-w-0 flex-1 truncate font-semibold',
                              !mounted && onApplyRecipe && !included
                                ? 'text-muted-foreground line-through'
                                : 'text-foreground',
                            )}
                            title={label}
                          >
                            {label}
                          </b>
                          {extra.weight !== undefined ? (
                            <small className="shrink-0 font-mono text-2xs tabular-nums text-muted-foreground">
                              {extra.weight}
                            </small>
                          ) : null}
                          {mounted ? (
                            <span className="inline-flex h-7 shrink-0 items-center gap-1 rounded-full px-2.5 text-2sm text-muted-foreground">
                              <Check className="size-3" aria-hidden />
                              {t('viewer.mounted')}
                            </span>
                          ) : status === 'failed' ? (
                            <a
                              href={`${CIVITAI_MODEL_SEARCH_URL}?query=${encodeURIComponent(
                                toCivitaiModelSearchQuery(label),
                              )}`}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex h-7 shrink-0 items-center px-2.5 text-2sm text-muted-foreground underline underline-offset-2 transition-colors duration-fast ease-standard hover:text-foreground focus-visible:outline-none focus-visible:shadow-focus"
                            >
                              {tExtra('recipeExtraSearchLink')}
                            </a>
                          ) : status === 'incompatible' ? (
                            <span className="inline-flex h-7 shrink-0 items-center px-2.5 text-2sm text-muted-foreground">
                              {tExtra('recipeExtraIncompatible')}
                            </span>
                          ) : onApplyRecipe ? (
                            <Button
                              type="button"
                              variant={included ? 'secondary' : 'ghost'}
                              size="xs"
                              aria-pressed={included}
                              aria-label={t('sourceRecipeExtraLoraInclude', {
                                name: label,
                              })}
                              onClick={() =>
                                setExcluded((previous) => {
                                  const base =
                                    previous.index === index
                                      ? previous.keys
                                      : EMPTY_KEYS
                                  const keys = new Set(base)
                                  if (keys.has(key)) keys.delete(key)
                                  else keys.add(key)
                                  return { index, keys }
                                })
                              }
                            >
                              {included ? <Check aria-hidden /> : null}
                              {included
                                ? t('viewer.mountTogether')
                                : t('viewer.skipMount')}
                            </Button>
                          ) : null}
                        </div>
                      )
                    })}
                  </div>
                ) : null}
              </div>
            ) : (
              <p className="min-h-0 flex-1 text-2sm leading-5 text-muted-foreground">
                {t('viewer.noRecipe')}
              </p>
            )}

            {onApplyRecipe && recipe.prompt ? (
              <div className="flex items-center gap-2.5">
                <KeyTip label={applyHint ?? t('sourceRecipeApplyHint')}>
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => {
                      onApplyRecipe(recipe, includeSeed, selectedExtras)
                      onClose()
                    }}
                  >
                    <Wand2 aria-hidden />
                    {applyLabel ?? t('sourceRecipeRemake')}
                  </Button>
                </KeyTip>
                {recipe.seed !== undefined ? (
                  <label className="inline-flex cursor-pointer items-center gap-2 text-2sm text-ink-2">
                    <Switch
                      checked={includeSeed}
                      onCheckedChange={setIncludeSeed}
                    />
                    {t('sourceRecipeUseSeed')}
                  </label>
                ) : null}
              </div>
            ) : null}
            <div className="flex items-center gap-2">
              {recipe.prompt ? (
                <CopyButton
                  text={buildRecipeClipboardText(recipe)}
                  label={t('sourceRecipeCopyRecipe')}
                />
              ) : null}
              <Button asChild variant="secondary" size="sm">
                <a href={sourceUrl} target="_blank" rel="noreferrer">
                  <ArrowUpRight aria-hidden />
                  {t('communityOpenSource')}
                </a>
              </Button>
            </div>
          </aside>
        </motion.div>
      ) : null}
    </AnimatePresence>
  )
}
