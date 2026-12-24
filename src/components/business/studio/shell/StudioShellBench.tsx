'use client'

import {
  createContext,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react'
import { useReducedMotion } from 'motion/react'
import { useTranslations } from 'next-intl'

import {
  SHELL_NAV_TOOLS,
  activeShellTool,
  type ShellNavItem,
} from '@/constants/navigation'
import { SHELL_MOTION } from '@/constants/motion'
import {
  STUDIO_SHELL_BENCH_IDS,
  STUDIO_SHELL_SWIPE,
  studioShellConversationWidth,
  type StudioShellBenchId,
} from '@/constants/studio-shell'
import { StudioOperatorCurrentAvatar } from '@/features/assistant'
import { STUDIO_SHELL_AVATAR_ATTR } from '@/components/business/studio/shell/StudioShellAvatarFlight'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import { useStudioOperatorSelector } from '@/hooks/use-studio-operator-store'
import { useRouter } from '@/i18n/navigation'
import { shellEnter, shellLeave, shellReseat } from '@/lib/studio-shell-motion'
import {
  studioBenchHref,
  studioConversationHref,
} from '@/lib/studio-shell-route'

/**
 * 外壳左栏「工作台」那一组的几个台（两指滑换台也按它）。顺序已由 `SHELL_NAV_TOOLS`
 * 按 `STUDIO_SHELL_BENCH_IDS` 排好，手机 ＋ 卡读的是同一份。
 */
export const STUDIO_SHELL_BENCH_ITEMS: readonly ShellNavItem[] = SHELL_NAV_TOOLS

/**
 * 左栏的台那几颗借台框里的「让 / 滑」（owner 11-04：台的入口搬进左栏）：左栏在台框外面，
 * 台框（`StudioShellStage`）挂上时把这两样登记进来；没登记（设置等页的左栏）就照常跳地址。
 */
export interface StudioBenchNav {
  switchBench(item: ShellNavItem): void
  closeBench(): void
}

export const StudioBenchNavContext =
  createContext<RefObject<StudioBenchNav | null> | null>(null)

function benchIndex(id: string | undefined): number {
  return STUDIO_SHELL_BENCH_IDS.indexOf(id as StudioShellBenchId)
}

export function activeBenchId(pathname: string): string | undefined {
  return activeShellTool(pathname)?.id
}

/**
 * 台自己的进出与「滑」（第 9f 步 9f-4）：
 * - 进出：从只有对话到开着台，台原地淡进来（让位的是对话栏，见 `useStudioConversationReseat`）；
 *   收台时台淡掉、**同时**换地址。手机上没有并排，台从右边推进来盖满屏。
 * - 滑：换台时旧台往反方向滑走一小拍（`slideOutS`），**同时**换地址 —— 滑走和取新台并行，
 *   ⛔ 先滑完再去取（10-26 实测串行要多等一整段）。新台从它在台条上的方向滑进来（`slideS`）。
 *   地址不是从台条换的（后退、列表里点了别的对话）就只有进来那一段。
 * ⚠ 动的是 transform / opacity；进场都在 layout effect 里起，⛔ 先闪一帧到位的样子。
 */
export function useStudioBenchMotion({
  bench,
  sideBySide,
  activeId,
  contentRef,
}: {
  bench: boolean
  /** ≥768 对话和台并排；手机上台盖满屏。 */
  sideBySide: boolean
  activeId: string | undefined
  contentRef: RefObject<HTMLDivElement | null>
}) {
  const router = useRouter()
  const reduceMotion = useReducedMotion()
  const sessionId = useStudioOperatorSelector((state) => state.sessionId)
  const previous = useRef<{ bench: boolean; id: string | undefined } | null>(
    null,
  )
  const leaving = useRef(false)

  useLayoutEffect(() => {
    const before = previous.current
    previous.current = { bench, id: activeId }
    leaving.current = false
    const content = contentRef.current
    if (!before || !bench || !content) return
    if (reduceMotion) {
      content.style.transform = ''
      content.style.opacity = ''
      return
    }
    if (!before.bench)
      return sideBySide
        ? fadeInOnceLoaded(content)
        : shellEnter(content, { x: '100%' }, SHELL_MOTION.pushS)
    if (before.id === activeId) return
    const dir = benchIndex(activeId) >= benchIndex(before.id) ? 1 : -1
    shellEnter(
      content,
      { x: dir * SHELL_MOTION.slideOffsetPx, opacity: 0 },
      SHELL_MOTION.slideS,
    )
  }, [activeId, bench, contentRef, reduceMotion, sideBySide])

  /** 收台：台淡掉、同时换地址；对话栏在地址换好那一下长回整块白板。 */
  const closeBench = useCallback(async () => {
    const content = contentRef.current
    if (leaving.current) return
    leaving.current = true
    router.push(studioConversationHref(sessionId))
    if (content && !reduceMotion) {
      await shellLeave(content, { x: 0, opacity: 0 }, SHELL_MOTION.slideOutS)
    }
    restoreIfStuck(previous, { bench: true, id: activeId }, leaving, content)
  }, [activeId, contentRef, reduceMotion, router, sessionId])

  /** 换台：旧台往反方向滑走、同时换地址（新台进来那一段在上面的 effect 里）。 */
  const switchBench = useCallback(
    async (item: ShellNavItem) => {
      if (item.id === activeId || leaving.current) return
      const href = studioBenchHref(item.href, sessionId)
      const content = contentRef.current
      leaving.current = true
      router.push(href)
      if (content && !reduceMotion) {
        const dir = benchIndex(item.id) >= benchIndex(activeId) ? 1 : -1
        await shellLeave(
          content,
          { x: -dir * SHELL_MOTION.slideOffsetPx, opacity: 0 },
          SHELL_MOTION.slideOutS,
        )
      }
      restoreIfStuck(previous, { bench: true, id: activeId }, leaving, content)
    },
    [activeId, contentRef, reduceMotion, router, sessionId],
  )

  return { closeBench, switchBench }
}

/** 台的代码还没到（`studio/loading.tsx` 挂的记号）就先空着等，到了那一刻才开始淡 —— ⛔ 对着空台淡完、再一帧跳出来。 */
const BENCH_LOADING_SELECTOR = '[data-shell-loading]'

function fadeInOnceLoaded(content: HTMLElement): () => void {
  const fade = () =>
    shellEnter(content, { x: 0, opacity: 0 }, SHELL_MOTION.benchFadeS)
  if (!content.querySelector(BENCH_LOADING_SELECTOR)) return fade()
  content.style.transform = ''
  content.style.opacity = ''
  let stop: (() => void) | undefined
  const observer = new MutationObserver(() => {
    if (content.querySelector(BENCH_LOADING_SELECTOR)) return
    observer.disconnect()
    stop = fade()
  })
  observer.observe(content, { childList: true, subtree: true })
  return () => {
    observer.disconnect()
    stop?.()
  }
}

/**
 * 「让」：开台 / 收台那一下对话栏的宽滑过去（⛔ 一帧从整块白板跳成一窄栏）。
 * 只在两头都看得见这一栏时演：手机（台盖满屏）、库叠着的时候直接到位；台上收着对话、
 * 直接回首页的，没有宽可滑，整栏淡进来。
 */
export function useStudioConversationReseat({
  bench,
  collapsed,
  covered,
  conversationPx,
  stageRef,
  conversationRef,
}: {
  bench: boolean
  /** 台上把对话收起来了。 */
  collapsed: boolean
  /** 这一栏此刻不归外壳摆：手机、库叠着。 */
  covered: boolean
  conversationPx: number
  stageRef: RefObject<HTMLDivElement | null>
  conversationRef: RefObject<HTMLElement | null>
}) {
  const reduceMotion = useReducedMotion()
  const previous = useRef<{
    bench: boolean
    collapsed: boolean
    covered: boolean
  } | null>(null)
  const playing = useRef<Animation | null>(null)

  useLayoutEffect(() => {
    const before = previous.current
    previous.current = { bench, collapsed, covered }
    const stage = stageRef.current
    const section = conversationRef.current
    if (!before || before.bench === bench || !stage || !section) return
    // 上一段还没走完就掉头：从演到一半的那个宽接着走。
    const midway =
      playing.current?.playState === 'running' ? section.offsetWidth : null
    playing.current?.cancel()
    playing.current = null
    if (covered || before.covered || reduceMotion) return
    if (!bench && before.collapsed) {
      shellEnter(section, { x: 0, opacity: 0 }, SHELL_MOTION.benchFadeS)
      return
    }
    const boardPx = stage.clientWidth
    const besidePx = studioShellConversationWidth(conversationPx, boardPx)
    playing.current = shellReseat(section, {
      fromPx: midway ?? (bench ? boardPx : besidePx),
      toPx: bench ? besidePx : boardPx,
    })
  }, [
    bench,
    collapsed,
    conversationPx,
    conversationRef,
    covered,
    reduceMotion,
    stageRef,
  ])
}

/** 双栏台结果区里的起手屏（`StudioBenchColumns` + `StudioStarterState`）。 */
const PULL_STARTER_SELECTOR = '.studio-bench-stage .studio-empty-state'

/**
 * 「拉」的时候双栏台的起手屏先让开：这一段里台按整宽排、整列平移，而它落定时在另一个宽里
 * 换行（窄了还会从两栏变一栏），⛔ 让那排例子压着左边的卡滑过去、被白板右边切掉。
 * 展开：一起步就淡掉，按并排的宽排好了再淡进来；收起：台已经排好，前一截不画，走到位时淡进来。
 */
export function useStudioPullStarterFade(
  pulling: 'collapse' | 'expand' | null,
  columnRef: RefObject<HTMLElement | null>,
) {
  const previous = useRef<typeof pulling>(null)

  useLayoutEffect(() => {
    const before = previous.current
    previous.current = pulling
    if (!pulling && before !== 'expand') return
    const frames: Keyframe[] =
      pulling === 'expand'
        ? [{ opacity: 1 }, { opacity: 0, offset: 0.08 }, { opacity: 0 }]
        : pulling === 'collapse'
          ? [{ opacity: 0 }, { opacity: 0, offset: 0.4 }, { opacity: 1 }]
          : [{ opacity: 0 }, { opacity: 1 }]
    const animations = Array.from(
      columnRef.current?.querySelectorAll<HTMLElement>(PULL_STARTER_SELECTOR) ??
        [],
    )
      .filter((starter) => typeof starter.animate === 'function')
      .map((starter) =>
        starter.animate(frames, {
          duration: pulling ? SHELL_MOTION.pullMs : SHELL_MOTION.openingFadeMs,
          fill: pulling ? 'forwards' : 'none',
        }),
      )
    return () => animations.forEach((animation) => animation.cancel())
  }, [columnRef, pulling])
}

/**
 * 先动了、地址却没换成（跳转被拦、点的就是当前这一页）：过一会儿还停在原处就放回来，
 * ⛔ 台一直空着 / 一直在屏幕外。
 */
function restoreIfStuck(
  previous: RefObject<{ bench: boolean; id: string | undefined } | null>,
  from: { bench: boolean; id: string | undefined },
  leaving: RefObject<boolean>,
  element: HTMLElement | null,
) {
  window.setTimeout(() => {
    const now = previous.current
    if (!element || !now || now.bench !== from.bench || now.id !== from.id)
      return
    leaving.current = false
    element.style.transform = ''
    element.style.opacity = ''
  }, STUCK_RESTORE_MS)
}

/** 换地址一般几百毫秒内落定；过了这么久还在原处就当没换成。 */
const STUCK_RESTORE_MS = 2000

/**
 * 两指横滑换台（桌面触控板，9f-4）：一次手势只换一格；台里本来能横着滚的地方先让它自己滚。
 * ⛔ 画布台（两指滑是平移画布，owner 10-24）。
 */
export function useStudioBenchSwipe({
  contentRef,
  activeId,
  enabled,
  onSwitch,
}: {
  contentRef: RefObject<HTMLDivElement | null>
  activeId: string | undefined
  enabled: boolean
  onSwitch: (item: ShellNavItem) => void
}) {
  const onSwitchRef = useRef(onSwitch)
  useEffect(() => {
    onSwitchRef.current = onSwitch
  }, [onSwitch])

  useEffect(() => {
    const content = contentRef.current
    if (!content || !enabled || activeId === 'canvas') return
    let total = 0
    let fired = false
    let idle: number | undefined

    const onWheel = (event: WheelEvent) => {
      window.clearTimeout(idle)
      idle = window.setTimeout(() => {
        total = 0
        fired = false
      }, STUDIO_SHELL_SWIPE.idleMs)
      if (fired || event.ctrlKey) return
      const { deltaX, deltaY } = event
      if (Math.abs(deltaX) < Math.abs(deltaY) * STUDIO_SHELL_SWIPE.dominance)
        return
      if (scrollsSideways(event.target, content)) {
        total = 0
        return
      }
      total += deltaX
      if (Math.abs(total) < STUDIO_SHELL_SWIPE.thresholdPx) return
      fired = true
      const next =
        STUDIO_SHELL_BENCH_ITEMS[benchIndex(activeId) + (total > 0 ? 1 : -1)]
      total = 0
      if (next) onSwitchRef.current(next)
    }

    content.addEventListener('wheel', onWheel, { passive: true })
    return () => {
      content.removeEventListener('wheel', onWheel)
      window.clearTimeout(idle)
    }
  }, [activeId, contentRef, enabled])
}

/**
 * 从手指底下往上到台框，有没有一层能横着滚。⚠ 滚到头也算（用户 10-25：在「出过的图」那一排
 * 滑到头就换了台）—— 手指在横排上，这一下就归横排。
 */
function scrollsSideways(
  target: EventTarget | null,
  root: HTMLElement,
): boolean {
  let node = target instanceof Element ? target : null
  while (node && node !== root) {
    if (node.scrollWidth > node.clientWidth + 1) {
      const overflowX = getComputedStyle(node).overflowX
      if (overflowX === 'auto' || overflowX === 'scroll') return true
    }
    node = node.parentElement
  }
  return false
}

/**
 * 对话收起时（用户 10-25 ① A）：助手头像落在台的左上角，再点展开。点哪颗收、点同一颗开 ——
 * 对话头里那颗飞过来（`StudioShellAvatarFlight`，落点照这里同一套算法算）。台顶那一行（`data-bench-header`）同一拍往右让位，
 * 头像按那一行的实际位置摆：上下居中、左边对齐它让位前的起点（`--bench-header-inset`），
 * 各台那一行高低不一也对得齐（用户 10-25：「不在一个平行线上」）。找不到那一行就退回板头位置。
 */
export function StudioShellExpandChat({ onExpand }: { onExpand: () => void }) {
  const t = useTranslations('StudioShell')
  const ref = useRef<HTMLButtonElement>(null)
  const [spot, setSpot] = useState<{ top: number; left: number } | null>(null)

  useLayoutEffect(() => {
    const button = ref.current
    const host = button?.offsetParent
    if (!button || !(host instanceof HTMLElement)) return
    const place = () => {
      const row = host.querySelector<HTMLElement>('[data-bench-header]')
      if (!row) {
        setSpot(null)
        return
      }
      const hostRect = host.getBoundingClientRect()
      const rowRect = row.getBoundingClientRect()
      const inset =
        Number.parseFloat(
          getComputedStyle(row).getPropertyValue('--bench-header-inset'),
        ) || 0
      setSpot({
        top:
          rowRect.top -
          hostRect.top +
          (rowRect.height - button.offsetHeight) / 2,
        left: rowRect.left - hostRect.left + inset,
      })
    }
    let observedRow: HTMLElement | null = null
    const observer =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place)
    observer?.observe(host)

    const syncRow = () => {
      const row = host.querySelector<HTMLElement>('[data-bench-header]')
      if (row !== observedRow) {
        if (observedRow) observer?.unobserve(observedRow)
        observedRow = row
        if (observedRow) observer?.observe(observedRow)
      }
      place()
    }
    syncRow()

    // 路由或方言切换时（如自然语言 bottom 切到标签台 columns）原 [data-bench-header]
    // 会被卸载替换；ResizeObserver 只盯旧节点，靠 MutationObserver 重新锚定新节点。
    const mutationObserver =
      typeof MutationObserver === 'undefined'
        ? null
        : new MutationObserver(syncRow)
    mutationObserver?.observe(host, { childList: true, subtree: true })
    // 宽度不变的那一行（画布左上角那颗药丸）只是被挪过来：收完那一拍的过渡结束再摆一次。
    host.addEventListener('transitionend', syncRow)
    return () => {
      observer?.disconnect()
      mutationObserver?.disconnect()
      host.removeEventListener('transitionend', syncRow)
    }
  }, [])

  return (
    <BarTip label={t('expandChat')}>
      <button
        ref={ref}
        type="button"
        aria-label={t('expandChat')}
        data-testid="studio-shell-expand-chat"
        {...{ [STUDIO_SHELL_AVATAR_ATTR]: 'bench' }}
        onClick={onExpand}
        style={spot ?? undefined}
        className="touch-target absolute top-2.5 left-3 z-20 hidden size-8 rounded-full transition-transform duration-fast ease-standard active:scale-98 focus-visible:outline-none focus-visible:shadow-focus motion-reduce:transition-none lg:block"
      >
        <StudioOperatorCurrentAvatar />
      </button>
    </BarTip>
  )
}

function BarTip({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side="right">{label}</TooltipContent>
    </Tooltip>
  )
}
