'use client'

import { useCallback, useRef, useState } from 'react'
import { useAuth } from '@clerk/nextjs'
import { useTranslations } from 'next-intl'
import { toast } from 'sonner'

import { downloadRemoteAsset } from '@/lib/api-client'
import { getApiErrorMessage } from '@/lib/api-error-message'
import { triggerDirectAssetDownload } from '@/lib/asset-links'
import { fileExtensionForMime } from '@/lib/svg-image'
import type { GenerationRecord } from '@/types'

type DownloadableWork = Pick<GenerationRecord, 'id' | 'url' | 'mimeType'>

/**
 * 下载一件作品：登录了走下载接口；没登录（公开作品谁都能存）从 CDN 直接取，⛔ 让人先登录。
 * 真的开始下载了返回 `true`。
 */
export function useDownloadWork() {
  const t = useTranslations('ImageDetail')
  const tErrors = useTranslations('Errors')
  const { isSignedIn } = useAuth()
  const [isDownloading, setIsDownloading] = useState(false)
  const busyRef = useRef(false)

  const download = useCallback(
    async (work: DownloadableWork) => {
      if (busyRef.current) return false
      busyRef.current = true
      setIsDownloading(true)
      const fileName = `antei-${work.id.slice(0, 8)}.${fileExtensionForMime(work.mimeType)}`
      try {
        if (isSignedIn) {
          const result = await downloadRemoteAsset(work.url, fileName)
          if (result.success) return true
          toast.error(getApiErrorMessage(tErrors, result, t('downloadFailed')))
        }
        await triggerDirectAssetDownload(work.url, fileName)
        return true
      } finally {
        busyRef.current = false
        setIsDownloading(false)
      }
    },
    [isSignedIn, t, tErrors],
  )

  return { download, isDownloading }
}
