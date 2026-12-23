'use client'

import { useState, useCallback } from 'react'
import {
  Bookmark,
  Copy,
  ExternalLink,
  Globe2,
  Lock,
  Sparkles,
  Trash2,
  User,
} from '@/components/icons'
import { useTranslations } from 'next-intl'
import { toast } from 'sonner'

import {
  LORA_TOAST_DURATION_MS,
  LORA_WORKBENCH_SEARCH_PARAM,
  LORA_WORKBENCH_SECTIONS,
} from '@/constants/lora'
import { ROUTES } from '@/constants/routes'
import { useRouter } from '@/i18n/navigation'
import type { LoraAssetRecord } from '@/types'
import { getLoraAssetSourceUrl } from '@/features/lora/lib/lora-asset-source-url'
import { useActiveLoraStack } from '@/features/lora/hooks/use-active-lora-stack'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  MediaTileCaption,
  MediaTileMoreTrigger,
} from '@/components/ui/media-tile'
import { LoraCoverTile } from '@/features/lora/components/LoraCoverTile'
import { LoraLibraryDetailDrawer } from './library/LoraLibraryDetailDrawer'
import { LoraAssetDetail } from './library/LoraLibraryRowDetail'

interface LoraAssetCardProps {
  asset: LoraAssetRecord
  showVisibilityToggle?: boolean
  onVisibilityChange?: (assetId: string, isPublic: boolean) => Promise<boolean>
  onUnfavorite?: (assetId: string) => Promise<boolean>
  /**
   * Permanently delete the asset. Only meaningful for `source === 'trained'`
   * + `isOwn` — the card itself gates the menu entry on those flags, the
   * parent can pass it for every trained-section card without extra checks.
   */
  onDelete?: (assetId: string) => Promise<boolean>
}

// 7 天阈值用于「刚训练好」标签。只有 source === 'trained' 的资产会显示，
// curated（系统种子）和 imported（收藏）不算「训练」。
const RECENTLY_TRAINED_MS = 7 * 24 * 60 * 60 * 1000

function isRecentlyTrained(asset: LoraAssetRecord): boolean {
  if (asset.source !== 'trained') return false
  const age = Date.now() - new Date(asset.createdAt).getTime()
  return age >= 0 && age < RECENTLY_TRAINED_MS
}

