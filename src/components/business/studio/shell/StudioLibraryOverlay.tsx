'use client'

import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import { useReducedMotion } from 'motion/react'
import { useTranslations } from 'next-intl'

import { ArrowLeft } from '@/components/icons'
import { SHELL_MOTION } from '@/constants/motion'
import { STUDIO_LIBRARY_ITEMS } from '@/constants/navigation'
import { ROUTES } from '@/constants/routes'
import {
  STUDIO_LIBRARY_CATEGORY_IDS,
  STUDIO_LIBRARY_TAB_IDS,
  studioLibraryPath,
  type StudioShellOverlayId,
} from '@/constants/studio-shell'
import { StudioOperatorDetachedScope } from '@/contexts/studio-operator-host'
import {
  AssistantAvatarGlyph,
  assistantGlyphLetterName,
} from '@/features/assistant'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import { useAssistantPersona } from '@/hooks/use-assistant-persona'
import {
  setLibraryViewCategory,
  takeLibraryOpenedByAssistant,
  useLibraryHasOpenItem,
  useLibraryPills,
} from '@/hooks/use-library-view'
import { Link } from '@/i18n/navigation'
import { shellEnter } from '@/lib/studio-shell-motion'
import { cn } from '@/lib/utils'

/**
 * 库叠层（第 9f 步方向 E，9f-2a）：`/library/<类>` 的页面不在原地画，而是**传送**到外壳
 * 白板上的落点里 —— 库是整页（ui-spec §9「库 `LibraryPage`」）：盖满白板、台不卸载只是被盖住，
 * 对话收着，左上那颗助手头像把对话从左边叫出来（和工作台、首页一致）。
 *
 * ⭐ 为什么传送：从外壳里点开库是软跳转，Next 把台留在 `children` 里不卸载，库走 `@library`
 *   那一格（拦截路由）；直接打开 / 刷新时库就是 `children` 本身。两种情况页面落在不同的位置，
 *   传送到同一个落点，长得就一样。
 * ⚠ 落点只在客户端有（外壳挂上之后），首帧不画库 —— 服务端画好的那一份等水化后接上。
 * 「我的主页」（`profile`，9f-2e）同一个落点：顶上不列库的各类，只写标题。
 */
interface StudioLibraryTarget {
  target: HTMLElement | null
  /**
   * 就地画（<768 直接打开库，见 `StudioShell`）时地址上的那一样；⛔ 传送。库里换类是软跳转，
   * 上一类还留在 `children` 里，只画地址说的那一类，⛔ 两类叠着画。`null` = 照常传送。
   */
  inPlace: StudioShellOverlayId | null
  /**
   * `@library` 那一格里挂着库（拦截路由）。直接打开库之后再软跳转换类，旧那一类还留在
   * `children` 里，新那一类进了 `@library`：这时 `children` 那一份让位，⛔ 两类叠在同一个落点。
   */
  slotOverlayOpen: boolean
  /** `@library` 那一格里的库挂上时登记，返回撤销。 */
  registerSlotOverlay: () => () => void
  setOpenCategory: (category: StudioShellOverlayId | null) => void
  close: () => void
  /** 库里左上那颗助手头像：对话从左边出来接着聊（ui-spec §9「库 + 助手」）。 */
  setAssistantOpen: (open: boolean) => void
}

export const StudioLibraryTargetContext =
  createContext<StudioLibraryTarget | null>(null)

/**
 * 库里助手开没开着，单独一份：⛔ 放进 `StudioLibraryTargetContext` —— 叫出 / 收起助手那一下
 * 所有读落点的库页（素材页上千张格子）整页跟着重渲（11-18 实测 450–580ms 不出帧）。
 */
export const StudioLibraryAssistantOpenContext = createContext(false)

/** 外壳把 `@library` 那一格包在这里面：库知道自己是拦截路由那一份还是 `children` 那一份。 */
export const StudioLibrarySlotContext = createContext(false)

/**
 * 登记着的叠层。同一类会同时挂着两份：`page.tsx` 那一份包着还在路上的正文，`loading.tsx` 的占位
 * 那一份等正文到了才收（两份谁先登记不一定）。全都收掉了才算库关了，⛔ 占位一收就当库关了。
 */
const openRegistrations = new Map<symbol, StudioShellOverlayId>()

