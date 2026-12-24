'use client'

/**
 * 会话历史的**落库与载回**（P4-B，拍板 10）。
 *
 * ── 复用的是哪条写入路径 ──────────────────────────────────────────
 * `POST /api/assistant/conversation` → `assistant-conversation.service.ts` ——
 * 与画布助手（`use-assistant-conversation.ts`）**同一条**，零新增路由、零迁移。
 * 表是既有的 `AssistantConversation`，操作员的痕迹搭在每条消息的可选 `operator`
 * 格上（形态与 `promptDraft` / `loraPicks` 那几格一模一样）。
 *
 * 会话按账号隔离、⛔ 不按台分（第 9d 步，owner 10-23）：一个人一段当前对话，换台不断；
 * 新建的那一行记在起始的那个台（surface / 首条戳），中途换过哪些台记在 `domainMark` 里。
 *
 * ── 存什么 / 不存什么 ─────────────────────────────────────────────
 * 只存**可读历史**。撤销的 inverse、primed、就地确认条、改动登记簿、联网候选的
 * 「选用」钮、在飞上传 —— 一个都不存，因为它们是**对当前表单的控制权**，而重新
 * 加载之后表单早就不是当时那张（画布那边的原话：「一条几分钟前针对另一张图的
 * 提案，重新加载后再点应用只会做错事」）。结构上的保证见
 * `types/studio-operator-history.ts`：那个类型装不下 inverse。
 */

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { useTranslations } from 'next-intl'

import { STUDIO_OPERATOR_HISTORY } from '@/constants/studio-assistant-operator'
import type { AssistantWorkspace } from '@/types/assistant-workspace'
import {
  assistantWorkspaceDomain,
  assistantThreadScope,
  assistantWorkspaceKey,
  assistantWorkspaceSurface,
} from '@/lib/assistant-workspace'
import {
  renameAssistantConversationAPI,
  deleteAssistantConversationAPI,
  getAssistantConversationAPI,
  upsertAssistantConversationAPI,
} from '@/lib/api-client'
import {
  fetchConversationPage,
  updateConversationsCache,
} from '@/lib/conversations-query'
import { logger } from '@/lib/logger'
import { syncOperatorUndoStash } from '@/lib/studio-operator-undo-stash'
import {
  fromStoredOperatorMessages,
  pendingFromOperatorState,
  pendingFromStoredMessages,
  toOperatorHistory,
  toStoredOperatorMessages,
} from '@/lib/studio-operator-history'
import {
  claimOperatorThreadScope,
  getOperatorState,
  getOperatorThread,
  loadOperatorThread,
  resetOperatorThread,
  setOperatorSession,
  setOperatorSaveFailed,
  subscribeOperatorState,
  useStudioOperatorSelector,
  type StudioOperatorState,
} from '@/hooks/use-studio-operator-store'
import {
  type AssistantConversationSummary,
  type AssistantSurfaceId,
} from '@/types/assistant-conversation'

/**
 * 这次页面加载里哪些会话作用域水化过了（D12 U7：工作台一份、每个画布项目各一份）。
 *
 * ⚠ 模块级而不是 ref：`StudioOperatorDock` 会随路由在图片 / 视频之间重挂，而
 * 「载回最近一条」是**每个作用域每次页面加载一次**的事。用 ref 的下场是每次重挂
 * 都去覆盖一遍当前线程 —— 用户刚说了两句话，切个模态全没了。
 */
const hydratedScopes = new Set<string>()
let activeUserId: string | null = null
let activeWorkspace: WorkspacePersistence | null = null
const removedSessionIds = new Set<string>()

interface WorkspacePersistence {
  userId: string
  scope: string
  workspaceKey: string
  surface: AssistantSurfaceId
  projectId?: string
}

interface ThreadSave extends WorkspacePersistence {
  snapshot: StudioOperatorState
}

