'use client'

import { useEffect, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { useLocale, useTranslations } from 'next-intl'

import { getPromptTagPopularityTier } from '@/lib/prompt-tag-autocomplete'
import { compactPostCount } from '@/lib/tag-lookup'
import { cn } from '@/lib/utils'
import type { PromptTagSearchResult } from '@/types/prompt-tags'

const SUGGESTIONS_MAX_HEIGHT = 240
const SUGGESTIONS_GAP = 4

/** 联想浮层身上的标记：模态弹窗据此不把点联想当成「点外面」。 */
export const TAG_SUGGESTIONS_ATTR = 'data-tag-suggestions'

/** 这一下点在标签联想上（弹窗的 `onPointerDownOutside` 用）。 */
export function isTagSuggestionsTarget(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    target.closest(`[${TAG_SUGGESTIONS_ATTR}]`) !== null
  )
}

interface StudioTagSuggestionsProps {
  /** 左右对齐、宽度跟着这一块（整个输入框）。 */
  anchorRef: RefObject<HTMLElement | null>
  /** 上下贴着这一处（正在写的那个标签），⛔ 出框：滚出去了就贴着框的边。 */
  lineRef: RefObject<HTMLElement | null>
  results: readonly PromptTagSearchResult[]
  activeIndex: number
  onPick: (result: PromptTagSearchResult) => void
  listId: string
}

/**
 * 标签补全浮层，接收编辑器提供的官方或本地候选；没有候选时宿主不渲染它。
 *
 * ⚠ 走 portal 而不是绝对定位：编辑器主区是一条 `overflow-y-auto` 的列，
 * 贴在里面的浮层会被那条滚动容器裁掉半截。定位按锚点的视口矩形算，
 * 滚动与窗口变化时重算。
 * ⚠ 不用 Radix Popover：焦点必须一直留在输入框里（方向键 / Enter 由它消费），
 * 而 Popover 的 FocusScope 会把焦点收进浮层 —— 与 LoRA 台那颗内联补全同一个
 * 取舍，见 `PromptTagAutocomplete` 的头注。
 */
