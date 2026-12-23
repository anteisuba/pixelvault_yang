/**
 * 查看器右栏的三种键（素材页 · 画廊共用；ui-spec §9「按钮」「图标键」）：
 * 白药丸、32 的白圆图标键（`raise` + `soft`），小键是灰底小药丸。触屏命中区补到 44（`touch-target`），长相不变。
 */
export const VIEWER_OUTLINE_PILL =
  'touch-target-y inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full bg-raise px-3 text-2sm text-foreground shadow-soft transition-colors duration-fast ease-linear hover:tint-hover focus-visible:outline-none focus-visible:shadow-focus disabled:pointer-events-none disabled:opacity-50'
export const VIEWER_OUTLINE_ICON =
  'touch-target grid size-8 shrink-0 place-items-center rounded-full bg-raise text-ink-2 shadow-soft transition-colors duration-fast ease-linear hover:tint-hover hover:text-foreground focus-visible:outline-none focus-visible:shadow-focus disabled:pointer-events-none disabled:opacity-50'
export const VIEWER_SMALL_PILL =
  'touch-target-y inline-flex h-8 items-center gap-1.5 rounded-full bg-muted px-3 text-2sm text-ink-2 transition-colors duration-fast ease-linear hover:tint-hover hover:text-foreground focus-visible:outline-none focus-visible:shadow-focus'
