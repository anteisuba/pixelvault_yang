'use client'

import { useEffect, useState } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { useTranslations } from 'next-intl'
import { Progress as ProgressPrimitive } from 'radix-ui'

import { AlertTriangle, Check, Clock, RotateCcw } from '@/components/icons'
import {
  DURATION,
  EASE_IN,
  EASE_STANDARD,
  SPRING,
  TRAINING_CELLS,
} from '@/constants/motion'
import type { LoraTrainingRecord } from '@/types'
import { Button } from '@/components/ui/button'
import { RollingNumber } from '@/components/ui/rolling-number'
import { Spinner } from '@/components/ui/spinner'
import { cn } from '@/lib/utils'

export interface TrainingStatusCardProps {
  job: LoraTrainingRecord
  /** FAILED 卡：把该任务的名字/触发词/类型回填进表单（图片得重传）。 */
  onRestoreConfig: (job: LoraTrainingRecord) => void
  /** FAILED 卡：不回填，只收起这张卡（历史列表里仍留着）。 */
  onDismiss: () => void
  className?: string
}

/** 已用时长的刷新节拍：分钟粒度的展示不需要秒级心跳。 */
const ELAPSED_TICK_MS = 30_000

/**
 * CD 训练状态矩阵里「提交之后」的三态卡：排队中 / 训练中 / 失败。
 *
 * 完成态由 CompletionCelebration 承担（白卡 + 绿勾），空态由 EmptyState 承担，
 * 组建/提交摘要由表单本身 + SubmitSummaryCard 承担 —— 这张卡只补上原先缺的
 * 中间三态：以前它们只在右栏历史列表里显示成一行小徽章，主列没有任何「我的
 * 任务正在跑」的存在感。
 *
 * ⚠ 与 CD 稿的两处出入（都是数据决定的，不伪造）：
 *   - CD 写「步 {trainStep} / 1200」。LoraTrainingRecord 只有 0–1 的 progress，
 *     没有步数/总步数字段，所以这里只出百分比 + 已用时长。
 *   - CD 的失败卡给了「重试」。DB 里 trainingImageKeys 还在，但客户端记录不带
 *     它、也没有 retry 端点，一键重试目前只能是假按钮；因此失败卡给的是
 *     「回到配置」（回填名字/触发词/类型）+ 文案说清图片要重传。
 */
export function TrainingStatusCard({
  job,
  onRestoreConfig,
  onDismiss,
  className,
}: TrainingStatusCardProps) {
  const t = useTranslations('LoraTraining')
  const reducedMotion = useReducedMotion()
  const isFailed = job.status === 'FAILED'
  /** 刚训练完：宿主让这张卡多留一拍，进度条收成 ✓ 再交给完成仪式卡。 */
  const isDone = job.status === 'COMPLETED'
  const isTraining = job.status === 'TRAINING' || isDone
  const elapsedMin = useElapsedMinutes(job.createdAt, isFailed || isDone)
  // DB 里 progress 是 0–1 的 Float；进度条要 0–100。
  const pct = isDone
    ? 100
    : Math.max(0, Math.min(100, Math.round((job.progress ?? 0) * 100)))

  return (
    <motion.section
      role="status"
      aria-live="polite"
      initial={{ opacity: 0, y: reducedMotion ? 0 : -4 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{
        opacity: 0,
        transition: { duration: DURATION.fast, ease: EASE_STANDARD },
      }}
      transition={{ duration: DURATION.base, ease: EASE_STANDARD }}
      // 柔影白卡；状态色只给图标和一句话，⛔ 整块染色（ui-spec §3.1）。
      className={cn('rounded-20 bg-card p-4 shadow-card', className)}
    >
      <div className="flex items-start gap-3">
        <span
          className={cn(
            'mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-full',
            isFailed
              ? 'bg-status-risk-surface text-status-risk'
              : 'bg-muted text-foreground',
          )}
        >
          {isFailed ? (
            <AlertTriangle className="size-4" aria-hidden />
          ) : isTraining ? (
            <Spinner className="size-4" aria-hidden />
          ) : (
            <Clock className="size-4" aria-hidden />
          )}
        </span>

        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex items-baseline gap-2">
            <h3 className="text-2sm font-semibold text-foreground">
              {isFailed
                ? t('statusCardFailedTitle')
                : isTraining
                  ? t('statusCardTrainingTitle')
                  : t('statusCardQueuedTitle')}
            </h3>
            {isTraining ? (
              <span className="inline-flex font-mono text-2xs tabular-nums text-muted-foreground">
                <RollingNumber value={pct} />%
              </span>
            ) : null}
          </div>

          <p className="text-2xs text-muted-foreground">
            {job.triggerWord ? `${job.name} · ${job.triggerWord}` : job.name}
          </p>

          {isTraining ? (
            <div className="space-y-1 pt-1">
              <TrainingCellBar pct={pct} done={isDone} />
              <p className="text-2xs text-muted-foreground">
                {t('statusCardElapsed', { min: elapsedMin })}
              </p>
            </div>
          ) : null}

          <p className="pt-0.5 text-2xs leading-relaxed text-muted-foreground">
            {isFailed
              ? (job.errorMessage ?? t('statusCardFailedBody'))
              : isTraining
                ? t('statusCardTrainingBody')
                : t('statusCardQueuedBody')}
          </p>

          {isFailed ? (
            <>
              <p className="text-2xs leading-relaxed text-muted-foreground">
                {t('statusCardFailedRetryHint')}
              </p>
              <div className="flex flex-wrap items-center gap-2 pt-2">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => onRestoreConfig(job)}
                >
                  <RotateCcw aria-hidden />
                  {t('statusCardRestore')}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={onDismiss}
                >
                  {t('statusCardDismiss')}
                </Button>
              </div>
            </>
          ) : null}
        </div>
      </div>
    </motion.section>
  )
}

