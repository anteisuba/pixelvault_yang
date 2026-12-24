'use client'

import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { useSearchParams } from 'next/navigation'

import { useRouter } from '@/i18n/navigation'

/** 库的筛选（来源 / 底模 / 搜索词 / 排序 …）记在哪：只读那几个方法 + 整份换掉。 */
export interface LibraryQuery {
  readonly params: Pick<URLSearchParams, 'get' | 'toString'>
  replace: (next: URLSearchParams) => void
  /** 记一步历史（打开详情：浏览器后退能关掉）。框里没有历史，同 `replace`。 */
  push: (next: URLSearchParams) => void
  /** 浏览器后退一步；框里没有历史 = `null`。 */
  back: (() => void) | null
}

/**
 * 只换这一页的查询串，⛔ `router.push / replace`：直接打开的库（刷新、贴来的链接）再走一次
 * 软跳转会被 `@library` 那条拦截路由接走，整页重挂 —— 列表退回骨架、滚到的位置也没了。
 * ⚠ 第一个参数写 `null`：带着 Next 自己的历史状态写进去，`useSearchParams` 不跟着变。
 */
export function writeLibraryQuery(
  next: URLSearchParams,
  { push = false }: { push?: boolean } = {},
) {
  const query = next.toString()
  const { pathname } = window.location
  window.history[push ? 'pushState' : 'replaceState'](
    null,
    '',
    query ? `${pathname}?${query}` : pathname,
  )
}

const pushLibraryQuery = (next: URLSearchParams) =>
  writeLibraryQuery(next, { push: true })

const LibraryQueryContext = createContext<LibraryQuery | null>(null)

/**
 * 库整页把筛选记在网址里（刷新、分享都还在）；挑选框（ui-spec ㉔）开在台上，⛔ 往台的
 * 网址里写库的参数 —— 包一层这个，同一套 hook 改记在框自己手上，关框就忘。
 */
export function LibraryQueryScope({
  initial,
  children,
}: {
  initial?: string
  children: ReactNode
}) {
  const [params, setParams] = useState(() => new URLSearchParams(initial))
  const replace = useCallback(
    (next: URLSearchParams) => setParams(new URLSearchParams(next)),
    [],
  )
  const value = useMemo(
    () => ({ params, replace, push: replace, back: null }),
    [params, replace],
  )
  return (
    <LibraryQueryContext.Provider value={value}>
      {children}
    </LibraryQueryContext.Provider>
  )
}

/** 库的筛选状态：挑选框里读框自己那份，否则读写网址。 */
export function useLibraryQuery(): LibraryQuery {
  const scoped = useContext(LibraryQueryContext)
  const router = useRouter()
  const searchParams = useSearchParams()
  const back = useCallback(() => router.back(), [router])
  const url = useMemo(
    () => ({
      params: searchParams,
      replace: writeLibraryQuery,
      push: pushLibraryQuery,
      back,
    }),
    [back, searchParams],
  )
  return scoped ?? url
}

/**
 * 打开的那一条详情记在网址里（`?<param>=<编号>`）：刷新 / 分享回到它，系统返回关掉它、
 * 列表留在原处。从列表点开的才记一步历史；关的时候退回那一步，⛔ 再叠一步。
 */
export function useLibraryDetailKey(param: string) {
  const query = useLibraryQuery()
  const openKey = query.params.get(param)
  const pushedKey = useRef<string | null>(null)

  const open = useCallback(
    (key: string) => {
      const params = new URLSearchParams(query.params.toString())
      params.set(param, key)
      pushedKey.current = key
      query.push(params)
    },
    [param, query],
  )
  const close = useCallback(() => {
    const pushed = openKey !== null && pushedKey.current === openKey
    pushedKey.current = null
    if (query.back && pushed) {
      query.back()
      return
    }
    const params = new URLSearchParams(query.params.toString())
    params.delete(param)
    query.replace(params)
  }, [openKey, param, query])

  return { openKey, open, close }
}