export function StudioLibraryOverlay({
  category,
  children,
}: {
  category: StudioShellOverlayId
  children: ReactNode
}) {
  const slot = useContext(StudioLibraryTargetContext)
  const fromSlot = useContext(StudioLibrarySlotContext)
  const setOpenCategory = slot?.setOpenCategory
  const setAssistantOpen = slot?.setAssistantOpen
  const registerSlotOverlay = slot?.registerSlotOverlay
  // `@library` 那一份登记上了才算数、`children` 那一份同一拍让位：收与开落在同一次提交里
  //（先收后开），⛔ 旧那一份收的时候把新那一类记下的「开着哪类」清掉。
  const slotOverlayOpen = slot?.slotOverlayOpen ?? false
  const active =
    (fromSlot ? slotOverlayOpen : !slotOverlayOpen) &&
    (!slot?.inPlace || slot.inPlace === category)

  // 布局期登记：上屏之前就换好，⛔ 两类叠着、⛔ 空一帧。
  useLayoutEffect(() => {
    if (fromSlot && registerSlotOverlay) return registerSlotOverlay()
  }, [fromSlot, registerSlotOverlay])

  useEffect(() => {
    if (!setOpenCategory || !active) return
    const registration = Symbol(category)
    openRegistrations.set(registration, category)
    setOpenCategory(category)
    setLibraryViewCategory(category)
    if (takeLibraryOpenedByAssistant()) setAssistantOpen?.(true)
    return () => {
      // 还有别的份登记着（占位收了、正文还在；换类时新那一类已经挂上）就交给它：⛔ 清成「没开」——
      // 库还画着，外壳却当它收了（对话没有收起、头像叫不出助手、助手不知道在看哪类）。
      openRegistrations.delete(registration)
      const remaining = [...openRegistrations.values()].at(-1) ?? null
      setOpenCategory(remaining)
      setLibraryViewCategory(remaining)
    }
  }, [active, category, setAssistantOpen, setOpenCategory])

  // 不在外壳里（不该发生）就原地画，⛔ 白屏。
  if (!slot) return <>{children}</>
  if (!active) return null
  if (slot.inPlace) {
    if (MOBILE_ME_SUBPAGE_CATEGORIES.has(category)) {
      return (
        <MobileMeSubpageFrame category={category}>
          {children}
        </MobileMeSubpageFrame>
      )
    }
    return <>{children}</>
  }
  if (!slot.target) return null

  return createPortal(
    <StudioOperatorDetachedScope>
      <StudioLibraryFrame category={category} fromSlot={fromSlot}>
        {children}
      </StudioLibraryFrame>
    </StudioOperatorDetachedScope>,
    slot.target,
  )
}

/**
 * 上一个叠层什么时候、哪一类收掉的：库里换类是软跳转，旧那一类卸掉、新那一类紧跟着挂上
 *（同一次提交里），挂上时看到「刚刚还有一类」= 换类（滑），否则 = 库刚盖上来（叠）。
 */
let lastFrameGone: { category: StudioShellOverlayId; at: number } | null = null
/** 卸掉到挂上隔这么久以内算「换类」。 */
const CATEGORY_SWITCH_WINDOW_MS = 250

function categoryIndex(category: StudioShellOverlayId): number {
  return (STUDIO_LIBRARY_CATEGORY_IDS as readonly string[]).indexOf(category)
}

/**
 * 库的「叠」与「滑」（9f-4）：库从左栏那一侧盖满白板；库里换类时正文按类在顶上的先后左右滑。
 * 台不卸载，只是被盖住。
 */
function useLibraryFrameMotion(
  category: StudioShellOverlayId,
  fromSlot: boolean,
) {
  const reduceMotion = useReducedMotion()
  const frameRef = useRef<HTMLElement | null>(null)
  const bodyRef = useRef<HTMLDivElement | null>(null)

  useLayoutEffect(() => {
    const frame = frameRef.current
    const body = bodyRef.current
    const before = lastFrameGone
    lastFrameGone = null
    // 同一类卸掉又马上挂上 = 「还在取」那一拍换成了真页面（`StudioLibraryLoading`），原地接上不再动。
    const sameCategoryRemount =
      before !== null &&
      before.category === category &&
      performance.now() - before.at < CATEGORY_SWITCH_WINDOW_MS
    let cancelMotion: (() => void) | undefined
    if (frame && body && !reduceMotion && !sameCategoryRemount) {
      if (
        before &&
        before.category !== category &&
        performance.now() - before.at < CATEGORY_SWITCH_WINDOW_MS
      ) {
        const dir =
          categoryIndex(category) >= categoryIndex(before.category) ? 1 : -1
        cancelMotion = shellEnter(
          body,
          { x: dir * SHELL_MOTION.slideOffsetPx, opacity: 0 },
          SHELL_MOTION.slideS,
        )
      } else if (fromSlot) {
        // 仅从工作台软跳转叠上来时（拦截路由 `@library`）从左侧滑入；
        // 直接打开 / 刷新 `/library/*` 时底下没有工作台，原地直接呈现。
        cancelMotion = shellEnter(frame, { x: '-100%' }, SHELL_MOTION.stackS)
      }
    }
    return () => {
      cancelMotion?.()
      lastFrameGone = { category, at: performance.now() }
    }
  }, [category, fromSlot, reduceMotion])

  return { frameRef, bodyRef }
}

