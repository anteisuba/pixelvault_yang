'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslations } from 'next-intl'

import {
  Bookmark,
  Check,
  ChevronRight,
  Folder,
  FolderPlus,
  FolderX,
  LayoutGrid,
  MoreHorizontal,
  Pin,
  Search,
  X,
} from '@/components/icons'
import { Button } from '@/components/ui/button'
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerTitle,
} from '@/components/ui/drawer'
import { Input } from '@/components/ui/input'
import { SearchField } from '@/components/ui/search-field'
import {
  filterFolders,
  getChildFolders,
  getFolderAncestorIds,
  getPinnedFolders,
  getRootFolders,
} from '@/lib/folder-tree'
import { cn } from '@/lib/utils'
import type { ProjectRecord } from '@/types'
import { AssetFolderMenu } from '@/features/assets/components/AssetFolderMenu'
import type { AssetFolderScope } from '@/features/assets/components/AssetFolderSidebar'

interface AssetLocationsSheetProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  folders: ProjectRecord[]
  counts: {
    all?: number
    unassigned?: number
    byProject: Record<string, number>
  }
  favoritesCount?: number
  scope: AssetFolderScope
  favoritesActive: boolean
  renamingId: string | null
  onRenamingChange: (id: string | null) => void
  onSelectScope: (scope: AssetFolderScope, opts?: { liked?: boolean }) => void
  onCreate: (
    name: string,
    parentId: string | null,
  ) => Promise<ProjectRecord | null>
  onRename: (id: string, name: string) => void
  onTogglePin: (folder: ProjectRecord) => void
  onMove: (id: string, parentId: string | null) => void
  onRequestDelete: (folder: ProjectRecord) => void
}

interface InlineFolderRenameProps {
  initialValue: string
  onCommit: (value: string) => void
  onCancel: () => void
}

function InlineFolderRename({
  initialValue,
  onCommit,
  onCancel,
}: InlineFolderRenameProps) {
  const [draft, setDraft] = useState(initialValue)
  const inputRef = useRef<HTMLInputElement>(null)
  const committedRef = useRef(false)

  useEffect(() => {
    const el = inputRef.current
    if (!el) return
    el.focus()
    el.select()
  }, [])

  const finish = () => {
    if (committedRef.current) return
    committedRef.current = true
    const trimmed = draft.trim()
    if (trimmed && trimmed !== initialValue) onCommit(trimmed)
    else onCancel()
  }

  return (
    <Input
      ref={inputRef}
      type="text"
      value={draft}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={finish}
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault()
          finish()
        } else if (event.key === 'Escape') {
          event.preventDefault()
          committedRef.current = true
          onCancel()
        }
      }}
      className="h-8 flex-1 coarse:h-8"
    />
  )
}

/**
 * 手机素材位置与文件夹抽屉（Apple iOS Files S1 风格）：
 * 统一替代原先「破损下拉抽屉 + 左侧二次冲突文件夹栏」两层叠加结构。
 * 顶部导航栏提供「新建」与关闭；下方暖石面分两张纯白 Inset Grouped 圆角卡片：
 * 1. 智能视图（全部素材 · 收藏 · 未归档），统一 48px 行高与对齐计数；
 * 2. 文件夹树（支持展开/收起、行内新建改名、每行 ⋯ 锚定 UIMenu 管理）。
 */
