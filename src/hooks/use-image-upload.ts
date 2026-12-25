'use client'

import { useState, useCallback, useRef, useMemo, useLayoutEffect } from 'react'

import { useTranslations } from 'next-intl'
import { toast } from 'sonner'

import { CLIENT_UPLOAD_MAX_BYTES } from '@/constants/uploads'
import { STUDIO_GENERATION_DRAG_MIME } from '@/constants/studio'
import { uploadImageFileAPI } from '@/lib/api-client'
import { getApiErrorMessage } from '@/lib/api-error-message'
import { prepareImageUpload } from '@/lib/prepare-image-upload'
import { gateNonRasterInput } from '@/lib/svg-to-png-request'
import { useStableDragState } from '@/hooks/use-stable-drag-state'

/**
 * One reference image in the upload store.
 *
 * - `disabledReason: null` → currently usable; included in `referenceImages`
 *   and sent to generation.
 * - `disabledReason: 'over_limit'` → the active model accepts reference
 *   images, but this entry sits beyond the model's max. Kept in state so
 *   switching back to a higher-capacity model restores it as enabled.
 * - `disabledReason: 'unsupported'` → the active model takes no reference
 *   images at all. Same preservation contract.
 *
 * Both disabled states are surfaced via `referenceEntries` for the UI to
 * render greyed-out thumbnails — generation code only ever sees the enabled
 * urls through `referenceImages` / `referenceImage`.
 */
export interface ReferenceImageEntry {
  url: string
  disabledReason: 'over_limit' | 'unsupported' | null
}

interface UseImageUploadReturn {
  /** First enabled reference image (back-compat for single-image adapters) */
  referenceImage: string | undefined
  setReferenceImage: (image: string | undefined) => void
  /** All enabled reference image urls (multi-image adapters) */
  referenceImages: string[]
  /** Full state including disabled entries — for UI rendering only. */
  referenceEntries: ReadonlyArray<ReferenceImageEntry>
  addReferenceImage: (image: string) => void
  /**
   * Remove an entry by its index in `referenceEntries`. The UI iterates that
   * list directly so its `idx` lines up here; callers that only have
   * `referenceImages` would need to translate first.
   */
  removeReferenceImage: (index: number) => void
  /**
   * 把第 `index` 槽的图换成 `image`，**位置不动**。
   *
   * 编辑参考图的落点（`references/pages/studio-image-edit.md` §6，owner
   * 2026-08-18 拍板「就地替换该槽位」）：用户的意图是「把要参考的这张改好再拿
   * 去生成」，不是「多一张参考图」——所以既不是 `addReferenceImage`，也不是
   * 先删后加（那会让它掉到队尾、并且在 3 槽满时被判 `over_limit`）。
   */
  replaceReferenceImage: (index: number, image: string) => void
  clearAllImages: () => void
  /**
   * Add a reference image from an http(s) URL. Stores the URL as-is — the
   * server-side LLM/provider pipeline handles both `data:` and `http(s)`
   * inputs, so we no longer fetch + base64 the asset on the client.
   */
  addFromUrl: (url: string) => Promise<void>
  /**
   * Update the active model's reference-image capacity.
   * - `max <= 0` → all entries flip to `unsupported`.
   * - `max > 0` → first `max` entries stay enabled, rest become `over_limit`.
   *
   * No entry is ever removed: state is rebuilt by toggling `disabledReason`
   * so switching back to a higher-capacity model restores them automatically.
   */
  setMaxImages: (max: number) => void
  /** 当前容量上限（`Infinity` = 未配置/不限）。素材选择器用它算剩余容量。 */
  maxImages: number
  isDragging: boolean
  setIsDragging: (dragging: boolean) => void
  fileInputRef: React.RefObject<HTMLInputElement | null>
  handleFileChange: (file: File) => Promise<void>
  /**
   * 一次传几张（文件框多选 / 拖进来）：一张一张传，顺序跟着选的走。放不下的那几张不传、
   * 说一声；还在路上的也占名额。
   */
  uploadFiles: (files: readonly File[]) => Promise<void>
  handleDrop: (e: React.DragEvent<HTMLDivElement>) => Promise<void>
  handleDragEnter: (e: React.DragEvent<Element>) => void
  handleDragOver: (e: React.DragEvent<Element>) => void
  handleDragLeave: (e: React.DragEvent<Element>) => void
  openFilePicker: () => void
  handleInputChange: (e: React.ChangeEvent<HTMLInputElement>) => Promise<void>
  clearImage: () => void
  /** True while a local file is being compressed + uploaded to R2. */
  isUploading: boolean
  /** 还有几张在路上 —— 输入框里那一排按它画转圈的占位格。 */
  uploadingCount: number
}

