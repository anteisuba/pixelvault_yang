/**
 * 浮层在浏览器历史里压的那些层（`useBackToClose` 的底账）。单独成文件是因为换页的入口
 * （`@/i18n/navigation` 的 `useRouter`）也要用，那一份服务端组件也会引。
 */

interface Layer {
  close: () => void
}

const OVERLAY_STATE_KEY = '__pvOverlay'

/** 开着的层，最上面的在末尾。 */
const layers: Layer[] = []
/** 历史里实际压着几层；与 `layers` 的差由 `syncHistory` 补。 */
let entries = 0
/** 自己退的那一下还没落地：它的 popstate ⛔ 再关别的层。 */
let returning = false
let scheduled = false
let listening = false

function topIsOverlayEntry() {
  const state = window.history.state as Record<string, unknown> | null
  return state?.[OVERLAY_STATE_KEY] === true
}

/**
 * 把历史补到与 `layers` 一样多层。⛔ 开一层就 push、关一层就 back 各走各的 —— 同一拍里
 * 一层关掉、另一层打开时（手机「＋」→ 素材库），`back()` 还没落地，会把新压的那层也退掉，
 * 再按返回就离开了整页。先记账，这一拍完了一次补齐；自己退的那下没落地就等它。
 */
function syncHistory() {
  scheduled = false
  if (returning) return
  while (entries < layers.length) {
    entries += 1
    window.history.pushState(
      { ...(window.history.state as object | null), [OVERLAY_STATE_KEY]: true },
      '',
    )
  }
  const extra = entries - layers.length
  if (extra === 0) return
  entries = layers.length
  // 顶上已经不是浮层压的那一层（页面自己又写了历史）：留着，⛔ 退错。
  if (!topIsOverlayEntry()) return
  returning = true
  window.history.go(-extra)
}

function scheduleSync() {
  if (scheduled) return
  scheduled = true
  queueMicrotask(syncHistory)
}

function onPopState() {
  if (returning) {
    returning = false
    syncHistory()
    return
  }
  entries = Math.max(0, entries - 1)
  layers.pop()?.close()
}

/**
 * 要换页了：放掉所有层，关的时候不再退历史。⛔ 让浮层自己退掉那一层 —— 退是异步的，会和
 * 换页的 push 打架，把用户留在原页（画廊里点「做同款」没反应，2026-12-25）。
 * 历史里留一层空的，按一下返回就过。
 */
export function releaseOverlayLayers() {
  layers.length = 0
  entries = 0
  returning = false
}

/** 点了站内链接 = 要换页；开新标签页、下载不算，浮层还开着。 */
function onLinkClick(event: MouseEvent) {
  if (layers.length === 0 || event.defaultPrevented) return
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
  const anchor =
    event.target instanceof Element ? event.target.closest('a[href]') : null
  if (!(anchor instanceof HTMLAnchorElement)) return
  if (anchor.target && anchor.target !== '_self') return
  if (anchor.hasAttribute('download')) return
  if (anchor.origin !== window.location.origin) return
  releaseOverlayLayers()
}

function ensureListener() {
  if (listening) return
  listening = true
  window.addEventListener('popstate', onPopState)
  document.addEventListener('click', onLinkClick, true)
}

/** 压一层；返回的函数 = 用界面关掉时把这一层退回去。 */
export function pushOverlayLayer(close: () => void): () => void {
  ensureListener()
  const layer: Layer = { close }
  layers.push(layer)
  scheduleSync()
  return () => {
    const index = layers.indexOf(layer)
    // 已被返回弹掉，或换页时放掉了：什么都不用做。
    if (index === -1) return
    layers.splice(index, 1)
    scheduleSync()
  }
}
