'use client'

import { useTranslations } from 'next-intl'

import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

/**
 * 「搭配」（references/pages/lora-generate.md §2.4）：做同款 / 助手建议落台后，
 * 输入框顶上那一条总览（`LoraCollocationBar`）和输入框收薄时工具行最左那一颗
 * （`LoraCollocationChip`）。
 */

interface LoraCollocationBarProps {
  /** 是否已通过做同款应用了来源配方（决定「已应用」段 + 撤销按钮）。 */
  recipeApplied: boolean
  /** 已应用配方的来源 LoRA 名（展开区显示）。 */
  recipeName: string | null
  /** 配方带来的参数名列表（无 from→to 快照时的兜底摘要）。 */
  appliedParamLabels: readonly string[]
  /** S5 变更审阅：逐项 from→to（做同款前快照 vs 当前值，由父层算真 diff）。 */
  changedParams?: readonly { label: string; from: string; to: string }[]
  /** S5 变更审阅：Prompt 被并入的新增词（null = 正文没变）。 */
  addedPromptTags?: readonly string[] | null
  /** S5 变更审阅：做同款没动的输入面（「保留项」）。 */
  keptLabels?: readonly string[]
  onUndo: () => void
  /**
   * CD③：配方刚落台、用户还没确认过 = 待审阅。此时总览行说「…· 待审阅」，
   * 展开区出「应用 / 撤销」一对；确认后才转成「已应用」。值本身在做同款
   * 那一刻就已经写进主台了（CD 的 pending 也是这个语义）——待审阅标的是
   * 「你还没看过」，不是「还没生效」。
   */
  pendingReview?: boolean
  /** 待审阅态点「应用」：确认这批变更，值保持不动，只是不再催审阅。 */
  onApplyPending?: () => void
  /**
   * CD①：这条搭配提醒现在讲的是谁的变更——做同款（来源配方）还是助手建议。
   * 只影响措辞，审阅/应用/撤销的机制两边完全一样。
   */
  sourceKind?: 'recipe' | 'assistant'
  /** 展开态提到父层：做同款落台时要能自动摊开这张卡。 */
  expanded: boolean
  onExpandedChange: (expanded: boolean) => void
  /** 挂上的 LoRA 里有几个和底模装不上（这一轮不生效）。 */
  incompatibleCount: number
  /** 装不上的几个家族互斥：没有一个底模能全装上，只能卸掉其一。 */
  mutuallyExclusive: boolean
  /** 换到推荐底模；给不出真的可用的推荐时不给。 */
  onSwitchBase?: () => void
}

const KNOWN_RECIPE_PARAM_KEYS = new Set([
  'prompt',
  'negativePrompt',
  'cfg',
  'steps',
  'seed',
  'sampler',
  'scheduler',
  'clipSkip',
  'loraWeight',
  'size',
  'hiresUpscale',
  'hiresUpscaler',
  'denoisingStrength',
  'hiresSteps',
  'hiresCfgScale',
])

function formatAppliedParamLabel(
  key: string,
  translate: (messageKey: string) => string,
): string {
  return KNOWN_RECIPE_PARAM_KEYS.has(key) ? translate(`paramNames.${key}`) : key
}

/**
 * 输入框平时收薄时，「搭配」状态条收成工具行最左这一颗（lora-generate.md §2.4，
 * owner 2026-09-29）：点它输入框长回全文、状态条回到顶上。只在「已应用、没有装不上、
 * 没在待审阅、没点开明细」时由调用方摆出来。
 */
export function LoraCollocationChip({
  sourceKind = 'recipe',
  onClick,
}: {
  sourceKind?: 'recipe' | 'assistant'
  onClick: () => void
}) {
  const tc = useTranslations('LoraWorkbench.generate.collocation')
  const statusText =
    sourceKind === 'assistant' ? tc('assistantApplied') : tc('recipeApplied')
  return (
    <button
      type="button"
      onClick={onClick}
      className="touch-target-y inline-flex h-8 min-w-0 max-w-52 shrink items-center gap-1.5 overflow-hidden rounded-full bg-muted px-3 text-2sm whitespace-nowrap text-muted-foreground transition-colors duration-fast ease-standard hover:tint-hover focus-visible:outline-none focus-visible:shadow-focus group-data-compact/toolrow:max-w-36 group-data-compact/toolrow:px-2"
    >
      <span
        aria-hidden
        className="size-1.5 shrink-0 rounded-full bg-foreground"
      />
      <b className="min-w-0 truncate font-semibold text-foreground">
        {tc('label')}
      </b>
      <span className="min-w-0 truncate group-data-compact/toolrow:hidden">
        {statusText}
      </span>
    </button>
  )
}

/**
 * 生成台 B 输入框顶上那一条「搭配」（lora-generate.md §2.4）：做同款 / 助手改了
 * 什么、有没有 LoRA 和底模装不上 ——「● 搭配 已应用来源配方」，装不上时多一段
 * 「· 1 个 LoRA 和底模装不上 · 换底模」，末尾「查看 / 收起」在原位展开明细。
 *
 * ⚠ 触发词不在这条上报：它就写在下面的正文里（owner 09-28），没写进去的在提示词
 *   下面那一行「触发词 ＋词」。
 * ⚠ 展开 / 收起走 `.lora-mixwrap`（lora.css）：开 200 淡入、关 120 淡出，输入框
 *   跟着长高 / 收回。
 */