function computeDisabledReason(
  idx: number,
  max: number,
): ReferenceImageEntry['disabledReason'] {
  if (max <= 0) return 'unsupported'
  if (idx >= max) return 'over_limit'
  return null
}

/**
 * Shared hook for image upload via file picker or drag-and-drop.
 *
 * Internally stores `ReferenceImageEntry[]` so we can preserve images across
 * model switches and just toggle a `disabledReason` flag. Externally the
 * legacy `referenceImages: string[]` getter still exists for downstream
 * generation code — it's now derived (enabled entries only).
 */
export function useImageUpload(options?: {
  onReferencesRemoved?: (index?: number) => void
  scopeKey?: string
}): UseImageUploadReturn {
  const onReferencesRemoved = options?.onReferencesRemoved
  const scopeKey = options?.scopeKey
  const uploadScope = useMemo(() => Symbol(scopeKey), [scopeKey])
  const activeUploadScope = useRef<symbol | null>(uploadScope)
  useLayoutEffect(() => {
    activeUploadScope.current = uploadScope
    return () => {
      activeUploadScope.current = null
    }
  }, [uploadScope])
  const isUploadScopeCurrent = useCallback(
    () => activeUploadScope.current === uploadScope,
    [uploadScope],
  )
  const [referenceEntries, setReferenceEntries] = useState<
    ReferenceImageEntry[]
  >([])
  const {
    isDragging,
    setDragging,
    resetDragging,
    handleDragEnter,
    handleDragOver,
    handleDragLeave,
  } = useStableDragState()
  const fileInputRef = useRef<HTMLInputElement>(null)
  // "Unlimited until configured" — protects first-mount additions from
  // getting auto-disabled before StudioDockPanelArea runs its effect.
  const maxImagesRef = useRef<number>(Infinity)
  /**
   * 同一个容量的**可渲染副本** —— ref 改了不会触发重渲染，而素材选择器要拿
   * 「剩余容量」当 `maxSelection`（`docs/references/pages/assets.md` §8.3：
   * 追加语义的入口一律多选，并把剩余容量传下去）。
   */
  const [maxImages, setMaxImagesState] = useState<number>(Infinity)
  const [uploading, setUploading] = useState<{
    scope: symbol
    count: number
  } | null>(null)
  const uploadingCount = uploading?.scope === uploadScope ? uploading.count : 0
  const isUploading = uploadingCount > 0
  const t = useTranslations('ImageUpload')
  const tErrors = useTranslations('Errors')

  const referenceImages = useMemo(
    () =>
      referenceEntries
        .filter((entry) => entry.disabledReason === null)
        .map((entry) => entry.url),
    [referenceEntries],
  )
  const referenceImage = referenceImages[0] as string | undefined

  const setMaxImages = useCallback((max: number) => {
    maxImagesRef.current = max
    setMaxImagesState(max)
    setReferenceEntries((prev) => {
      const recomputed = prev.map((entry, idx) => {
        const reason = computeDisabledReason(idx, max)
        return entry.disabledReason === reason
          ? entry
          : { ...entry, disabledReason: reason }
      })
      // Bail out when no entry's reason actually changed — avoids a re-render
      // cascade through the studio dock on every unrelated state change.
      const changed = recomputed.some((entry, idx) => entry !== prev[idx])
      return changed ? recomputed : prev
    })
  }, [])

  /**
   * 往参考图槽位里加一条。
   *
   * ⚠ **契约：只收 http(s) URL，不收 `data:` base64。** 参考图随生成请求进
   * JSON body，一张 3.4MB 的图 base64 后就能把 body 顶到 Vercel Serverless 的
   * 4.5MB 硬上限 —— 平台层直接 413，响应不是 JSON，用户只看得到一句
   * `Failed with status 413`。2026-08-24 真机撞到过：`ReferenceImageChip` 的
   * 上传按钮自己 `readAsDataURL` 绕过了 `uploadLocalFile`。
   * → 本地文件一律走 `handleFileChange` / `uploadFiles`（压缩 + multipart
   *   → R2 URL）；已有的 http(s) URL 走 `addFromUrl`。
   */
  const addReferenceImage = useCallback((image: string) => {
    // 参考图只吃静态位图：SVG 先转 PNG、GIF 先取首帧，转好的那张落进槽位
    // （取消就什么都不落）。
    if (gateNonRasterInput({ url: image }, (png) => addReferenceImage(png.url)))
      return
    setReferenceEntries((prev) => {
      const max = maxImagesRef.current
      if (prev.some((entry) => entry.url === image)) return prev
      const newIdx = prev.length
      return [
        ...prev,
        {
          url: image,
          disabledReason: computeDisabledReason(newIdx, max),
        },
      ]
    })
  }, [])

  const removeReferenceImage = useCallback(
    (index: number) => {
      if (index < 0 || index >= referenceEntries.length) return
      onReferencesRemoved?.(index)
      setReferenceEntries((prev) => {
        if (index < 0 || index >= prev.length) return prev
        const next = prev.filter((_, i) => i !== index)
        // Indexes shift after removal — recompute so a previously over_limit
        // entry can graduate to enabled.
        const max = maxImagesRef.current
        return next.map((entry, idx) => {
          const reason = computeDisabledReason(idx, max)
          return entry.disabledReason === reason
            ? entry
            : { ...entry, disabledReason: reason }
        })
      })
    },
    [onReferencesRemoved, referenceEntries.length],
  )

  const replaceReferenceImage = useCallback((index: number, image: string) => {
    if (
      gateNonRasterInput({ url: image }, (png) =>
        replaceReferenceImage(index, png.url),
      )
    )
      return
    setReferenceEntries((prev) => {
      if (index < 0 || index >= prev.length) return prev
      if (prev[index].url === image) return prev
      // 槽位没动，所以 `disabledReason` 也不用重算 —— 它只由 index 与容量决定。
      return prev.map((entry, i) =>
        i === index ? { ...entry, url: image } : entry,
      )
    })
  }, [])

  const addFromUrl = useCallback(
    async (url: string) => {
      // Pass-through: keep the http(s) URL. Previously we downloaded the
      // asset and re-encoded it as a PNG data URL, which dominated the
      // "use as reference" interaction time and bloated request payloads.
      // The server already normalizes both forms, so the client doesn't
      // need to materialize the bytes anymore.
      if (!url) return
      const max = maxImagesRef.current
      if (Number.isFinite(max) && max > 0 && referenceEntries.length >= max) {
        toast.error(t('limitReached', { max }))
        return
      }
      addReferenceImage(url)
    },
    [addReferenceImage, referenceEntries.length, t],
  )

  const clearAllImages = useCallback(() => {
    onReferencesRemoved?.()
    setReferenceEntries([])
    if (fileInputRef.current) {
      fileInputRef.current.value = ''
    }
  }, [onReferencesRemoved])

  // Legacy setter — replaces all entries with a single one (or clears).
  const setReferenceImage = useCallback(
    (image: string | undefined) => {
      if (
        image &&
        gateNonRasterInput({ url: image }, (png) => setReferenceImage(png.url))
      )
        return
      onReferencesRemoved?.()
      if (!image) {
        setReferenceEntries([])
        return
      }
      setReferenceEntries([
        {
          url: image,
          disabledReason: computeDisabledReason(0, maxImagesRef.current),
        },
      ])
    },
    [onReferencesRemoved],
  )

  // Local files upload via multipart/form-data (raw bytes, no base64) and come
  // back as an http(s) R2 URL — never inlined as a multi-MB data URL in a
  // generate request body. prepareImageUpload only squeezes files over the cap,
  // so normal images keep full quality. Mirrors the node-editor / image-edit
  // upload path.
  const uploadLocalFile = useCallback(
    async (file: File) => {
      try {
        const maxMb = String(CLIENT_UPLOAD_MAX_BYTES / 1024 / 1024)
        const prepared = await prepareImageUpload(file, {
          maxBytes: CLIENT_UPLOAD_MAX_BYTES,
          messages: {
            compressing: t('compressing'),
            compressed: ({ from, to }) => t('compressed', { from, to }),
            gifTooLarge: t('gifTooLarge', { maxMb }),
            tooLarge: t('tooLarge', { maxMb }),
          },
        })
        if (!prepared) return // prepareImageUpload already toasted the reason
        if (!isUploadScopeCurrent()) return
        const response = await uploadImageFileAPI(prepared)
        if (!isUploadScopeCurrent()) return
        if (response.success && response.data?.generation.url) {
          addReferenceImage(response.data.generation.url)
        } else {
          toast.error(getApiErrorMessage(tErrors, response, t('uploadFailed')))
        }
      } catch {
        if (isUploadScopeCurrent()) toast.error(t('uploadFailed'))
      }
    },
    [t, tErrors, addReferenceImage, isUploadScopeCurrent],
  )

  const uploadFiles = useCallback(
    async (files: readonly File[]) => {
      if (!isUploadScopeCurrent()) return
      const pictures = files.filter((file) => file.type.startsWith('image/'))
      if (pictures.length === 0) return
      const max = maxImagesRef.current
      const room =
        Number.isFinite(max) && max > 0
          ? Math.max(0, max - referenceEntries.length - uploadingCount)
          : pictures.length
      const accepted = pictures.slice(0, room)
      if (accepted.length < pictures.length)
        toast.error(t('limitReached', { max }))
      if (accepted.length === 0) return

      setUploading((current) => ({
        scope: uploadScope,
        count:
          (current?.scope === uploadScope ? current.count : 0) +
          accepted.length,
      }))
      for (const file of accepted) {
        // 换了台 / 换了人：剩下的不传，那边的计数也不归这一批管。
        if (!isUploadScopeCurrent()) return
        await uploadLocalFile(file)
        setUploading((current) =>
          current?.scope !== uploadScope
            ? current
            : current.count > 1
              ? { ...current, count: current.count - 1 }
              : null,
        )
      }
    },
    [
      isUploadScopeCurrent,
      referenceEntries.length,
      t,
      uploadLocalFile,
      uploadScope,
      uploadingCount,
    ],
  )

  const handleFileChange = useCallback(
    (file: File) => uploadFiles([file]),
    [uploadFiles],
  )

  const handleDrop = useCallback(
    async (e: React.DragEvent<HTMLDivElement>) => {
      if (!isUploadScopeCurrent()) return
      e.preventDefault()
      resetDragging()

      // Handle studio gallery image drops (drag from gallery → reference)
      if (e.dataTransfer.types.includes(STUDIO_GENERATION_DRAG_MIME)) {
        const studioRef = e.dataTransfer.getData(STUDIO_GENERATION_DRAG_MIME)
        if (studioRef) {
          try {
            const { url } = JSON.parse(studioRef) as { url: string }
            if (url) await addFromUrl(url)
          } catch {
            // Ignore invalid data
          }
        }
        return
      }

      // Support dropping multiple local files
      await uploadFiles(Array.from(e.dataTransfer.files))
    },
    [isUploadScopeCurrent, uploadFiles, addFromUrl, resetDragging],
  )

  const openFilePicker = useCallback(() => {
    fileInputRef.current?.click()
  }, [])

  const handleInputChange = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      if (!isUploadScopeCurrent()) return
      const files = e.target.files
      if (!files) return
      await uploadFiles(Array.from(files))
      // Reset input so the same file can be selected again
      if (isUploadScopeCurrent() && fileInputRef.current) {
        fileInputRef.current.value = ''
      }
    },
    [isUploadScopeCurrent, uploadFiles],
  )

  // Legacy clear — clears all images
  const clearImage = clearAllImages

  return {
    referenceImage,
    setReferenceImage,
    referenceImages,
    referenceEntries,
    addReferenceImage,
    removeReferenceImage,
    replaceReferenceImage,
    clearAllImages,
    addFromUrl,
    setMaxImages,
    maxImages,
    isDragging,
    setIsDragging: setDragging,
    fileInputRef,
    handleFileChange,
    uploadFiles,
    handleDrop,
    handleDragEnter,
    handleDragOver,
    handleDragLeave,
    openFilePicker,
    handleInputChange,
    clearImage,
    isUploading,
    uploadingCount,
  }
}