const savedThreads = new Map<string, ThreadSave>()
const pendingSaves = new Map<
  string,
  {
    latest: ThreadSave
    next: ThreadSave | null
    promise: Promise<boolean>
  }
>()

function sameSavedContent(
  left: ThreadSave | undefined,
  right: ThreadSave,
): boolean {
  return Boolean(
    left &&
    left.snapshot.entries === right.snapshot.entries &&
    left.snapshot.history === right.snapshot.history &&
    left.snapshot.question === right.snapshot.question &&
    left.snapshot.confirm === right.snapshot.confirm,
  )
}

function persistThread(request: ThreadSave): Promise<boolean> {
  // 开过隐身的这段对话整段不存（P3）：⛔ 不建新行，也不往已有那一行追加。
  if (request.snapshot.offTheRecord) return Promise.resolve(false)
  const id = request.snapshot.localThreadId
  const existing = pendingSaves.get(id)
  if (existing) {
    if (!sameSavedContent(existing.latest, request)) {
      existing.latest = request
      existing.next = request
    }
    return existing.promise
  }
  if (sameSavedContent(savedThreads.get(id), request))
    return Promise.resolve(true)
  const queue = {
    latest: request,
    next: request as ThreadSave | null,
    promise: Promise.resolve(false),
  }
  pendingSaves.set(id, queue)
  queue.promise = (async () => {
    let sessionId = request.snapshot.sessionId
    let saved = false
    while (queue.next) {
      const current = queue.next
      queue.next = null
      if (activeUserId !== current.userId) continue
      if (sessionId && removedSessionIds.has(sessionId)) continue
      const history = [
        ...current.snapshot.history,
        ...toOperatorHistory(current.snapshot.entries),
      ]
      if (history.length === 0) continue
      const result = await upsertAssistantConversationAPI({
        ...(sessionId ? { id: sessionId } : {}),
        surface: current.surface,
        workspaceKey: current.workspaceKey,
        ...(current.projectId ? { projectId: current.projectId } : {}),
        ...(current.snapshot.chatCharacter
          ? { chatCharacterId: current.snapshot.chatCharacter.id }
          : {}),
        messages: toStoredOperatorMessages(
          history,
          pendingFromOperatorState(
            current.snapshot.question,
            current.snapshot.confirm,
          ),
        ),
      })
      if (sessionId && removedSessionIds.has(sessionId)) continue
      const identity = { threadScope: current.scope, localThreadId: id }
      if (!result.success) {
        saved = false
        /**
         * 那一行在别处删掉了（另一个标签页 / 窗口）：删除是用户的决定，⛔ 不清掉身份再整份
         * 新建一行把它写回来（owner 10-27「删了刷新又出来」）。与本页删除同一个收尾。
         * ⚠ 正在跑的那一段不当场清空，只是不再存。
         */
        if (
          sessionId &&
          result.errorCode === 'ASSISTANT_CONVERSATION_NOT_FOUND'
        ) {
          removedSessionIds.add(sessionId)
          const thread = getOperatorThread(current.scope)
          if (thread?.localThreadId === id && thread.status !== 'working')
            resetOperatorThread(identity)
          continue
        }
        logger.warn('[studio-operator-history] persist failed', {
          error: result.error,
          errorCode: result.errorCode,
        })
        setOperatorSaveFailed(identity, true)
        continue
      }
      sessionId = result.data.id
      if (removedSessionIds.has(sessionId)) continue
      setOperatorSession(sessionId, current.surface, identity)
      setOperatorSaveFailed(identity, false)
      savedThreads.set(id, current)
      // 跨页面撤销（11-17）：会话 id 这一刻才定下来，提示词 / 负面词的撤销本钱跟着落到本机。
      syncOperatorUndoStash(sessionId, current.snapshot.entries, Date.now())
      saved = true
    }
    return saved
  })()
    .catch((error: unknown) => {
      logger.warn('[studio-operator-history] persist failed', { error })
      setOperatorSaveFailed(
        { threadScope: request.scope, localThreadId: id },
        true,
      )
      return false
    })
    .finally(() => {
      pendingSaves.delete(id)
    })
  return queue.promise
}

