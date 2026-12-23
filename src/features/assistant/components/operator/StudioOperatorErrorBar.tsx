'use client'

/**
 * 失败那一条 —— **三段**（owner 2026-09-20 真机第 1 条，原话「我甚至不知道为什么
 * 出错」）。
 *
 * ── 为什么从一行字长成三段 ──────────────────────────────────────
 * 此前这里只有第一段：一句按 `errorCode` 取的三语文案。而**说不出分类**的那一族
 * 失败（非 `GenerationError`）全部压成同一句「助手没能完成这次请求」——
 * 用户看不出原因，我们也没有任何一根线能把他那一次和日志里那一条对上。
 *
 *  ① **一句人话** —— 阶梯照旧：操作员自己的码 → `getGenerationErrorMessage`
 *     → 原文；走不到就是「内部错误」（`error.internal`）。
 *  ② **`traceId`** —— 服务端日志里同一个八位短码。它存在的全部意义就是被念出来
 *     / 截图 / 粘过来，所以走等宽槽（`ui-defaults.md §1`：机器串）。
 *  ③ **「复制详情」** —— 一次点击把短码、那句人话与（非生产环境才有的）原始
 *     message 一起进剪贴板。⛔ 不做「展开更多」：要的人是要把它发出来，不是要在
 *     面板里读它。
 *
 * ⚠ **`detail` 只在非生产环境出现**，而判据在**服务端**（成帧器按 `NODE_ENV`
 * 决定下不下发，见 `lib/assistant-operator-stream.ts`）。这里 ⛔ 不自己判环境：
 * 客户端的 `NODE_ENV` 与服务端的是两份，判两遍必然有一天说两句不一样的话。
 * ⚠ 生产环境**永远看不到 stack** —— 帧里根本没有那一项。
 */

import { useTranslations } from 'next-intl'

import { AlertCircle } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { CopyButton } from '@/components/ui/copy-button'
import type { StudioOperatorErrorTrace } from '@/types/studio-assistant-operator'

interface StudioOperatorErrorBarProps {
  /** 第一段：那句人话（调用方已经过完阶梯）。 */
  text: string
  /** 第二、三段的数据。缺席 = 这一族失败本来就说得出原因，只画第一段。 */
  trace: StudioOperatorErrorTrace | null
  /**
   * 这次失败能就地做的那几步（2026-10-14 设计方案 §9.1：「重试」+「换个模型」；缺 key →
   * 「配置 Key」，Hard Rule 8）。`id` 进 testid，第一颗是主动作（先读到）。
   */
  actions?: readonly { id: string; label: string; onClick: () => void }[]
}

export function StudioOperatorErrorBar({
  text,
  trace,
  actions = [],
}: StudioOperatorErrorBarProps) {
  const t = useTranslations('StudioOperator')
  return (
    <div
      data-testid="operator-error"
      data-trace-id={trace?.traceId}
      className="flex flex-col gap-1.5 text-2sm"
    >
      <p className="flex items-start gap-1.5 text-status-risk">
        <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
        <span className="min-w-0">{text}</span>
      </p>
      {actions.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5">
          {actions.map((action) => (
            <Button
              key={action.id}
              type="button"
              variant="secondary"
              size="sm"
              data-testid={`operator-error-action-${action.id}`}
              onClick={action.onClick}
            >
              {action.label}
            </Button>
          ))}
        </div>
      ) : null}
      {trace ? (
        <div className="flex flex-wrap items-center gap-1">
          <span
            data-testid="operator-error-trace"
            className="font-mono text-2xs tabular-nums text-muted-foreground"
          >
            {t('error.traceLabel', { traceId: trace.traceId })}
          </span>
          <CopyButton
            variant="ghost"
            label={t('error.copyDetail')}
            text={[
              text,
              t('error.traceLabel', { traceId: trace.traceId }),
              trace.detail,
            ]
              .filter(Boolean)
              .join('\n')}
          />
        </div>
      ) : null}
      {/* 非生产环境那一段原始 message —— 见头注：有就画，⛔ 不自己判环境。 */}
      {trace?.detail ? (
        <p
          data-testid="operator-error-detail"
          className="break-words font-mono text-2xs leading-relaxed text-muted-foreground"
        >
          {trace.detail}
        </p>
      ) : null}
    </div>
  )
}
