import {
  fetchCdnFile,
  saveFileToPhotos,
  shouldSaveToPhotos,
} from '@/lib/save-to-photos'

/**
 * 浏览器里直接存下一个文件（服务端代下失败、或没登录时的退路）。文件在 CDN 上（跨域），
 * 浏览器不认链接上的 `download`：先把字节取下来再存，取不到才新开一页。
 */
export async function triggerDirectAssetDownload(
  url: string,
  fileName: string,
): Promise<void> {
  const file = await fetchCdnFile(url, fileName)
  if (file && shouldSaveToPhotos(fileName) && (await saveFileToPhotos(file)))
    return
  const link = document.createElement('a')
  const objectUrl = file ? URL.createObjectURL(file) : null
  link.href = objectUrl ?? url
  link.download = fileName
  if (!objectUrl) {
    link.target = '_blank'
    link.rel = 'noopener noreferrer'
  }
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  if (objectUrl) URL.revokeObjectURL(objectUrl)
}

/** 新标签页打开原图；被拦下就在当前页打开。 */
export function openExternalAsset(url: string) {
  const openedWindow = window.open(url, '_blank')
  if (openedWindow) {
    openedWindow.opener = null
    return
  }
  window.location.assign(url)
}