export function StudioTagSuggestions({
  anchorRef,
  lineRef,
  results,
  activeIndex,
  onPick,
  listId,
}: StudioTagSuggestionsProps) {
  const locale = useLocale()
  const t = useTranslations('StudioTags')
  const [position, setPosition] = useState<{
    top?: number
    bottom?: number
    left: number
    width: number
    maxHeight: number
  } | null>(null)

  useEffect(() => {
    const anchor = anchorRef.current
    if (!anchor) return
    const viewport = window.visualViewport
    const measure = () => {
      const rect = anchor.getBoundingClientRect()
      const line = lineRef.current?.getBoundingClientRect() ?? rect
      const lineTop = Math.min(Math.max(line.top, rect.top), rect.bottom)
      const lineBottom = Math.min(Math.max(line.bottom, rect.top), rect.bottom)
      const viewportTop = viewport?.offsetTop ?? 0
      const viewportBottom =
        viewportTop + (viewport?.height ?? window.innerHeight)
      const below = Math.max(0, viewportBottom - lineBottom - SUGGESTIONS_GAP)
      const above = Math.max(0, lineTop - viewportTop - SUGGESTIONS_GAP)
      const opensUp = below < SUGGESTIONS_MAX_HEIGHT && above > below
      const maxHeight = Math.min(
        SUGGESTIONS_MAX_HEIGHT,
        opensUp ? above : below,
      )
      setPosition({
        ...(opensUp
          ? { bottom: window.innerHeight - lineTop + SUGGESTIONS_GAP }
          : { top: lineBottom + SUGGESTIONS_GAP }),
        left: rect.left,
        width: rect.width,
        maxHeight,
      })
    }
    // ⚠ 量在下一帧而不是 effect 里同步 setState —— 同步写会触发级联渲染
    // （eslint `set-state-in-effect`）。代价是浮层晚一帧出现，看不出来。
    const frame = requestAnimationFrame(measure)
    window.addEventListener('scroll', measure, true)
    window.addEventListener('resize', measure)
    viewport?.addEventListener('resize', measure)
    viewport?.addEventListener('scroll', measure)
    const observer = new ResizeObserver(measure)
    observer.observe(anchor)
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener('scroll', measure, true)
      window.removeEventListener('resize', measure)
      viewport?.removeEventListener('resize', measure)
      viewport?.removeEventListener('scroll', measure)
      observer.disconnect()
    }
    // 每换一批候选重量一次：字写到下一行时框的大小不变，正在写的那一行变了。
  }, [anchorRef, lineRef, results])

  if (!position) return null

  /**
   * ⚠ 在模态弹窗里（提示词页新建 / 编辑标签模板）：Radix 把 body 设成不接指针、点弹窗
   *   外面就关 —— 这一层挂在 body 上，所以自己接回指针（`pointer-events-auto`），并留一个
   *   标记让弹窗认出「点的是联想」（`TAG_SUGGESTIONS_ATTR`）。
   */
  return createPortal(
    <ul
      id={listId}
      role="listbox"
      {...{ [TAG_SUGGESTIONS_ATTR]: '' }}
      style={position}
      className="pointer-events-auto fixed z-50 max-h-60 overflow-y-auto rounded-12 bg-popover p-1 shadow-pop"
    >
      {results.map((result, index) => {
        const tier = getPromptTagPopularityTier(result.tag.popularity)
        const recognition = result.recognition
        const showDot =
          recognition !== undefined || result.tag.confidence !== 'official'
        const hasLabel = result.tag.label !== result.tag.promptText
        const hasCount =
          typeof result.postCount === 'number' && result.postCount > 0
        return (
          <li key={result.tag.id}>
            <button
              type="button"
              role="option"
              id={`${listId}-${index}`}
              tabIndex={-1}
              aria-selected={index === activeIndex}
              onPointerDown={(event) => event.preventDefault()}
              onClick={() => onPick(result)}
              className={cn(
                'flex min-h-11 w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-2sm transition-colors duration-fast ease-standard lg:min-h-8',
                index === activeIndex ? 'bg-muted' : 'hover:tint-hover',
              )}
            >
              {showDot ? (
                <span
                  aria-hidden="true"
                  title={
                    recognition ? t(`recognition.${recognition}`) : undefined
                  }
                  className={cn(
                    'size-1.5 shrink-0 rounded-full',
                    recognition === 'high'
                      ? 'bg-foreground opacity-90'
                      : recognition === 'mid'
                        ? 'bg-muted-foreground opacity-65'
                        : recognition === 'low'
                          ? 'bg-muted-foreground opacity-30'
                          : recognition === 'unknown'
                            ? 'border border-muted-foreground/50 bg-transparent'
                            : cn(
                                'bg-muted-foreground',
                                tier === 'high'
                                  ? 'opacity-100'
                                  : tier === 'mid'
                                    ? 'opacity-60'
                                    : 'opacity-25',
                              ),
                  )}
                />
              ) : null}
              <span
                title={result.note ?? undefined}
                className="min-w-0 flex-1 truncate"
              >
                {result.tag.promptText}
              </span>
              {hasLabel ? (
                <span className="max-w-36 shrink-0 truncate text-2xs text-muted-foreground">
                  {result.tag.label}
                </span>
              ) : null}
              {result.matchSource === 'semantic' ? (
                <span className="shrink-0 rounded-full bg-fill-strong px-1.5 text-2xs text-muted-foreground">
                  {t('suggestions.semanticBadge')}
                </span>
              ) : null}
              {recognition === 'low' ? (
                <span className="shrink-0 rounded-full bg-fill-strong px-1.5 text-2xs text-muted-foreground">
                  {t('recognition.lowShort')}
                </span>
              ) : null}
              {hasCount ? (
                <span className="shrink-0 font-mono text-2xs tabular-nums text-muted-foreground">
                  {compactPostCount(result.postCount!, locale)}
                </span>
              ) : null}
            </button>
          </li>
        )
      })}
    </ul>,
    document.body,
  )
}
