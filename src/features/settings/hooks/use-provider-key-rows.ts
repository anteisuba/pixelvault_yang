'use client'

import { useMemo } from 'react'

import { ACTIVE_API_KEY_ADAPTER_OPTIONS } from '@/constants/api-keys'
import { getAvailableModels } from '@/constants/models'
import {
  ADAPTER_CUSTOM_MODEL_EXAMPLES,
  BYTEDANCE_CHANNEL_LABEL,
  defaultKeyGroupOf,
  getDefaultProviderConfig,
  getProviderLabel,
  isBytedanceArkAdapter,
  type AI_ADAPTER_TYPES,
} from '@/constants/providers'
import { useApiKeysContext } from '@/contexts/api-keys-context'
import {
  isCheckInconclusive,
  keyCheckReason,
  type KeyCheckReason,
} from '@/lib/key-check-reason'
import type { ApiKeyHealthStatus, UserApiKeyRecord } from '@/types'

/**
 * key 行的三态（D3 ④ key 行画板）：绿 = 可用 · 红 = 失效（校验没过）·
 * 灰 = 未配置。⚠ 「黄 = 缺 key」只在模型选择器的渠道面板里出现，设置页没有
 * 「缺」只有「未配置」。
 */
export type ProviderKeyState =
  | 'invalid'
  | 'healthy'
  | 'unverified'
  | 'unconfigured'

export interface ProviderKeyRow {
  /** 这一行的代表 adapter（面 1 用它存 key）。 */
  adapterType: AI_ADAPTER_TYPES
  /**
   * 这一行收了哪几种 adapter 的 key —— 字节两站合成一行（owner 2026-11-11），
   * 其余每家只有自己。`?setup=` 深链与月度花费都按它对。
   */
  adapterTypes: readonly AI_ADAPTER_TYPES[]
  label: string
  /** 这把 key 解锁几个内置模型。 */
  modelCount: number
  /**
   * 这家下面任意一个内置模型 id —— 面 1 拿它命名并在验完后自动选中。
   * 纯文本渠道（DeepSeek / Anthropic / xAI）在模型目录里没有条目，退到
   * `ADAPTER_CUSTOM_MODEL_EXAMPLES`，⛔ 不给它一个空串（schema 会拒）。
   */
  sampleModelId: string
  state: ProviderKeyState
  /**
   * `healthy` 是怎么判出来的：`verified` = 本浏览器校验通过；`usage` = 没校验过，但
   * 本月有成功调用（`ApiUsageLedger.wasSuccessful`）。其余状态为 null。
   */
  healthySource: 'verified' | 'usage' | null
  /** 上次校验没过的原因；`invalid` 一定有，没查成（断网 / 太勤）时 `unverified` 也带着。 */
  failure: KeyCheckReason | null
  /** 这家已启用的 key（停用的不算「配过」）。 */
  keys: UserApiKeyRecord[]
}

export interface ProviderKeyRowsResult {
  rows: ProviderKeyRow[]
  /** 失效的 key **把数**（手机一级列表那句摘要用的就是它）。 */
  invalidKeyCount: number
  healthMap: Record<string, ApiKeyHealthStatus>
  verifiedAtMap: Record<string, number>
  verifyErrorMap: Record<string, string>
  isLoading: boolean
}

/** 排序：失效 → 已配 → 未配置；同一档内按名字。 */
const STATE_ORDER: Record<ProviderKeyState, number> = {
  invalid: 0,
  healthy: 1,
  unverified: 1,
  unconfigured: 2,
}

/**
 * ⚠ 体检结果（`healthMap`）只住在**本浏览器**的 localStorage：只有在这台机器上点过
 * 「校验」/ 录入时自动校验过才有。换浏览器、清缓存之后它是空的 —— 本月成功调用上百次的
 * key 也会落成「未校验」（2026-11-19 真机走查）。所以「没校验过」时再看本月用量：
 * 这家有过成功调用 = 可用。校验没过仍然最优先说（要用户去换），⛔ 被用量盖掉；
 * 没查成（断网 / 查得太勤）说明不了 key 的好坏，照「没校验过」算。
 */
