'use client'

import { useRef, type ComponentProps } from 'react'

import { useEdgeFade } from '@/hooks/use-edge-fade'
import { cn } from '@/lib/utils'

/**
 * 放不下就横着滑的一行（药丸、页签、切换条）：没滑到头时右缘淡出，⛔ 直着切断半颗。
 * 间距由宿主给；底色画在外面那一层，⛔ 画在这一行上（会跟着一起淡掉）。
 */
export function EdgeFadeRow({
  className,
  ...props
}: Omit<ComponentProps<'div'>, 'ref'>) {
  const ref = useRef<HTMLDivElement>(null)
  const fade = useEdgeFade(ref)
  return (
    <div
      ref={ref}
      className={cn(
        'scrollbar-none flex min-w-0 items-center overflow-x-auto',
        className,
        fade,
      )}
      {...props}
    />
  )
}
