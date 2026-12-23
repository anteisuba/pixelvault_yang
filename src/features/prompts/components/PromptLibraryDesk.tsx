'use client'
/* eslint-disable @next/next/no-img-element -- stored generation thumbnails are already optimized R2 derivatives */

import { useCallback, useEffect, useMemo, useState } from 'react'
import { AnimatePresence } from 'motion/react'
import { useTranslations } from 'next-intl'
import { toast } from 'sonner'

import { PROMPT_OUTPUT_TYPE_LABEL_KEYS } from '@/features/prompts/constants'
import { ASSISTANT_LIBRARY_SCREEN_LIMIT } from '@/types/assistant-operator'
import {
  Bookmark,
  Copy,
  Eye,
  LayoutGrid,
  Layers,
  MoreHorizontal,
  Plus,
  Tag,
} from '@/components/icons'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  ResponsiveMenu,
  ResponsiveMenuContent,
  ResponsiveMenuItem,
  ResponsiveMenuTrigger,
} from '@/components/ui/responsive-menu'
import { EmptyState } from '@/components/ui/empty-state'
import {
  LibraryGrid,
  LibraryNewTile,
  LibraryNoResults,
  LibraryPillSelect,
  LibraryScopeSelect,
  LibraryToolbar,
} from '@/components/ui/library-kit'
import { LiquidSegmented } from '@/components/ui/liquid-segmented'
import {
  MEDIA_TILE_CLASS,
  MediaTileActions,
  MediaTileCaption,
  MediaTileMoreTrigger,
  MediaTileShade,
} from '@/components/ui/media-tile'
import { usePromptTemplateModelLabel } from '@/features/prompts/hooks/use-prompt-template-model-label'
import {
  useLibraryChanged,
  useLibraryShowRequest,
  useReportLibraryItem,
  useReportLibraryScreen,
} from '@/hooks/use-library-view'
import { usePromptTemplateUse } from '@/features/prompts/hooks/use-prompt-template-use'
import { useSearchExpansion } from '@/hooks/use-search-expansion'
import { useRouter } from '@/i18n/navigation'
import type { AppLocale } from '@/i18n/routing'
import { setRecipeFavoriteAPI } from '@/lib/api-client/recipes'
import type {
  RecipeTemplateKind,
  TagTemplateSource,
} from '@/lib/recipe-template-kind'
import { withWordMatches } from '@/lib/search-words'
import { parseTagChips } from '@/lib/tag-composer'
import { screenItemProps } from '@/lib/assistant-screen-scan'
import type { OutputType } from '@/types'

import {
  PromptTemplateCreatePanel,
  type PromptTemplateCreateInitialValues,
} from './PromptTemplateCreatePanel'
import { PromptTemplateDetailPage } from './PromptTemplateDetailPage'

/** 卡片上那一行「名字 权重」（旧存的补不到名字就是 `null`）。 */
export interface PromptTemplateLoraMix {
  baseId: string | null
  items: { name: string | null; scale: number }[]
}

export interface PromptTemplateListItem {
  id: string
  outputType: OutputType
  name: string
  compiledPrompt: string
  modelId: string
  version: number
  createdAt: string
  /** First image generated with this template (cover). Null → text fallback. */
  coverThumbnailUrl?: string | null
  templateKind: RecipeTemplateKind
  /** 标签模板从哪来；别的模板 `null`。 */
  tagSource: TagTemplateSource | null
  lora: PromptTemplateLoraMix | null
  lastUsedAt: string | null
  /** 库左栏「收藏」（`Recipe.isFavorite`）。 */
  isFavorite: boolean
}

/**
 * **提示词库**（手机桌面同一份，ui-spec §9「库 `LibraryPage`」，样件 E S21）：库同一副骨架。
 *
 * 一行：分组药丸「全部提示词 / 收藏」（收藏落 `Recipe.isFavorite`）· 切换条「全部 · 图片 · 视频 ·
 * 音频 · 3D · LoRA · 标签」……… 搜索 · 排序（最近用过 / 最近新建）（LoRA = LoRA 台存的整套，
 * 标签 = 标签台存的 + 这里新建的）；格子 3:4，有封面摆封面、没有摆提示词正文，名字 + 「类型 · 模型」在下；
 * 第一格虚线「+ 新建」。悬停出收藏 / 更多（查看 · 使用 · 复制）；点开照旧走详情页。
 * 提示词还交不了助手（引用里没有提示词这一类），⛔ 画那颗键。
 */