/** 测试用：把「这次页面加载」重置掉。⛔ 生产代码不要调它。 */
export function resetOperatorHistoryHydrationForTests(): void {
  hydratedScopes.clear()
  activeUserId = null
  activeWorkspace = null
  removedSessionIds.clear()
  savedThreads.clear()
}

export interface UseStudioOperatorHistoryResult {
  /** 这个人最近的一页会话（不分台），按 updatedAt 倒序；更早的由「全部对话记录」去翻。 */
  sessions: readonly AssistantConversationSummary[]
  /** 当前这条线程在库里的行；`null` = 还没落过库。 */
  currentSessionId: string | null
  loadingSessionId: string | null
  /** 一进来地址就带着一段对话，还没载到（或确定载不到）：⛔ 把这段空档当成「新对话」。 */
  restoring: boolean
  renamingSessionId: string | null
  renameSession(
    session: AssistantConversationSummary,
    title: string,
  ): Promise<boolean>
  isHydrating: boolean
  /** 载入历史失败时说了什么 —— ⛔ 不静默。 */
  error: string | null
  selectSession(session: AssistantConversationSummary): void
  /** 按编号载回一段会话（地址里带着的那一段，第 9f 步）；已经是它就什么都不做。 */
  openSession(id: string): void
  refreshSessions(force?: boolean): void
  retrySave(): Promise<boolean>
  deletingSessionId: string | null
  deleteSession(session: AssistantConversationSummary): Promise<boolean>
}

/**
 * 挂着的那位操作员的历史，**只读地**递给面板外的落点（画布左侧「历史对话」那一格，
 * owner 2026-10-08 原型四格）。
 *
 * ⚠ 会话引擎只有一份：仍是 `StudioOperatorDock` 里那一次 `useStudioOperatorHistory`
 *   （水化、自动落库、载回都在它身上）。这里只把它的结果发布出来，⛔ 别在画布里再调
 *   一次 `useStudioOperatorHistory` —— 第二个实例会再认领一次作用域、再挂一条落库防抖。
 */
let publishedHistory: UseStudioOperatorHistoryResult | null = null
const publishedListeners = new Set<() => void>()

function publishHistory(next: UseStudioOperatorHistoryResult | null): void {
  if (publishedHistory === next) return
  publishedHistory = next
  publishedListeners.forEach((listener) => listener())
}

function subscribePublishedHistory(listener: () => void): () => void {
  publishedListeners.add(listener)
  return () => {
    publishedListeners.delete(listener)
  }
}

const getPublishedHistory = () => publishedHistory
const getServerPublishedHistory = () => null

/** 当前挂着的操作员历史；没有操作员在场时是 `null`。 */
export function useStudioOperatorHistoryView(): UseStudioOperatorHistoryResult | null {
  return useSyncExternalStore(
    subscribePublishedHistory,
    getPublishedHistory,
    getServerPublishedHistory,
  )
}

/**
 * 这次页面加载一进来载回哪一段（第 9f 步，地址说了算）：
 * - `latest`（缺省）：最近那一段 —— 直接进台、地址里没带对话时，与改动之前一致；
 * - `none`：不载回（首页 `/studio` 就是一段新对话）；
 * - `{ id }`：地址里带着的那一段（`/studio/c/<编号>`、`?c=<编号>`）。
 * ⚠ 只在这个作用域这次页面加载第一次水化时读（与「载回最近一条」同一个时机）。
 */
export type StudioOperatorHistoryRestore = 'latest' | 'none' | { id: string }

