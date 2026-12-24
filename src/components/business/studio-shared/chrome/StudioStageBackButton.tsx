'use client'

import { useTranslations } from 'next-intl'

import { ChevronLeft } from '@/components/icons'
import { Button } from '@/components/ui/button'

/**
 * 舞台面板的收起键：台上换出来的每一块都是这一颗、这一个词（「返回结果」），Esc 与它同义
 * （`use-stage-panel`）。`phone` = 手机标题左边那颗「‹」。
 */
export function StudioStageBackButton({
  onClick,
  disabled,
  phone = false,
}: {
  onClick: () => void
  disabled?: boolean
  phone?: boolean
}) {
  const label = useTranslations('StudioShell')('backToResults')
  return phone ? (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className="size-11"
    >
      <ChevronLeft aria-hidden />
    </Button>
  ) : (
    <Button
      type="button"
      variant="secondary"
      size="sm"
      disabled={disabled}
      onClick={onClick}
      className="shrink-0"
    >
      {label}
    </Button>
  )
}
