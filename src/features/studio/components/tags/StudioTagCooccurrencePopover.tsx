'use client'

import { useEffect, useState, type RefObject } from 'react'
import { useLocale, useTranslations } from 'next-intl'

import { Check, RefreshCw, X } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { Spinner } from '@/components/ui/spinner'
import { getDanbooruCooccurrenceAPI } from '@/lib/api-client/tag-assist'
import { displayDanbooruTag } from '@/lib/tag-lookup'
import { pickLocalizedTagName } from '@/lib/tag-recognition'
import { cn } from '@/lib/utils'
import type { DanbooruCooccurrenceResponse } from '@/types/tag-assist'

export interface StudioTagCooccurrencePopoverProps {
  anchorRef: RefObject<HTMLElement | null>
  tags: readonly string[]
  existingKeys: ReadonlySet<string>
  onToggleTag: (promptTag: string) => void
  onClose: () => void
}

/**
 * Ctrl/⌘+拖选或选区微工具条触发的「共现标签」浮层（5B-4）：
 * 查询选定标签在 Danbooru 帖子中高频一同出现的关联标签，点一下即加入/移出当前标签框。
 */
export function StudioTagCooccurrencePopover({
  anchorRef,
  tags,
  existingKeys,
  onToggleTag,
  onClose,
}: StudioTagCooccurrencePopoverProps) {
  const locale = useLocale()
  const t = useTranslations('StudioTags.cooccurrence')
  const [attempt, setAttempt] = useState(0)
  const [state, setState] = useState<{
    key: string
    data?: DanbooruCooccurrenceResponse
    error?: boolean
  }>({ key: '' })

  const queryKey = `${tags.join('\u0000')}#${attempt}`

  useEffect(() => {
    if (tags.length === 0) return
    const controller = new AbortController()
    void getDanbooruCooccurrenceAPI(tags, controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) setState({ key: queryKey, data })
      })
      .catch(() => {
        if (!controller.signal.aborted) setState({ key: queryKey, error: true })
      })
    return () => controller.abort()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `queryKey` encodes `tags` + `attempt`
  }, [queryKey])

  if (tags.length === 0) return null

  const current = state.key === queryKey ? state : undefined
  const loading = !current
  const data = current?.data
  const errored = Boolean(current?.error)

  return (
    <Popover open onOpenChange={(open) => !open && onClose()}>
      {/* 能走到这里说明标签框已经挂着（选区在框里），`current` 不会是空；
          Radix 的虚拟锚点类型不收 `null`，所以在这里收窄。 */}
      <PopoverAnchor virtualRef={anchorRef as RefObject<HTMLElement>} />
      <PopoverContent
        aria-label={t('title')}
        align="start"
        sideOffset={6}
        // 焦点留在标签框里：选区还亮着，点一条就接着往框里加。
        onOpenAutoFocus={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => event.preventDefault()}
        className="flex max-h-70 w-(--radix-popover-trigger-width) min-w-72 flex-col gap-2 overflow-hidden p-2.5"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0 flex-1 truncate px-1 text-2sm font-semibold text-foreground">
            {t('header', {
              tags: (data?.queriedTags ?? tags.slice(0, 2))
                .map(displayDanbooruTag)
                .join(' + '),
            })}
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={t('close')}
            onClick={onClose}
          >
            <X className="size-3.5" aria-hidden />
          </Button>
        </div>

        {loading ? (
          <div className="flex items-center gap-2 px-1 py-4 text-2sm text-muted-foreground">
            <Spinner className="size-3.5" aria-hidden />
            {t('loading')}
          </div>
        ) : errored ? (
          <div className="flex items-center justify-between gap-2 px-1 py-3 text-2sm text-muted-foreground">
            <span>{t('error')}</span>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => setAttempt((n) => n + 1)}
            >
              <RefreshCw className="size-3.5" aria-hidden />
              {t('retry')}
            </Button>
          </div>
        ) : !data || data.items.length === 0 ? (
          <p className="px-1 py-3 text-2sm text-muted-foreground">
            {t('empty')}
          </p>
        ) : (
          <div className="flex min-h-0 flex-1 flex-wrap content-start gap-1.5 overflow-y-auto overscroll-contain pr-0.5">
            {data.items.map((item) => {
              const promptTag = displayDanbooruTag(item.tag)
              const added = existingKeys.has(promptTag.toLowerCase())
              const local = pickLocalizedTagName(item, locale)
              const percent = Math.round(item.ratio * 100)
              return (
                <button
                  key={item.tag}
                  type="button"
                  aria-pressed={added}
                  onClick={() => onToggleTag(promptTag)}
                  className={cn(
                    'touch-target-y relative inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-2sm transition-colors duration-fast ease-standard hover:tint-hover focus-visible:outline-none focus-visible:shadow-focus',
                    added
                      ? 'bg-foreground font-semibold text-background'
                      : 'bg-muted text-foreground',
                  )}
                >
                  {added ? (
                    <Check className="size-3 shrink-0" aria-hidden />
                  ) : null}
                  <span>{promptTag}</span>
                  {local ? (
                    <span
                      className={cn(
                        'max-w-24 truncate',
                        !added && 'text-muted-foreground',
                      )}
                    >
                      {local}
                    </span>
                  ) : null}
                  <span
                    className={cn(
                      'font-mono text-2xs font-normal tabular-nums',
                      !added && 'text-muted-foreground',
                    )}
                  >
                    {percent}%
                  </span>
                </button>
              )
            })}
          </div>
        )}
      </PopoverContent>
    </Popover>
  )
}