export function useStudioOperatorHistory({
  userId,
  workspace,
  projectId,
  restore = 'latest',
}: {
  userId: string | null
  workspace: AssistantWorkspace
  projectId?: string
  restore?: StudioOperatorHistoryRestore
}): UseStudioOperatorHistoryResult {
  const t = useTranslations('StudioOperator.history')
  const [loadingSessionId, setLoadingSessionId] = useState<string | null>(null)
  const [renamingSessionId, setRenamingSessionId] = useState<string | null>(
    null,
  )
  const loadIntent = useRef(0)
  const lifecycle = useRef(0)
  const mountedScope = useRef<string | null>(null)
  const renamePending = useRef(false)
  // ⚠ 只订阅要画 / 要判的这四格：`entries` 每一段增量都换引用，整份订阅会让挂着这个
  // hook 的 Dock 跟着每一帧重画。落库防抖在下面直接听 store，不经渲染。
  const sessionId = useStudioOperatorSelector((state) => state.sessionId)
  const question = useStudioOperatorSelector((state) => state.question)
  const confirm = useStudioOperatorSelector((state) => state.confirm)
  const saveFailed = useStudioOperatorSelector((state) => state.saveFailed)
  const [deletingSessionId, setDeletingSessionId] = useState<string | null>(
    null,
  )
  const removedIds = useRef(removedSessionIds)
  const deletingRef = useRef(false)
  /** ⚠ 只读第一次水化那一刻的值（见 `StudioOperatorHistoryRestore`），⛔ 不进 effect 依赖。 */
  const restoreRef = useRef(restore)
  const [sessions, setSessions] = useState<
    readonly AssistantConversationSummary[]
  >([])
  const scope = assistantThreadScope(userId)
  const workspaceKey = assistantWorkspaceKey(workspace, projectId)
  const surface = assistantWorkspaceSurface(workspace)
  const domain = assistantWorkspaceDomain(workspace)
  const [isHydrating, setIsHydrating] = useState(
    scope !== null && !hydratedScopes.has(scope),
  )
  const [restoring, setRestoring] = useState(
    typeof restore === 'object' &&
      !(scope !== null && hydratedScopes.has(scope)),
  )
  const [error, setError] = useState<string | null>(null)
  const isActive = useCallback(
    (epoch: number) =>
      scope !== null &&
      mountedScope.current === scope &&
      lifecycle.current === epoch &&
      getOperatorState().threadScope === scope,
    [scope],
  )
  const listPending = useRef<{
    scope: string
    promise: Promise<AssistantConversationSummary[]>
  } | null>(null)
  const lastListedAt = useRef<{
    scope: string
    at: number
  } | null>(null)
  const fetchSessions = useCallback(() => {
    if (!scope || !workspaceKey || !userId) return Promise.resolve([])
    if (listPending.current?.scope === scope) return listPending.current.promise
    const pending = fetchConversationPage('', null)
      .then(({ items }) => {
        lastListedAt.current = { scope, at: Date.now() }
        return items
      })
      .finally(() => {
        if (listPending.current?.promise === pending) listPending.current = null
      })
    listPending.current = { scope, promise: pending }
    return pending
  }, [scope, workspaceKey, userId])

  const refreshSessions = useCallback(
    (force = false) => {
      const epoch = lifecycle.current
      if (!isActive(epoch)) return
      if (
        !force &&
        lastListedAt.current?.scope === scope &&
        Date.now() - lastListedAt.current.at <
          STUDIO_OPERATOR_HISTORY.listFreshMs
      )
        return
      setIsHydrating(true)
      void fetchSessions()
        .then((items) => {
          if (!isActive(epoch)) return
          setSessions(items.filter((item) => !removedIds.current.has(item.id)))
          setError(null)
        })
        .catch(() => {
          if (isActive(epoch)) setError(t('loadFailed'))
        })
        .finally(() => {
          if (isActive(epoch)) setIsHydrating(false)
        })
    },
    [fetchSessions, isActive, scope, t],
  )

  const deleteSession = useCallback(
    async (session: AssistantConversationSummary) => {
      const epoch = lifecycle.current
      if (!isActive(epoch)) return false
      if (deletingRef.current) return false
      const current = getOperatorState()
      if (current.sessionId === session.id && current.status === 'working')
        return false
      deletingRef.current = true
      removedIds.current.add(session.id)
      setDeletingSessionId(session.id)
      setError(null)
      try {
        const result = await deleteAssistantConversationAPI(session.id)
        if (!result.success && result.errorCode !== 'NOT_FOUND') {
          removedIds.current.delete(session.id)
          return false
        }
        updateConversationsCache((items) =>
          items.filter((item) => item.id !== session.id),
        )
        const target = getOperatorThread(scope)
        if (target?.sessionId === session.id) resetOperatorThread(target)
        if (!isActive(epoch)) return true
        setSessions((items) => items.filter((item) => item.id !== session.id))
        return true
      } catch {
        removedIds.current.delete(session.id)
        return false
      } finally {
        deletingRef.current = false
        if (isActive(epoch)) setDeletingSessionId(null)
      }
    },
    [isActive, scope],
  )

  const applyConversation = useCallback(
    async (id: string): Promise<boolean> => {
      const epoch = lifecycle.current
      if (!isActive(epoch)) return false
      const intent = ++loadIntent.current
      const before = getOperatorState()
      setLoadingSessionId(id)
      setError(null)
      try {
        const result = await getAssistantConversationAPI({
          id,
          operatorOnly: true,
        })
        if (
          !isActive(epoch) ||
          intent !== loadIntent.current ||
          removedIds.current.has(id) ||
          getOperatorState().entries !== before.entries ||
          getOperatorState().localThreadId !== before.localThreadId
        )
          return false
        if (!result.success || !result.data) {
          setError(t('loadFailed'))
          return false
        }
        loadOperatorThread({
          history: fromStoredOperatorMessages(result.data.messages),
          /**
           * 结论记录从**另一列**回填（v2 §7.7，commit #13）：`GET` 的响应
           * 本来就带着 `rounds`（`AssistantConversationRecord`），⛔ 不再开
           * 第二条读路由。
           */
          rounds: result.data.rounds,
          sessionId: result.data.id,
          sessionSurface: result.data.surface,
          // 末尾还没决定的那一下放回面板（owner 09-27：刷新丢卡）。
          pending: pendingFromStoredMessages(result.data.messages),
          // 聊天会话照旧是聊天会话（附录L）；卡删了就当工作会话。
          chatCharacter: result.data.chatCharacter ?? null,
        })
        return true
      } catch {
        if (isActive(epoch) && intent === loadIntent.current)
          setError(t('loadFailed'))
        return false
      } finally {
        if (isActive(epoch) && intent === loadIntent.current)
          setLoadingSessionId(null)
      }
    },
    [isActive, t],
  )

  /**
   * 刷新可续（本片验收 ③）—— 载回**最近一条**线程的可读历史。
   *
   * ⚠ 判据取自列表里的 `operatorThread`，⛔ 不直接用 `getAssistantConversationAPI`
   * 的「按 surface 取最新」：那条会把音频档旧助手刚写的一条对白当成「最近的线程」
   * 拉回来。
   * ⚠ 请求飞在半空时用户已经开口了就放弃 —— 覆盖掉他刚说的话比不载回历史坏得多。
   */
  useEffect(() => {
    const epoch = ++lifecycle.current
    /**
     * 同一个人只是换了台（作用域没变、这次页面加载已水化过）：列表是这个人全部的会话、不分台，
     * 留着上一份，新鲜就不再拉（换台实测每次都重拉一遍列表、先清空再填回来）。
     */
    const sameScope =
      scope !== null &&
      lastListedAt.current?.scope === scope &&
      hydratedScopes.has(scope)
    mountedScope.current = scope
    loadIntent.current += 1
    if (!sameScope) setSessions([])
    setLoadingSessionId(null)
    setRenamingSessionId(null)
    setDeletingSessionId(null)
    setError(null)
    if (activeUserId !== userId) {
      claimOperatorThreadScope(null, domain)
      hydratedScopes.clear()
      savedThreads.clear()
      activeWorkspace = null
      activeUserId = userId
    }
    if (activeWorkspace && activeWorkspace.scope !== scope) {
      const previous = getOperatorThread(activeWorkspace.scope)
      if (previous && !previous.saveFailed)
        void persistThread({ ...activeWorkspace, snapshot: previous })
    }
    activeWorkspace =
      scope && workspaceKey && userId
        ? { userId, scope, workspaceKey, surface, projectId }
        : null
    claimOperatorThreadScope(scope, domain)
    const before = getOperatorState()
    const restoreLatest = scope !== null && !hydratedScopes.has(scope)
    if (scope) hydratedScopes.add(scope)
    /**
     * 这一遍走到「载不载」那一步了没有。⚠ 画布刷新时项目号会在水化途中变一次（占位 → 真项目），
     * 这个 effect 因此连跑两遍：第一遍记下「已水化」却在列表回来前被作废 —— 不撤回的话第二遍
     * 以为载过了，地址里那段对话就永远载不回来（11-11 真机：画布刷新后面板是空的）。
     */
    let restoreDecided = false
    const listFresh =
      sameScope &&
      Date.now() - (lastListedAt.current?.at ?? 0) <
        STUDIO_OPERATOR_HISTORY.listFreshMs
    setIsHydrating(scope !== null && !sameScope)
    if (scope && !restoreLatest) setRestoring(false)

    if (scope && !listFresh)
      void (async () => {
        try {
          const merged = await fetchSessions()
          if (!isActive(epoch)) return
          setSessions(merged.filter((item) => !removedIds.current.has(item.id)))

          const wanted = restoreRef.current
          const wantedId =
            wanted === 'none'
              ? undefined
              : wanted === 'latest'
                ? merged[0]?.id
                : wanted.id
          const current = getOperatorState()
          if (
            !restoreLatest ||
            !wantedId ||
            current.localThreadId !== before.localThreadId ||
            current.entries.length > 0 ||
            current.sessionId
          ) {
            restoreDecided = true
            return
          }
          // ⚠ 载到一半被作废（回 false）不算数：交给下一遍重来。
          restoreDecided = await applyConversation(wantedId)
        } catch {
          if (isActive(epoch)) setError(t('loadFailed'))
        } finally {
          if (isActive(epoch)) {
            setIsHydrating(false)
            setRestoring(false)
          }
        }
      })()
    return () => {
      lifecycle.current += 1
      mountedScope.current = null
      loadIntent.current += 1
      if (scope && restoreLatest && !restoreDecided)
        hydratedScopes.delete(scope)
    }
  }, [
    applyConversation,
    fetchSessions,
    scope,
    workspaceKey,
    surface,
    projectId,
    userId,
    domain,
    isActive,
    t,
  ])

  const save = useCallback(async () => {
    const epoch = lifecycle.current
    if (!isActive(epoch) || !scope || !workspaceKey || !userId) return false
    const current = getOperatorState()
    const saved = await persistThread({
      userId,
      scope,
      workspaceKey,
      surface,
      projectId,
      snapshot: current,
    })
    if (
      saved &&
      isActive(epoch) &&
      getOperatorState().localThreadId === current.localThreadId
    )
      refreshSessions(true)
    return saved
  }, [
    isActive,
    scope,
    workspaceKey,
    userId,
    surface,
    projectId,
    refreshSessions,
  ])

  /**
   * 写入时机 = **一条防抖**。
   *
   * ⭐ 「一轮结束」「用户发言」「切域」三个时机不必各写一条触发：它们全都以
   * 「`entries` 变了」的形式经过这里（域标记本身就是一条 entry）。流跑着的时候
   * 每一步都会重排这个定时器，所以一轮下来只写一次。
   * ⚠ 判据是 `entries` 这个数组引用 —— store 的每次写入都换新引用（快照是不可变
   * 的），这正是它能当「有没有新东西」的判据的原因。
   * ⚠ 直接听 store、⛔ 把 `entries` 订阅进渲染：流式输出时它每一帧都变。
   */
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null
    let seen = getOperatorState().entries
    const schedule = () => {
      if (timer) clearTimeout(timer)
      timer = null
      if (seen.length === 0) return
      timer = setTimeout(() => {
        void save()
      }, STUDIO_OPERATOR_HISTORY.saveDebounceMs)
    }
    schedule()
    const unsubscribe = subscribeOperatorState(() => {
      const next = getOperatorState().entries
      if (next === seen) return
      seen = next
      schedule()
    })
    return () => {
      unsubscribe()
      if (timer) clearTimeout(timer)
    }
  }, [save])

  /**
   * 问题 / 卡片**到货与决定**也要落一次（owner 09-27 刷新丢卡）：它们不在 `entries`
   * 里，不单独触发的话，一张卡摆出来之后刷新，库里那一份还没有它。
   * ⚠ 只在线程已经有东西（本页新写的或载回的）时才存 —— 空线程上没有可挂的地方。
   */
  const lastDecision = useRef({ question, confirm })
  useEffect(() => {
    const previous = lastDecision.current
    lastDecision.current = { question, confirm }
    if (previous.question === question && previous.confirm === confirm) return
    if (getOperatorState().entries.length === 0 && sessionId === null) return
    const timer = setTimeout(() => {
      void save()
    }, STUDIO_OPERATOR_HISTORY.saveDebounceMs)
    return () => clearTimeout(timer)
    // ⚠ 只认问题 / 卡片本身变了；`entries` 那条防抖归上面那一个 effect 管。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [question, confirm, save])

  const renameSession = useCallback(
    async (session: AssistantConversationSummary, title: string) => {
      const epoch = lifecycle.current
      if (!isActive(epoch)) return false
      if (renamePending.current) return false
      renamePending.current = true
      setRenamingSessionId(session.id)
      setError(null)
      try {
        const result = await renameAssistantConversationAPI(
          session.id,
          title.trim(),
        )
        if (!result.success) {
          if (isActive(epoch)) setError(t('renameFailed'))
          return false
        }
        const renamed = (item: AssistantConversationSummary) =>
          item.id === session.id ? { ...item, title: result.data.title } : item
        updateConversationsCache((items) => items.map(renamed))
        if (!isActive(epoch)) return true
        setSessions((items) => items.map(renamed))
        return true
      } catch {
        if (isActive(epoch)) setError(t('renameFailed'))
        return false
      } finally {
        renamePending.current = false
        if (isActive(epoch)) setRenamingSessionId(null)
      }
    },
    [isActive, t],
  )

  const selectSession = useCallback(
    (session: AssistantConversationSummary) => {
      if (session.id === getOperatorState().sessionId) return
      void applyConversation(session.id)
    },
    [applyConversation],
  )
  const openSession = useCallback(
    (id: string) => {
      if (id === getOperatorState().sessionId) return
      void applyConversation(id)
    },
    [applyConversation],
  )

  const visibleError = saveFailed ? t('saveFailed') : error
  const result = useMemo<UseStudioOperatorHistoryResult>(
    () => ({
      sessions,
      currentSessionId: sessionId,
      isHydrating,
      loadingSessionId,
      restoring,
      renamingSessionId,
      renameSession,
      error: visibleError,
      selectSession,
      openSession,
      refreshSessions,
      retrySave: save,
      deletingSessionId,
      deleteSession,
    }),
    [
      sessions,
      sessionId,
      isHydrating,
      loadingSessionId,
      restoring,
      renamingSessionId,
      renameSession,
      visibleError,
      selectSession,
      openSession,
      refreshSessions,
      save,
      deletingSessionId,
      deleteSession,
    ],
  )

  useEffect(() => {
    publishHistory(result)
    return () => {
      if (publishedHistory === result) publishHistory(null)
    }
  }, [result])

  return result
}
