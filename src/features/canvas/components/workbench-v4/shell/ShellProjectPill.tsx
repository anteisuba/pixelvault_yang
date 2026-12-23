'use client'

/**
 * 左上**项目胶囊**与项目切换弹层（S7 §7 顶部 · 画板 `ChromeProject.dc.html`）。
 *
 * 胶囊 = 保存状态点 · 名 · ▾；点开 = 搜索 · 最近项目行（缩略 · 节点数 · 更新时间）
 * · 新建 ⌘N；重命名 / 复制 / 删除在 ⋯（接现有 `ProjectNameDialog` / 删除确认弹窗，
 * ⛔ 不新造第二套项目弹窗）。
 *
 * ⭐ 弹层里那份列表（`ShellProjectList`）也是左侧「当前项目」面板的内容（owner
 *   2026-10-08 原型四格）—— 同一个组件、同一组出口，⛔ 不为面板另写一份项目列表。
 *
 * ⚠ 只做「选哪个项目」这件事：项目的读写全部走 `useNodeWorkflowStore` 的既有出口，
 * 本组件不碰存储。
 */

import { useMemo, useState } from 'react'
import {
  Check,
  ChevronDown,
  MoreHorizontal,
  Plus,
  Search,
} from '@/components/icons'
import { useFormatter, useTranslations } from 'next-intl'

import { CANVAS_SHELL_LAYOUT } from '@/constants/canvas-shell'
import { cn } from '@/lib/utils'
import type { NodeWorkflowProjectSummary } from '@/types/node-workflow'

import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import {
  ResponsivePopover,
  ResponsivePopoverContent,
  ResponsivePopoverTrigger,
} from '@/components/ui/responsive-popover'

import { IconTooltip } from '../../IconTooltip'

/** 项目列表的数据与出口 —— 胶囊弹层与「当前项目」面板共用。 */
export interface ShellProjectActions {
  readonly projects: readonly NodeWorkflowProjectSummary[]
  readonly currentProjectId: string
  onSwitchProject(id: string): void
  onCreateProject(): void
  onRenameProject(): void
  onDuplicateProject(): void
  onDeleteProject(): void
}

export interface ShellProjectListProps extends ShellProjectActions {
  /**
   * 撑满父容器（面板里）：列表区吃掉剩余高度、自己滚。缺省 = 弹层里那一版
   * （列表最高 `max-h-72`）。
   */
  readonly fill?: boolean
  /** 点完一行 / 新建 / ⋯ 里一项之后调 —— 弹层借它收起自己，面板不传。 */
  onDone?(): void
}

