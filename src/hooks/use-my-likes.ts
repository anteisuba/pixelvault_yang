'use client'

import { useCallback, useEffect, useRef, useState } from 'react'

import { batchGetLikesAPI } from '@/lib/api-client'
import type { GenerationRecord } from '@/types'

/**
 * 「这几件我收藏过没有」：画廊的页对所有人是同一份（公共缓存），里面没有 `isLiked`，
 * 登录的人按 id 另问一次。翻页只问新来的那几件。
 *
 * ⭐ 刚点过的（`setMyLike`）说了算：晚到的回答、换筛选回来的旧快照都不许盖掉它。
 * 没问到就先空着 —— 点下去说的是「要」，不会把原来的收藏弄没，下一批来时再问。
 */
export function useMyLikes(works: GenerationRecord[], signedIn: boolean) {
  const [likes, setLikes] = useState<ReadonlyMap<string, boolean>>(
    () => new Map(),
  )
  const askedRef = useRef(new Set<string>())

  useEffect(() => {
    if (!signedIn) return
    const asked = askedRef.current
    const ids = works
      .filter((work) => work.isLiked === undefined && !asked.has(work.id))
      .map((work) => work.id)
    if (ids.length === 0) return
    for (const id of ids) asked.add(id)
    void batchGetLikesAPI(ids).then((response) => {
      if (!response.success || !response.data) {
        for (const id of ids) asked.delete(id)
        return
      }
      const liked = new Set(response.data.likedIds)
      setLikes((prev) => {
        const next = new Map(prev)
        for (const id of ids) if (!next.has(id)) next.set(id, liked.has(id))
        return next
      })
    })
  }, [works, signedIn])

  const setMyLike = useCallback(
    (id: string, liked: boolean) =>
      setLikes((prev) => new Map(prev).set(id, liked)),
    [],
  )

  /** 把 ♥ 贴到这组作品上。没变的那几件原样交回（同一个引用，卡片不重渲）。 */
  const withMyLikes = useCallback(
    (list: GenerationRecord[]) =>
      list.map((work) => {
        const liked = likes.get(work.id)
        return liked === undefined || liked === Boolean(work.isLiked)
          ? work
          : { ...work, isLiked: liked }
      }),
    [likes],
  )

  return { withMyLikes, setMyLike }
}