function StudioLibraryFrame({
  category,
  fromSlot,
  children,
}: {
  category: StudioShellOverlayId
  fromSlot: boolean
  children: ReactNode
}) {
  const t = useTranslations('StudioShell')
  const tAll = useTranslations()
  const { frameRef, bodyRef } = useLibraryFrameMotion(category, fromSlot)
  const pageItem = isLibraryTab(category)
    ? undefined
    : STUDIO_LIBRARY_ITEMS.find((item) => item.id === category)

  return (
    <section
      ref={frameRef}
      aria-label={t('library')}
      data-testid="studio-library-overlay"
      data-category={category}
      className="flex size-full min-h-0 flex-col bg-background"
    >
      <div className="flex h-13 shrink-0 items-center gap-1.5 border-b border-border/60 px-4 md:px-5.5">
        {/* 最左一颗助手头像（所有库同一颗，和工作台、首页一样从左边叫出助手）。 */}
        <StudioLibraryAssistantAvatar />
        {pageItem ? (
          // 不算库的那几样（用户 10-25）：画廊 / 素材 / 角色 / 提示词各从左栏点开，整页，顶上只写名字。
          <h2 className="min-w-0 truncate px-2 text-md font-semibold text-foreground">
            {tAll(pageItem.labelKey)}
          </h2>
        ) : category === 'profile' ? (
          // 同素材 / 角色 / 提示词：顶上只写名字（owner 2026-11-05 去掉「去库里管理」）。
          <h2 className="min-w-0 truncate px-2 text-md font-semibold text-foreground">
            {tAll('Navbar.links.profile')}
          </h2>
        ) : (
          <nav
            aria-label={t('library')}
            className="flex min-w-0 items-center gap-0.5 overflow-x-auto scrollbar-none"
          >
            {LIBRARY_TAB_ITEMS.map((item) => {
              const active = item.id === category
              return (
                <Link
                  key={item.id}
                  href={studioLibraryPath(item.id)}
                  replace
                  aria-current={active ? 'page' : undefined}
                  className={cn(TAB_CLASS, active && TAB_ACTIVE_CLASS)}
                >
                  {tAll(item.labelKey)}
                </Link>
              )
            })}
          </nav>
        )}
      </div>
      <div
        ref={bodyRef}
        className="library-overlay-body min-h-0 flex-1 overflow-y-auto"
      >
        {children}
      </div>
    </section>
  )
}

/**
 * 手机「我的」（`/settings`）下点进去的 6 个二级页：没有自己的顶栏时在 PWA / 主屏模式下会变成
 * 导航死胡同。手机端原地画时统一包一层与 `SettingsShell` 同款的 `← <页名>` 顶栏，桌面不出现。
 */
const MOBILE_ME_SUBPAGE_CATEGORIES = new Set<StudioShellOverlayId>([
  'tutorials',
  'profile',
  'prompts',
  'lora',
  'tavern',
  'tags',
  'voices',
])

function MobileMeSubpageFrame({
  category,
  children,
}: {
  category: StudioShellOverlayId
  children: ReactNode
}) {
  const tAll = useTranslations()
  const tSettings = useTranslations('Settings')
  const detailOpen = useLibraryHasOpenItem()
  const item = STUDIO_LIBRARY_ITEMS.find((entry) => entry.id === category)
  const title =
    category === 'profile'
      ? tAll('Navbar.links.profile')
      : item
        ? tAll(item.labelKey)
        : ''

  if (category === 'profile') {
    return (
      <div className="flex min-h-svh flex-col bg-background">
        <header className="sticky top-0 z-30 flex h-12 shrink-0 items-center border-b border-border/50 bg-background/90 px-3 backdrop-blur-md lg:hidden">
          <Link
            href={ROUTES.SETTINGS}
            aria-label={tSettings('backToList')}
            className="touch-target grid size-9 shrink-0 place-items-center rounded-full text-foreground transition-colors duration-fast active:bg-muted focus-visible:outline-none focus-visible:shadow-focus"
          >
            <ArrowLeft className="size-5" aria-hidden />
          </Link>
          <span className="pointer-events-none absolute left-1/2 -translate-x-1/2 truncate text-md font-semibold text-foreground">
            {title}
          </span>
        </header>
        {children}
      </div>
    )
  }

  const warmGround = category === 'voices'

  return (
    <div
      className={cn(
        'flex h-page flex-col overflow-hidden',
        warmGround ? 'bg-bubble dark:bg-background' : 'bg-background',
      )}
    >
      {detailOpen ? null : (
        <header
          className={cn(
            'flex h-12 shrink-0 items-center border-b border-border/50 px-3 backdrop-blur-md lg:hidden',
            warmGround
              ? 'bg-bubble/90 dark:bg-background/90'
              : 'bg-background/90',
          )}
        >
          <Link
            href={ROUTES.SETTINGS}
            aria-label={tSettings('backToList')}
            className="touch-target grid size-9 shrink-0 place-items-center rounded-full text-foreground transition-colors duration-fast active:bg-muted focus-visible:outline-none focus-visible:shadow-focus"
          >
            <ArrowLeft className="size-5" aria-hidden />
          </Link>
          <span className="pointer-events-none absolute left-1/2 -translate-x-1/2 truncate text-md font-semibold text-foreground">
            {title}
          </span>
        </header>
      )}
      <div className="library-overlay-body min-h-0 flex-1 overflow-y-auto">
        {children}
      </div>
    </div>
  )
}

