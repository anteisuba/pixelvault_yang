'use client'

import { useEffect, useMemo, useState, useRef } from 'react'
import {
  AnimatePresence,
  motion,
  useReducedMotion,
  useIsPresent,
} from 'motion/react'
import { useTranslations } from 'next-intl'

import { DURATION, EASE_STANDARD } from '@/constants/motion'
import { STUDIO_OPERATOR_STREAMING } from '@/constants/studio-assistant-operator'
import { ChevronRight } from '@/components/icons'
import { Button } from '@/components/ui/button'
import {
  operatorThoughtSteps,
  type OperatorThoughtStep,
} from '@/lib/studio-operator-timeline'
import { scheduleFrame } from '@/lib/stream-text'
import { cn } from '@/lib/utils'

/** 一排短线最多画几道：想了十几步也只占一小截，多出的从左边挤掉。 */
const MAX_TRAIL_TICKS = 8

/**
 * 足迹那一排短线（10-27 ② 足迹）。`live` = 还在想：最后一道在呼吸，新的一道从左往右长出来；
 * 想完全部定灰。⚠ 减少动效：不长、不呼吸，直接是一排实线。
 */
export function ThoughtTrail({
  count,
  live,
}: {
  count: number
  live: boolean
}) {
  const reduceMotion = useReducedMotion()
  const shown = Math.min(count, MAX_TRAIL_TICKS)
  const offset = count - shown
  return (
    <span aria-hidden className="flex shrink-0 items-center gap-0.75">
      {Array.from({ length: shown }, (_, i) => {
        const now = live && i === shown - 1
        return (
          <motion.span
            key={offset + i}
            initial={live && !reduceMotion ? { scaleX: 0 } : false}
            animate={{ scaleX: 1 }}
            transition={{ duration: DURATION.base, ease: EASE_STANDARD }}
            className={cn(
              'block h-0.75 w-2.5 origin-left rounded-full',
              now
                ? 'bg-foreground animate-assistant-breathe motion-reduce:animate-none'
                : 'bg-muted-foreground',
            )}
          />
        )
      })}
    </span>
  )
}

/**
 * 从 `since` 起已等多少 ms（本地计时，同 `StudioOperatorThinkingRow` 头注）；`since` 缺席 = `null`。
 * ⚠ 合并那一行（`StudioOperatorToolGroup`）也用它：工具步之后那一跳在想时，秒数写在同一行上。
 */
export function useElapsedSince(
  since: number | undefined,
  paused = false,
): number | null {
  const [now, setNow] = useState(since ?? 0)
  useEffect(() => {
    if (since === undefined || paused) return
    const show = window.setTimeout(
      () => setNow(Date.now()),
      Math.max(0, since + STUDIO_OPERATOR_STREAMING.waitRevealMs - Date.now()),
    )
    const timer = setInterval(
      () => setNow(Date.now()),
      STUDIO_OPERATOR_STREAMING.thinkingTickMs,
    )
    return () => {
      clearInterval(timer)
      clearTimeout(show)
    }
  }, [since, paused])
  return since === undefined ? null : Math.max(0, now - since)
}

/**
 * 写出来的秒数 = **整轮已等多久**（11-19 真机：先「正在想… 20 秒」、搜完变「16 秒」—— 每段工具步后
 * 新挂的占位行从 0 数，看着在倒退）。`elapsed` 是这一段的（从 `since` 数），加上这一段之前这一轮
 * 已经过去的那截；`turnSince` 缺席（老条目）退回这一段的秒数。
 */
export function turnElapsedSeconds(
  elapsed: number | null,
  since: number | undefined,
  turnSince: number | undefined,
): number | null {
  if (elapsed === null) return null
  const before =
    since !== undefined && turnSince !== undefined
      ? Math.max(0, since - turnSince)
      : 0
  return Math.floor((elapsed + before) / 1000)
}

/**
 * 等第一个字时那枚小图案：一条三瓣玫瑰线，亮的一截沿线走。颜色取当前文字色，减少动效时画整条静止的。
 */
