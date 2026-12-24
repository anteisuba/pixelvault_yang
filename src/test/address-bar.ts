import { useSyncExternalStore } from 'react'

/**
 * 假地址栏：用真的 `window.history`，照 Next 的规矩让 `useSearchParams` 跟着变 ——
 * 不带 `__NA` 的 `pushState / replaceState`、系统后退都算数。
 * 用法：`vi.mock('next/navigation', async () => (await import('@/test/address-bar')).nextNavigation)`，
 * 每条用例前 `openAddress('/library/lora')`。
 */
const listeners = new Set<() => void>()
const notify = () => listeners.forEach((listener) => listener())

for (const method of ['pushState', 'replaceState'] as const) {
  const original = window.history[method].bind(window.history)
  window.history[method] = (data: { __NA?: boolean } | null, unused, url) => {
    original(data, unused, url)
    if (!data?.__NA) notify()
  }
}
window.addEventListener('popstate', notify)

let cached = { search: '', params: new URLSearchParams() }
function readParams() {
  const { search } = window.location
  if (cached.search !== search) {
    cached = { search, params: new URLSearchParams(search) }
  }
  return cached.params
}

export function openAddress(path: string) {
  window.history.replaceState(null, '', path)
}

export const nextNavigation = {
  useSearchParams: () =>
    useSyncExternalStore((listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    }, readParams),
}
