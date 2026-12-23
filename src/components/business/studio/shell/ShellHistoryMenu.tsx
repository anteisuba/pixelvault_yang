'use client'

import {
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react'
import { useFormatter, useTranslations } from 'next-intl'

import { Plus } from '@/components/icons'
import { Button } from '@/components/ui/button'
import {
  SESSION_ROW_MENU_ATTR,
  StudioOperatorSessionDeleteDialog,
  StudioOperatorSessionRow,
} from '@/features/assistant'
import {
  Drawer,
  DrawerContent,
  DrawerTitle,
  DrawerTrigger,
} from '@/components/ui/drawer'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { SearchField } from '@/components/ui/search-field'
import { Skeleton } from '@/components/ui/skeleton'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import { useLoadMoreOnScroll } from '@/hooks/use-load-more-on-scroll'
import { useIsMobile } from '@/hooks/use-mobile'
import {
  useShellHistoryActions,
  useShellHistoryList,
  useShellNewChat,
  type ShellHistoryActions,
  type ShellHistoryList,
} from '@/hooks/use-shell-history'
import { isTouchPrimary } from '@/lib/touch'
import { cn } from '@/lib/utils'
import {
  ASSISTANT_CONVERSATION_LIMITS,
  type AssistantConversationSummary,
} from '@/types/assistant-conversation'

/** 一天的毫秒数 —— 只给「今天 / 昨天 / 更早」的日差用。 */
const MS_PER_DAY = 86_400_000

/** 加载中那三条骨架的宽（不等长，读起来是三个标题而不是三条进度条）。 */
const SHELL_HISTORY_SKELETON_WIDTHS = ['w-3/5', 'w-1/2', 'w-7/10'] as const

type DayBucket = 'today' | 'yesterday' | 'earlier'

interface ShellHistoryBucket {
  id: DayBucket
  items: AssistantConversationSummary[]
  /** 行右边那枚时间：今天 / 昨天写钟点，更早写月日。 */
  timeLabel(iso: string): string
}

/**
 * 按今天 / 昨天 / 更早分组（列表已按时间倒序）。日差按本地零点算（23:50 和次日 00:10 是两天）。
 */
function useShellHistoryBuckets(
  items: readonly AssistantConversationSummary[],
): ShellHistoryBucket[] {
  const format = useFormatter()
  const bucketOf = (iso: string): DayBucket => {
    const midnight = (value: Date) =>
      new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime()
    const days = Math.round(
      (midnight(new Date()) - midnight(new Date(iso))) / MS_PER_DAY,
    )
    if (days <= 0) return 'today'
    if (days === 1) return 'yesterday'
    return 'earlier'
  }
  const timeLabelFor = (bucket: DayBucket) => (iso: string) =>
    bucket === 'earlier'
      ? format.dateTime(new Date(iso), { month: '2-digit', day: '2-digit' })
      : format.dateTime(new Date(iso), { hour: '2-digit', minute: '2-digit' })

  const buckets: ShellHistoryBucket[] = []
  for (const item of items) {
    const bucket = bucketOf(item.updatedAt)
    const last = buckets.at(-1)
    if (last?.id === bucket) last.items.push(item)
    else
      buckets.push({
        id: bucket,
        items: [item],
        timeLabel: timeLabelFor(bucket),
      })
  }
  return buckets
}

/** 列表里能点的一行：下拉里是菜单项（上下键走得到），抽屉里是按钮。 */
function HistoryAction({
  inMenu,
  keepOpen = false,
  disabled,
  onSelect,
  testId,
  className,
  children,
}: {
  inMenu: boolean
  /** 点了 ⛔ 关下拉（就地放开、重试）。 */
  keepOpen?: boolean
  disabled?: boolean
  onSelect(): void
  testId: string
  className?: string
  children: ReactNode
}) {
  const look = cn('h-9 gap-2 px-2.25 text-2sm coarse:h-11', className)
  if (inMenu)
    return (
      <DropdownMenuItem
        data-testid={testId}
        disabled={disabled}
        onSelect={(event) => {
          if (keepOpen) event.preventDefault()
          onSelect()
        }}
        className={look}
      >
        {children}
      </DropdownMenuItem>
    )
  return (
    <Button
      type="button"
      variant="ghost"
      data-testid={testId}
      disabled={disabled}
      onClick={onSelect}
      className={cn('w-full rounded-md', look)}
    >
      {children}
    </Button>
  )
}

/**
 * 一组一组的对话 + 尾巴（灰块 / 没拿到 · 重试 / 全部对话记录 / 没有更多了）。
 * 「记录」那颗弹出来的下拉与抽屉、手机侧滑抽屉共用。
 *
 * 行就是标题 ▾ 历史那一套（`StudioOperatorSessionRow` 的 `compact`）：就地改名；删除弹窗由宿主
 * 挂在外面（点垃圾桶菜单就关了）。
 */
export function ShellHistoryRows({
  list,
  actions,
  scrollRef,
  inMenu = false,
  groupClassName,
  onPicked,
  onRequestDelete,
  testId,
}: {
  list: ShellHistoryList
  actions: ShellHistoryActions
  /** 滚动的那一层：往下滚接着拿。 */
  scrollRef: RefObject<HTMLElement | null>
  inMenu?: boolean
  /** 每一组外面那张卡（手机侧滑抽屉）。 */
  groupClassName?: string
  /** 选了一段：抽屉先收起来（下拉自己会关）。 */
  onPicked?(): void
  onRequestDelete(session: AssistantConversationSummary): void
  testId: string
}) {
  const t = useTranslations('StudioShell')
  const tHistory = useTranslations('StudioOperator.history')
  const tFeedback = useTranslations('Feedback')
  const buckets = useShellHistoryBuckets(list.items)
  const sentinelRef = useRef<HTMLDivElement>(null)
  useLoadMoreOnScroll({
    scrollRef,
    sentinelRef,
    hasNextPage: list.canLoadMore,
    itemCount: list.items.length,
    loadMore: list.loadMore,
  })
  const note = list.noMatch
    ? t('historyNoMatch')
    : list.empty
      ? tHistory('empty')
      : null

  return (
    <>
      {buckets.map((bucket) => (
        <div key={bucket.id}>
          {inMenu ? (
            <DropdownMenuLabel className="px-2.25 pt-2 pb-0.5">
              {t(`historyBucket.${bucket.id}`)}
            </DropdownMenuLabel>
          ) : (
            <p className="px-2.5 pt-2 pb-1 text-2xs text-muted-foreground">
              {t(`historyBucket.${bucket.id}`)}
            </p>
          )}
          <div className={groupClassName}>
            {bucket.items.map((session) => (
              <StudioOperatorSessionRow
                key={session.id}
                compact
                inMenu={inMenu}
                session={session}
                domainLabel={null}
                dateLabel={bucket.timeLabel(session.updatedAt)}
                current={session.id === actions.currentId}
                selectDisabled={
                  actions.selectDisabled || actions.deletingId === session.id
                }
                deleteDisabled={
                  actions.deletingId !== null || actions.isLocked(session.id)
                }
                renaming={actions.renamingId === session.id}
                deleting={actions.deletingId === session.id}
                onSelect={() => {
                  onPicked?.()
                  actions.select(session.id)
                }}
                onRename={(title) => void actions.rename(session, title)}
                onRequestDelete={() => onRequestDelete(session)}
              />
            ))}
          </div>
        </div>
      ))}
      {list.loading ? (
        <div role="status" className={groupClassName}>
          <span className="sr-only">{tFeedback('loadingMore')}</span>
          {SHELL_HISTORY_SKELETON_WIDTHS.map((width) => (
            <div key={width} className="flex h-9 items-center px-2.25">
              <Skeleton className={`h-2.5 rounded-sm ${width}`} />
            </div>
          ))}
        </div>
      ) : null}
      {note ? (
        <p
          data-testid={`${testId}-${list.noMatch ? 'no-match' : 'empty'}`}
          className={cn(
            'px-2.25 py-3 text-2sm text-muted-foreground',
            groupClassName,
          )}
        >
          {note}
        </p>
      ) : null}
      {list.error ? (
        <div className={groupClassName}>
          <p role="alert" className="sr-only">
            {list.error}
          </p>
          <HistoryAction
            inMenu={inMenu}
            keepOpen
            onSelect={list.retry}
            testId={`${testId}-retry`}
            className="justify-center text-muted-foreground"
          >
            {`${tFeedback('batchFailed')} · ${tFeedback('retry')}`}
          </HistoryAction>
        </div>
      ) : null}
      {list.canShowAll ? (
        <div className={cn(!groupClassName && 'mt-1', groupClassName)}>
          <HistoryAction
            inMenu={inMenu}
            keepOpen
            onSelect={list.showAll}
            testId={`${testId}-all`}
            className="justify-center text-muted-foreground"
          >
            {t('historyAll')}
          </HistoryAction>
        </div>
      ) : null}
      {list.ended ? (
        <p className="py-3 text-center text-2xs text-muted-foreground">
          {tFeedback('endOfList')}
        </p>
      ) : null}
      <div ref={sentinelRef} aria-hidden className="h-px" />
    </>
  )
}

/**
 * ⚠ 下拉菜单自己吃按键（打字跳到首字母那一行）：输入框里的键先拦下，只放 Esc（关菜单）；
 * ↓ 把焦点交给第一行，之后就是菜单自己的上下键。
 */
function onMenuSearchKeyDown(event: KeyboardEvent<HTMLInputElement>) {
  if (event.key === 'Escape') return
  event.stopPropagation()
  if (event.key !== 'ArrowDown') return
  event.preventDefault()
  event.currentTarget
    .closest('[role=menu]')
    ?.querySelector<HTMLElement>('[role=menuitem]:not([data-disabled])')
    ?.focus()
}

/** 弹开的那一块里面：搜索 ·「＋ 新对话」· 一组一组的对话。 */
function ShellHistoryBody({
  actions,
  scrollRef,
  inMenu,
  onClose,
  onRequestDelete,
  testId,
}: {
  actions: ShellHistoryActions
  scrollRef: RefObject<HTMLElement | null>
  inMenu: boolean
  onClose(): void
  onRequestDelete(session: AssistantConversationSummary): void
  testId: string
}) {
  const t = useTranslations('StudioShell')
  const list = useShellHistoryList()
  const newChat = useShellNewChat()

  return (
    <>
      <SearchField
        value={list.query}
        onChange={list.setQuery}
        onKeyDown={inMenu ? onMenuSearchKeyDown : undefined}
        label={t('historySearch')}
        placeholder={t('historySearch')}
        maxLength={ASSISTANT_CONVERSATION_LIMITS.titleMaxLength}
        data-testid={`${testId}-search`}
        className="mb-1 shrink-0"
      />
      <HistoryAction
        inMenu={inMenu}
        disabled={newChat.disabled}
        onSelect={() => {
          if (!inMenu) onClose()
          newChat.start()
        }}
        testId={`${testId}-new`}
        className="justify-start text-foreground"
      >
        <Plus aria-hidden />
        <span className="min-w-0 truncate">{t('newChat')}</span>
      </HistoryAction>
      <ShellHistoryRows
        list={list}
        actions={actions}
        scrollRef={scrollRef}
        inMenu={inMenu}
        onPicked={inMenu ? undefined : onClose}
        onRequestDelete={onRequestDelete}
        testId={testId}
      />
    </>
  )
}

/**
 * 对话头「记录」那颗键弹出来的那一块（用户 10-25 定样子，11-04 加搜索与「全部对话记录」）：
 * 桌面是下拉，手机触屏是底部抽屉，里面同一份。
 */
export function ShellHistoryMenu({
  children,
  testId,
}: {
  /** 触发键（对话头里那一颗）。 */
  children: ReactNode
  testId: string
}) {
  const label = useTranslations('StudioShell')('history')
  const useDrawer = useIsMobile() && isTouchPrimary()
  const actions = useShellHistoryActions()
  const [open, setOpen] = useState(false)
  const [deleteTarget, setDeleteTarget] =
    useState<AssistantConversationSummary | null>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const body = (
    <ShellHistoryBody
      actions={actions}
      scrollRef={scrollRef}
      inMenu={!useDrawer}
      onClose={() => setOpen(false)}
      onRequestDelete={setDeleteTarget}
      testId={testId}
    />
  )

  return (
    <>
      {useDrawer ? (
        <Drawer open={open} onOpenChange={setOpen}>
          <DrawerTrigger asChild>{children}</DrawerTrigger>
          <DrawerContent
            data-testid={testId}
            style={{
              maxHeight:
                'min(82svh, calc(100svh - var(--keyboard-inset, 0px) - 0.75rem))',
            }}
          >
            <DrawerTitle className="sr-only">{label}</DrawerTitle>
            <div
              ref={scrollRef}
              className="flex-1 overflow-y-auto px-3 pt-1"
              style={{
                paddingBottom:
                  'max(var(--keyboard-safe-area-bottom, 0px), 1rem)',
              }}
            >
              {body}
            </div>
          </DrawerContent>
        </Drawer>
      ) : (
        <DropdownMenu modal={false} open={open} onOpenChange={setOpen}>
          <Tooltip>
            <TooltipTrigger asChild>
              <DropdownMenuTrigger asChild>{children}</DropdownMenuTrigger>
            </TooltipTrigger>
            <TooltipContent side="bottom">{label}</TooltipContent>
          </Tooltip>
          <DropdownMenuContent
            ref={scrollRef}
            side="bottom"
            align="start"
            sideOffset={8}
            data-testid={testId}
            className="w-72"
            style={{
              maxHeight:
                'min(70svh, var(--radix-dropdown-menu-content-available-height))',
            }}
            onInteractOutside={(event) => {
              // 行菜单（右键 / ⋯）是另一层下拉，点它不算外面。
              if (
                event.target instanceof Element &&
                event.target.closest(`[${SESSION_ROW_MENU_ATTR}]`)
              )
                event.preventDefault()
            }}
          >
            {body}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      <StudioOperatorSessionDeleteDialog
        target={deleteTarget}
        onClose={() => setDeleteTarget(null)}
        onDelete={async () =>
          deleteTarget ? actions.remove(deleteTarget) : false
        }
      />
    </>
  )
}