const TYPES = [
  'ALL',
  'IMAGE',
  'VIDEO',
  'AUDIO',
  'MODEL_3D',
  'LORA',
  'TAGS',
] as const
type TypeKey = (typeof TYPES)[number]
type SortMode = 'recent' | 'created'

function matchesType(recipe: PromptTemplateListItem, type: TypeKey) {
  if (type === 'ALL') return true
  if (type === 'LORA') return recipe.tagSource === 'lora'
  if (type === 'TAGS')
    return recipe.templateKind === 'TAGS' && recipe.tagSource !== 'lora'
  return recipe.templateKind === type
}

function byCreated(a: PromptTemplateListItem, b: PromptTemplateListItem) {
  return b.createdAt.localeCompare(a.createdAt)
}

/** 「最近用过」：用过的按使用时间排前面，没用过的按新建时间排在后面。 */
function byRecent(a: PromptTemplateListItem, b: PromptTemplateListItem) {
  if (a.lastUsedAt && b.lastUsedAt)
    return b.lastUsedAt.localeCompare(a.lastUsedAt)
  if (a.lastUsedAt) return -1
  if (b.lastUsedAt) return 1
  return byCreated(a, b)
}

interface PromptLibraryDeskProps {
  locale: AppLocale
  recipes: PromptTemplateListItem[]
  createInitialOpen?: boolean
  createInitialValues?: PromptTemplateCreateInitialValues
}

