'use client'

import { useEffect, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { useTranslations } from 'next-intl'

import { History, Search, Sparkles, X } from '@/components/icons'
import { DURATION } from '@/constants/motion'
import { cn } from '@/lib/utils'

interface LoraLibrarySearchBoxProps {
  value: string
  onChange: (value: string) => void
  /** 回车 / 点放大镜。 */
  onSubmit: () => void
  /** 点一条「最近搜过」：直接搜这个词。 */
  onPickHistory: (term: string) => void
  history: readonly string[]
  onClearHistory: () => void
  /** 输入框里的字还没提交：放大镜变黑，提示回车才搜。 */
  pending: boolean
  /** 搜着：输入框底边一截黑线来回走（边即进度）。 */
  searching: boolean
  placeholder: string
  /**
   * 这个词是助手填的（lora-assistant §13.2）：搜索框描黑边，右端一个小标
   * 「助手在搜… / 助手搜的」。`null` / 缺席 = 你自己搜的。
   */
  agentLabel?: string | null
}

/**
 * 库 B 那一行最左的搜索框（lora-library.md §3）：回车或点放大镜才搜，聚焦时下面
 * 列「最近搜过」。Civitai 与 Hugging Face 同一格，⛔ 各写一份。
 */
export function LoraLibrarySearchBox({
  value,
  onChange,
  onSubmit,
  onPickHistory,
  history,
  onClearHistory,
  pending,
  searching,
  placeholder,
  agentLabel = null,
}: LoraLibrarySearchBoxProps) {
  const t = useTranslations('LoraWorkbench')
  const tb = useTranslations('LoraWorkbench.browse')
  const [historyOpen, setHistoryOpen] = useState(false)
  const wrapperRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!historyOpen) return
    const handler = (event: MouseEvent) => {
      if (!wrapperRef.current?.contains(event.target as Node)) {
        setHistoryOpen(false)
      }
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [historyOpen])

  const submit = () => {
    onSubmit()
    setHistoryOpen(false)
  }

  return (
    <div ref={wrapperRef} className="relative min-w-0 flex-1">
      <div
        className={cn(
          // 与 `SearchField` 同一副长相（ui-spec §9：浅灰药丸，没边；36 高，触屏扩触控区不增粗视觉高度）。助手搜的那一刻描一圈黑
          //（ring 画在框外，⛔ 占 1px 边把字挤歪）。
          'touch-target-y relative flex h-9 items-center gap-2 overflow-hidden rounded-full bg-muted px-3.5 transition-shadow duration-fast ease-standard md:focus-within:shadow-focus',
          agentLabel
            ? 'ring-1 ring-foreground'
            : 'max-md:focus-within:ring-1 max-md:focus-within:ring-foreground/15',
        )}
      >
        <button
          type="button"
          onClick={submit}
          aria-label={t('communitySearchSubmit')}
          className={cn(
            'touch-target shrink-0 rounded-sm transition-colors duration-fast ease-standard hover:text-foreground focus-visible:outline-none focus-visible:shadow-focus',
            pending ? 'text-foreground' : 'text-muted-foreground',
          )}
        >
          <Search className="size-3.75" aria-hidden />
        </button>
        <input
          value={value}
          onChange={(event) => onChange(event.target.value)}
          onFocus={() => setHistoryOpen(true)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter') return
            event.preventDefault()
            submit()
          }}
          enterKeyHint="search"
          placeholder={placeholder}
          aria-label={placeholder}
          className="h-full min-w-0 flex-1 bg-transparent text-base text-foreground outline-none placeholder:text-muted-foreground md:text-2sm"
        />
        {value ? (
          <button
            type="button"
            onClick={() => onChange('')}
            aria-label={tb('searchClear')}
            className="touch-target shrink-0 rounded-sm text-muted-foreground transition-colors duration-fast ease-standard hover:text-foreground focus-visible:outline-none focus-visible:shadow-focus"
          >
            <X className="size-3.5" aria-hidden />
          </button>
        ) : null}
        <AnimatePresence initial={false}>
          {agentLabel ? (
            <motion.span
              key="agent-label"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1, transition: { duration: DURATION.base } }}
              exit={{ opacity: 0, transition: { duration: DURATION.fast } }}
              className="inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full bg-fill-strong px-2 text-2xs font-semibold text-ink-2"
            >
              <Sparkles className="size-3" aria-hidden />
              {agentLabel}
            </motion.span>
          ) : null}
        </AnimatePresence>
        {searching ? <span aria-hidden className="lora-search-run" /> : null}
      </div>
      {historyOpen && history.length > 0 ? (
        <div className="absolute inset-x-0 top-full z-30 mt-1 rounded-12 bg-popover p-1.5 shadow-pop">
          <div className="flex items-center justify-between px-2.5 py-1 text-2xs text-muted-foreground">
            <span className="inline-flex items-center gap-1">
              <History className="size-3" aria-hidden />
              {t('searchHistoryTitle')}
            </span>
            <button
              type="button"
              onClick={() => {
                onClearHistory()
                setHistoryOpen(false)
              }}
              className="touch-target-y rounded-sm text-2xs text-muted-foreground transition-colors duration-fast ease-standard hover:text-foreground focus-visible:outline-none focus-visible:shadow-focus"
            >
              {t('searchHistoryClear')}
            </button>
          </div>
          <ul className="max-h-48 overflow-y-auto">
            {history.map((entry) => (
              <li key={entry}>
                <button
                  type="button"
                  onMouseDown={(event) => {
                    event.preventDefault()
                    onPickHistory(entry)
                    setHistoryOpen(false)
                  }}
                  className="touch-target-y flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-left text-2sm text-foreground transition-colors duration-fast ease-standard hover:tint-hover focus-visible:outline-none focus-visible:shadow-focus coarse:h-11"
                >
                  <Search
                    className="size-3.5 shrink-0 text-muted-foreground"
                    aria-hidden
                  />
                  <span className="truncate">{entry}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  )
}
