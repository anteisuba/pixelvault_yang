'use client'

import { useState, type ReactNode } from 'react'
import { useTranslations } from 'next-intl'

import {
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Pencil,
  RefreshCw,
  X,
} from '@/components/icons'
import { Textarea } from '@/components/ui/textarea'
import { cn } from '@/lib/utils'
import type { StudioOperatorMessageEntry } from '@/types/studio-assistant-operator'

const ACTION_CLASS =
  'inline-flex h-8 items-center gap-1 rounded-md px-1.5 text-2sm text-muted-foreground transition-colors duration-fast hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40 coarse:min-h-11'

const ICON_ACTION_CLASS =
  'touch-target inline-flex size-8 items-center justify-center rounded-full text-muted-foreground/70 transition-colors duration-fast hover:bg-muted/70 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40'

/** 复制回复纯文本（手机单行极简操作栏共用）。 */
export function StudioOperatorCopyButton({ text }: { text: string }) {
  const t = useTranslations('StudioOperator.chat')
  const [copied, setCopied] = useState(false)

  const handleCopy = () => {
    const clean = text.trim()
    if (!clean || typeof navigator === 'undefined' || !navigator.clipboard)
      return
    void navigator.clipboard.writeText(clean).then(() => {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    })
  }

  return (
    <button
      type="button"
      data-testid="operator-reply-copy"
      aria-label={copied ? t('copied') : t('copy')}
      title={copied ? t('copied') : t('copy')}
      onClick={handleCopy}
      className={cn(ICON_ACTION_CLASS, copied && 'text-foreground')}
    >
      {copied ? (
        <Check className="size-4" aria-hidden />
      ) : (
        <Copy className="size-4" aria-hidden />
      )}
    </button>
  )
}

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
      <button
        type="button"
        className={ACTION_CLASS}
        aria-label={t('previousVersion')}
        disabled={busy || shown <= 0}
        onClick={() => onSelect(shown - 1)}
      >
        <ChevronLeft className="size-3.5" aria-hidden />
      </button>
      <span
        data-testid="operator-reply-version"
        className="min-w-8 text-center font-mono text-2xs text-muted-foreground tabular-nums"
      >
        {t('versionOf', { index: shown + 1, total })}
      </span>
      <button
        type="button"
        className={ACTION_CLASS}
        aria-label={t('nextVersion')}
        disabled={busy || shown >= total - 1}
        onClick={() => onSelect(shown + 1)}
      >
        <ChevronRight className="size-3.5" aria-hidden />
      </button>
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
          <button
            type="button"
            className={ACTION_CLASS}
            onClick={() => setDraft(null)}
          >
            <X className="size-3.5" aria-hidden />
            {t('rewriteCancel')}
          </button>
          <button
            type="button"
            data-testid="operator-reply-rewrite-save"
            disabled={!draft.trim() || busy}
            onClick={save}
            className="inline-flex h-8 items-center gap-1 rounded-md bg-foreground px-2.5 text-2sm font-semibold text-background transition-opacity duration-fast hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40 coarse:min-h-11"
          >
            <Check className="size-3.5" aria-hidden />
            {t('rewriteSave')}
          </button>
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
              <StudioOperatorCopyButton text={entry.text} />
            ) : null}
            <button
              type="button"
              data-testid="operator-reply-regenerate"
              aria-label={t('regenerate')}
              title={t('regenerate')}
              className={ICON_ACTION_CLASS}
              disabled={busy}
              onClick={onRegenerate}
            >
              <RefreshCw className="size-4" aria-hidden />
            </button>
            <button
              type="button"
              data-testid="operator-reply-rewrite-open"
              aria-label={t('rewrite')}
              title={t('rewrite')}
              className={ICON_ACTION_CLASS}
              disabled={busy}
              onClick={() => setDraft(entry.text)}
            >
              <Pencil className="size-4" aria-hidden />
            </button>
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
            <button
              type="button"
              data-testid="operator-reply-regenerate"
              className={ACTION_CLASS}
              disabled={busy}
              onClick={onRegenerate}
            >
              <RefreshCw className="size-3.5" aria-hidden />
              {t('regenerate')}
            </button>
            <button
              type="button"
              data-testid="operator-reply-rewrite-open"
              className={ACTION_CLASS}
              disabled={busy}
              onClick={() => setDraft(entry.text)}
            >
              <Pencil className="size-3.5" aria-hidden />
              {t('rewrite')}
            </button>
          </>
        )}
      </div>
    </div>
  )
}
