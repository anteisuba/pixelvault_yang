/**
 * 公开桶里能存哪些类型。桶挂在 `cdn.` 子域上，和本站是同一个站点：存进一份浏览器会当
 * 网页执行的文件，等于让它用我们的名义跑脚本。
 *
 * ⛔ 只按名单放行，别改成「挡掉 `text/html`」：XHTML、XML、SVG 和任何 `…+xml` 都能跑脚本。
 * 模型画的 SVG 走 worker 单独那条路（清洗 + 强制下载，见 `svg-image.ts`），不从这里进。
 *
 * ⚠ 本文件被 worker（`workers/execution`）按相对路径直接引用 —— ⛔ 不要加 `@/`
 * 别名导入或任何 Node 依赖。
 */
const STORABLE_MIME_TYPE =
  /^(?:image\/(?:png|jpe?g|webp|gif|avif|bmp|tiff|heic|heif)|(?:audio|video)\/[a-z0-9.-]+|model\/(?:gltf-binary|gltf\+json|obj|stl)|application\/(?:json|zip|ogg|octet-stream)|binary\/octet-stream)$/

function essenceOf(mimeType: string): string {
  return mimeType.split(';')[0].trim().toLowerCase()
}

export function isStorableMimeType(
  mimeType: string | null | undefined,
): mimeType is string {
  return !!mimeType && STORABLE_MIME_TYPE.test(essenceOf(mimeType))
}

/** 去掉参数后的类型；不在名单里就抛。 */
export function storableMimeType(mimeType: string): string {
  if (!isStorableMimeType(mimeType)) {
    throw new Error(
      `Unsupported file type: ${essenceOf(mimeType) || 'unknown'}`,
    )
  }
  return essenceOf(mimeType)
}

/**
 * 服务商报回来的类型：在名单里就用，不在就按产物种类算。钱已经花了，⛔ 因为一个类型
 * 写错就判失败，也 ⛔ 照抄。
 */
export function storableMimeTypeOr(
  reported: string | null | undefined,
  fallback: string,
): string {
  return isStorableMimeType(reported) ? essenceOf(reported) : fallback
}
