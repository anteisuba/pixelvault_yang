'use client'

import { useMemo, useState } from 'react'
import { Check, ChevronDown } from '@/components/icons'

import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import {
  ResponsiveMenu,
  ResponsiveMenuContent,
  ResponsiveMenuItem,
  ResponsiveMenuTrigger,
} from '@/components/ui/responsive-menu'
import { LIBRARY_PILL_CLASS } from '@/components/ui/library-kit'
import { cn } from '@/lib/utils'

// 库 B 那一行的药丸（lora-library.md §3 · ui-spec §9）：触发器就是 `LIBRARY_PILL_CLASS`，与
// `LibraryPillSelect` 同一副长相。⚠ 没并进 `LibraryPillSelect`：底模候选几十个、要能检索
//（`searchable` → Command），而且这里没动过写格子名、动过写选中项（`changed`），`LibraryPillSelect`
// 永远写当前值。分级 / 来源候选少：不开搜索框，菜单就是各库共用的 `ResponsiveMenu`；底模那张
// 多一条搜索，长相跟它对齐（圆角、行高、勾在右）。⛔ 排序不走这里，用 `LibraryPillSelect`。

interface LoraLibraryFilterOption<T extends string> {
  value: T
  label: string
}

interface LoraLibraryFilterComboboxProps<T extends string> {
  /** 没动过时药丸上写的那个名字（「底模」）。 */
  label: string
  /** 触发器的 aria-label（含当前值由内部拼接）。 */
  ariaLabel: string
  value: T
  options: readonly LoraLibraryFilterOption<T>[]
  onChange: (value: T) => void
  /** 底模候选多，开检索框；类型候选少，关。 */
  searchable?: boolean
  searchPlaceholder?: string
  emptyText?: string
  /** 当前值不是默认那一档（画成「改过」：浅灰底 + 写选中的那一项）。 */
  changed?: boolean
}

export function LoraLibraryFilterCombobox<T extends string>({
  label,
  ariaLabel,
  value,
  options,
  onChange,
  searchable = false,
  searchPlaceholder,
  emptyText,
  changed = false,
}: LoraLibraryFilterComboboxProps<T>) {
  const [open, setOpen] = useState(false)
  const currentLabel = useMemo(
    () => options.find((option) => option.value === value)?.label ?? '',
    [options, value],
  )

  const trigger = (
    <button
      type="button"
      aria-label={`${ariaLabel}：${currentLabel}`}
      className={cn(
        LIBRARY_PILL_CLASS,
        'whitespace-nowrap',
        changed && 'bg-fill-strong',
      )}
    >
      {/* 药丸（ui-spec §9）：没动过写这一格的名字，动过写选中的那一项。 */}
      <span className="max-w-40 truncate">
        {changed ? currentLabel : label}
      </span>
      <ChevronDown
        className={cn(
          'transition-transform duration-base ease-standard',
          open && 'rotate-180',
        )}
        aria-hidden
      />
    </button>
  )

  if (!searchable) {
    return (
      <ResponsiveMenu modal={false} open={open} onOpenChange={setOpen}>
        <ResponsiveMenuTrigger asChild>{trigger}</ResponsiveMenuTrigger>
        <ResponsiveMenuContent
          align="start"
          label={ariaLabel}
          className="min-w-40"
        >
          {options.map((option) => (
            <ResponsiveMenuItem
              key={option.value}
              onSelect={() => onChange(option.value)}
            >
              {option.label}
              {option.value === value ? (
                <Check className="ml-auto size-4" aria-hidden />
              ) : null}
            </ResponsiveMenuItem>
          ))}
        </ResponsiveMenuContent>
      </ResponsiveMenu>
    )
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent
        align="start"
        collisionPadding={12}
        className="w-52 max-w-(--radix-popover-content-available-width) p-0 max-md:rounded-2xl"
      >
        {/* 打开时高亮停在当前那一项（带 ✓ 的那一行），⛔ 让 cmdk 挑第一行。 */}
        <Command defaultValue={currentLabel} className="max-md:rounded-2xl">
          <CommandInput placeholder={searchPlaceholder} />
          <CommandList>
            <CommandEmpty>{emptyText}</CommandEmpty>
            <CommandGroup>
              {options.map((option) => (
                <CommandItem
                  key={option.value}
                  // cmdk 按 `value` 筛，所以给看得见的那几个字。
                  value={option.label}
                  onSelect={() => {
                    onChange(option.value)
                    setOpen(false)
                  }}
                  className="max-md:h-11 max-md:rounded-xl max-md:px-3 max-md:text-md"
                >
                  <span className="min-w-0 flex-1 truncate">
                    {option.label}
                  </span>
                  {option.value === value ? (
                    <Check className="size-4" aria-hidden />
                  ) : null}
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}
