'use client'

import { useState } from 'react'
import { useLocale, useTranslations } from 'next-intl'
import { toast } from 'sonner'

import {
  ROUTES,
  galleryGenerationPath,
  studioRemixPath,
} from '@/constants/routes'
import { useRouter } from '@/i18n/navigation'
import {
  deleteGenerationAPI,
  downloadRemoteAsset,
  setAudioCoverAPI,
  setGenerationVisibility,
  setLikeAPI,
} from '@/lib/api-client'
import { getApiErrorMessage } from '@/lib/api-error-message'
import { fileExtensionForMime } from '@/lib/svg-image'
import { studioArrivalBench } from '@/lib/studio-arrival'
import { runUndoableAction } from '@/lib/undoable-action'
import {
  openExternalAsset,
  triggerDirectAssetDownload,
} from '@/lib/asset-links'
import type { GenerationRecord } from '@/types'
import { useErrorText } from '@/hooks/use-error-text'

export type AssetPublishScope = 'private' | 'asset' | 'assetAndPrompt'

/** 发布菜单为什么开着：点了「发布」，还是私密的作品点了「复制链接」（得先公开）。 */
export type AssetPublishMenuReason = 'publish' | 'share'

interface UseAssetDetailActionsOptions {
  generation: GenerationRecord
  /** 做同款 / 删除之后怎么离开这一层：查看器关上，整页退回素材库。 */
  onLeave?: (reason: 'remix' | 'delete') => void
  /** 删除落库之后（素材页据此把这一张从大河里拿掉、刷新计数）。 */
  onDeleted?: (id: string) => void
  /**
   * 给了 = 删除可撤销（owner 2026-10-08「提示与弹窗」第 2 题）：`onDeleted` 立刻把这一张
   * 拿掉，底部黑条挂「撤销」5 秒，过了才真的落库；点撤销 / 落库失败都用它把这一张放回去。
   * 不给（整页 `/assets/<id>`，没有列表可放回）= 立刻删，删成了再离开。
   */
  onRestored?: (generation: GenerationRecord) => void
  /** 发布 / 收藏 / 封面落库之后（大河跟着改这一张）。 */
  onUpdated?: (id: string, patch: Partial<GenerationRecord>) => void
}

function getDownloadTarget(generation: GenerationRecord): string {
  if (generation.outputType === 'MODEL_3D' && generation.modelUrl) {
    return generation.modelUrl
  }
  return generation.url
}

function getAssetFileName(generation: GenerationRecord): string {
  if (generation.outputType === 'MODEL_3D' && generation.modelUrl) {
    return `antei-${generation.id.slice(0, 8)}.glb`
  }
  const ext = fileExtensionForMime(generation.mimeType)
  return `antei-${generation.id.slice(0, 8)}.${ext}`
}

/**
 * 一张素材的全部动作 —— 就地查看器（桌面、手机）与 `/assets/<id>` 整页共用这一份
 *（pages/assets.md §3「详情」，界面是 `AssetRecipe`），⛔ 各写一套。
 */
