'use client'

import { useMemo } from 'react'
import { AI_ADAPTER_TYPES } from '@/constants/providers'

export interface SplitableModelOption {
  sourceType: string
  adapterType?: string
  /**
   * Provider-level key coverage: the option's adapter has an active key, so it
   * is runnable even without a key row bound to this exact model id.
   */
  providerKeyId?: string
}

export interface SplitModelOptions<T extends SplitableModelOption> {
  saved: T[]
  locked: T[]
}

/** 平台自己的免费模型：不用填 key，每人每月有次数上限。 */
export function isFreeModelOption(option: { adapterType?: string }): boolean {
  return option.adapterType === AI_ADAPTER_TYPES.RUNNER
}

/**
 * 这个选项现在**能不能真的跑起来** —— 自带 key 或 provider 级 key 覆盖。
 *
 * ⚠ 2026-09-17 owner 拍板：生成类没有「平台免费额度」这一档，所以曾经算进来的
 * `freeTier` 整个删掉了；BYOK 缺 key 落 locked。
 * Runner 使用服务端凭证与独立预算，不要求用户填写 provider key。
 *
 * 台账 D7（2026-08-02）抽出来的：`useSplitModelOptions` 的分桶本来就
 * 是这套判据（saved = 可跑，locked = 缺 key），而
 * `GenerateComposer` 挑默认模型时只取 `modelOptions[0]`，不看可用性 ——
 * 于是新画布的默认模型是「OpenAI GPT Image 2」，一个在列表里明写着「需要
 * API key」的项，看起来能发、发了才失败。两处共用同一个谓词，别再手写第三份。
 */
export function isRunnableModelOption(option: SplitableModelOption): boolean {
  return (
    isFreeModelOption(option) ||
    option.sourceType === 'saved' ||
    Boolean(option.providerKeyId)
  )
}

/**
 * 这一条**确定**缺 key：key 名单已经回来（`keysLoaded` =
 * `useApiKeysContext().hasLoaded`），而它跑不起来。
 *
 * ⚠ 名单回来之前每条都还没有 `providerKeyId`，`isRunnableModelOption` 一律 false
 * —— 那是「不知道」不是「缺」。要据此写「缺 key」、跳配 key 页或开
 * `QuickSetupDialog` 的地方用这一个，⛔ 别拿 `!isRunnableModelOption` 顶。
 */
export function isMissingKeyModelOption(
  option: SplitableModelOption,
  keysLoaded: boolean,
): boolean {
  return keysLoaded && !isRunnableModelOption(option)
}

/**
 * 分桶本体。抽成纯函数是因为三层选择器要**按分组**判桶（一个型号底下的几条
 * 渠道，只要有一条能跑，这个型号就不该落进「需要 API key」），而分组判桶发生在
 * 一次 render 里的循环中，调不了 hook。两处共用同一份分类，别再手写第三份。
 */
export function splitModelOptions<T extends SplitableModelOption>(
  options: T[],
): SplitModelOptions<T> {
  const saved: T[] = []
  const locked: T[] = []
  for (const opt of options) {
    if (isRunnableModelOption(opt)) {
      // User credentials or a server-managed runner are already configured.
      saved.push(opt)
    } else {
      locked.push(opt)
    }
  }
  return { saved, locked }
}

export function useSplitModelOptions<T extends SplitableModelOption>(
  options: T[],
): SplitModelOptions<T> {
  return useMemo(() => splitModelOptions(options), [options])
}