/**
 * 训练进度条（动效样片 AE，owner 2026-10-08）：一条拆成 `TRAINING_CELLS.count` 格，
 * 进度每跨过一格，那一格由左往右 `SPRING.slot` 填满（只动 `scaleX`）；训练完整条
 * 先收拢（`duration-base` + `ease-in`），收完再从中间顶出一颗 ✓ —— 同一时刻只有一样在动。
 *
 * ⚠ 一格 = 总进度的 1/N，⛔ 不是训练步数：记录里只有 0–1 的 progress，没有步数字段
 * （见上方卡头注释），不编步数。读屏照旧读 `progressbar` 的百分比。
 * `prefers-reduced-motion` 下格子直接变色、✓ 直接出现。
 */
function TrainingCellBar({ pct, done }: { pct: number; done: boolean }) {
  const reducedMotion = useReducedMotion()
  const filled = Math.floor((pct / 100) * TRAINING_CELLS.count)
  const instant = { duration: 0 }
  return (
    <div className="flex h-5 items-center">
      <AnimatePresence mode="wait" initial={false}>
        {done ? (
          <motion.span
            key="done"
            data-testid="training-cells-done"
            initial={
              reducedMotion
                ? false
                : { scale: TRAINING_CELLS.checkFrom, opacity: 0 }
            }
            animate={{ scale: 1, opacity: 1 }}
            transition={reducedMotion ? instant : SPRING.slot}
            className="grid size-5 place-items-center rounded-full bg-primary text-primary-foreground"
          >
            <Check weight="bold" className="size-3" aria-hidden />
          </motion.span>
        ) : (
          <motion.div
            key="bar"
            className="w-full origin-left"
            exit={
              reducedMotion
                ? { opacity: 0, transition: instant }
                : {
                    scaleX: 0,
                    opacity: 0,
                    transition: { duration: DURATION.base, ease: EASE_IN },
                  }
            }
          >
            <ProgressPrimitive.Root
              data-slot="progress"
              value={pct}
              max={100}
              className="flex h-1.5 w-full gap-0.5"
            >
              {Array.from({ length: TRAINING_CELLS.count }, (_, index) => (
                <span
                  key={index}
                  data-filled={index < filled || undefined}
                  className="relative h-full flex-1 overflow-hidden rounded-full bg-primary/15"
                >
                  <motion.span
                    className="absolute inset-0 origin-left rounded-full bg-primary"
                    initial={false}
                    animate={{ scaleX: index < filled ? 1 : 0 }}
                    transition={reducedMotion ? instant : SPRING.slot}
                  />
                </span>
              ))}
            </ProgressPrimitive.Root>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}

/**
 * 从任务创建时刻算已用分钟数。`frozen` 时（失败/终态）不再起定时器 —— 终态卡
 * 上的时长没有继续走的意义，也省掉一个常驻 interval。
 */
function useElapsedMinutes(createdAt: Date | string, frozen: boolean) {
  const started = new Date(createdAt).getTime()
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    if (frozen) return
    const id = setInterval(() => setNow(Date.now()), ELAPSED_TICK_MS)
    return () => clearInterval(id)
  }, [frozen])

  if (!Number.isFinite(started)) return 0
  return Math.max(0, Math.floor((now - started) / 60_000))
}
