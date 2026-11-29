'use client'

import * as Toolbar from '@radix-ui/react-toolbar'
import { useTranslations } from 'next-intl'

import { FileText } from '@/components/icons'
import { STUDIO_TEMPLATES_PANEL_ID } from '@/constants/studio'
import {
  studioColumnChipClass,
  studioColumnChipOpenClass,
  useStudioChipClasses,
} from '@/components/ui/chip'
import { cn } from '@/lib/utils'

/**
 * 「模板」：点一下在舞台上打开模板面板，再点一下收起（owner 2026-09-26 模板 C）。
 * ⛔ 不再是弹窗。两种宿主：底部输入框工具行（描边药丸，窄了收成图标）与竖排参数
 * 栏（幽灵丸，与旁边「剧本」同一种样子）。
 */
export function StudioTemplatesChip({
  open,
  onToggle,
  disabled,
  variant = 'default',
}: {
  open: boolean
  onToggle: () => void
  disabled?: boolean
  /** `micro` = 无框小图标键，用于 LoRA 左侧栏输入区底边浮条。 */
  variant?: 'default' | 'micro'
}) {
  const t = useTranslations('PromptLibrary')
  const chip = useStudioChipClasses()
  const isMicro = variant === 'micro'
  return (
    <Toolbar.Button
      type="button"
      disabled={disabled}
      aria-label={t('templatePicker')}
      title={t('templatePicker')}
      aria-expanded={open}
      aria-controls={open ? STUDIO_TEMPLATES_PANEL_ID : undefined}
      onClick={onToggle}
      className={
        isMicro
          ? cn(
              'touch-target relative inline-flex size-6.5 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors duration-fast ease-standard hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:shadow-focus disabled:pointer-events-none disabled:opacity-45',
              open && 'bg-fill-strong text-foreground',
            )
          : chip.look === 'outline'
            ? cn(chip.trigger, chip.compact, open && chip.open)
            : cn(studioColumnChipClass, open && studioColumnChipOpenClass)
      }
    >
      <FileText className={isMicro ? 'size-3.5' : 'size-4'} aria-hidden />
      <span className={isMicro ? 'sr-only' : chip.compactLabel}>
        {t('templatePicker')}
      </span>
    </Toolbar.Button>
  )
}
