'use client'

import { useRef, useState, type KeyboardEvent, type Ref } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { useTranslations } from 'next-intl'

import {
  ArrowUpDown,
  ChevronDown,
  ChevronUp,
  EyeOff,
  Lock,
  LockOpen,
  Minus,
  Plus,
  Trash2,
  X,
} from '@/components/icons'
import { StudioStageBackButton } from '@/components/business/studio-shared/chrome/StudioStageBackButton'
import { StudioStarterState } from '@/components/business/studio-shared/chrome/StudioStarterState'
import { useStagePanelEscape } from '@/components/business/studio-shared/chrome/use-stage-panel'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { LiquidSegmented } from '@/components/ui/liquid-segmented'
import { Switch } from '@/components/ui/switch'
import { IconTooltip } from '@/components/ui/tooltip'
import { SPRING } from '@/constants/motion'
import { PROMPT_TAG_WEIGHT } from '@/constants/prompt-dialects'
import { useTagPromptBlocks } from '@/hooks/use-tag-prompt-blocks'
import {
  formatTagWeight,
  isDefaultTagWeight,
  snapTagWeight,
} from '@/lib/tag-composer'
import {
  previewPromptBlock,
  type TagBlockMode,
  type TagBlockPosition,
  type TagBlockTarget,
  type TagPromptBlock,
} from '@/lib/tag-prompt-blocks'
import { cn } from '@/lib/utils'

