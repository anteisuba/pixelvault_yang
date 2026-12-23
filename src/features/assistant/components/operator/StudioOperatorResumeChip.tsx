'use client'

import { useTranslations } from 'next-intl'

import { Button } from '@/components/ui/button'

/** 续跑那一档（§3.6）—— 形态与 checkpoint 薄卡上那一颗逐字同源。 */
export interface StudioOperatorRoundResume {
  /** 1 起数，写在按钮上。 */
  stepNumber: number
  /** 挂掉的那一步说了什么；`undefined` = 不是挂的（刷新 / 被 ⏹ 掐掉）。 */
  failedReason?: string
  onResume(): void
}

/**
 * **「从第 N 步继续」**（§3.6）—— 挂在一轮末尾。
 *
 * ⭐ 它原先挂在「本轮记录」那一行下面；记录整行不再显示之后（owner 2026-09-24：
 * 「没什么有用的信息」），只剩这一颗按钮留在原位。失败那句原因写在按钮前面：先读为什么。
 */
export function StudioOperatorResumeChip({
  resume,
}: {
  resume: StudioOperatorRoundResume
}) {
  const t = useTranslations('StudioOperator.resume')
  return (
    <div className="mt-1 flex flex-wrap items-center gap-2">
      {resume.failedReason ? (
        <span
          data-testid="operator-round-resume-reason"
          className="min-w-0 text-2xs text-muted-foreground"
          title={resume.failedReason}
        >
          {t('failed', { reason: resume.failedReason })}
        </span>
      ) : null}
      <Button
        type="button"
        variant="secondary"
        size="sm"
        data-testid="operator-round-resume"
        data-step={resume.stepNumber}
        onClick={resume.onResume}
      >
        {t('continue', { step: resume.stepNumber })}
      </Button>
    </div>
  )
}
