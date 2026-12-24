'use client'

import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'

import { QUERY_KEYS } from '@/constants/query'
import { getCharacterRecentActivityAPI } from '@/lib/api-client'
import { queryClient } from '@/lib/query-client'
import type { CharacterRecentActivity } from '@/types/character-growth'

/** 名单到了之后最多再等这么久；还没到，这一次就不画「最近」。 */
const WAIT_MS = 600

const NO_ROWS: CharacterRecentActivity[] = []

/**
 * 角色总览「最近」那几张卡（角色大项目第 ① 步）：每位最近一件事，最多三位。
 * 读不到就是空（那一段不画），⛔ 为它弹错。`enabled` 为假时不读（手机总览没有这一段）。
 *
 * ⭐ 这一段在书架**上面**：晚到了再插进来会把下面整片往下顶。所以名单到了先等它一下
 *   （`waiting`，页面继续摆骨架），要么一起出现，要么这一次没有；晚到的留在缓存里，下次
 *   进来直接有。
 */
export function useCharacterRecentActivity({
  enabled,
  listReady,
}: {
  enabled: boolean
  /** 角色名单到了、而且有人：从这一刻开始数。 */
  listReady: boolean
}): { rows: readonly CharacterRecentActivity[]; waiting: boolean } {
  const query = useQuery(
    {
      queryKey: QUERY_KEYS.characterRecent,
      queryFn: async () => {
        const result = await getCharacterRecentActivityAPI()
        if (!result.success) throw new Error(result.error)
        return result.data
      },
      enabled,
      // 没拿到也算「到了」：⛔ 为一段可有可无的东西再等一轮重试。
      retry: false,
    },
    queryClient,
  )
  /** 这一次进来画不画「最近」：定下来就不再改。 */
  const [slot, setSlot] = useState<'waiting' | 'shown' | 'skipped'>('waiting')
  const waiting = enabled && listReady && slot === 'waiting'
  if (waiting && !query.isPending) {
    setSlot(query.data?.length ? 'shown' : 'skipped')
  }

  useEffect(() => {
    if (!waiting) return
    const timer = window.setTimeout(() => setSlot('skipped'), WAIT_MS)
    return () => window.clearTimeout(timer)
  }, [waiting])

  return {
    rows: slot === 'shown' ? (query.data ?? NO_ROWS) : NO_ROWS,
    waiting,
  }
}
