'use client'

import type { ReactNode } from 'react'
import { useState } from 'react'
import { ChevronUp, Sparkles } from '@/components/icons'
import { useTranslations } from 'next-intl'

import { LORA_TRAINING } from '@/constants/config'
import { Button } from '@/components/ui/button'
import {
  Drawer,
  DrawerContent,
  DrawerTitle,
  DrawerTrigger,
} from '@/components/ui/drawer'

export interface MobileTrainingSheetProps {
  /** Form + history content rendered inside the sheet. */
  children: ReactNode
}

/**
 * Mobile bottom-sheet wrapper for the training form. Desktop never
 * renders this. The trigger is a fixed key at the bottom of the viewport so
 * the user always has a clear way to open the form, even after scrolling
 * through history.
 *
 * Snap points come from LORA_TRAINING.MOBILE_SNAP_POINTS — default to
 * 0.4 (preview the form, the rest of the page still visible) and 0.95
 * (full-height when typing). Drag-down, the scrim and the system back
 * gesture all close it (`ui/drawer`).
 */
export function MobileTrainingSheet({ children }: MobileTrainingSheetProps) {
  const t = useTranslations('LoraTraining')
  const snapPoints = LORA_TRAINING.MOBILE_SNAP_POINTS
  const [snap, setSnap] = useState<number | string | null>(snapPoints[0] ?? 0.4)

  return (
    <Drawer
      snapPoints={[...snapPoints]}
      activeSnapPoint={snap}
      setActiveSnapPoint={setSnap}
    >
      <DrawerTrigger asChild>
        <Button
          type="button"
          size="lg"
          className="fixed left-1/2 z-30 -translate-x-1/2 shadow-bar coarse:h-11"
          style={{
            bottom:
              'calc(1rem + var(--keyboard-safe-area-bottom, 0px) + var(--keyboard-inset, 0px))',
          }}
        >
          <Sparkles aria-hidden />
          {t('mobileSheetTrigger')}
          <ChevronUp aria-hidden />
        </Button>
      </DrawerTrigger>
      <DrawerContent
        aria-describedby={undefined}
        className="h-full max-h-none"
        style={{
          maxHeight: 'calc(100svh - var(--keyboard-inset, 0px) - 0.75rem)',
        }}
      >
        <DrawerTitle className="sr-only">
          {t('mobileSheetAriaLabel')}
        </DrawerTitle>
        <div
          className="flex-1 overflow-y-auto px-4 pt-4"
          style={{
            // 最高一档停在 95%：底下那 5% 在屏外，留出来「开始训练」才不被切。
            paddingBottom:
              'calc(max(var(--keyboard-safe-area-bottom, 0px), 1.5rem) + 5svh)',
          }}
        >
          {children}
        </div>
      </DrawerContent>
    </Drawer>
  )
}