export function LoraCollocationBar({
  recipeApplied,
  recipeName,
  appliedParamLabels,
  changedParams = [],
  addedPromptTags = null,
  keptLabels = [],
  onUndo,
  pendingReview = false,
  onApplyPending,
  sourceKind = 'recipe',
  expanded,
  onExpandedChange,
  incompatibleCount,
  mutuallyExclusive,
  onSwitchBase,
}: LoraCollocationBarProps) {
  const t = useTranslations('LoraWorkbench.generate')
  const tc = useTranslations('LoraWorkbench.generate.collocation')
  const isPending = recipeApplied && pendingReview
  const isAssistant = sourceKind === 'assistant'

  if (!recipeApplied && incompatibleCount === 0) return null
  const hasDetail = recipeApplied
  const dot = (
    <span aria-hidden className="text-muted-foreground">
      ·
    </span>
  )
  // 明细只报「改了什么」：新并进提示词的只写几个词（整段原文在输入框里），
  // ⛔ 把几百字的提示词铺进这一行 —— 那会把舞台挤没。
  const recipeLine = [
    addedPromptTags && addedPromptTags.length > 0
      ? `${tc('rowPrompt')}${tc('addedWordCount', {
          count: addedPromptTags.length,
        })}`
      : null,
    changedParams.length > 0
      ? changedParams.map((c) => `${c.label} ${c.from}→${c.to}`).join(' · ')
      : appliedParamLabels.length > 0
        ? tc('appliedParams', {
            params: appliedParamLabels
              .map((key) => formatAppliedParamLabel(key, tc))
              .join(', '),
          })
        : null,
  ].filter((part): part is string => part !== null)

  return (
    <>
      <div className="flex h-7 min-w-0 items-center gap-2 text-2sm text-muted-foreground">
        <span
          aria-hidden
          className={cn(
            'size-1.5 shrink-0 rounded-full',
            isPending ? 'bg-primary' : 'bg-foreground',
          )}
        />
        <b className="shrink-0 font-semibold text-foreground">{tc('label')}</b>
        <span className="min-w-0 truncate">
          {isPending
            ? isAssistant
              ? tc('assistantPending')
              : tc('recipePending', { name: recipeName ?? '' })
            : recipeApplied
              ? isAssistant
                ? tc('assistantApplied')
                : tc('recipeApplied')
              : null}
        </span>
        {incompatibleCount > 0 ? (
          <>
            {dot}
            <span className="min-w-0 truncate text-status-warning">
              {mutuallyExclusive
                ? t('mountsMutuallyExclusive')
                : tc('incompatible', { count: incompatibleCount })}
            </span>
            {onSwitchBase ? (
              <>
                {dot}
                <Button
                  type="button"
                  variant="link"
                  size="xs"
                  onClick={onSwitchBase}
                  className="px-0"
                >
                  {tc('switchBase')}
                </Button>
              </>
            ) : null}
          </>
        ) : null}
        {hasDetail ? (
          <>
            {dot}
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={() => onExpandedChange(!expanded)}
              aria-expanded={expanded}
            >
              {expanded ? tc('collapse') : tc('view')}
            </Button>
          </>
        ) : null}
      </div>
      <div
        className="lora-mixwrap"
        data-open={expanded && hasDetail ? 'true' : 'false'}
      >
        <div inert={!(expanded && hasDetail)}>
          <div className="flex flex-col gap-2.5 rounded-12 bg-muted px-3.5 py-2.5 text-2sm">
            {recipeApplied ? (
              <div className="flex items-start gap-3">
                <span className="w-16 shrink-0 pt-0.5 font-semibold text-foreground">
                  {isAssistant ? tc('rowAssistant') : tc('rowRecipe')}
                </span>
                <span className="min-w-0 flex-1 text-muted-foreground">
                  {isAssistant
                    ? tc('willChangeAssistant')
                    : tc('willChange', { name: recipeName ?? '' })}
                  {recipeLine.length > 0 ? (
                    <span className="mt-1 block text-2xs leading-relaxed text-ink-2">
                      {recipeLine.join(' · ')}
                    </span>
                  ) : null}
                  {keptLabels.length > 0 ? (
                    <span className="mt-0.5 block text-2xs text-muted-foreground">
                      {tc('keptUnchanged', { items: keptLabels.join(' · ') })}
                    </span>
                  ) : null}
                </span>
                <div className="flex shrink-0 items-center gap-1.5 pt-0.5">
                  {isPending ? (
                    <Button type="button" size="sm" onClick={onApplyPending}>
                      {tc('apply')}
                    </Button>
                  ) : null}
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={onUndo}
                  >
                    {tc('undo')}
                  </Button>
                </div>
              </div>
            ) : null}
          </div>
        </div>
      </div>
    </>
  )
}
