'use client'

import type { ReactNode } from 'react'

import { ChevronRight, Plus } from '@/components/icons'
import { Switch } from '@/components/ui/switch'
import { cn } from '@/lib/utils'

/** 桌面「＋」菜单的外框：每个台和助手一样宽、一样的边。 */
export const studioAddMenuContentClass = 'w-64 p-1.5'

/** 「＋」本身：菜单开着就转成 ×。 */
export function StudioAddMenuPlus({ open }: { open: boolean }) {
  return (
    <Plus
      aria-hidden
      className={cn(
        'size-4 shrink-0 transition-transform duration-fast ease-standard motion-reduce:transition-none',
        open && 'rotate-45',
      )}
    />
  )
}

/**
 * 「＋」菜单里的一行 —— 每个台和助手、上半截（挂图）与下半截（模板 / 角色…）都是这一副：
 * 图标 · 名字 ……… 现状。`bench` = 桌面浮层的紧凑行；不带 = 手机抽屉里带图标底块的大行。
 */
export function StudioAddMenuItem({
  icon,
  label,
  detail,
  bench,
  onClick,
  disabled,
  pushes,
  testId,
}: {
  icon: ReactNode
  label: string
  detail?: string
  bench: boolean
  onClick: () => void
  disabled?: boolean
  /** 点下去是在菜单里推进一页（带 ›），不是收起菜单去别处。 */
  pushes?: boolean
  testId: string
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      data-testid={testId}
      className={cn(
        'touch-target-y flex w-full items-center text-left text-2sm text-foreground transition-colors duration-fast ease-standard hover:tint-hover active:bg-muted focus-visible:outline-none focus-visible:shadow-focus disabled:pointer-events-none disabled:opacity-45',
        bench
          ? 'min-h-9 gap-2.5 rounded-md px-2.5 coarse:min-h-11'
          : 'min-h-12 gap-3 rounded-12 px-1.5',
      )}
    >
      <span
        className={cn(
          'grid shrink-0 place-items-center text-ink-2 [&>svg]:size-4.25',
          !bench && 'size-8 rounded-md bg-muted',
        )}
        aria-hidden
      >
        {icon}
      </span>
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {detail ? (
        <span className="max-w-40 truncate text-2xs tabular-nums text-muted-foreground">
          {detail}
        </span>
      ) : null}
      {pushes ? (
        <ChevronRight
          className="size-4 shrink-0 text-muted-foreground"
          aria-hidden
        />
      ) : null}
    </button>
  )
}

/** 菜单里两段之间的细线。 */
export function StudioAddMenuDivider() {
  return <div className="mx-1 my-1 border-t border-border" aria-hidden />
}

/** 抽屉里的一行开关：点整行都算（`label` 包着右边那颗 `Switch`）。 */
export function StudioAddMenuToggle({
  icon,
  label,
  hint,
  checked,
  onChange,
  disabled,
  testId,
}: {
  icon: ReactNode
  label: string
  hint?: string
  checked: boolean
  onChange: (next: boolean) => void
  disabled?: boolean
  testId: string
}) {
  return (
    <label className="flex min-h-12 w-full items-center gap-3 rounded-12 px-1.5 py-1.25 text-left text-2sm text-foreground transition-colors duration-fast ease-standard hover:tint-hover active:bg-muted has-disabled:pointer-events-none has-disabled:opacity-45">
      <span
        className="grid size-8 shrink-0 place-items-center rounded-md bg-muted text-ink-2"
        aria-hidden
      >
        {icon}
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate">{label}</span>
        {hint ? (
          <span className="text-2xs text-muted-foreground">{hint}</span>
        ) : null}
      </span>
      <Switch
        checked={checked}
        onCheckedChange={onChange}
        disabled={disabled}
        data-testid={testId}
        // 整行已经变淡，拨子不再淡第二次。
        className="disabled:opacity-100"
      />
    </label>
  )
}