export function PromptLibraryDesk({
  locale,
  recipes,
  createInitialOpen,
  createInitialValues,
}: PromptLibraryDeskProps) {
  const t = useTranslations('PromptLibrary')
  const [items, setItems] = useState(recipes)
  const [favoritesOnly, setFavoritesOnly] = useState(false)
  const [query, setQuery] = useState('')
  const [type, setType] = useState<TypeKey>('ALL')
  const [sort, setSort] = useState<SortMode>('recent')
  const [openId, setOpenId] = useState<string | null>(null)
  const [createOpen, setCreateOpen] = useState(
    Boolean(createInitialOpen || createInitialValues?.compiledPrompt?.length),
  )

  useEffect(() => {
    setItems(recipes)
  }, [recipes])

  const typeLabel = (key: TypeKey) =>
    key === 'ALL'
      ? t('typeFilterAll')
      : key === 'LORA'
        ? t('typeLora')
        : key === 'TAGS'
          ? t('typeTags')
          : t(PROMPT_OUTPUT_TYPE_LABEL_KEYS[key])

  const favorites = items.filter((recipe) => recipe.isFavorite).length
  const needle = query.trim().toLocaleLowerCase(locale)
  // 字面没对上的，把搜索词翻成标签（下雨 → rain）再整词对一遍提示词，接在后面。
  const expansion = useSearchExpansion(query)
  const shown = useMemo(() => {
    const pool = items
      .filter((recipe) => !favoritesOnly || recipe.isFavorite)
      .filter((recipe) => matchesType(recipe, type))
      .sort(sort === 'recent' ? byRecent : byCreated)
    if (!needle) return pool
    const literal = pool.filter((recipe) =>
      `${recipe.name} ${recipe.compiledPrompt}`
        .toLocaleLowerCase(locale)
        .includes(needle),
    )
    return withWordMatches(pool, literal, expansion, (recipe) => [
      recipe.name,
      recipe.compiledPrompt,
    ])
  }, [expansion, favoritesOnly, items, locale, needle, sort, type])

  const patch = useCallback(
    (next: Partial<PromptTemplateListItem> & { id: string }) =>
      setItems((prev) =>
        prev.map((recipe) =>
          recipe.id === next.id ? { ...recipe, ...next } : recipe,
        ),
      ),
    [],
  )

  const toggleFavorite = useCallback(
    async (recipe: PromptTemplateListItem) => {
      const isFavorite = !recipe.isFavorite
      patch({ id: recipe.id, isFavorite })
      const response = await setRecipeFavoriteAPI(recipe.id, isFavorite)
      if (!response.success) {
        patch({ id: recipe.id, isFavorite: !isFavorite })
        toast.error(t('favoriteFailed'))
      }
    },
    [patch, t],
  )

  const markUsed = useCallback(
    (id: string) => patch({ id, lastUsedAt: new Date().toISOString() }),
    [patch],
  )

  const openItem = openId
    ? (items.find((recipe) => recipe.id === openId) ?? null)
    : null
  // 助手认得出「这一条」（库开着时报给它，`use-library-view`）。
  useReportLibraryItem(
    openItem ? { kind: 'prompt', name: openItem.name } : null,
  )
  // 屏上那一页（owner 10-28）：哪些筛选、搜了什么、屏上前几条。
  useReportLibraryScreen({
    kind: 'prompt',
    scope: [
      favoritesOnly ? 'favorites only' : 'all saved prompts',
      type === 'ALL' ? '' : `type ${type.toLowerCase()}`,
      `sorted by ${sort === 'recent' ? 'recently used' : 'newest'}`,
    ]
      .filter(Boolean)
      .join(' · '),
    ...(query.trim() ? { search: query.trim() } : {}),
    total: shown.length,
    visible: shown
      .slice(0, ASSISTANT_LIBRARY_SCREEN_LIMIT)
      .map((recipe) => recipe.name),
  })
  // 助手改了提示词库：重读那一份（列表从服务端来）。
  const router = useRouter()
  useLibraryChanged('prompts', router.refresh)
  // 助手翻给你看：按名字打开那一条（找不到就搜这个名字），搜那个词。
  useLibraryShowRequest('prompts', (show) => {
    const target = show.itemName?.toLocaleLowerCase(locale)
    const found = target
      ? items.find((recipe) => recipe.name.toLocaleLowerCase(locale) === target)
      : undefined
    if (show.search !== undefined || (target && !found)) {
      setFavoritesOnly(false)
      setType('ALL')
      setQuery(show.search ?? show.itemName ?? '')
    }
    if (found) setOpenId(found.id)
  })

  const body =
    shown.length === 0 && favoritesOnly && !needle && type === 'ALL' ? (
      <EmptyState
        icon={<Bookmark aria-hidden />}
        title={t('library.emptyFavorites')}
        description={t('library.emptyFavoritesHint')}
        action={
          <Button
            type="button"
            size="sm"
            className="rounded-full"
            onClick={() => setFavoritesOnly(false)}
          >
            {t('typeFilterAll')}
          </Button>
        }
      />
    ) : (
      <LibraryGrid>
        {favoritesOnly || needle ? null : (
          <LibraryNewTile
            label={t('library.new')}
            onClick={() => setCreateOpen(true)}
            className="hidden md:flex"
          />
        )}
        {shown.map((recipe) => (
          <PromptLibraryTile
            key={recipe.id}
            recipe={recipe}
            onOpen={() => setOpenId(recipe.id)}
            onToggleFavorite={() => void toggleFavorite(recipe)}
            onUsed={() => markUsed(recipe.id)}
          />
        ))}
      </LibraryGrid>
    )

  return (
    <div className="@container flex min-h-0 flex-1">
      <div className="relative flex min-w-0 flex-1 flex-col">
        {/* 页名：库顶上那一排已经写着「提示词」，这里只给读屏（与画廊 / 素材 / 声音同一种写法）。 */}
        <h1 className="sr-only">{t('pageTitle')}</h1>
        <div inert={openItem !== null} className="flex min-h-0 flex-1 flex-col">
          <LibraryToolbar
            className="shrink-0"
            scope={
              <LibraryScopeSelect
                label={t('library.scopeLabel')}
                value={favoritesOnly ? 'favorites' : 'all'}
                items={[
                  { value: 'all', label: t('library.all'), meta: items.length },
                  {
                    value: 'favorites',
                    label: t('library.favorites'),
                    meta: favorites,
                  },
                ]}
                onChange={(scope) => setFavoritesOnly(scope === 'favorites')}
              />
            }
            segments={
              <LiquidSegmented
                ariaLabel={t('typeFilterShort')}
                value={type}
                items={TYPES.map((key) => ({
                  value: key,
                  label: typeLabel(key),
                }))}
                onChange={setType}
              />
            }
            search={{
              value: query,
              onChange: setQuery,
              placeholder: t('library.search'),
              label: t('library.search'),
            }}
            end={
              <>
                <LibraryPillSelect
                  label={t('sortLabel')}
                  value={sort}
                  options={[
                    { value: 'recent', label: t('sortRecent') },
                    { value: 'created', label: t('sortCreated') },
                  ]}
                  onChange={setSort}
                />
                <Button
                  type="button"
                  size="icon"
                  aria-label={t('createAction')}
                  onClick={() => setCreateOpen(true)}
                  className="shadow-soft md:hidden"
                >
                  <Plus className="size-4.5" aria-hidden />
                </Button>
              </>
            }
          />
          <div className="mt-2.5 min-h-0 flex-1 overflow-y-auto pb-6 md:mt-3">
            {body}
            {shown.length === 0 && (needle || type !== 'ALL') ? (
              <LibraryNoResults
                query={query}
                onClearSearch={() => setQuery('')}
                onClearFilters={
                  type !== 'ALL' ? () => setType('ALL') : undefined
                }
              />
            ) : null}
          </div>
        </div>

        <PromptTemplateCreatePanel
          open={createOpen}
          onOpenChange={setCreateOpen}
          initialValues={createInitialValues}
          renderTrigger={null}
        />

        <AnimatePresence>
          {openItem ? (
            <PromptTemplateDetailPage
              key={openItem.id}
              recipe={openItem}
              locale={locale}
              onClose={() => setOpenId(null)}
              onDeleted={(id) => {
                setOpenId(null)
                setItems((prev) => prev.filter((recipe) => recipe.id !== id))
              }}
              onChanged={patch}
              onUsed={() => markUsed(openItem.id)}
            />
          ) : null}
        </AnimatePresence>
      </div>
    </div>
  )
}

