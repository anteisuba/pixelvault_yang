'use client'

import { useCallback, useMemo, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { useFormatter, useTranslations } from 'next-intl'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { ChevronRight, Plus, Trash2 } from '@/components/icons'

import { API_KEY_MASK } from '@/constants/api-keys'
import { formatUnitPriceAmount } from '@/constants/models/unit-prices'
import { DURATION, EASE_STANDARD, springTransition } from '@/constants/motion'
import {
  AI_ADAPTER_TYPES,
  getSandAiStation,
  isBytedanceArkAdapter,
} from '@/constants/providers'
import { KEY_SETUP_QUERY } from '@/constants/routes'
import { useApiKeysContext } from '@/contexts/api-keys-context'
import {
  useProviderKeyRows,
  type ProviderKeyRow,
  type ProviderKeyState,
} from '@/features/settings/hooks/use-provider-key-rows'
import { useMonthlyUsage } from '@/features/settings/hooks/use-monthly-usage'
import {
  isCheckInconclusive,
  keyCheckReason,
  type KeyCheckReason,
} from '@/lib/key-check-reason'
import { useSlowLoadingNotice } from '@/hooks/use-slow-loading-notice'
import { pickDefaultApiKey } from '@/lib/pick-default-api-key'
import { usePathname, useRouter } from '@/i18n/navigation'
import type { ApiKeyHealthStatus } from '@/types'
import { cn } from '@/lib/utils'

import { QuickSetupDialog } from '@/components/business/studio-shared/setup/QuickSetupDialog'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { LoadReveal, useArrivedAfterWait } from '@/components/ui/load-reveal'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'

/**
 * `/settings/keys`（D3 ④ key 行画板）——**按 provider 一行**。
 *
 * 行 = 健康点 · provider 名 · 解锁 N 模型 · 状态一句 · 本月花费 · 动作。
 * 排序：失效 → 已配 → 未配置（`useProviderKeyRows`）。未配置行「配置」与失效行
 * 「换一把」打开的都是**面 1**（`QuickSetupDialog`）—— ⛔ 这一页不自带第二个
 * 录入表单。失效行照样能展开：那把 key 能重新校验、能删，没过的原因写在行上。
 *
 * 动效（owner 2026-10-08 设置页原型 v1）：展开 / 收起走高度弹簧；配好一把之后这一行
 * 按新的排序 FLIP 滑到它该在的组（`layout="position"`），健康点由灰变绿；删掉的那把
 * 收起高度再走。弹窗从按下的那颗键长出来（`QuickSetupDialog` 自带）。
 *
 * ⭐ `?setup=<adapterType>` 进来就直接把那一家的面 1 打开（选了没配 key 的模型从
 * 选择器跳到这里，owner 2026-10-06）；关掉弹窗时把这个参数从地址栏去掉，`from`
 * 留着给返回键。
 */
export function SettingsKeysSection() {
  const t = useTranslations('Settings')
  const { providers } = useMonthlyUsage()
  // 本月有成功调用的那几家：没在本浏览器校验过的 key 据此判「可用」（见 `resolveState`）。
  const succeededAdapterTypes = useMemo(
    () =>
      new Set(
        providers
          .filter((provider) => provider.successfulRequests > 0)
          .map((provider) => provider.adapterType),
      ),
    [providers],
  )
  const { rows, healthMap, verifiedAtMap, verifyErrorMap, isLoading } =
    useProviderKeyRows({ succeededAdapterTypes })
  const router = useRouter()
  const pathname = usePathname()
  const searchParams = useSearchParams()
  const [expanded, setExpanded] = useState<string | null>(null)
  const reduceMotion = useReducedMotion()
  // 加载中（owner 2026-10-08）：key 名单还没回来 = 每家一条静止灰条（形状 = 真行）；
  // 回来了一行行短暂一糊变清。等过 6 秒底部黑条「网有点慢，还在加载」。
  const showSkeleton = isLoading && rows.every((row) => row.keys.length === 0)
  const arrived = useArrivedAfterWait(showSkeleton)
  useSlowLoadingNotice(showSkeleton)
  /** 地址栏要求直接配哪一家 —— 开关就由地址栏说了算，⛔ 不再拷一份进 state。 */
  const setupAdapter = searchParams.get(KEY_SETUP_QUERY)
  const urlSetupRow = setupAdapter
    ? rows.find((row) =>
        (row.adapterTypes as readonly string[]).includes(setupAdapter),
      )
    : undefined
  const closeUrlSetup = useCallback(() => {
    const next = new URLSearchParams(searchParams.toString())
    next.delete(KEY_SETUP_QUERY)
    const query = next.toString()
    router.replace(query ? `${pathname}?${query}` : pathname)
  }, [pathname, router, searchParams])
  const [quickSetup, setQuickSetup] = useState<{
    open: boolean
    adapterType: AI_ADAPTER_TYPES
    modelId: string
    modelLabel: string
  } | null>(null)

  const openQuickSetup = useCallback((row: ProviderKeyRow) => {
    setQuickSetup({
      open: true,
      adapterType: row.adapterType,
      modelId: row.sampleModelId,
      modelLabel: row.label,
    })
  }, [])

  return (
    <section>
      {/* 手机顶栏已写着分区名（`SettingsShell`）：这里只留给读屏，⛔ 叠两个同名标题。 */}
      <h2 className="text-xl font-semibold max-lg:sr-only">
        {t('sections.keys')}
      </h2>

      {showSkeleton ? (
        <ul
          role="status"
          aria-label={t('keys.loading')}
          data-testid="settings-keys-skeleton"
          className="mt-4 flex flex-col overflow-hidden rounded-16 bg-card shadow-ring"
        >
          {rows.map((row) => (
            <li
              key={row.adapterType}
              aria-hidden
              className="flex items-center gap-3 border-t border-border px-4 py-3.5 first:border-t-0"
            >
              <Skeleton className="size-2 shrink-0 rounded-full" />
              <Skeleton className="h-3.5 w-28 rounded-sm" />
              <Skeleton className="h-3 w-16 rounded-sm" />
              <Skeleton className="h-3 flex-1 rounded-sm" />
              <Skeleton className="h-8 w-16 rounded-full" />
            </li>
          ))}
        </ul>
      ) : (
        <ul className="mt-4 flex flex-col overflow-hidden rounded-16 bg-card shadow-ring">
          {rows.map((row, index) => (
            <motion.li
              key={row.adapterType}
              layout="position"
              transition={springTransition('slot', reduceMotion)}
              className="border-t border-border first:border-t-0"
            >
              <LoadReveal play={arrived} step={index}>
                <ProviderRow
                  row={row}
                  healthMap={healthMap}
                  verifiedAtMap={verifiedAtMap}
                  verifyErrorMap={verifyErrorMap}
                  spendUsd={rowSpendUsd(row, providers)}
                  isExpanded={expanded === row.adapterType}
                  onToggleExpanded={() =>
                    setExpanded((current) =>
                      current === row.adapterType ? null : row.adapterType,
                    )
                  }
                  onQuickSetup={() => openQuickSetup(row)}
                />
              </LoadReveal>
            </motion.li>
          ))}
        </ul>
      )}

      {urlSetupRow ? (
        <QuickSetupDialog
          open
          onOpenChange={(open) => {
            if (!open) closeUrlSetup()
          }}
          modelId={urlSetupRow.sampleModelId}
          modelLabel={urlSetupRow.label}
          adapterType={urlSetupRow.adapterType}
          optionId={`settings:keys:${urlSetupRow.adapterType}`}
        />
      ) : null}

      {quickSetup ? (
        <QuickSetupDialog
          open={quickSetup.open}
          onOpenChange={(open) =>
            setQuickSetup((prev) => (prev ? { ...prev, open } : prev))
          }
          modelId={quickSetup.modelId}
          modelLabel={quickSetup.modelLabel}
          adapterType={quickSetup.adapterType}
          optionId={`settings:keys:${quickSetup.adapterType}`}
        />
      ) : null}
    </section>
  )
}

/** 这一行本月花了多少：字节两站合一行，两站的账加在一起；哪站都没记过账 = null。 */
function rowSpendUsd(
  row: ProviderKeyRow,
  providers: readonly {
    adapterType: string
    estimatedCostUsd: number | null
  }[],
): number | null {
  const spends = providers
    .filter((provider) =>
      (row.adapterTypes as readonly string[]).includes(provider.adapterType),
    )
    .map((provider) => provider.estimatedCostUsd)
    .filter((amount): amount is number => amount !== null)
  if (spends.length === 0) return null
  return spends.reduce((sum, amount) => sum + amount, 0)
}

/** 「余额不足 · 2 小时前校验」；没有时间戳就只写原因。 */
function useFailureText() {
  const t = useTranslations('Settings')
  return (reason: KeyCheckReason, stamp: string | null) => {
    const text = t(`keys.failed.${reason}`)
    return stamp ? t('keys.failedWithStamp', { reason: text, stamp }) : text
  }
}

const STATE_DOT: Record<ProviderKeyState, string> = {
  healthy: 'bg-status-applied',
  invalid: 'bg-status-risk',
  unverified: 'bg-muted-foreground',
  unconfigured: 'bg-border',
}

interface ProviderRowProps {
  row: ProviderKeyRow
  healthMap: Record<string, ApiKeyHealthStatus>
  verifiedAtMap: Record<string, number>
  verifyErrorMap: Record<string, string>
  spendUsd: number | null
  isExpanded: boolean
  onToggleExpanded: () => void
  onQuickSetup: () => void
}

function ProviderRow({
  row,
  healthMap,
  verifiedAtMap,
  verifyErrorMap,
  spendUsd,
  isExpanded,
  onToggleExpanded,
  onQuickSetup,
}: ProviderRowProps) {
  const t = useTranslations('Settings')
  const tCommon = useTranslations('Common')
  const failureText = useFailureText()
  const format = useFormatter()
  const reduceMotion = useReducedMotion()
  const grow = springTransition('slot', reduceMotion)

  // 「默认」只在字节一行、且两把以上时出（owner 2026-11-11 选 A）。
  const defaultKeyId =
    isBytedanceArkAdapter(row.adapterType) && row.keys.length > 1
      ? pickDefaultApiKey(row.keys)?.id
      : undefined

  const lastVerifiedAt = row.keys
    .map((key) => verifiedAtMap[key.id])
    .filter((stamp): stamp is number => typeof stamp === 'number')
    .sort((left, right) => right - left)[0]

  const stamp =
    lastVerifiedAt === undefined
      ? null
      : format.relativeTime(new Date(lastVerifiedAt), new Date())

  const statusText = row.failure
    ? failureText(row.failure, stamp)
    : row.state === 'unconfigured' || row.state === 'unverified'
      ? t(`keys.status.${row.state}`)
      : row.healthySource === 'usage'
        ? t('keys.status.healthyByUsage')
        : stamp
          ? t('keys.status.healthyWithStamp', { stamp })
          : t('keys.status.healthy')

  return (
    <div>
      <div className="flex items-center gap-3 px-4 py-3.5">
        <span
          data-testid="provider-state-dot"
          data-state={row.state}
          className={cn(
            'size-2 shrink-0 rounded-full transition-colors duration-slow ease-standard',
            STATE_DOT[row.state],
          )}
          aria-hidden
        />
        {/* 桌面一行排成几列；手机名字独占一行，型号数 · 状态 · 本月花费排在下面一行
            （⛔ 挤成几根窄列、「已配置 · 未校验」折成两行）。 */}
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-0.5">
          <span className="min-w-28 text-2sm font-semibold text-foreground max-lg:basis-full">
            {row.label}
          </span>
          {row.modelCount > 0 ? (
            <span className="min-w-16 text-2xs text-muted-foreground max-lg:min-w-0">
              {tCommon('modelCount', { count: row.modelCount })}
            </span>
          ) : null}
          <span
            className={cn(
              'text-2xs lg:flex-1',
              row.state === 'invalid'
                ? 'text-status-risk'
                : 'text-muted-foreground',
            )}
          >
            {statusText}
          </span>
          {spendUsd !== null ? (
            <span className="rounded-full bg-muted px-2.5 py-0.5 font-mono text-2xs text-ink-2 tabular-nums">
              {t('keys.monthlySpend', {
                amount: formatUnitPriceAmount(spendUsd),
              })}
            </span>
          ) : null}
        </div>
        <RowAction
          state={row.state}
          isExpanded={isExpanded}
          providerLabel={row.label}
          onToggleExpanded={onToggleExpanded}
          onQuickSetup={onQuickSetup}
        />
      </div>

      <AnimatePresence initial={false}>
        {isExpanded && row.keys.length > 0 ? (
          <motion.div
            key="keys"
            initial={{ gridTemplateRows: '0fr', opacity: 0 }}
            animate={{ gridTemplateRows: '1fr', opacity: 1 }}
            exit={{ gridTemplateRows: '0fr', opacity: 0 }}
            transition={{
              gridTemplateRows: grow,
              opacity: {
                duration: reduceMotion ? 0 : DURATION.fast,
                ease: EASE_STANDARD,
              },
            }}
            className="grid"
          >
            <div className="min-h-0 overflow-hidden">
              <div className="mx-3 mb-3 flex flex-col gap-2 rounded-12 bg-muted py-3 pr-3.5 pl-6">
                <AnimatePresence initial={false}>
                  {row.keys.map((key) => (
                    <motion.div
                      key={key.id}
                      animate={{ gridTemplateRows: '1fr' }}
                      exit={{
                        gridTemplateRows: '0fr',
                        opacity: 0,
                        filter: 'blur(4px)',
                      }}
                      transition={{
                        duration: reduceMotion ? 0 : DURATION.base,
                        ease: EASE_STANDARD,
                      }}
                      className="grid"
                    >
                      <div className="min-h-0 overflow-hidden">
                        <KeyLine
                          id={key.id}
                          label={key.label}
                          station={
                            isBytedanceArkAdapter(key.adapterType)
                              ? t(`keys.station.${key.adapterType}`)
                              : key.adapterType === AI_ADAPTER_TYPES.SAND_AI
                                ? t(
                                    `keys.station.${
                                      getSandAiStation(
                                        key.providerConfig.baseUrl,
                                      ) === 'cn'
                                        ? 'sand_ai_cn'
                                        : 'sand_ai_global'
                                    }`,
                                  )
                                : undefined
                          }
                          isDefault={
                            defaultKeyId === undefined
                              ? undefined
                              : defaultKeyId === key.id
                          }
                          status={healthMap[key.id]}
                          verifiedAt={verifiedAtMap[key.id]}
                          verifyError={verifyErrorMap[key.id]}
                        />
                      </div>
                    </motion.div>
                  ))}
                </AnimatePresence>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={onQuickSetup}
                  className="-ml-3 self-start"
                >
                  <Plus />
                  {t('keys.addAnother')}
                </Button>
              </div>
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  )
}

function RowAction({
  state,
  isExpanded,
  providerLabel,
  onToggleExpanded,
  onQuickSetup,
}: {
  state: ProviderKeyState
  isExpanded: boolean
  providerLabel: string
  onToggleExpanded: () => void
  onQuickSetup: () => void
}) {
  const t = useTranslations('Settings')

  return (
    <div className="flex shrink-0 items-center gap-1">
      {state === 'unconfigured' || state === 'invalid' ? (
        <Button
          type="button"
          variant="secondary"
          size="sm"
          onClick={onQuickSetup}
        >
          {state === 'invalid' ? t('keys.replaceKey') : t('keys.configure')}
        </Button>
      ) : null}
      {state === 'unconfigured' ? null : (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          onClick={onToggleExpanded}
          aria-expanded={isExpanded}
          aria-label={t('keys.toggleKeys', { provider: providerLabel })}
        >
          <ChevronRight
            className={cn(
              'transition-transform duration-spring-slot ease-spring-slot motion-reduce:transition-none',
              isExpanded && 'rotate-90',
            )}
          />
        </Button>
      )}
    </div>
  )
}

function KeyLine({
  id,
  label,
  station,
  isDefault,
  status,
  verifiedAt,
  verifyError,
}: {
  id: string
  label: string
  /** 字节 key 属于哪一站（国内站 / 海外站）；别家不写。 */
  station?: string
  /** 这一行要不要出「默认」：undefined = 不出；true = 小标；false = 「设为默认」。 */
  isDefault?: boolean
  status: ApiKeyHealthStatus | undefined
  verifiedAt: number | undefined
  /** 上次没过的原话；过了 / 没查过 = undefined。 */
  verifyError: string | undefined
}) {
  const t = useTranslations('Settings')
  const failureText = useFailureText()
  const format = useFormatter()
  const reduceMotion = useReducedMotion()
  const { remove, verify, setDefault } = useApiKeysContext()
  const [busy, setBusy] = useState<'default' | 'verify' | 'delete' | null>(null)
  const [defaultFailed, setDefaultFailed] = useState(false)

  const handleSetDefault = useCallback(async () => {
    setBusy('default')
    setDefaultFailed(false)
    const ok = await setDefault(id)
    setDefaultFailed(!ok)
    setBusy(null)
  }, [id, setDefault])

  const handleVerify = useCallback(async () => {
    setBusy('verify')
    await verify(id)
    setBusy(null)
  }, [id, verify])

  const handleDelete = useCallback(async () => {
    setBusy('delete')
    await remove(id)
    setBusy(null)
  }, [id, remove])

  const failure = status === 'failed' ? keyCheckReason(verifyError) : null
  const isAtFault = failure !== null && !isCheckInconclusive(failure)
  const stamp =
    verifiedAt === undefined
      ? null
      : format.relativeTime(new Date(verifiedAt), new Date())
  const checkText = failure
    ? failureText(failure, stamp)
    : stamp
      ? t('keys.lastVerified', { stamp })
      : t('keys.neverVerified')

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-2xs text-muted-foreground">
      <span
        className={cn(
          'size-1.5 shrink-0 rounded-full transition-colors duration-slow ease-standard',
          status === 'available'
            ? 'bg-status-applied'
            : isAtFault
              ? 'bg-status-risk'
              : 'bg-muted-foreground',
        )}
        aria-hidden
      />
      <span className="min-w-16 text-2sm font-semibold text-foreground">
        {label}
      </span>
      {station ? <span>{station}</span> : null}
      <span className="font-mono max-sm:hidden">{API_KEY_MASK}</span>
      <span
        aria-live="polite"
        className={cn('flex-1', isAtFault && 'text-status-risk')}
      >
        {checkText}
      </span>
      {isDefault === true ? (
        <motion.span
          key="default-badge"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{
            duration: reduceMotion ? 0 : DURATION.fast,
            ease: EASE_STANDARD,
          }}
          className="inline-flex h-4 items-center rounded-full bg-fill-strong px-1.5 font-semibold text-foreground"
        >
          {t('keys.defaultBadge')}
        </motion.span>
      ) : isDefault === false ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => void handleSetDefault()}
          disabled={busy !== null}
        >
          {busy === 'default' ? <Spinner size="sm" /> : null}
          {t('keys.setDefault')}
        </Button>
      ) : null}
      {/* 两颗键一起换行：⛔ 窄屏上垃圾桶自己掉到下一行。 */}
      <span className="flex shrink-0 items-center gap-3 max-md:ml-auto max-md:gap-1">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => void handleVerify()}
          disabled={busy !== null}
        >
          {busy === 'verify' ? <Spinner size="sm" /> : null}
          {t('keys.reverify')}
        </Button>
        <ConfirmDialog
          trigger={
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              disabled={busy !== null}
              aria-label={t('keys.deleteKey', { label })}
              className="hover:text-status-risk"
            >
              {busy === 'delete' ? <Spinner size="sm" /> : <Trash2 />}
            </Button>
          }
          title={t('keys.deleteDialog.title')}
          description={t('keys.deleteDialog.description', { label })}
          cancelLabel={t('keys.deleteDialog.cancel')}
          confirmLabel={t('keys.deleteDialog.confirm')}
          onConfirm={handleDelete}
        />
      </span>
      {defaultFailed ? (
        <p role="alert" className="basis-full pl-4.5 text-status-risk">
          {t('keys.setDefaultFailed')}
        </p>
      ) : null}
    </div>
  )
}
