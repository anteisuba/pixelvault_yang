'use client'

import { useState, type ReactNode } from 'react'
import { useTranslations } from 'next-intl'

import {
  ChevronLeft,
  ChevronRight,
  Pencil,
  RefreshCw,
} from '@/components/icons'
import { Button } from '@/components/ui/button'
import { CopyButton } from '@/components/ui/copy-button'
import { Textarea } from '@/components/ui/textarea'
import { IconTooltip } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import type { StudioOperatorMessageEntry } from '@/types/studio-assistant-operator'

/**
 * 「‹ 2 / 3 ›」左右切她那句的各版：重说留下的各版，和新聊天里她卡上开场白的各版（备选开场白）共用这一颗。
 */
export function StudioOperatorVersionSwitch({
  shown,
  total,
  busy,
  onSelect,
}: {
  shown: number
  total: number
  busy: boolean
  onSelect(index: number): void
}) {
  const t = useTranslations('StudioOperator.chat')
  return (
    <span className="inline-flex items-center">
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label={t('previousVersion')}
        disabled={busy || shown <= 0}
        onClick={() => onSelect(shown - 1)}
      >
        <ChevronLeft className="size-3.5" aria-hidden />
      </Button>
      <span
        data-testid="operator-reply-version"
        className="min-w-8 text-center text-2xs text-muted-foreground tabular-nums"
      >
        {t('versionOf', { index: shown + 1, total })}
      </span>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label={t('nextVersion')}
        disabled={busy || shown >= total - 1}
        onClick={() => onSelect(shown + 1)}
      >
        <ChevronRight className="size-3.5" aria-hidden />
      </Button>
    </span>
  )
}

/**
 * 聊天里她最新那句底下的一排（⑪ B，owner 10-31「可以加」）：有几版时「‹ 2 / 3 ›」左右切、
 * 「重说」按你最后那句再来一次、「改写」改成她该说的样子（下一轮接着改过的说，并存成卡上的示例）。
 * ⚠ 只挂在她最新那句上：更早的话改了，后面的对白就接不上了。
 */
export function StudioOperatorReplyActions({
  entry,
  busy,
  onRegenerate,
  onSelectVersion,
  onRewrite,
  compact = false,
  voiceSlot,
  children,
}: {
  entry: StudioOperatorMessageEntry
  /** 正在跑：一律不给点（改了也会被这一轮覆盖）。 */
  busy: boolean
  onRegenerate(): void
  onSelectVersion(index: number): void
  onRewrite(text: string): void
  /** 手机极简模式（组件 #2 A）：语音 / 复制 / 重说 / 改写合为一行裸图标，版本切放右端。 */
  compact?: boolean
  voiceSlot?: ReactNode
  children: ReactNode
}) {
  const t = useTranslations('StudioOperator.chat')
  const [draft, setDraft] = useState<string | null>(null)
  const versions =
    entry.versions && entry.versions.length > 1 ? entry.versions : null
  const shown = versions ? (entry.versionIndex ?? versions.length - 1) : 0

  if (draft !== null) {
    const save = () => {
      if (!draft.trim()) return
      onRewrite(draft)
      setDraft(null)
    }
    return (
      <div
        data-testid="operator-reply-rewrite"
        className="flex w-full min-w-0 flex-col gap-1.5"
      >
        <Textarea
          autoFocus
          value={draft}
          aria-label={t('rewriteLabel')}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault()
              setDraft(null)
            } else if (
              event.key === 'Enter' &&
              (event.metaKey || event.ctrlKey)
            ) {
              event.preventDefault()
              save()
            }
          }}
          className="max-h-72"
        />
        <div className="flex justify-end gap-1">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setDraft(null)}
          >
            {t('rewriteCancel')}
          </Button>
          <Button
            type="button"
            size="sm"
            data-testid="operator-reply-rewrite-save"
            disabled={!draft.trim() || busy}
            onClick={save}
          >
            {t('rewriteSave')}
          </Button>
        </div>
      </div>
    )
  }

  return (
    <div className="flex w-full min-w-0 flex-col gap-1">
      {children}
      <div
        hidden={entry.streaming}
        data-testid="operator-reply-actions"
        className={cn(
          'operator-after-stream flex items-center',
          compact ? 'gap-0.5 pt-0.5' : 'gap-0.5',
        )}
      >
        {compact ? (
          <>
            {voiceSlot}
            {entry.text.trim() ? (
              <CopyButton variant="ghost" text={entry.text.trim()} />
            ) : null}
            <IconTooltip label={t('regenerate')}>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                data-testid="operator-reply-regenerate"
                aria-label={t('regenerate')}
                disabled={busy}
                onClick={onRegenerate}
              >
                <RefreshCw className="size-4" aria-hidden />
              </Button>
            </IconTooltip>
            <IconTooltip label={t('rewrite')}>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                data-testid="operator-reply-rewrite-open"
                aria-label={t('rewrite')}
                disabled={busy}
                onClick={() => setDraft(entry.text)}
              >
                <Pencil className="size-4" aria-hidden />
              </Button>
            </IconTooltip>
            {versions ? (
              <span className="ml-auto inline-flex items-center">
                <StudioOperatorVersionSwitch
                  shown={shown}
                  total={versions.length}
                  busy={busy}
                  onSelect={onSelectVersion}
                />
              </span>
            ) : null}
          </>
        ) : (
          <>
            {versions ? (
              <StudioOperatorVersionSwitch
                shown={shown}
                total={versions.length}
                busy={busy}
                onSelect={onSelectVersion}
              />
            ) : null}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              data-testid="operator-reply-regenerate"
              disabled={busy}
              onClick={onRegenerate}
            >
              <RefreshCw className="size-3.5" aria-hidden />
              {t('regenerate')}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              data-testid="operator-reply-rewrite-open"
              disabled={busy}
              onClick={() => setDraft(entry.text)}
            >
              <Pencil className="size-3.5" aria-hidden />
              {t('rewrite')}
            </Button>
          </>
        )}
      </div>
    </div>
  )
}