function Rose() {
  const ref = useRef<HTMLCanvasElement>(null)
  const reduced = useReducedMotion()
  useEffect(() => {
    const canvas = ref.current
    if (!canvas || typeof CanvasRenderingContext2D === 'undefined') return
    const density = Math.min(3, Math.max(2, Math.ceil(window.devicePixelRatio)))
    canvas.width = canvas.height = Math.round(
      canvas.getBoundingClientRect().width * density,
    )
    const brush = canvas.getContext('2d')
    if (!brush) return
    brush.scale(canvas.width / 64, canvas.height / 64)
    brush.lineCap = 'round'
    brush.lineJoin = 'round'
    const point = (t: number) => {
      const r = 26 * Math.cos(3 * t)
      return [32 + r * Math.cos(t), 32 + r * Math.sin(t)] as const
    }
    let cancel: (() => void) | undefined
    const draw = (time: number) => {
      brush.clearRect(0, 0, 64, 64)
      brush.strokeStyle = getComputedStyle(canvas).color
      brush.lineWidth = 2.4
      brush.globalAlpha = reduced ? 1 : 0.18
      brush.beginPath()
      for (let i = 0; i <= 180; i++) brush.lineTo(...point((i * Math.PI) / 180))
      brush.stroke()
      if (reduced) return
      const tail = time / 500 - 1.6
      for (let i = 1; i <= 80; i++) {
        const s = i / 80
        brush.globalAlpha = s ** 1.8
        brush.lineWidth = 0.4 + 7 * s ** 0.9
        brush.beginPath()
        brush.moveTo(...point(tail + (i - 1) * 0.02))
        brush.lineTo(...point(tail + i * 0.02))
        brush.stroke()
      }
      cancel = scheduleFrame(draw)
    }
    draw(performance.now())
    if (reduced) {
      const observer = new MutationObserver(() => draw(0))
      observer.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['class'],
      })
      return () => observer.disconnect()
    }
    return () => cancel?.()
  }, [reduced])
  return (
    <canvas
      ref={ref}
      aria-hidden="true"
      className="operator-rose shrink-0 text-foreground"
    />
  )
}

/**
 * **等回答时那一行**：先不画（`waitRevealMs`），之后玫瑰线 +「正在想…」+ 整轮已等秒数，太久多一句慢提示、
 * 再久给「换个更快的模型」。第一个字一到就淡出让位（`StudioOperatorMessageBody`）。
 */
export function StudioOperatorThinkingRow({
  since,
  turnSince,
  landing = false,
  onSwitchModel,
}: {
  /** 占位行挂上的那一刻（ms）。慢提示 / 换模型出口按它算。 */
  since?: number
  /** 这一轮开始的那一刻（ms）：写出来的秒数从它数（单调递增）。 */
  turnSince?: number
  /** 画布接力那一跳。 */
  landing?: boolean
  /**
   * 等太久（`thinkingSwitchModelMs`）时的出口：停下 + 换模型 + 原地重跑（宿主给）。缺席 = 不出。
   * ⚠ 落地那一跳不出：那时模型已经答完，等的是浏览器落表单。
   */
  onSwitchModel?: () => void
}) {
  const t = useTranslations('StudioOperator.streaming')
  /**
   * ⚠ 初值取 `since` 而不是 `Date.now()`：渲染期⛔ 不读时钟（同一份输入要画出同一行）。
   * 代价是重新挂载后最多晚半秒才露字 —— 比一次闪烁便宜。
   */
  const elapsed = useElapsedSince(since, !useIsPresent())
  const revealed =
    elapsed === null ||
    elapsed >=
      (landing
        ? STUDIO_OPERATOR_STREAMING.thinkingRevealMs
        : STUDIO_OPERATOR_STREAMING.waitRevealMs)
  /** ⛔ 不写「0 秒」：满一秒才报数。 */
  const seconds = turnElapsedSeconds(elapsed, since, turnSince) ?? 0
  const slow =
    elapsed !== null && elapsed >= STUDIO_OPERATOR_STREAMING.thinkingSlowMs
  const offerSwitch =
    onSwitchModel !== undefined &&
    !landing &&
    elapsed !== null &&
    elapsed >= STUDIO_OPERATOR_STREAMING.thinkingSwitchModelMs
  return (
    <div className="flex min-w-0 flex-col">
      <p
        data-testid="operator-message-pending"
        data-revealed={revealed ? 'true' : 'false'}
        {...(landing ? { 'data-phase': 'landing' } : {})}
        /* ⚠ 高度 = 一行正文高（`h-6`）：露字与第一个字到达时这一行都不跳。 */
        className="flex h-6 items-center gap-2 text-2xs"
      >
        {revealed ? (
          <span className="operator-wait inline-flex items-center gap-2">
            {landing ? (
              <span
                aria-hidden
                className="size-1.5 shrink-0 rounded-full bg-foreground animate-assistant-breathe motion-reduce:animate-none"
              />
            ) : (
              <Rose />
            )}
            <span className="assistant-shimmer-text">
              {landing ? t('landing') : t('thinking')}
            </span>
            {seconds > 0 ? (
              <span
                data-testid="operator-message-pending-seconds"
                className="tabular-nums text-muted-foreground"
              >
                {t('seconds', { count: seconds })}
              </span>
            ) : null}
          </span>
        ) : null}
      </p>
      {slow ? (
        <p
          data-testid="operator-message-slow"
          className="text-2xs leading-4 text-muted-foreground"
        >
          {t('slow')}
        </p>
      ) : null}
      {offerSwitch ? (
        <Button
          type="button"
          variant="secondary"
          size="sm"
          data-testid="operator-message-switch-model"
          onClick={onSwitchModel}
          className="mt-1.5 w-fit"
        >
          {t('switchModel')}
        </Button>
      ) : null}
    </div>
  )
}

