'use client'

import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useFormatter, useTranslations } from 'next-intl'
import { toast } from 'sonner'

import {
  ArrowUpRight,
  Copy,
  Download,
  FileText,
  ImagePlus,
  Link2,
  MoreHorizontal,
  Plus,
  Trash2,
} from '@/components/icons'
import { COPIED_ACK_MS } from '@/constants/motion'
import { USER_UPLOAD_PROVIDER } from '@/constants/uploads'
import type { GenerationRecord, ProjectRecord } from '@/types'
import { AssetAddToFolderPanel } from '@/features/assets/components/AssetAddToFolderPanel'
import { AssetDetailOverlays } from '@/features/assets/components/AssetDetailOverlays'
import { AssetPublishMenu } from '@/features/assets/components/AssetPublishMenu'
import { getChipZoomMotion } from '@/components/business/studio-shared/primitives/tool-surface'
import { SearchGroundingPublishNote } from '@/components/business/studio-shared/search-grounding/SearchGroundingPublishNote'
import { ViewerPrompt } from '@/components/business/viewer/ViewerPrompt'
import {
  VIEWER_OUTLINE_ICON,
  VIEWER_SMALL_PILL,
} from '@/components/business/viewer/viewer-classes'
import { VideoAnalysisPanel } from '@/components/business/vision/VideoAnalysisPanel'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import {
  ResponsiveMenu,
  ResponsiveMenuContent,
  ResponsiveMenuItem,
  ResponsiveMenuSeparator,
  ResponsiveMenuTrigger,
} from '@/components/ui/responsive-menu'
import {
  FeedbackButton,
  useButtonFeedback,
} from '@/components/ui/feedback-button'
import { FavoriteBookmark } from '@/components/ui/favorite-bookmark'
import { Spinner } from '@/components/ui/spinner'
import { IconTooltip } from '@/components/ui/tooltip'
import { useAssetDetailActions } from '@/features/assets/hooks/use-asset-detail-actions'
import { getFolderMembershipsAPI } from '@/lib/api-client/projects'
import {
  buildAssetRecipeText,
  formatGenerationSeed,
} from '@/lib/asset-recipe-text'
import { getTranslatedModelLabel } from '@/lib/model-options'
import { getGenerationUserPrompt } from '@/lib/studio-remix'
import { cn } from '@/lib/utils'
import { formatDuration } from '@/lib/video-utils'

/** 参考图最多摆几张。 */
const MAX_REFERENCE_THUMBS = 8

export interface AssetRecipeProps {
  generation: GenerationRecord
  /** 这个用户的文件夹（「加入文件夹」面板列的就是它们）。 */
  folders: ProjectRecord[]
  onCreateFolder: (name: string) => Promise<ProjectRecord | null>
  /** 放进 / 拿出落库之后（素材页据此改计数、把离开当前范围的那一张拿掉）。 */
  onFoldersChanged?: (memberships: Record<string, string[]>) => void
  onFoldersUndone?: () => void
  /** 做同款要换页、删掉之后这一张没了：由宿主离开。 */
  onLeave: (reason: 'remix' | 'delete') => void
  onDeleted?: (id: string) => void
  /** 给了 = 删除可撤销：把这一张放回原处（见 `useAssetDetailActions`）。 */
  onRestored?: (generation: GenerationRecord) => void
  onUpdated: (id: string, patch: Partial<GenerationRecord>) => void
  /** 菜单、确认框、公开范围、存模板、封面挑图开着（查看器据此把 Esc 与方向键让给它们）。 */
  onOverlayChange?: (open: boolean) => void
}

/**
 * 「这张的配方」（ui-spec §9「配方」）：动作、提示词、元信息、所在文件夹、参考图。
 * 就地查看器的右栏与 `/assets/<id>` 整页共用；标题那一行由宿主给，外面是竖排的一列。
 */