export function AssetLocationsSheet({
  open,
  onOpenChange,
  folders,
  counts,
  favoritesCount,
  scope,
  favoritesActive,
  renamingId,
  onRenamingChange,
  onSelectScope,
  onCreate,
  onRename,
  onTogglePin,
  onMove,
  onRequestDelete,
}: AssetLocationsSheetProps) {
  const t = useTranslations('AssetsPage')
  const tCommon = useTranslations('Common')
  const [query, setQuery] = useState('')
  const [searching, setSearching] = useState(false)
  const [creating, setCreating] = useState(false)
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(() => new Set())

  const roots = useMemo(() => getRootFolders(folders), [folders])
  const pinned = useMemo(() => getPinnedFolders(folders), [folders])
  const matches = useMemo(
    () => (query.trim() ? filterFolders(folders, query) : []),
    [folders, query],
  )

  const activeFolderId = scope.kind === 'folder' ? scope.id : null
  const activeAncestors = useMemo(
    () =>
      activeFolderId
        ? new Set(getFolderAncestorIds(folders, activeFolderId))
        : new Set<string>(),
    [folders, activeFolderId],
  )

  const selectAndClose = (
    nextScope: AssetFolderScope,
    opts?: { liked?: boolean },
  ) => {
    onSelectScope(nextScope, opts)
    onOpenChange(false)
  }

  const handleCreateFolder = async (parentId: string | null) => {
    if (creating) return
    setCreating(true)
    try {
      if (parentId) {
        setCollapsedIds((prev) => {
          if (!prev.has(parentId)) return prev
          const next = new Set(prev)
          next.delete(parentId)
          return next
        })
      }
      const created = await onCreate(t('folderUntitled'), parentId)
      if (created) onRenamingChange(created.id)
    } finally {
      setCreating(false)
    }
  }

  const toggleExpand = (id: string) => {
    setCollapsedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  // 把树拍平成当前可见行（保留缩进深度和是否有子节点），方便渲染统一分割线与高度。
  const visibleTreeRows = useMemo(() => {
    const rows: {
      folder: ProjectRecord
      depth: number
      hasChildren: boolean
      expanded: boolean
    }[] = []
    const visit = (list: readonly ProjectRecord[], depth: number) => {
      for (const folder of list) {
        const children = getChildFolders(folders, folder.id)
        const hasChildren = children.length > 0
        const expanded =
          hasChildren &&
          (!collapsedIds.has(folder.id) || activeAncestors.has(folder.id))
        rows.push({ folder, depth, hasChildren, expanded })
        if (expanded) visit(children, depth + 1)
      }
    }
    visit(roots, 0)
    return rows
  }, [folders, roots, collapsedIds, activeAncestors])

  const smartItems: {
    key: string
    label: string
    count: number | undefined
    active: boolean
    icon: typeof LayoutGrid
    onClick: () => void
  }[] = [
    {
      key: 'all',
      label: t('sectionAllAssets'),
      count: counts.all,
      active: scope.kind === 'all' && !favoritesActive,
      icon: LayoutGrid,
      onClick: () => selectAndClose({ kind: 'all' }, { liked: false }),
    },
    {
      key: 'favorites',
      label: t('sidebarFavorites'),
      count: favoritesCount,
      active: favoritesActive,
      icon: Bookmark,
      onClick: () => selectAndClose({ kind: 'all' }, { liked: true }),
    },
    {
      key: 'unassigned',
      label: t('sidebarUnassigned'),
      count: counts.unassigned,
      active: scope.kind === 'unassigned',
      icon: FolderX,
      onClick: () => selectAndClose({ kind: 'unassigned' }, { liked: false }),
    },
  ]

  const renderFolderRow = (
    folder: ProjectRecord,
    opts: {
      depth: number
      hasChildren?: boolean
      expanded?: boolean
      showPinBadge?: boolean
      divider?: boolean
    },
  ) => {
    const selected = scope.kind === 'folder' && scope.id === folder.id
    const count = counts.byProject[folder.id]
    const isRenaming = renamingId === folder.id

    return (
      <div key={folder.id} className="relative">
        {opts.divider ? (
          <div
            aria-hidden
            className="h-px bg-border/60"
            style={{ marginLeft: 48 + opts.depth * 18 }}
          />
        ) : null}
        <div
          className={cn(
            'flex min-h-12 items-center gap-1 pr-2 transition-colors duration-fast ease-standard',
            selected ? 'bg-row-selected' : 'active:bg-muted',
          )}
          style={{ paddingLeft: 12 + opts.depth * 18 }}
        >
          {opts.hasChildren ? (
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={
                opts.expanded ? t('folderCollapse') : t('folderExpand')
              }
              onClick={() => toggleExpand(folder.id)}
            >
              <ChevronRight
                className={cn(
                  'size-3.5 transition-transform duration-fast ease-standard',
                  opts.expanded && 'rotate-90',
                )}
                aria-hidden
              />
            </Button>
          ) : (
            <span aria-hidden className="w-6 shrink-0" />
          )}

          {isRenaming ? (
            <div className="flex min-w-0 flex-1 items-center gap-2.5 py-1.5">
              <Folder
                className="size-4.5 shrink-0 text-muted-foreground"
                aria-hidden
              />
              <InlineFolderRename
                initialValue={folder.name}
                onCommit={(nextName) => {
                  onRename(folder.id, nextName)
                  onRenamingChange(null)
                }}
                onCancel={() => onRenamingChange(null)}
              />
            </div>
          ) : (
            <button
              type="button"
              onClick={() =>
                selectAndClose(
                  { kind: 'folder', id: folder.id },
                  { liked: false },
                )
              }
              className="touch-target-y flex min-h-12 min-w-0 flex-1 items-center gap-2.5 py-2 pr-1 text-left"
            >
              <Folder
                className={cn(
                  'size-4.5 shrink-0',
                  selected ? 'text-foreground' : 'text-muted-foreground',
                )}
                aria-hidden
              />
              <span
                className={cn(
                  'min-w-0 flex-1 truncate text-md text-foreground',
                  selected && 'font-semibold',
                )}
              >
                {folder.name}
              </span>
              {opts.showPinBadge ? (
                <Pin
                  className="size-3 shrink-0 text-muted-foreground"
                  aria-hidden
                />
              ) : null}
              {typeof count === 'number' && count > 0 ? (
                <span className="shrink-0 font-mono text-2xs text-muted-foreground tabular-nums">
                  {count}
                </span>
              ) : null}
              <span className="grid w-4 shrink-0 place-items-center">
                {selected ? (
                  <Check className="size-4 text-foreground" aria-hidden />
                ) : null}
              </span>
            </button>
          )}

          {!isRenaming ? (
            <AssetFolderMenu
              folder={folder}
              folders={folders}
              align="end"
              onRename={() => onRenamingChange(folder.id)}
              onTogglePin={() => onTogglePin(folder)}
              onCreateChild={() => void handleCreateFolder(folder.id)}
              onMove={(parentId) => onMove(folder.id, parentId)}
              onDelete={() => onRequestDelete(folder)}
              trigger={
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t('folderMenu')}
                >
                  <MoreHorizontal aria-hidden />
                </Button>
              }
            />
          ) : null}
        </div>
      </div>
    )
  }

  return (
    <Drawer
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          setQuery('')
          setSearching(false)
          onRenamingChange(null)
        }
        onOpenChange(next)
      }}
    >
      <DrawerContent
        data-testid="assets-locations-sheet"
        className="flex max-h-dvh flex-col bg-bubble dark:bg-background"
        style={{ maxHeight: '82dvh' }}
      >
        {/* Apple iOS Modal Sheet Header：等宽左右槽确保标题精确居中 */}
        <div className="flex shrink-0 items-center gap-2 px-4 pt-2 pb-3">
          <div className="flex flex-1 justify-start">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={creating}
              onClick={() => void handleCreateFolder(null)}
            >
              <FolderPlus className="size-3.5" aria-hidden />
              {t('folderNewName')}
            </Button>
          </div>

          <DrawerTitle className="shrink-0 text-center text-md font-semibold text-foreground">
            {t('scopeTabsLabel')}
          </DrawerTitle>
          <DrawerDescription className="sr-only">
            {t('folderDrawerDescription')}
          </DrawerDescription>

          <div className="flex flex-1 justify-end">
            <Button
              type="button"
              variant="secondary"
              size="icon-sm"
              aria-label={tCommon('close')}
              onClick={() => onOpenChange(false)}
            >
              <X aria-hidden />
            </Button>
          </div>
        </div>

        {/* Scrollable Apple S1 Inset Grouped Sections */}
        <div
          className="scrollbar-none min-h-0 flex-1 space-y-5 overflow-y-auto overscroll-contain px-4"
          style={{
            paddingBottom: 'max(var(--keyboard-safe-area-bottom, 0px), 1.5rem)',
          }}
        >
          {/* Section 1：智能视图（全部素材 · 收藏 · 未归档） */}
          <section className="overflow-hidden rounded-2xl bg-card shadow-ring">
            {smartItems.map((item, idx) => {
              const Icon = item.icon
              return (
                <div key={item.key}>
                  {idx > 0 ? (
                    <div aria-hidden className="ml-13 h-px bg-border/60" />
                  ) : null}
                  <button
                    type="button"
                    onClick={item.onClick}
                    className={cn(
                      'touch-target-y flex min-h-12 w-full items-center gap-3 px-3.5 py-2.5 text-left transition-colors duration-fast ease-standard',
                      item.active ? 'bg-row-selected' : 'active:bg-muted',
                    )}
                  >
                    <span className="grid size-7 shrink-0 place-items-center rounded-lg bg-muted text-foreground">
                      <Icon className="size-4" aria-hidden />
                    </span>
                    <span
                      className={cn(
                        'min-w-0 flex-1 truncate text-md text-foreground',
                        item.active && 'font-semibold',
                      )}
                    >
                      {item.label}
                    </span>
                    {typeof item.count === 'number' ? (
                      <span className="shrink-0 font-mono text-2xs text-muted-foreground tabular-nums">
                        {item.count}
                      </span>
                    ) : null}
                    <span className="grid w-4 shrink-0 place-items-center">
                      {item.active ? (
                        <Check className="size-4 text-foreground" aria-hidden />
                      ) : null}
                    </span>
                  </button>
                </div>
              )
            })}
          </section>

          {/* Section 2：置顶文件夹（有置顶项且未在搜夹时显示） */}
          {pinned.length > 0 && !query.trim() ? (
            <section>
              <div className="px-3 pb-1.5 text-2xs font-semibold text-muted-foreground">
                {t('folderPinnedGroup')}
              </div>
              <div className="overflow-hidden rounded-2xl bg-card shadow-ring">
                {pinned.map((folder, idx) =>
                  renderFolderRow(folder, {
                    depth: 0,
                    showPinBadge: true,
                    divider: idx > 0,
                  }),
                )}
              </div>
            </section>
          ) : null}

          {/* Section 3：文件夹树 */}
          <section>
            <div className="flex items-center justify-between px-3 pb-1.5">
              <span className="text-2xs font-semibold text-muted-foreground">
                {t('sidebarFolders')}
              </span>
              {folders.length >= 6 ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label={t('folderSearchPlaceholder')}
                  onClick={() => {
                    setSearching((prev) => {
                      if (prev) setQuery('')
                      return !prev
                    })
                  }}
                >
                  <Search className="size-3.5" aria-hidden />
                </Button>
              ) : null}
            </div>

            {searching ? (
              <SearchField
                value={query}
                onChange={setQuery}
                label={t('folderSearch')}
                placeholder={t('folderSearchPlaceholder')}
                // 抽屉地台本身就是浅灰，框换成白的才看得见。
                className="mb-2 bg-card shadow-ring"
              />
            ) : null}

            <div className="overflow-hidden rounded-2xl bg-card shadow-ring">
              {query.trim() ? (
                matches.length > 0 ? (
                  matches.map((folder, idx) =>
                    renderFolderRow(folder, { depth: 0, divider: idx > 0 }),
                  )
                ) : (
                  <div className="px-4 py-6 text-center text-2sm text-muted-foreground">
                    {t('emptySearchTitle')}
                  </div>
                )
              ) : visibleTreeRows.length > 0 ? (
                visibleTreeRows.map((row, idx) =>
                  renderFolderRow(row.folder, {
                    depth: row.depth,
                    hasChildren: row.hasChildren,
                    expanded: row.expanded,
                    divider: idx > 0,
                  }),
                )
              ) : (
                <button
                  type="button"
                  disabled={creating}
                  onClick={() => void handleCreateFolder(null)}
                  className="touch-target-y flex min-h-12 w-full items-center gap-3 px-4 py-3 text-left text-md text-muted-foreground active:bg-muted"
                >
                  <FolderPlus className="size-4.5" aria-hidden />
                  <span>{t('folderNewName')}</span>
                </button>
              )}
            </div>
          </section>
        </div>
      </DrawerContent>
    </Drawer>
  )
}