export function LoraAssetCard({
  asset,
  showVisibilityToggle = false,
  onVisibilityChange,
  onUnfavorite,
  onDelete,
}: LoraAssetCardProps) {
  const t = useTranslations('LoraWorkbench')
  const tFeedback = useTranslations('Feedback')
  const router = useRouter()
  const stack = useActiveLoraStack()
  const [detailOpen, setDetailOpen] = useState(false)
  const [isToggling, setIsToggling] = useState(false)
  // Delete is a two-step (menu → confirm) flow with the dialog mounted
  // outside the dropdown — Radix doesn't like AlertDialog as a direct
  // child of DropdownMenuItem (focus traps fight each other), so we
  // control open state ourselves and trigger from the menu's onSelect.
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false)

  const canDelete =
    Boolean(onDelete) && asset.source === 'trained' && asset.isOwn

  const alreadyInStack = stack.items.some(
    (entry) => entry.asset.id === asset.id,
  )
  const recentlyTrained = isRecentlyTrained(asset)
  const sourceUrl = getLoraAssetSourceUrl(asset)

  const handleUse = useCallback(() => {
    if (!alreadyInStack) {
      stack.push(asset)
    }
    // 去生成：把 LoRA 喂进脊柱条并切到 LoRA 域的生成 tab
    // （Image Studio 已解耦、不再消费 LoRA）。键随页面一起走了，结果放进底部黑条
    // （ui-defaults §7.1），这一下新挂上的带一个「撤销」。
    toast.success(t('addedToStack', { name: asset.name }), {
      duration: LORA_TOAST_DURATION_MS,
      ...(alreadyInStack
        ? {}
        : {
            action: {
              label: tFeedback('undo'),
              onClick: () => stack.remove(asset.id),
            },
          }),
    })
    router.push(
      `${ROUTES.STUDIO_LORA}?${LORA_WORKBENCH_SEARCH_PARAM}=${LORA_WORKBENCH_SECTIONS.GENERATE}`,
    )
  }, [alreadyInStack, asset, stack, router, t, tFeedback])

  const handleCopyCode = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(asset.styleCode)
      toast.success(t('codeCopied'), { duration: LORA_TOAST_DURATION_MS })
    } catch {
      toast.error(t('codeCopyFailed'), { duration: LORA_TOAST_DURATION_MS })
    }
  }, [asset.styleCode, t])

  const handleVisibilityToggle = useCallback(
    async (next: boolean) => {
      if (!onVisibilityChange || isToggling) return
      setIsToggling(true)
      try {
        await onVisibilityChange(asset.id, next)
      } finally {
        setIsToggling(false)
      }
    },
    [asset.id, isToggling, onVisibilityChange],
  )

  const hasMenu =
    Boolean(sourceUrl) ||
    showVisibilityToggle ||
    Boolean(onUnfavorite) ||
    canDelete

  // 无封面时按 type 切换 fallback / 徽标图标 —— style 用 Sparkles、
  // subject（及其它）用 User，带语义的占位比通用 Palette 更可读。
  const TypeIcon = asset.type === 'style' ? Sparkles : User
  const typeLabel = asset.type === 'style' ? t('typeStyle') : t('typeSubject')

  return (
    // B8 / P2-3: 我的页卡片复用公开库卡片基底（封面优先 3:4 tile + 左上黑纱
    // 类型徽标），主按钮「去生成」在名字下，来源/可见性/删除全收进右上溢出
    // 菜单，两页网格读作同一套视觉语言。
    <article className="flex min-w-0 flex-col">
      <LoraCoverTile
        onClick={() => setDetailOpen(true)}
        interactiveLabel={asset.name}
        coverUrl={asset.coverImageUrl}
        alt={asset.name}
        fallbackIcon={<TypeIcon className="size-6" aria-hidden />}
        badgeLabel={typeLabel}
        badgeIcon={<TypeIcon className="size-3" aria-hidden />}
        topRight={
          hasMenu ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <MediaTileMoreTrigger label={t('assetActionsLabel')} />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-48">
                {sourceUrl ? (
                  <DropdownMenuItem asChild>
                    <a href={sourceUrl} target="_blank" rel="noreferrer">
                      <ExternalLink className="size-3.5" aria-hidden />
                      {t('assetActionOpenSource')}
                    </a>
                  </DropdownMenuItem>
                ) : null}
                {showVisibilityToggle ? (
                  <DropdownMenuItem
                    disabled={isToggling}
                    onSelect={(e) => {
                      e.preventDefault()
                      void handleVisibilityToggle(!asset.isPublic)
                    }}
                  >
                    {asset.isPublic ? (
                      <>
                        <Lock className="size-3.5" aria-hidden />
                        {t('assetActionMakePrivate')}
                      </>
                    ) : (
                      <>
                        <Globe2 className="size-3.5" aria-hidden />
                        {t('assetActionMakePublic')}
                      </>
                    )}
                  </DropdownMenuItem>
                ) : null}
                <DropdownMenuItem
                  onSelect={(e) => {
                    e.preventDefault()
                    void handleCopyCode()
                  }}
                >
                  <Copy className="size-3.5" aria-hidden />
                  {t('copyCode')}
                </DropdownMenuItem>
                {onUnfavorite ? (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      variant="destructive"
                      onSelect={(e) => {
                        e.preventDefault()
                        void onUnfavorite(asset.id)
                      }}
                    >
                      <Bookmark className="size-3.5" aria-hidden />
                      {t('unfavorite')}
                    </DropdownMenuItem>
                  </>
                ) : null}
                {canDelete ? (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      variant="destructive"
                      onSelect={(e) => {
                        e.preventDefault()
                        setDeleteConfirmOpen(true)
                      }}
                    >
                      <Trash2 className="size-3.5" aria-hidden />
                      {t('assetActionDelete')}
                    </DropdownMenuItem>
                  </>
                ) : null}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : undefined
        }
        overlay={
          recentlyTrained ? (
            // 7 天内训练完成的 trained 资产 —— 放底部左角，让位给顶部的
            // 类型徽标 + 操作菜单。
            <span className="pointer-events-none absolute bottom-2 left-2 inline-flex items-center gap-1 rounded-full bg-media-chip px-2 py-0.5 text-2xs text-on-media-chip shadow-media-action">
              <Sparkles weight="fill" className="size-2.5" aria-hidden />
              {t('recentlyTrainedBadge')}
            </span>
          ) : undefined
        }
      />

      <MediaTileCaption name={asset.name} meta={asset.triggerWord} />

      <div className="mt-2 min-w-0 space-y-1.5">
        <Button
          type="button"
          variant="secondary"
          size="sm"
          onClick={handleUse}
          className="touch-target-y w-full"
        >
          {alreadyInStack ? t('alreadyInUse') : t('use')}
        </Button>

        {/* 私有锁标（§5「自训卡保留私有锁标」）—— own asset 才显示公开/私有
            指示；实际切换走上面的溢出菜单。 */}
        {showVisibilityToggle ? (
          <div className="flex items-center gap-1 text-2xs text-muted-foreground">
            {asset.isPublic ? (
              <>
                <Globe2 className="size-3" aria-hidden />
                {t('public')}
              </>
            ) : (
              <>
                <Lock className="size-3" aria-hidden />
                {t('private')}
              </>
            )}
          </div>
        ) : null}
      </div>

      <LoraLibraryDetailDrawer
        open={detailOpen}
        onOpenChange={setDetailOpen}
        title={asset.name}
      >
        {detailOpen ? (
          <LoraAssetDetail asset={asset} onUse={handleUse} />
        ) : null}
      </LoraLibraryDetailDrawer>

      {canDelete ? (
        <ConfirmDialog
          open={deleteConfirmOpen}
          onOpenChange={setDeleteConfirmOpen}
          title={t('assetDeleteConfirmTitle')}
          description={t('assetDeleteConfirmDescription', { name: asset.name })}
          cancelLabel={t('assetDeleteConfirmCancel')}
          confirmLabel={t('assetDeleteConfirmAction')}
          onConfirm={() => void onDelete?.(asset.id)}
        />
      ) : null}
    </article>
  )
}

export { isRecentlyTrained }