function PromptLibraryTile({
  recipe,
  onOpen,
  onToggleFavorite,
  onUsed,
}: {
  recipe: PromptTemplateListItem
  onOpen(): void
  onToggleFavorite(): void
  onUsed(): void
}) {
  const t = useTranslations('PromptLibrary')
  const modelLabel = usePromptTemplateModelLabel()
  const openTemplate = usePromptTemplateUse()
  const [coverFailed, setCoverFailed] = useState(false)
  const cover =
    recipe.coverThumbnailUrl && !coverFailed ? recipe.coverThumbnailUrl : null
  const title = recipe.name || modelLabel(recipe)

  // 「类型 · 模型」：LoRA 写第一颗 LoRA 的名字，标签写有几个。
  const meta =
    recipe.tagSource === 'lora'
      ? [t('typeLora'), recipe.lora?.items[0]?.name ?? modelLabel(recipe)]
          .filter(Boolean)
          .join(' · ')
      : recipe.templateKind === 'TAGS'
        ? t('library.metaTags', {
            count: parseTagChips(recipe.compiledPrompt).length,
          })
        : `${t(PROMPT_OUTPUT_TYPE_LABEL_KEYS[recipe.outputType])} · ${modelLabel(recipe)}`

  const use = (destination?: 'tags' | 'lora') => {
    openTemplate(recipe, destination)
    onUsed()
  }

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(recipe.compiledPrompt)
      toast.success(t('library.copied'))
    } catch {
      toast.error(t('useFailed'))
    }
  }

  return (
    <div
      className="min-w-0"
      {...screenItemProps('prompt', recipe.name, cover, {
        type: recipe.outputType,
        model: modelLabel(recipe),
        text: recipe.compiledPrompt,
      })}
    >
      <div className={`${MEDIA_TILE_CLASS} aspect-3/4`}>
        <button
          type="button"
          aria-label={`${t('viewDetail')}: ${title}`}
          onClick={onOpen}
          className="touch-target absolute inset-0 z-10 rounded-12 focus-visible:outline-none focus-visible:shadow-focus"
        />
        {cover ? (
          <img
            src={cover}
            alt=""
            loading="lazy"
            draggable={false}
            onError={() => setCoverFailed(true)}
            className="absolute inset-0 size-full object-cover"
          />
        ) : (
          <div
            aria-hidden
            className="absolute inset-0 overflow-hidden bg-muted p-3.5 md:p-3 md:pb-11"
          >
            <p className="line-clamp-7 whitespace-pre-wrap break-words text-2xs leading-5 text-ink-2">
              {recipe.compiledPrompt}
            </p>
            <span className="pointer-events-none absolute inset-x-0 bottom-0 h-8 bg-linear-to-t from-muted to-transparent" />
          </div>
        )}
        <MediaTileShade />
        <MediaTileActions
          coarseReveal="saved-only"
          favorite={{
            saved: recipe.isFavorite,
            label: recipe.isFavorite
              ? t('library.unfavorite')
              : t('library.favorite'),
            onToggle: onToggleFavorite,
          }}
          more={
            <DropdownMenu modal={false}>
              <DropdownMenuTrigger asChild>
                <MediaTileMoreTrigger label={t('moreActions')} />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="min-w-36">
                <DropdownMenuItem onSelect={onOpen}>
                  <Eye aria-hidden />
                  {t('viewDetail')}
                </DropdownMenuItem>
                {recipe.templateKind === 'TAGS' ? (
                  <>
                    <DropdownMenuItem onSelect={() => use('tags')}>
                      <Tag aria-hidden />
                      {t('useOnTagBench')}
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => use('lora')}>
                      <Layers aria-hidden />
                      {t('useOnLoraBench')}
                    </DropdownMenuItem>
                  </>
                ) : (
                  <DropdownMenuItem onSelect={() => use()}>
                    <LayoutGrid aria-hidden />
                    {t('useAction')}
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem onSelect={() => void copy()}>
                  <Copy aria-hidden />
                  {t('copyPromptAction')}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          }
        />
      </div>
      <div className="flex items-start gap-1">
        <button
          type="button"
          tabIndex={-1}
          onClick={onOpen}
          className="touch-target-y min-w-0 flex-1 text-left"
        >
          <MediaTileCaption name={title} meta={meta} />
        </button>
        <div className="mt-1.5 shrink-0 md:hidden">
          <ResponsiveMenu modal={false}>
            <ResponsiveMenuTrigger asChild>
              <button
                type="button"
                aria-label={t('moreActions')}
                className="touch-target grid size-7 place-items-center rounded-full text-muted-foreground transition-colors duration-fast active:bg-muted focus-visible:outline-none focus-visible:shadow-focus"
              >
                <MoreHorizontal className="size-4" aria-hidden />
              </button>
            </ResponsiveMenuTrigger>
            <ResponsiveMenuContent align="end" label={title}>
              <ResponsiveMenuItem onSelect={onOpen}>
                <Eye className="size-4" aria-hidden />
                {t('viewDetail')}
              </ResponsiveMenuItem>
              <ResponsiveMenuItem onSelect={onToggleFavorite}>
                <Bookmark className="size-4" aria-hidden />
                {recipe.isFavorite
                  ? t('library.unfavorite')
                  : t('library.favorite')}
              </ResponsiveMenuItem>
              {recipe.templateKind === 'TAGS' ? (
                <>
                  <ResponsiveMenuItem onSelect={() => use('tags')}>
                    <Tag className="size-4" aria-hidden />
                    {t('useOnTagBench')}
                  </ResponsiveMenuItem>
                  <ResponsiveMenuItem onSelect={() => use('lora')}>
                    <Layers className="size-4" aria-hidden />
                    {t('useOnLoraBench')}
                  </ResponsiveMenuItem>
                </>
              ) : (
                <ResponsiveMenuItem onSelect={() => use()}>
                  <LayoutGrid className="size-4" aria-hidden />
                  {t('useAction')}
                </ResponsiveMenuItem>
              )}
              <ResponsiveMenuItem onSelect={() => void copy()}>
                <Copy className="size-4" aria-hidden />
                {t('copyPromptAction')}
              </ResponsiveMenuItem>
            </ResponsiveMenuContent>
          </ResponsiveMenu>
        </div>
      </div>
    </div>
  )
}