/**
 * 想完之后那句「想了 N 秒」（§9.1：思考结束后变成回执）。
 * ⚠ 不到 `thinkingRevealMs` 又没有摘要的那一段⛔ 不画：那时用户什么都没看到过，回执是噪音。
 * ⭐ 有摘要（10-27）：前面留着那排短线，点开一步一行（小标题 + 一句），原地撑开 / 收回；
 *   没摘要的型号只是一句灰字，⛔ 不画点开什么都没有的展开键。
 */
export function StudioOperatorThoughtReceipt({
  thoughtMs,
  thinking,
}: {
  thoughtMs?: number
  thinking?: string
}) {
  const t = useTranslations('StudioOperator.streaming')
  const [open, setOpen] = useState(false)
  const reduceMotion = useReducedMotion()
  const steps = useMemo(
    () => (thinking ? operatorThoughtSteps(thinking) : []),
    [thinking],
  )
  const ms = thoughtMs ?? 0
  if (steps.length === 0 && ms < STUDIO_OPERATOR_STREAMING.thinkingRevealMs)
    return null
  const label = t('thought', { count: Math.round(ms / 1000) })
  if (steps.length === 0)
    return (
      <p
        data-testid="operator-message-thought"
        className="text-2xs leading-4 text-muted-foreground"
      >
        {label}
      </p>
    )
  return (
    <div data-testid="operator-message-thought" className="flex flex-col">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="touch-target-y flex h-8 w-fit items-center gap-2 rounded-sm text-2xs text-muted-foreground transition-colors duration-fast ease-standard hover:text-foreground focus-visible:outline-none focus-visible:shadow-focus"
      >
        <ThoughtTrail count={steps.length} live={false} />
        {label}
        <ChevronRight
          aria-hidden
          className={cn(
            'size-3 transition-transform duration-fast ease-standard motion-reduce:transition-none',
            open && 'rotate-90',
          )}
        />
      </button>
      <AnimatePresence initial={false}>
        {open ? (
          <motion.div
            key="steps"
            initial={
              reduceMotion ? false : { gridTemplateRows: '0fr', opacity: 0 }
            }
            animate={{ gridTemplateRows: '1fr', opacity: 1 }}
            exit={
              reduceMotion
                ? { opacity: 0 }
                : { gridTemplateRows: '0fr', opacity: 0 }
            }
            transition={{
              duration: reduceMotion ? 0 : DURATION.slow,
              ease: EASE_STANDARD,
            }}
            className="grid"
          >
            <ol
              data-testid="operator-message-thought-steps"
              className="min-h-0 overflow-hidden"
            >
              {steps.map((step, index) => (
                <ThoughtStepRow key={index} step={step} />
              ))}
            </ol>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  )
}

/** 展开后的一步：左边一道短线，小标题（深一档）+ 一句（灰）。 */
export function ThoughtStepRow({ step }: { step: OperatorThoughtStep }) {
  return (
    <li className="flex gap-2 py-1 text-2sm leading-reading first:pt-1.5">
      <span
        aria-hidden
        className="mt-2.5 block h-0.75 w-2.5 shrink-0 rounded-full bg-muted-foreground"
      />
      <span className="flex min-w-0 flex-col">
        <span className="font-semibold text-ink-2">{step.title}</span>
        {step.line ? (
          <span className="text-muted-foreground">{step.line}</span>
        ) : null}
      </span>
    </li>
  )
}
