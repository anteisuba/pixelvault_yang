import { AI_MODELS, getExecutionModelId } from '@/constants/models'
import { getVideoModelCapabilities } from '@/constants/video-model-capabilities'
import { readOutputVersions } from '@/lib/node-output-versions'
import type {
  NodeV4,
  NodeV4GenerationParams,
  NodeV4VideoData,
} from '@/types/node-workflow'

export type H3Continuation = NonNullable<
  NodeV4GenerationParams['h3Continuation']
>

export function isH3ContinuationActive(pin?: H3Continuation, now = Date.now()) {
  return !!pin && Date.parse(pin.expiresAt) > now
}

/** 从当前产物恢复规格。卡上的模型、画幅和分辨率可能已为下一次生成改过。 */
export function planH3Continuation(
  sourceNodeId: string,
  data: NodeV4VideoData,
) {
  const { h3Latents: meta, generationId } = data
  if (!meta) return null
  const modelId = [
    AI_MODELS.MINIMAX_H3_PRISM_RUNNER,
    AI_MODELS.MINIMAX_H3_OFFICIAL_RUNNER,
  ].find((id) => getExecutionModelId(id) === meta.checkpointId)
  if (!modelId) return null
  const { pass2Width, pass2Height } = meta
  // Runner 对齐 32 像素网格，实际宽高比与标称画幅略有差异。
  const ratios = getVideoModelCapabilities(modelId).supportedAspectRatios
  const distance = (ratio: string) => {
    const [w, h] = ratio.split(':').map(Number)
    return Math.abs(w / h - Number(pass2Width) / Number(pass2Height))
  }
  const aspectRatio =
    pass2Width && pass2Height && ratios?.length
      ? ratios.reduce((best, ratio) =>
          distance(ratio) < distance(best) ? ratio : best,
        )
      : undefined
  const dual = meta.mode !== 'pass1'
  const pin =
    generationId &&
    aspectRatio &&
    meta.pass1Width &&
    meta.pass1Height &&
    meta.pass1Key &&
    (!dual || meta.pass2Key)
      ? { sourceNodeId, generationId, expiresAt: meta.expiresAt }
      : undefined
  return {
    modelId,
    params: {
      resolution: dual ? '1080p' : '480p',
      ...(aspectRatio ? { aspectRatio } : {}),
      ...(pin && isH3ContinuationActive(pin) ? { h3Continuation: pin } : {}),
    },
  }
}

/** 找不到原版时必须停下，不能拿另一版的尾帧代替。 */
export function findH3ContinuationSource(
  nodes: readonly NodeV4[],
  pin: H3Continuation,
) {
  const source = nodes.find((item) => item.id === pin.sourceNodeId)
  if (source?.data.kind !== 'video') return null
  const version = readOutputVersions(source.data).find(
    (v) => v.generationId === pin.generationId,
  )
  return version
    ? { url: version.url, name: source.data.name ?? source.id }
    : null
}