export function useAssetDetailActions({
  generation,
  onLeave,
  onDeleted,
  onRestored,
  onUpdated,
}: UseAssetDetailActionsOptions) {
  const t = useTranslations('AssetsPage')
  const tFeedback = useTranslations('Feedback')
  const tErrors = useTranslations('Errors')
  const errText = useErrorText()
  const locale = useLocale()
  const router = useRouter()
  const [isDeleting, setIsDeleting] = useState(false)
  const [isPublishing, setIsPublishing] = useState(false)
  const [isFavoriting, setIsFavoriting] = useState(false)
  const [isDownloading, setIsDownloading] = useState(false)
  const [publishMenu, setPublishMenu] = useState<{
    open: boolean
    /** 关上的那一下还照这个理由画着，字不跳。 */
    reason: AssetPublishMenuReason
  }>({ open: false, reason: 'publish' })
  const [isSettingCover, setIsSettingCover] = useState(false)
  const [coverPickerOpen, setCoverPickerOpen] = useState(false)

  const currentPublishScope: AssetPublishScope = !generation.isPublic
    ? 'private'
    : generation.isPromptPublic
      ? 'assetAndPrompt'
      : 'asset'

  /**
   * 做同款 = 带着 `?remix=<id>` 去这件作品那一台（按型号挑台：NAI 的图去标签台），由那一台
   * 取回整份配方（`features/studio/hooks/use-studio-arrival.ts`；配音间自己接）。
   * 3D 台用 `?gen=<id>` 打开现成的 GLB（3D 不是可重混的来源）。
   */
  const remix = () => {
    router.push(
      generation.outputType === 'MODEL_3D'
        ? `${ROUTES.STUDIO_3D}?gen=${encodeURIComponent(generation.id)}`
        : studioRemixPath(
            studioArrivalBench(generation.outputType, generation.model),
            generation.id,
          ),
    )
    onLeave?.('remix')
  }

  const remove = async () => {
    if (isDeleting) return
    const generationId = generation.id
    if (onRestored) {
      const removed = generation
      onLeave?.('delete')
      runUndoableAction({
        message: t('detailDeleted'),
        undoLabel: tFeedback('undo'),
        apply: () => onDeleted?.(generationId),
        undo: () => onRestored(removed),
        commit: async () => {
          try {
            const response = await deleteGenerationAPI(generationId)
            if (response.success) return
            toast.error(errText.api(response, t('detailDeleteFailed')))
          } catch {
            toast.error(t('detailDeleteFailed'))
          }
          onRestored(removed)
        },
      })
      return
    }
    setIsDeleting(true)
    try {
      const response = await deleteGenerationAPI(generationId)
      if (response.success) {
        toast.success(t('detailDeleted'))
        onDeleted?.(generationId)
        // 删成了才离开：先走的话，素材库拉列表时这一张还在；没删成就留在原地。
        onLeave?.('delete')
      } else {
        toast.error(errText.api(response, t('detailDeleteFailed')))
      }
    } catch {
      toast.error(t('detailDeleteFailed'))
    } finally {
      setIsDeleting(false)
    }
  }

  const openPublishMenu = (reason: AssetPublishMenuReason = 'publish') =>
    setPublishMenu({ open: true, reason })
  const closePublishMenu = () =>
    setPublishMenu((current) => ({ ...current, open: false }))

  /**
   * 复制分享链接：画廊里的公开地址（没登录的人也打得开）。⛔ `/assets/<id>` —— 那是只有本人
   * 能看的整页，发出去对方先撞登录、再撞 404。私密的作品还没有这个地址，调用方先
   * `openPublishMenu('share')`。成功返回 `true`（结果由调用方说：键上或菜单关了之后的黑条）。
   */
  const copyLink = async (): Promise<boolean> => {
    try {
      await navigator.clipboard.writeText(
        `${window.location.origin}/${locale}${galleryGenerationPath(generation.id)}`,
      )
      return true
    } catch {
      toast.error(t('detailCopyLinkFailed'))
      return false
    }
  }

  const applyPublishScope = async (scope: AssetPublishScope) => {
    if (isPublishing || scope === currentPublishScope) return
    const values =
      scope === 'private'
        ? { isPublic: false, isPromptPublic: false }
        : scope === 'asset'
          ? { isPublic: true, isPromptPublic: false }
          : { isPublic: true, isPromptPublic: true }

    setIsPublishing(true)
    try {
      const response = await setGenerationVisibility(generation.id, values)
      if (response.success && response.data) {
        onUpdated?.(generation.id, {
          isPublic: response.data.isPublic,
          isPromptPublic: response.data.isPromptPublic,
        })
        if (!response.data.isPublic) {
          toast.success(t('detailUnpublished'))
          return
        }
        // 发出来多半就是要给人看：链接在这条上现拿（点这一下才算用户手势，Safari 才让写剪贴板）。
        toast.success(t('detailPublished'), {
          action: {
            label: t('detailCopyLink'),
            onClick: () => {
              void copyLink().then((copied) => {
                if (copied) toast.success(t('detailLinkCopied'))
              })
            },
          },
        })
      } else {
        // 带 i18nKey 的（公开闸拦下）说人话，其余仍是原来那句。
        toast.error(
          getApiErrorMessage(tErrors, response, t('detailPublishFailed')),
        )
      }
    } catch {
      toast.error(t('detailPublishFailed'))
    } finally {
      setIsPublishing(false)
    }
  }

  /**
   * 收藏 / 取消收藏。成功返回新状态的那句结果（调用方写在键上，ui-defaults §7.1），
   * 失败照旧底部黑条红点、返回 `null`。
   */
  const toggleFavorite = async (): Promise<string | null> => {
    if (isFavoriting) return null
    setIsFavoriting(true)
    try {
      const response = await setLikeAPI(generation.id, !generation.isLiked)
      if (response.success && response.data) {
        onUpdated?.(generation.id, {
          isLiked: response.data.liked,
          likeCount: response.data.likeCount,
        })
        return response.data.liked
          ? t('detailFavorited')
          : t('detailUnfavorited')
      }
      toast.error(errText.api(response, t('detailFavoriteFailed')))
      return null
    } finally {
      setIsFavoriting(false)
    }
  }

  /** 存成模板：弹通用「存成模板」框（owner 11-01：所有入口都弹框，默认全勾）。 */
  const [recipeDialogOpen, setRecipeDialogOpen] = useState(false)
  const saveRecipe = () => setRecipeDialogOpen(true)

  /** 开始下载了返回 `true`（调用方在键上写「✓ 已开始下载」）。 */
  const download = async (): Promise<boolean> => {
    if (isDownloading) return false
    const downloadUrl = getDownloadTarget(generation)
    const fileName = getAssetFileName(generation)
    setIsDownloading(true)
    try {
      const response = await downloadRemoteAsset(downloadUrl, fileName)
      if (!response.success) {
        toast.error(
          getApiErrorMessage(tErrors, response, t('detailDownloadFailed')),
        )
        await triggerDirectAssetDownload(downloadUrl, fileName)
      }
      return true
    } finally {
      setIsDownloading(false)
    }
  }

  const openOriginal = () => openExternalAsset(getDownloadTarget(generation))

  const applyCover = async (coverImageUrl: string) => {
    if (isSettingCover) return
    setCoverPickerOpen(false)
    setIsSettingCover(true)
    try {
      const response = await setAudioCoverAPI(generation.id, coverImageUrl)
      if (response.success) {
        // Cover is stored in previewUrl, which the asset browser reads back.
        onUpdated?.(generation.id, { previewUrl: coverImageUrl })
        toast.success(t('detailCoverSet'))
      } else {
        toast.error(errText.api(response, t('detailCoverSetFailed')))
      }
    } catch {
      toast.error(t('detailCoverSetFailed'))
    } finally {
      setIsSettingCover(false)
    }
  }

  return {
    remix,
    remove,
    isDeleting,
    currentPublishScope,
    publishMenu,
    openPublishMenu,
    closePublishMenu,
    applyPublishScope,
    isPublishing,
    toggleFavorite,
    isFavoriting,
    saveRecipe,
    recipeDialogOpen,
    setRecipeDialogOpen,
    download,
    isDownloading,
    copyLink,
    openOriginal,
    coverPickerOpen,
    setCoverPickerOpen,
    applyCover,
    isSettingCover,
  }
}

export type AssetDetailActions = ReturnType<typeof useAssetDetailActions>
