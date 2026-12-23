'use client'

import { useEffect, useState } from 'react'
import { useAuth } from '@clerk/nextjs'
import { useInfiniteQuery } from '@tanstack/react-query'
import { useTranslations } from 'next-intl'
import { toast } from 'sonner'

import { QUERY_KEYS } from '@/constants/query'
import { ROUTES, studioConversationPath } from '@/constants/routes'
import { STUDIO_OPERATOR_HISTORY } from '@/constants/studio-assistant-operator'
import { STUDIO_SHELL_RAIL } from '@/constants/studio-shell'
import { useStudioOperatorActions } from '@/features/assistant/hooks'
import { useErrorText } from '@/hooks/use-error-text'
import { useStudioOperatorHistoryView } from '@/hooks/use-studio-operator-history'
import { useStudioOperatorSelector } from '@/hooks/use-studio-operator-store'
import { usePathname, useRouter } from '@/i18n/navigation'
import {
  deleteAssistantConversationAPI,
  renameAssistantConversationAPI,
} from '@/lib/api-client'
import {
  fetchConversationPage,
  forgetLaterPages,
  updateConversationsCache,
} from '@/lib/conversations-query'
import { queryClient } from '@/lib/query-client'
import { studioShellRouteKind } from '@/lib/studio-shell-route'
import type { AssistantConversationSummary } from '@/types/assistant-conversation'

/** 对话面板在场、她正忙着。 */
function useAssistantBusy(): boolean {
  const view = useStudioOperatorHistoryView()
  const status = useStudioOperatorSelector((state) => state.status)
  return view !== null && status === 'working'
}

/** 「＋ 新对话」：在首页就地开新的，别处回首页。 */
export function useShellNewChat() {
  const router = useRouter()
  const kind = studioShellRouteKind(usePathname())
  const actions = useStudioOperatorActions()

  return {
    disabled: useAssistantBusy(),
    start: () => {
      if (kind === 'home' && actions) actions.newThread()
      else router.push(ROUTES.STUDIO)
    },
  }
}

/**
 * 对话记录里那几下：打开、改名、删除。
 *
 * ⚠ 对话面板在场时都交给它（`useStudioOperatorHistoryView`）：打开 = 就地换上，删掉正开着的
 *   那一段要连线程一起收；不在场就直接写库，打开 = 去 `/studio/c/<编号>`。
 */
export function useShellHistoryActions() {
  const t = useTranslations('StudioOperator.history')
  const errText = useErrorText()
  const router = useRouter()
  const kind = studioShellRouteKind(usePathname())
  const view = useStudioOperatorHistoryView()
  const working = useAssistantBusy()
  const inPlace = kind === 'home' || kind === 'bench' ? view : null
  const currentId = inPlace?.currentSessionId ?? null
  const [ownBusy, setOwnBusy] = useState<{
    renaming: string | null
    deleting: string | null
  }>({ renaming: null, deleting: null })

  return {
    currentId,
    renamingId: view ? view.renamingSessionId : ownBusy.renaming,
    deletingId: view ? view.deletingSessionId : ownBusy.deleting,
    selectDisabled: working || Boolean(view?.loadingSessionId),
    /** 正在跑的那一段不能删。 */
    isLocked: (id: string) => working && id === currentId,
    select: (id: string) => {
      if (inPlace) inPlace.openSession(id)
      else router.push(studioConversationPath(id))
    },
    rename: async (session: AssistantConversationSummary, title: string) => {
      if (view) {
        await view.renameSession(session, title)
        return
      }
      setOwnBusy((busy) => ({ ...busy, renaming: session.id }))
      const result = await renameAssistantConversationAPI(session.id, title)
      setOwnBusy((busy) => ({ ...busy, renaming: null }))
      if (!result.success) {
        toast.error(errText.api(result, t('renameFailed')))
        return
      }
      updateConversationsCache((items) =>
        items.map((item) =>
          item.id === session.id ? { ...item, title: result.data.title } : item,
        ),
      )
    },
    /** 删掉了回 `true`。 */
    remove: async (session: AssistantConversationSummary) => {
      if (view) return view.deleteSession(session)
      setOwnBusy((busy) => ({ ...busy, deleting: session.id }))
      const result = await deleteAssistantConversationAPI(session.id)
      setOwnBusy((busy) => ({ ...busy, deleting: null }))
      if (!result.success) return false
      updateConversationsCache((items) =>
        items.filter((item) => item.id !== session.id),
      )
      return true
    },
  }
}