/** 搜索 · 最近项目行 · 新建 ⌘N。 */
export function ShellProjectList({
  projects,
  currentProjectId,
  onSwitchProject,
  onCreateProject,
  onRenameProject,
  onDuplicateProject,
  onDeleteProject,
  fill = false,
  onDone,
}: ShellProjectListProps) {
  const t = useTranslations('StudioNode.shell.project')
  const format = useFormatter()
  /**
   * `relativeTime` 的**参照时刻**。⚠ 不传 `now`，next-intl 退回全局默认值并且每渲染
   * 一行就往 console 甩一条 `ENVIRONMENT_FALLBACK`（真机实测一屏 30 多条）。取一次
   * 存住 —— 这是弹开看一眼的列表，⛔ 不为它上一个每秒走的钟。
   */
  const [now] = useState(() => new Date())
  const [query, setQuery] = useState('')

  const matches = useMemo(() => {
    const needle = query.trim().toLowerCase()
    const ordered = [...projects].sort((a, b) =>
      a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0,
    )
    if (!needle) return ordered
    return ordered.filter((project) =>
      project.name.toLowerCase().includes(needle),
    )
  }, [projects, query])

  return (
    <div
      data-testid="shell-project-list"
      className={cn('flex flex-col', fill && 'h-full min-h-0')}
    >
      <div className="flex min-h-9 shrink-0 items-center gap-2 px-2.5 text-node-muted">
        <Search className="size-3.75 shrink-0" aria-hidden />
        <Input
          bare
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t('search')}
          aria-label={t('search')}
          data-testid="shell-project-search"
          className="flex-1 text-node-foreground placeholder:text-node-muted"
        />
      </div>
      <div className="my-1.5 h-px shrink-0 bg-node-panel-inner" aria-hidden />
      <div
        className={cn('overflow-y-auto', fill ? 'min-h-0 flex-1' : 'max-h-72')}
      >
        {matches.length === 0 ? (
          <p className="px-2.5 py-3 text-2sm text-node-muted">{t('empty')}</p>
        ) : (
          matches.map((project) => {
            const current = project.id === currentProjectId
            return (
              <div
                key={project.id}
                style={{ height: CANVAS_SHELL_LAYOUT.projectRowHeightPx }}
                className={cn(
                  'flex items-center gap-2.5 rounded-lg px-2 hover:tint-hover',
                  current && 'bg-node-panel-inner',
                )}
              >
                <button
                  type="button"
                  data-testid="shell-project-row"
                  onClick={() => {
                    onSwitchProject(project.id)
                    onDone?.()
                  }}
                  className="touch-target-y flex h-full min-w-0 flex-1 items-center gap-2.5 rounded-lg text-left focus-visible:shadow-focus focus-visible:outline-none"
                >
                  <span
                    aria-hidden
                    style={{
                      width: CANVAS_SHELL_LAYOUT.projectThumbWidthPx,
                      height: CANVAS_SHELL_LAYOUT.projectThumbHeightPx,
                    }}
                    className="shrink-0 rounded-md bg-node-panel-soft"
                  />
                  <span className="flex min-w-0 flex-col">
                    <span
                      className={cn(
                        'truncate text-2sm text-node-foreground',
                        current && 'font-semibold',
                      )}
                    >
                      {project.name}
                    </span>
                    <span className="truncate text-2xs text-node-muted">
                      {t('nodeCount', { count: project.nodeCount })}
                      {' · '}
                      {format.relativeTime(new Date(project.updatedAt), now)}
                    </span>
                  </span>
                </button>
                {current ? (
                  <>
                    <Check
                      className="size-4 shrink-0 text-node-muted"
                      aria-hidden
                    />
                    <DropdownMenu>
                      <IconTooltip label={t('more')}>
                        <DropdownMenuTrigger asChild>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            aria-label={t('more')}
                            data-testid="shell-project-more"
                          >
                            <MoreHorizontal aria-hidden />
                          </Button>
                        </DropdownMenuTrigger>
                      </IconTooltip>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem
                          onSelect={() => {
                            onDone?.()
                            onRenameProject()
                          }}
                        >
                          {t('rename')}
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onSelect={() => {
                            onDone?.()
                            onDuplicateProject()
                          }}
                        >
                          {t('duplicate')}
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          variant="destructive"
                          onSelect={() => {
                            onDone?.()
                            onDeleteProject()
                          }}
                        >
                          {t('delete')}
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </>
                ) : null}
              </div>
            )
          })
        )}
      </div>
      <div
        className="mb-1 mt-1.5 h-px shrink-0 bg-node-panel-inner"
        aria-hidden
      />
      <button
        type="button"
        data-testid="shell-project-create"
        onClick={() => {
          onDone?.()
          onCreateProject()
        }}
        className="touch-target-y flex h-8 w-full shrink-0 items-center gap-2.5 rounded-lg px-2.5 text-2sm text-node-foreground transition-colors hover:tint-hover focus-visible:shadow-focus focus-visible:outline-none coarse:h-11"
      >
        <Plus className="size-4 shrink-0 text-node-muted" aria-hidden />
        <span>{t('new')}</span>
        <kbd className="ml-auto hidden rounded-sm border border-node-panel-inner px-1.5 text-2xs text-node-muted lg:inline-block">
          ⌘N
        </kbd>
      </button>
    </div>
  )
}

export interface ShellProjectPillProps extends ShellProjectActions {
  readonly projectName: string
  readonly isSaving: boolean
}

export function ShellProjectPill({
  projectName,
  isSaving,
  ...actions
}: ShellProjectPillProps) {
  const t = useTranslations('StudioNode.shell.project')
  const [open, setOpen] = useState(false)

  return (
    <ResponsivePopover open={open} onOpenChange={setOpen}>
      <ResponsivePopoverTrigger asChild>
        <button
          type="button"
          data-testid="shell-project-pill"
          // 名字里要有看得见的那几个字（项目名），⛔ 只念「项目」。
          aria-label={`${t('open')} ${projectName}`}
          style={{ height: CANVAS_SHELL_LAYOUT.pillHeightPx }}
          className="touch-target-y canvas-glass pointer-events-auto inline-flex items-center gap-2 rounded-full pl-2.5 pr-3 text-node-foreground hover:tint-hover focus-visible:shadow-focus focus-visible:outline-none"
        >
          <span
            data-testid="shell-project-save-dot"
            aria-hidden
            title={isSaving ? t('saving') : t('saved')}
            className={cn(
              'size-1.5 rounded-full',
              isSaving ? 'bg-node-muted' : 'bg-node-status-done-fg',
            )}
          />
          <span className="max-w-40 truncate canvas-panel-title">
            {projectName}
          </span>
          <ChevronDown
            className="size-4 shrink-0 text-node-muted"
            aria-hidden
          />
        </button>
      </ResponsivePopoverTrigger>
      <ResponsivePopoverContent
        label={t('open')}
        align="start"
        sideOffset={CANVAS_SHELL_LAYOUT.panelGapPx}
        data-testid="shell-project-popover"
        style={{ width: CANVAS_SHELL_LAYOUT.projectPopoverWidthPx }}
        className="p-1.5"
        mobileClassName="px-3 pb-4"
      >
        {/* 弹层收起即卸载，搜索词跟着清空（与原先「关掉就清搜索」同一个手感）。 */}
        <ShellProjectList {...actions} onDone={() => setOpen(false)} />
      </ResponsivePopoverContent>
    </ResponsivePopover>
  )
}