function resolveState(
  activeKeys: UserApiKeyRecord[],
  healthMap: Record<string, ApiKeyHealthStatus>,
  verifyErrorMap: Record<string, string>,
  succeededThisMonth: boolean,
): Pick<ProviderKeyRow, 'state' | 'healthySource' | 'failure'> {
  if (activeKeys.length === 0) {
    return { state: 'unconfigured', healthySource: null, failure: null }
  }
  if (activeKeys.some((key) => healthMap[key.id] === 'available')) {
    return { state: 'healthy', healthySource: 'verified', failure: null }
  }
  const failures = activeKeys
    .filter((key) => healthMap[key.id] === 'failed')
    .map((key) => keyCheckReason(verifyErrorMap[key.id]))
  const atFault = failures.find((reason) => !isCheckInconclusive(reason))
  if (atFault) {
    return { state: 'invalid', healthySource: null, failure: atFault }
  }
  if (succeededThisMonth) {
    return { state: 'healthy', healthySource: 'usage', failure: null }
  }
  return {
    state: 'unverified',
    healthySource: null,
    failure: failures[0] ?? null,
  }
}

export interface ProviderKeyRowsOptions {
  /** 本月有过成功调用的 adapter（来自 `useMonthlyUsage`）；不传 = 不拿用量推导。 */
  succeededAdapterTypes?: ReadonlySet<string>
}

/**
 * `/settings/keys` 与手机一级列表共用的那一份**按 provider 一行**的数据。
 * 名单 = 能解锁内置模型或 LLM 能力的 adapter（`ACTIVE_API_KEY_ADAPTER_OPTIONS`），
 * ⛔ 不含 runner —— 它压根没有 BYOK 通道。
 */
export function useProviderKeyRows({
  succeededAdapterTypes,
}: ProviderKeyRowsOptions = {}): ProviderKeyRowsResult {
  const { keys, healthMap, verifiedAtMap, verifyErrorMap, isLoading } =
    useApiKeysContext()

  const rows = useMemo(() => {
    const models = getAvailableModels()
    const coverage = new Map<AI_ADAPTER_TYPES, number>()
    const sampleModel = new Map<AI_ADAPTER_TYPES, string>()
    for (const model of models) {
      coverage.set(
        model.adapterType,
        (coverage.get(model.adapterType) ?? 0) + 1,
      )
      if (!sampleModel.has(model.adapterType)) {
        sampleModel.set(model.adapterType, model.id)
      }
    }

    // 一组只出一行：字节两站由组里第一站代表，后面那站不再单出。
    const rowAdapters = ACTIVE_API_KEY_ADAPTER_OPTIONS.filter(
      (adapterType) => defaultKeyGroupOf(adapterType)[0] === adapterType,
    )
    return rowAdapters
      .map((adapterType) => {
        const adapterTypes = defaultKeyGroupOf(adapterType)
        const activeKeys = keys.filter(
          (key) => adapterTypes.includes(key.adapterType) && key.isActive,
        )
        return {
          adapterType,
          adapterTypes,
          label: isBytedanceArkAdapter(adapterType)
            ? BYTEDANCE_CHANNEL_LABEL
            : getProviderLabel(
                activeKeys[0]?.providerConfig ??
                  getDefaultProviderConfig(adapterType),
              ),
          // 两站是同一批型号各上一份，取多的那站，⛔ 相加（会把一个型号数两遍）。
          modelCount: Math.max(
            ...adapterTypes.map((type) => coverage.get(type) ?? 0),
          ),
          sampleModelId:
            sampleModel.get(adapterType) ??
            ADAPTER_CUSTOM_MODEL_EXAMPLES[adapterType],
          ...resolveState(
            activeKeys,
            healthMap,
            verifyErrorMap,
            adapterTypes.some((type) => succeededAdapterTypes?.has(type)),
          ),
          keys: activeKeys,
        } satisfies ProviderKeyRow
      })
      .sort(
        (left, right) =>
          STATE_ORDER[left.state] - STATE_ORDER[right.state] ||
          left.label.localeCompare(right.label),
      )
  }, [keys, healthMap, verifyErrorMap, succeededAdapterTypes])

  const invalidKeyCount = useMemo(
    () =>
      keys.filter(
        (key) =>
          key.isActive &&
          healthMap[key.id] === 'failed' &&
          !isCheckInconclusive(keyCheckReason(verifyErrorMap[key.id])),
      ).length,
    [keys, healthMap, verifyErrorMap],
  )

  return {
    rows,
    invalidKeyCount,
    healthMap,
    verifiedAtMap,
    verifyErrorMap,
    isLoading,
  }
}
