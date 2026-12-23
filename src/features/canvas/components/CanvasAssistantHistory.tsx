'use client'

import { useMemo, useState } from 'react'
import { useFormatter, useTranslations } from 'next-intl'

import { SearchField } from '@/components/ui/search-field'
import type { NodeAssistantHistorySession } from '@/lib/node-assistant-history'
import { cn } from '@/lib/utils'

interface CanvasAssistantHistoryProps {
  sessions: NodeAssistantHistorySession[]
  activeSessionId: string | null
  onSelect(sessionId: string): void
}

interface CanvasAssistantHistoryPanelProps extends CanvasAssistantHistoryProps {
  fill?: boolean
}

/**
 * 画布左侧玻璃面板「历史对话」那一格（owner 2026-10-08 原型四格），走画布脊柱 token，
 * 素 / 暗房两档都跟着玻璃走。（助手头部那颗传送门浮层的字面色皮随第 9c 步没了消费者，
 * 暗色主题模块 2026-10-24 一并删掉。）
 */
export function CanvasAssistantHistoryPanel({
  sessions,
  activeSessionId,
  onSelect,
  fill = false,
}: CanvasAssistantHistoryPanelProps) {
  const t = useTranslations('StudioNode.history')
  const format = useFormatter()
  const [query, setQuery] = useState('')

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase()
    if (!needle) return sessions
    return sessions.filter((session) =>
      session.title.toLowerCase().includes(needle),
    )
  }, [query, sessions])

  return (
    <div className={cn('flex min-h-0 flex-col gap-2 p-3', fill && 'h-full')}>
      <SearchField
        value={query}
        onChange={setQuery}
        label={t('search')}
        placeholder={t('search')}
        className="shrink-0"
      />
      {filtered.length === 0 ? (
        <p className="px-3 py-6 text-center text-2sm text-node-muted">
          {t('empty')}
        </p>
      ) : (
        <ul
          className={cn(
            'space-y-1 overflow-y-auto',
            fill ? 'min-h-0 flex-1' : 'max-h-64',
          )}
        >
          {filtered.map((session) => (
            <li key={session.id}>
              <button
                type="button"
                onClick={() => onSelect(session.id)}
                className={cn(
                  'touch-target-y flex w-full flex-col gap-0.5 rounded-lg px-2.5 py-2 text-left text-node-foreground transition-colors duration-fast ease-standard hover:tint-hover focus-visible:shadow-focus focus-visible:outline-none',
                  session.id === activeSessionId && 'bg-node-panel-inner',
                )}
              >
                <span
                  className={cn(
                    'truncate text-2sm',
                    session.id === activeSessionId && 'font-semibold',
                  )}
                >
                  {session.title}
                </span>
                <span className="text-2xs tabular-nums text-node-muted">
                  {format.dateTime(new Date(session.updatedAt), {
                    dateStyle: 'medium',
                    timeStyle: 'short',
                  })}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
