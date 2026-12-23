'use client'

import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { useTranslations } from 'next-intl'

import { ArrowDown } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { DURATION, EASE_STANDARD } from '@/constants/motion'

/**
 * 往上翻过之后浮在输入框上方的那颗「↓」：她还在写也不把人拽下去，要回到最新点它。
 * 零高的一行，⛔ 不占对话的地方。
 */
export function StudioOperatorJumpToLatest({
  visible,
  onJump,
}: {
  visible: boolean
  onJump: () => void
}) {
  const t = useTranslations('StudioOperator.streaming')
  const reduced = useReducedMotion()
  const hidden = reduced ? { opacity: 0 } : { opacity: 0, scale: 0.9, y: 4 }
  return (
    <div className="pointer-events-none relative z-10 h-0 shrink-0">
      <AnimatePresence initial={false}>
        {visible ? (
          <motion.div
            className="absolute inset-x-0 bottom-3 flex justify-center"
            initial={hidden}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={hidden}
            transition={{ duration: DURATION.fast, ease: EASE_STANDARD }}
          >
            <Button
              type="button"
              variant="secondary"
              size="icon-sm"
              aria-label={t('latest')}
              className="pointer-events-auto"
              onClick={onJump}
            >
              <ArrowDown />
            </Button>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  )
}