export type ShellHistoryActions = ReturnType<typeof useShellHistoryActions>

/**
 * 对话记录那份列表：先摊最近十几段，「全部对话记录」往下滚一页页拿，搜索问服务端（整份都搜得到）。
 * 挂在弹开的那一块里：弹开 = 挂上（对一遍新的，先给上次那份），收起 = 搜索词与展开都归零。
 */
export function useShellHistoryList() {
  const tFeedback = useTranslations('Feedback')
  const errText = useErrorText()
  const { isSignedIn } = useAuth()
  const view = useStudioOperatorHistoryView()
  const [query, setQuery] = useState('')
  const [showAll, setShowAll] = useState(false)
  const needle = query.trim()
  const [typed, setTyped] = useState('')

  useEffect(() => {
    const timer = window.setTimeout(
      () => setTyped(needle),
      STUDIO_OPERATOR_HISTORY.searchDebounceMs,
    )
    return () => window.clearTimeout(timer)
  }, [needle])
  // 收起时只留第一页：不然下次弹开要把翻过的每一页都重拿一遍。
  useEffect(() => forgetLaterPages, [])
  // 清空当场回到全部，⛔ 等那一拍。
  const asked = needle && typed

  const list = useInfiniteQuery(
    {
      queryKey: QUERY_KEYS.conversations(asked),
      queryFn: ({ pageParam }) => fetchConversationPage(asked, pageParam),
      initialPageParam: null as string | null,
      getNextPageParam: (page) => page.nextCursor,
      enabled: isSignedIn !== false,
      staleTime: 0,
      // 换词时先留着手上那份；第一次弹开先给对话面板已经拿到的那几段。
      placeholderData: (previous) =>
        previous ??
        (view?.sessions.length
          ? {
              pages: [{ items: [...view.sessions], nextCursor: null }],
              pageParams: [null],
            }
          : undefined),
    },
    queryClient,
  )

  const loaded = (list.data?.pages ?? []).flatMap((page) => page.items)
  const answered = needle === asked && !list.isPlaceholderData
  // 服务端还没答的这一拍，先在手上这几段里找。
  const matches =
    needle && !answered
      ? loaded.filter((item) =>
          (item.title ?? '')
            .toLocaleLowerCase()
            .includes(needle.toLocaleLowerCase()),
        )
      : loaded
  const browsing = showAll || needle !== ''
  const items = browsing
    ? matches
    : matches.slice(0, STUDIO_SHELL_RAIL.historyRecentLimit)
  const settledEmpty = answered && list.isSuccess && items.length === 0

  return {
    query,
    setQuery,
    items,
    loading:
      list.isLoading ||
      list.isFetchingNextPage ||
      (needle !== '' && !answered && !list.isError && items.length === 0),
    /** 没拿到（第一页或接着往下那一页）：一句当前语言的原因。 */
    error: list.error
      ? errText.thrown(list.error, tFeedback('batchFailed'))
      : null,
    retry: () => {
      if (list.isFetchNextPageError) void list.fetchNextPage()
      else void list.refetch()
    },
    empty: settledEmpty && needle === '',
    noMatch: settledEmpty && needle !== '',
    canShowAll:
      !browsing && (matches.length > items.length || list.hasNextPage),
    showAll: () => setShowAll(true),
    /** 还能接着往下拿（没在拿、上一次也没失败）。 */
    canLoadMore:
      browsing &&
      answered &&
      list.hasNextPage &&
      !list.isFetching &&
      !list.error,
    loadMore: list.fetchNextPage,
    ended:
      browsing &&
      answered &&
      !list.hasNextPage &&
      loaded.length > STUDIO_OPERATOR_HISTORY.listLimit,
  }
}

export type ShellHistoryList = ReturnType<typeof useShellHistoryList>