export function AssetRecipe({
  generation,
  folders,
  onCreateFolder,
  onFoldersChanged,
  onFoldersUndone,
  onLeave,
  onDeleted,
  onRestored,
  onUpdated,
  onOverlayChange,
}: AssetRecipeProps) {
  const t = useTranslations('AssetsPage')
  const tFeedback = useTranslations('Feedback')
  const downloadFeedback = useButtonFeedback()
  const favoriteFeedback = useButtonFeedback()
  const recipeFeedback = useButtonFeedback(COPIED_ACK_MS)
  const tPrompts = useTranslations('PromptLibrary')
  const tModels = useTranslations('Models')
  const format = useFormatter()
  const [menuOpen, setMenuOpen] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  /** 私密作品点了「复制链接」：等「⋯」收完、焦点交接的那一下再开发布菜单。 */
  const shareAfterMenuRef = useRef(false)
  const isVideo = generation.outputType === 'VIDEO'
  const isAudio = generation.outputType === 'AUDIO'

  const actions = useAssetDetailActions({
    generation,
    onLeave,
    onDeleted,
    onRestored,
    onUpdated,
  })

  const overlayOpen =
    menuOpen ||
    confirmDelete ||
    actions.publishMenu.open ||
    actions.recipeDialogOpen ||
    actions.coverPickerOpen
  useEffect(() => {
    onOverlayChange?.(overlayOpen)
  }, [onOverlayChange, overlayOpen])

  // 这一张在哪些夹里（加入文件夹面板改完再以它为准）。
  const [membership, setMembership] = useState<{
    id: string
    folderIds: readonly string[]
  } | null>(null)
  const [membershipRevision, setMembershipRevision] = useState(0)
  useEffect(() => {
    let cancelled = false
    const id = generation.id
    void (async () => {
      const response = await getFolderMembershipsAPI([id])
      if (!cancelled && response.success && response.data) {
        setMembership({ id, folderIds: response.data[id] ?? [] })
      }
    })()
    return () => {
      cancelled = true
    }
  }, [generation.id, membershipRevision])
  const folderIds =
    membership?.id === generation.id ? membership.folderIds : null
  const memberFolders = folderIds
    ? folders.filter((folder) => folderIds.includes(folder.id))
    : []

  const copyRecipe = async () => {
    try {
      await navigator.clipboard.writeText(buildAssetRecipeText(generation))
      recipeFeedback.show({ label: t('viewer.copied') })
    } catch {
      toast.error(t('viewer.copyFailed'))
    }
  }

  // 用户自己写的那句（图片台那边的同一个纯函数），⛔ `generation.prompt`（发给服务商的编译串）。
  const userPrompt = getGenerationUserPrompt(generation).trim()
  const isUpload =
    generation.model === USER_UPLOAD_PROVIDER ||
    generation.provider === USER_UPLOAD_PROVIDER
  const isLiked = Boolean(generation.isLiked)
  // 「先搜再画」出的图按条款只能自己看：「发布」置灰，原因写在操作行下面。
  const publishBlocked =
    Boolean(generation.searchGrounded) && !generation.isPublic
  const seed = formatGenerationSeed(generation.seed)
  const durationLabel =
    typeof generation.duration === 'number' && generation.duration > 0
      ? formatDuration(Math.round(generation.duration))
      : null
  const sizeLine = [
    generation.width > 0 && generation.height > 0
      ? `${generation.width}×${generation.height}`
      : null,
    durationLabel,
    seed ? t('viewer.seed', { seed }) : null,
  ]
    .filter(Boolean)
    .join(' · ')
  const createdLine = [
    format.dateTime(new Date(generation.createdAt), {
      month: 'long',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }),
    isUpload ? t('viewer.localUpload') : null,
  ]
    .filter(Boolean)
    .join(' · ')
  const references = (
    generation.referenceImages?.map((reference) => reference.url) ??
    (generation.referenceImageUrl ? [generation.referenceImageUrl] : [])
  ).slice(0, MAX_REFERENCE_THUMBS)
  const menuZoom = getChipZoomMotion({
    side: 'bottom',
    align: 'end',
    sideOffset: 6,
  })

  const row = (label: string, value: ReactNode) => (
    <div className="flex gap-3 text-2sm leading-5">
      <span className="w-16 shrink-0 text-muted-foreground">{label}</span>
      <div className="min-w-0 flex-1 text-foreground">{value}</div>
    </div>
  )

  return (
    <>
      <div className="flex flex-wrap items-center gap-1 px-5">
        <Button type="button" size="sm" onClick={actions.remix}>
          <Plus className="size-3.5" aria-hidden />
          {t('detailRemix')}
        </Button>
        <IconTooltip
          label={isLiked ? t('detailUnfavorite') : t('detailFavorite')}
          side="bottom"
        >
          <FeedbackButton
            feedback={favoriteFeedback.feedback}
            onClick={() =>
              void actions.toggleFavorite().then((result) => {
                if (result) favoriteFeedback.show({ label: result })
              })
            }
            disabled={actions.isFavoriting}
            aria-pressed={isLiked}
            aria-label={isLiked ? t('detailUnfavorite') : t('detailFavorite')}
            className={VIEWER_OUTLINE_ICON}
          >
            <FavoriteBookmark saved={isLiked} />
          </FeedbackButton>
        </IconTooltip>
        <AssetPublishMenu actions={actions}>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={actions.isPublishing || publishBlocked}
            aria-describedby={publishBlocked ? 'asset-publish-note' : undefined}
          >
            {actions.isPublishing ? <Spinner size="sm" /> : null}
            {generation.isPublic ? t('viewer.published') : t('viewer.publish')}
          </Button>
        </AssetPublishMenu>
        {/* 下载的结果在键上说（owner 2026-10-08「提示与弹窗」第 1 题 B）：键拉长变黑
            写「✓ 已开始下载」，1.6 秒后缩回，⛔ 弹条。 */}
        <IconTooltip label={t('detailDownload')} side="bottom">
          <FeedbackButton
            feedback={downloadFeedback.feedback}
            onClick={() =>
              void actions.download().then((started) => {
                if (started)
                  downloadFeedback.show({ label: tFeedback('downloadStarted') })
              })
            }
            disabled={actions.isDownloading}
            aria-label={
              actions.isDownloading
                ? t('detailDownloading')
                : t('detailDownload')
            }
            className={VIEWER_OUTLINE_ICON}
          >
            {actions.isDownloading ? (
              <Spinner size="sm" />
            ) : (
              <Download className="size-3.5" aria-hidden />
            )}
          </FeedbackButton>
        </IconTooltip>
        <ResponsiveMenu open={menuOpen} onOpenChange={setMenuOpen}>
          <IconTooltip label={t('viewer.more')} side="bottom">
            <ResponsiveMenuTrigger asChild>
              <Button
                type="button"
                variant="secondary"
                size="icon-sm"
                aria-label={t('viewer.more')}
                className="text-ink-2 hover:text-foreground"
              >
                <MoreHorizontal aria-hidden />
              </Button>
            </ResponsiveMenuTrigger>
          </IconTooltip>
          <ResponsiveMenuContent
            label={t('viewer.more')}
            align="end"
            sideOffset={6}
            onCloseAutoFocus={(event) => {
              if (!shareAfterMenuRef.current) return
              shareAfterMenuRef.current = false
              event.preventDefault()
              actions.openPublishMenu('share')
            }}
            className={cn('w-50', menuZoom.className)}
            style={menuZoom.style}
          >
            {/* 按条款不能公开的那几张没有别人打得开的地址，这一项就不出。 */}
            {publishBlocked ? null : (
              <ResponsiveMenuItem
                onSelect={() => {
                  if (!generation.isPublic) {
                    shareAfterMenuRef.current = true
                    return
                  }
                  // 菜单项点完菜单就关了，没有键可写 —— 结果照旧放底部黑条（§7.1）。
                  void actions.copyLink().then((copied) => {
                    if (copied) toast.success(t('detailLinkCopied'))
                  })
                }}
              >
                <Link2 aria-hidden />
                {t('detailCopyLink')}
              </ResponsiveMenuItem>
            )}
            <ResponsiveMenuItem onSelect={actions.saveRecipe}>
              <FileText aria-hidden />
              {tPrompts('saveAsTemplate')}
            </ResponsiveMenuItem>
            {isAudio ? (
              <ResponsiveMenuItem
                onSelect={() => actions.setCoverPickerOpen(true)}
                disabled={actions.isSettingCover}
              >
                <ImagePlus aria-hidden />
                {t('detailSetCover')}
              </ResponsiveMenuItem>
            ) : null}
            <ResponsiveMenuSeparator />
            <ResponsiveMenuItem
              variant="destructive"
              onSelect={() => setConfirmDelete(true)}
              disabled={actions.isDeleting}
            >
              <Trash2 aria-hidden />
              {t('detailDelete')}
            </ResponsiveMenuItem>
          </ResponsiveMenuContent>
        </ResponsiveMenu>
      </div>
      <SearchGroundingPublishNote
        id="asset-publish-note"
        show={publishBlocked}
        className="px-5"
      />

      <div className="studio-scrollbar flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto px-5">
        {userPrompt ? (
          <ViewerPrompt
            key={generation.id}
            text={userPrompt}
            labels={{
              title: t('detailPrompt'),
              copy: t('viewer.copy'),
              expand: t('viewer.expand'),
              collapse: t('viewer.collapse'),
            }}
          />
        ) : (
          <p className="text-2sm text-muted-foreground">
            {t('viewer.noPrompt')}
          </p>
        )}

        <div className="flex flex-col gap-2">
          {row(
            t('viewer.negative'),
            <span className="font-mono break-words">
              {generation.negativePrompt?.trim() || '—'}
            </span>,
          )}
          {!isUpload && generation.model
            ? row(
                t('detailModel'),
                // 目录里的显示名；目录外的 id（自定义 / 已退役）退回 id 本身。
                <span className="break-words" title={generation.model}>
                  {getTranslatedModelLabel(tModels, generation.model)}
                </span>,
              )
            : null}
          {sizeLine
            ? row(
                t('detailDimensions'),
                <span className="font-mono tabular-nums">{sizeLine}</span>,
              )
            : null}
          {row(t('viewer.createdAt'), createdLine)}
        </div>

        <div className="flex flex-col gap-2">
          <h5 className="text-2xs font-semibold text-muted-foreground">
            {t('viewer.folders')}
          </h5>
          <div className="flex flex-wrap gap-1.5">
            {memberFolders.map((folder) => (
              <span
                key={folder.id}
                className="inline-flex h-8 max-w-full items-center gap-1.5 rounded-full bg-muted pr-3 pl-2 text-2sm text-foreground"
              >
                {folder.coverUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element -- 夹的封面就是一张缩略图直链。
                  <img
                    src={folder.coverUrl}
                    alt=""
                    className="size-4 shrink-0 rounded-sm object-cover"
                  />
                ) : (
                  <span className="size-4 shrink-0 rounded-sm bg-fill-strong" />
                )}
                <span className="truncate">{folder.name}</span>
              </span>
            ))}
            <AssetAddToFolderPanel
              assetIds={[generation.id]}
              folders={folders}
              onCreateFolder={onCreateFolder}
              onChanged={(memberships) => {
                setMembership({
                  id: generation.id,
                  folderIds: memberships[generation.id] ?? [],
                })
                onFoldersChanged?.(memberships)
              }}
              onUndone={() => {
                setMembershipRevision((value) => value + 1)
                onFoldersUndone?.()
              }}
              side="bottom"
              align="start"
              trigger={
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className={VIEWER_SMALL_PILL}
                >
                  <Plus className="size-3.5" aria-hidden />
                  {t('addToFolder')}
                </Button>
              }
            />
          </div>
        </div>

        {references.length > 0 ? (
          <div className="flex flex-col gap-2">
            <h5 className="text-2xs font-semibold text-muted-foreground">
              {t('viewer.references')}
            </h5>
            <div className="flex flex-wrap gap-1.5">
              {references.map((url, i) => (
                // eslint-disable-next-line @next/next/no-img-element -- 参考图是生成时带的直链。
                <img
                  key={`${url}-${i}`}
                  src={url}
                  alt={t('viewer.referenceAlt', { n: i + 1 })}
                  loading="lazy"
                  className="h-14.5 w-11 rounded-md bg-muted object-cover"
                />
              ))}
            </div>
          </div>
        ) : null}

        {isVideo ? (
          <VideoAnalysisPanel key={generation.id} videoUrl={generation.url} />
        ) : null}
      </div>

      <div className="flex items-center gap-2 px-5">
        {generation.prompt.trim() ? (
          <FeedbackButton
            feedback={recipeFeedback.feedback}
            onClick={() => void copyRecipe()}
            className={VIEWER_SMALL_PILL}
          >
            <Copy className="size-3.5" aria-hidden />
            {t('viewer.copyRecipe')}
          </FeedbackButton>
        ) : null}
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={actions.openOriginal}
          className={VIEWER_SMALL_PILL}
        >
          <ArrowUpRight className="size-3.5" aria-hidden />
          {t('viewer.openOriginal')}
        </Button>
      </div>

      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title={t('deleteTitle', { kind: generation.outputType })}
        description={tFeedback('deleteDialog.irreversible')}
        cancelLabel={tFeedback('deleteDialog.cancel')}
        confirmLabel={tFeedback('deleteDialog.confirm')}
        onConfirm={() => void actions.remove()}
      />
      <AssetDetailOverlays generation={generation} actions={actions} />
    </>
  )
}