/** 顶上一排换类：库只放公开来源那几样（LoRA · 酒馆 · 标签 · 音色，用户 10-25）。 */
const LIBRARY_TAB_ITEMS = STUDIO_LIBRARY_ITEMS.filter((item) =>
  isLibraryTab(item.id),
)

function isLibraryTab(id: string): boolean {
  return (STUDIO_LIBRARY_TAB_IDS as readonly string[]).includes(id)
}

/** 顶上一排换类（样件 S13）：字，当前那一类浅灰底药丸。 */
const TAB_CLASS =
  'flex h-8 shrink-0 items-center rounded-full px-3 text-2sm text-ink-2 transition-colors duration-fast ease-standard hover:tint-hover hover:text-foreground focus-visible:outline-none focus-visible:shadow-focus'

const TAB_ACTIVE_CLASS = 'bg-muted font-semibold text-foreground shadow-ring'

/**
 * 库里换类时新那一类还没到的那一拍（各类的 `loading.tsx`）：顶上页签当场换过去、正文先空着
 * 滑进来，到了再填上 —— 点下去立刻有反应，⛔ 停在旧那一类上干等服务器（2026-10-27）。
 * 正文那一块由各类的 `loading.tsx` 传进来：工具行 + 这一类自己格子形状的静止灰块（`LibraryPageSkeleton`）。
 */
export function StudioLibraryLoading({
  category,
  children,
}: {
  category: StudioShellOverlayId
  /** 这一类自己的占位（与真页面同形的骨架）；不给 = 空着。 */
  children?: ReactNode
}) {
  return (
    <StudioLibraryOverlay category={category}>
      {children ?? <div aria-busy="true" className="h-full" />}
    </StudioLibraryOverlay>
  )
}

/**
 * 库顶上最左那颗助手头像（所有库同一颗，在库框顶上那一行）：点一下叫出助手（对话从左边出来，
 * 和工作台、首页对齐；收回走对话头的收起键）。库页报了给助手的药丸（角色：打开着的她缺什么，
 * `useReportLibraryPills`）= 有事要叫你，亮一颗小点。不在外壳里、或手机上不画。
 */
function StudioLibraryAssistantAvatar() {
  const t = useTranslations('StudioShell')
  const slot = useContext(StudioLibraryTargetContext)
  const assistantOpen = useContext(StudioLibraryAssistantOpenContext)
  const { persona } = useAssistantPersona()
  const dot = Boolean(useLibraryPills()?.length)
  // 助手开着时对话头已经有它那颗头像（收起键也在那儿），这里让掉：左上只留一颗。
  if (!slot || assistantOpen) return null
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={t('libraryAssistant')}
          data-testid="studio-library-assistant-avatar"
          onClick={() => slot.setAssistantOpen(true)}
          className="touch-target hidden size-8 shrink-0 place-items-center rounded-full bg-raise shadow-soft transition-transform duration-fast ease-standard active:scale-98 focus-visible:outline-none focus-visible:shadow-focus lg:grid"
        >
          <span className="grid size-7 place-items-center overflow-hidden rounded-full">
            <AssistantAvatarGlyph
              presetId={persona.avatarPreset ?? null}
              letterName={assistantGlyphLetterName(persona)}
            />
          </span>
          {dot ? (
            <span
              aria-hidden
              className="absolute top-0 right-0 size-2 rounded-full bg-highlight ring-2 ring-background"
            />
          ) : null}
        </button>
      </TooltipTrigger>
      <TooltipContent>{t('libraryAssistant')}</TooltipContent>
    </Tooltip>
  )
}