function splitNewBlockItems(raw: string): string[] {
  return raw
    .split(/[\r\n|]+/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
}

/**
 * 启用积木原位条：
 * - `variant="inline"`：嵌入正向/负向写词卡的真实注入位（前置在输入框上方、后置在下方），
 *   完整可读地展示画师串/动态词项，点击正文展开右侧编排面板，支持就地锁定与一键暂关。
 * - `variant="standalone"`：独立紧凑胶囊带（用于角色页签下或独立挂载场景）。
 */
export function StudioTagActiveBlocksBar({
  onOpenBlocks,
  target,
  position,
  variant = 'standalone',
}: {
  onOpenBlocks: () => void
  target?: TagBlockTarget
  position?: TagBlockPosition
  variant?: 'inline' | 'standalone'
}) {
  const t = useTranslations('StudioTags.blocksPanel')
  const { activeBlocks, updateBlock } = useTagPromptBlocks()

  const visibleBlocks = activeBlocks.filter((block) => {
    if (target && block.target !== target) return false
    if (position && (block.position ?? 'suffix') !== position) return false
    return true
  })

  if (visibleBlocks.length === 0) return null

  const compact = variant === 'standalone'
  return (
    <div
      role="group"
      data-testid={
        target && position
          ? `active-tag-blocks-${target}-${position}`
          : 'active-tag-blocks-bar'
      }
      aria-label={t('activeBarLabel')}
      className={cn(
        'flex min-w-0 gap-1.5',
        compact ? 'flex-wrap items-center' : 'flex-col',
      )}
    >
      {visibleBlocks.map((block) => (
        <ActiveBlockItem
          key={block.id}
          block={block}
          compact={compact}
          onOpenBlocks={onOpenBlocks}
          onUpdate={(patch) => updateBlock(block.id, patch)}
        />
      ))}
    </div>
  )
}

/** 条上的一块：点正文展开编排，后面跟锁定与暂关。`compact` = 一行，否则名字在上、词项在下。 */
function ActiveBlockItem({
  block,
  compact,
  onOpenBlocks,
  onUpdate,
}: {
  block: TagPromptBlock
  compact: boolean
  onOpenBlocks: () => void
  onUpdate: (patch: Partial<Omit<TagPromptBlock, 'id'>>) => void
}) {
  const t = useTranslations('StudioTags.blocksPanel')
  const preview = previewPromptBlock(block)
  const modeText = t(`modes.${block.mode}`)
  const isPrefix = (block.position ?? 'suffix') === 'prefix'
  const badgeText =
    block.mode === 'fixed'
      ? t(`positions.${isPrefix ? 'prefix' : 'suffix'}`)
      : isPrefix
        ? `${t('positionBadgePrefix')}·${modeText}`
        : modeText
  const blockLabel = block.name || badgeText
  const lockLabel = block.locked
    ? t('unlockBlock', { name: blockLabel })
    : t('lockBlock', { name: blockLabel })
  const muteLabel = t('disableBlock', { name: blockLabel })
  const quiet = block.locked ? 'text-background' : 'text-muted-foreground'
  const keyClass = cn(block.locked && 'text-background hover:text-background')
  const head = (
    <>
      <span
        className={cn(
          'inline-flex h-4 shrink-0 items-center rounded-full px-1.5 text-2xs font-semibold',
          block.locked
            ? 'bg-background text-foreground'
            : isPrefix
              ? 'bg-fill-strong text-foreground'
              : 'bg-muted text-muted-foreground',
        )}
      >
        {badgeText}
      </span>
      {block.name ? (
        <span className="truncate text-2sm font-semibold">{block.name}</span>
      ) : null}
      {isDefaultTagWeight(block.weight) ? null : (
        <span className={cn('shrink-0 font-mono text-2xs tabular-nums', quiet)}>
          {formatTagWeight(block.weight)}
        </span>
      )}
    </>
  )
  return (
    <div
      data-testid="active-tag-block-item"
      className={cn(
        'flex min-w-0 items-center gap-1.5 rounded-lg py-1 pr-1 pl-2.5 transition-colors duration-fast ease-standard',
        compact && 'max-w-full',
        block.locked
          ? 'bg-foreground text-background'
          : 'bg-card text-foreground shadow-seg hover:tint-hover',
      )}
    >
      <button
        type="button"
        onClick={onOpenBlocks}
        className={cn(
          'touch-target-y relative flex min-w-0 flex-1 rounded-md text-left focus-visible:outline-none focus-visible:shadow-focus',
          compact ? 'items-center gap-1.5' : 'flex-col gap-0.5',
        )}
      >
        {compact ? (
          head
        ) : (
          <span className="flex min-w-0 flex-wrap items-center gap-1.5">
            {head}
          </span>
        )}
        {preview ? (
          <span
            className={cn(
              'min-w-0 font-mono text-2xs',
              compact ? 'max-w-52 truncate' : 'line-clamp-2 break-words',
              quiet,
            )}
          >
            {preview}
          </span>
        ) : null}
      </button>
      <span className="flex shrink-0 items-center gap-0.5">
        {block.mode === 'fixed' ? null : (
          <IconTooltip label={lockLabel}>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={lockLabel}
              aria-pressed={block.locked}
              onClick={() => onUpdate({ locked: !block.locked })}
              className={keyClass}
            >
              {block.locked ? <Lock aria-hidden /> : <LockOpen aria-hidden />}
            </Button>
          </IconTooltip>
        )}
        <IconTooltip label={muteLabel}>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={muteLabel}
            onClick={() => onUpdate({ enabled: false })}
            className={keyClass}
          >
            <EyeOff aria-hidden />
          </Button>
        </IconTooltip>
      </span>
    </div>
  )
}

/**
 * 提示词积木舞台宽面板（5B-3 方案 A，owner 2026-11-27 拍板）：
 * 与「模板 / 查资料 / 收藏 / 角色构图」同级，借右侧宽舞台编排积木（固定 / 顺序 / 随机
 * + 锁定 + 独立权重 + 正/负向目标），Esc 或「返回结果」一键回到出图区。
 */
export function StudioTagBlocksPanel({
  onClose,
  headingRef,
}: {
  onClose: () => void
  headingRef?: Ref<HTMLHeadingElement>
}) {
  const t = useTranslations('StudioTags.blocksPanel')
  const tWeight = useTranslations('StudioTags.weightControls')
  const reducedMotion = Boolean(useReducedMotion())
  const panelRef = useRef<HTMLElement>(null)
  useStagePanelEscape(onClose, { panelRef })
  const {
    blocks,
    activeBlocks,
    canAddMore,
    addBlock,
    updateBlock,
    removeBlock,
    moveBlock,
  } = useTagPromptBlocks()

  const createStarter = (
    kind: 'artist' | 'outfit' | 'expression' | 'lighting',
  ) => {
    if (kind === 'artist') {
      addBlock({
        name: t('starters.artistName'),
        position: 'prefix',
        mode: 'fixed',
        weight: 1,
        items: ['0.8::artist:rella::', '0.55::artist:guweiz::'],
      })
    } else if (kind === 'outfit') {
      addBlock({
        name: t('starters.outfitName'),
        mode: 'sequential',
        items: ['serafuku', 'maid', 'kimono', 'school uniform'],
      })
    } else if (kind === 'expression') {
      addBlock({
        name: t('starters.expressionName'),
        mode: 'random',
        items: ['smile', 'blush', 'serious', 'surprised'],
      })
    } else {
      addBlock({
        name: t('starters.lightingName'),
        mode: 'fixed',
        weight: 1.1,
        items: ['dramatic lighting', 'rim light', 'depth of field'],
      })
    }
  }

  return (
    <section
      ref={panelRef}
      aria-labelledby="studio-tag-blocks-title"
      className="flex min-h-0 flex-1 flex-col gap-3.5"
    >
      <div className="flex min-h-9 shrink-0 flex-wrap items-center gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <h2
            ref={headingRef}
            id="studio-tag-blocks-title"
            tabIndex={-1}
            className="text-md font-semibold outline-none"
          >
            {t('title')}
          </h2>
          {blocks.length > 0 ? (
            <span className="font-mono text-2xs tabular-nums text-muted-foreground">
              {activeBlocks.length} / {blocks.length}
            </span>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={!canAddMore}
            onClick={() =>
              addBlock({
                name: t('defaultName', { index: blocks.length + 1 }),
                mode: 'sequential',
              })
            }
          >
            <Plus className="size-3.5" aria-hidden />
            {t('addBlock')}
          </Button>
          <StudioStageBackButton onClick={onClose} />
        </div>
      </div>

      {blocks.length === 0 ? (
        <StudioStarterState
          title={t('emptyTitle')}
          description={t('emptyDesc')}
          action={(['artist', 'outfit', 'expression', 'lighting'] as const).map(
            (kind) => (
              <Button
                key={kind}
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => createStarter(kind)}
              >
                <Plus className="size-3.5" aria-hidden />
                {t(`starters.${kind}Button`)}
              </Button>
            ),
          )}
        />
      ) : (
        <div className="@container min-h-0 flex-1 overflow-y-auto overscroll-contain pr-0.5">
          <div className="grid grid-cols-1 gap-3 @2xl:grid-cols-2">
            <AnimatePresence mode="popLayout" initial={false}>
              {blocks.map((block, index) => (
                <motion.div
                  key={block.id}
                  layout={!reducedMotion}
                  initial={reducedMotion ? false : { opacity: 0, scale: 0.96 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={reducedMotion ? undefined : { opacity: 0, scale: 0.94 }}
                  transition={reducedMotion ? { duration: 0 } : SPRING.slot}
                >
                  <BlockEditorCard
                    block={block}
                    index={index}
                    total={blocks.length}
                    t={t}
                    tWeight={tWeight}
                    onUpdate={(patch) => updateBlock(block.id, patch)}
                    onRemove={() => removeBlock(block.id)}
                    onMove={(delta) => moveBlock(block.id, delta)}
                  />
                </motion.div>
              ))}
            </AnimatePresence>
          </div>
        </div>
      )}

      <div className="flex shrink-0 items-center justify-between gap-2 rounded-12 bg-muted px-3 py-2 text-2xs text-muted-foreground">
        <span className="truncate">
          {t('syntaxTip', {
            randomExample: '{red hair|silver hair}',
            seqExample: '{>serafuku|maid}',
          })}
        </span>
        <span className="shrink-0 font-mono tabular-nums">
          {t('activeCount', { count: activeBlocks.length })}
        </span>
      </div>
    </section>
  )
}

function BlockEditorCard({
  block,
  index,
  total,
  t,
  tWeight,
  onUpdate,
  onRemove,
  onMove,
}: {
  block: TagPromptBlock
  index: number
  total: number
  t: ReturnType<typeof useTranslations<'StudioTags.blocksPanel'>>
  tWeight: ReturnType<typeof useTranslations<'StudioTags.weightControls'>>
  onUpdate: (patch: Partial<Omit<TagPromptBlock, 'id'>>) => void
  onRemove: () => void
  onMove: (delta: -1 | 1) => void
}) {
  const [draftItem, setDraftItem] = useState('')

  const appendItems = (raw: string) => {
    const incoming = splitNewBlockItems(raw)
    if (incoming.length === 0) return
    onUpdate({ items: [...block.items, ...incoming] })
    setDraftItem('')
  }

  const handleDraftKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return
    if (event.key === 'Enter') {
      event.preventDefault()
      appendItems(draftItem)
    }
  }

  const stepWeight = (delta: number) => {
    onUpdate({ weight: snapTagWeight(block.weight + delta) })
  }

  const flipWeight = () => {
    const next =
      block.weight > 0
        ? block.weight === 1
          ? -1
          : -block.weight
        : block.weight === 0 || block.weight === -1
          ? 1
          : -block.weight
    onUpdate({ weight: snapTagWeight(next) })
  }

  const nonEmptyCount = block.items.filter(
    (item) => item.trim().length > 0,
  ).length
  const safeCursor = nonEmptyCount > 0 ? block.cursor % nonEmptyCount : 0
  const isNegativeWeight = block.weight < 0

  return (
    <article
      data-testid="tag-block-card"
      className={cn(
        'flex flex-col gap-2.5 rounded-12 bg-muted p-3 transition-opacity duration-fast ease-standard',
        !block.enabled && 'opacity-60',
      )}
    >
      {/* Top row: Enable + Name + Move + Delete (keeps title spacious in 2-col grid) */}
      <div className="flex items-center gap-2">
        <Switch
          aria-label={t('enableBlock', {
            name: block.name || String(index + 1),
          })}
          checked={block.enabled}
          onCheckedChange={(enabled) => onUpdate({ enabled })}
        />
        <Input
          type="text"
          value={block.name}
          maxLength={80}
          aria-label={t('nameLabel')}
          placeholder={t('namePlaceholder')}
          onChange={(event) => onUpdate({ name: event.target.value })}
          className="h-8 min-w-0 flex-1 bg-card px-3 font-semibold"
        />
        <div className="flex shrink-0 items-center gap-0.5">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            disabled={index === 0}
            aria-label={t('moveUp')}
            onClick={() => onMove(-1)}
          >
            <ChevronUp aria-hidden />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            disabled={index === total - 1}
            aria-label={t('moveDown')}
            onClick={() => onMove(1)}
          >
            <ChevronDown aria-hidden />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={t('deleteBlock')}
            onClick={onRemove}
            className="hover:text-status-risk"
          >
            <Trash2 aria-hidden />
          </Button>
        </div>
      </div>

      {/* Mode segmented + Target/Position + Lock + Weight controls */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <LiquidSegmented
            ariaLabel={t('modeLabel')}
            size="sm"
            value={block.mode}
            items={[
              { value: 'fixed' as TagBlockMode, label: t('modes.fixed') },
              {
                value: 'sequential' as TagBlockMode,
                label: t('modes.sequential'),
              },
              { value: 'random' as TagBlockMode, label: t('modes.random') },
            ]}
            onChange={(mode) => onUpdate({ mode })}
          />
          <Button
            type="button"
            variant="secondary"
            size="xs"
            aria-label={t('toggleTarget')}
            onClick={() =>
              onUpdate({
                target: block.target === 'positive' ? 'negative' : 'positive',
              })
            }
            className={cn(
              block.target === 'negative' &&
                'bg-status-risk-surface text-status-risk hover:text-status-risk',
            )}
          >
            <ArrowUpDown aria-hidden />
            {t(`targets.${block.target}`)}
          </Button>
          <Button
            type="button"
            variant={block.position === 'prefix' ? 'default' : 'secondary'}
            size="xs"
            aria-label={t('togglePosition')}
            onClick={() =>
              onUpdate({
                position: block.position === 'prefix' ? 'suffix' : 'prefix',
              })
            }
          >
            {t(`positions.${block.position ?? 'suffix'}`)}
          </Button>
          {block.mode !== 'fixed' ? (
            <Button
              type="button"
              variant={block.locked ? 'default' : 'secondary'}
              size="xs"
              aria-pressed={block.locked}
              onClick={() => onUpdate({ locked: !block.locked })}
            >
              {block.locked ? <Lock aria-hidden /> : <LockOpen aria-hidden />}
              {block.locked ? t('locked') : t('unlocked')}
            </Button>
          ) : null}
        </div>

        <div className="flex items-center gap-1 text-2xs">
          <span className="text-muted-foreground">{t('weightLabel')}</span>
          <Button
            type="button"
            variant="secondary"
            size="icon-xs"
            aria-label={tWeight('decrease')}
            onClick={() => stepWeight(-PROMPT_TAG_WEIGHT.STEP)}
          >
            <Minus aria-hidden />
          </Button>
          <span
            className={cn(
              'min-w-9 text-center font-mono font-semibold tabular-nums',
              isNegativeWeight ? 'text-status-risk' : 'text-foreground',
            )}
          >
            {Number(block.weight.toFixed(2))}
          </span>
          <Button
            type="button"
            variant="secondary"
            size="icon-xs"
            aria-label={tWeight('increase')}
            onClick={() => stepWeight(PROMPT_TAG_WEIGHT.STEP)}
          >
            <Plus aria-hidden />
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="xs"
            onClick={flipWeight}
            className={cn(
              isNegativeWeight && 'text-status-risk hover:text-status-risk',
            )}
          >
            {isNegativeWeight ? tWeight('toPositive') : tWeight('toNegative')}
          </Button>
        </div>
      </div>

      {/* Candidate items list */}
      <div className="flex flex-wrap gap-1.5">
        {block.items.map((item, itemIdx) => {
          const isCurrent = block.mode !== 'fixed' && itemIdx === safeCursor
          return (
            <div
              key={`${itemIdx}:${item}`}
              className={cn(
                'inline-flex max-w-full items-center gap-0.5 rounded-lg py-0.5 pr-0.5 pl-2.5 text-2sm transition-colors duration-fast ease-standard',
                isCurrent
                  ? 'bg-foreground font-semibold text-background'
                  : 'bg-card text-foreground shadow-seg',
              )}
            >
              <button
                type="button"
                onClick={() => {
                  if (block.mode !== 'fixed') onUpdate({ cursor: itemIdx })
                }}
                className="touch-target-y relative max-w-52 truncate rounded-md text-left focus-visible:outline-none focus-visible:shadow-focus"
              >
                {item}
              </button>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={t('removeItem', { item })}
                onClick={() =>
                  onUpdate({
                    items: block.items.filter((_, idx) => idx !== itemIdx),
                  })
                }
                className={cn(
                  isCurrent && 'text-background hover:text-background',
                )}
              >
                <X aria-hidden />
              </Button>
            </div>
          )
        })}
      </div>

      {/* Inline add-item input */}
      <div className="flex items-center gap-1.5">
        <Input
          type="text"
          value={draftItem}
          aria-label={t('addItemInput')}
          placeholder={t('addItemPlaceholder')}
          onChange={(event) => setDraftItem(event.target.value)}
          onKeyDown={handleDraftKeyDown}
          className="h-8 flex-1 bg-card px-3"
        />
        <Button
          type="button"
          variant="secondary"
          size="sm"
          disabled={!draftItem.trim()}
          onClick={() => appendItems(draftItem)}
        >
          {t('addItemButton')}
        </Button>
      </div>
    </article>
  )
}
