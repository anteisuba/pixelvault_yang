import {
  MAX_VIDEO_LORAS,
  type H3LoraPass,
  type VideoLora,
  type VideoLoraMount,
} from '@/types/video-lora'

export function videoLoraInputs(
  mounts: readonly VideoLoraMount[],
): VideoLora[] {
  return mounts.map(({ url, scale, pass }) => ({
    url,
    ...(scale === undefined ? {} : { scale }),
    ...(pass ? { pass } : {}),
  }))
}

export function videoLoraName(item: VideoLoraMount): string {
  if (item.name?.trim()) return item.name.trim()
  try {
    const last = new URL(item.url).pathname.split('/').pop() ?? ''
    return decodeURIComponent(last).replace(/\.safetensors$/i, '') || 'LoRA'
  } catch {
    return 'LoRA'
  }
}

export function describeVideoLoras(items: readonly VideoLoraMount[]) {
  return items
    .map(
      (item) =>
        videoLoraName(item) +
        ' [' +
        (item.pass ?? 'both') +
        '] ×' +
        (item.scale ?? 1),
    )
    .join(', ')
}

type Asset = Pick<VideoLoraMount, 'url' | 'name'>
type Edit =
  | { action: 'add'; asset: Asset; pass?: H3LoraPass; weight?: number }
  | {
      action: 'replace'
      index: number
      asset: Asset
      pass?: H3LoraPass
      weight?: number
    }
  | { action: 'weight'; index: number; weight: number; pass?: H3LoraPass }
  | { action: 'remove'; index: number; pass?: H3LoraPass }
  | { action: 'scope'; index: number; pass: H3LoraPass }

/** 一条全程挂载只改其中一轮时，原位拆成两条。先验证最终栈再整体提交。 */
export function editVideoLoras(
  mounts: readonly VideoLoraMount[],
  edit: Edit,
):
  | { ok: true; items: VideoLoraMount[] }
  | { ok: false; reason: 'limit' | 'duplicate' | 'missing' | 'weight' } {
  if (
    'weight' in edit &&
    edit.weight !== undefined &&
    (!Number.isFinite(edit.weight) || edit.weight < 0 || edit.weight > 2)
  )
    return { ok: false, reason: 'weight' }
  const items = [...mounts]
  if (edit.action === 'add') {
    items.push({
      ...edit.asset,
      scale: edit.weight ?? 1,
      pass: edit.pass ?? 'both',
    })
  } else {
    const current = items[edit.index]
    if (!current) return { ok: false, reason: 'missing' }
    const original = current.pass ?? 'both'
    if (edit.action === 'scope') {
      items[edit.index] = { ...current, pass: edit.pass }
    } else {
      const pass = edit.pass ?? original
      if (original !== 'both' && original !== pass)
        return { ok: false, reason: 'missing' }
      const next: VideoLoraMount[] =
        edit.action === 'remove'
          ? []
          : [
              {
                ...(edit.action === 'replace' ? edit.asset : current),
                scale: edit.weight ?? current.scale ?? 1,
                pass,
              },
            ]
      if (original === 'both' && pass !== 'both') {
        const other: VideoLoraMount = {
          ...current,
          pass: pass === 'pass1' ? 'pass2' : 'pass1',
        }
        if (pass === 'pass1') next.push(other)
        else next.unshift(other)
      }
      items.splice(edit.index, 1, ...next)
    }
  }
  if (items.length > MAX_VIDEO_LORAS) return { ok: false, reason: 'limit' }
  if (
    items.some((item, index) =>
      items
        .slice(0, index)
        .some(
          (prior) =>
            item.url === prior.url &&
            ((item.pass ?? 'both') === 'both' ||
              (prior.pass ?? 'both') === 'both' ||
              item.pass === prior.pass),
        ),
    )
  )
    return { ok: false, reason: 'duplicate' }
  return { ok: true, items }
}
