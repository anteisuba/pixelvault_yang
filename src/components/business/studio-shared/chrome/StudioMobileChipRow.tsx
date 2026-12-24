import type { ComponentProps } from 'react'

import { EdgeFadeRow } from '@/components/ui/edge-fade-row'
import { cn } from '@/lib/utils'

/** 手机输入卡里那一行可横滑的按键（`＋ · 模型 · 规格 · …`），各台同一行。间距由宿主给。 */
export function StudioMobileChipRow({
  className,
  ...props
}: ComponentProps<typeof EdgeFadeRow>) {
  return (
    <EdgeFadeRow
      className={cn('studio-mobile-chip-row', className)}
      {...props}
    />
  )
}
