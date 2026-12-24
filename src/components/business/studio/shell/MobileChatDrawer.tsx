'use client'

import { useEffect, useRef, useState } from 'react'
import { useAuth } from '@clerk/nextjs'
import { useTranslations } from 'next-intl'

import {
  MOBILE_DRAWER_CHAT_ITEM,
  MOBILE_DRAWER_FOLDED_HEIGHT,
  MOBILE_DRAWER_LIBRARY_HEIGHT,
  MOBILE_DRAWER_ME_ITEM,
  MOBILE_DRAWER_STUDIOS_HEIGHT,
  MOBILE_EDGE_SWIPE,
  SHELL_NAV_TOOLS,
  STUDIO_LIBRARY_TAB_ITEMS,
  STUDIO_MINE_ITEMS,
  activeShellTool,
  isShellNavItemActive,
  isStudioChatPath,
  type ShellNavItem,
} from '@/constants/navigation'
import { ChevronDown, Library, Sparkles, SquarePen } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { SearchField } from '@/components/ui/search-field'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
} from '@/components/ui/sheet'
import { ProfileAvatar } from '@/components/layout/ProfileAvatar'
import { StudioOperatorSessionDeleteDialog } from '@/features/assistant'
import { ShellHistoryRows } from '@/components/business/studio/shell/ShellHistoryMenu'
import {
  setMobileDrawerOpen,
  useMobileDrawerOpen,
} from '@/hooks/use-mobile-drawer'
import {
  useLastChatPath,
  useLastStudioToolId,
} from '@/hooks/use-mobile-nav-memory'
import { useMyProfile } from '@/hooks/use-my-profile'
import {
  useShellHistoryActions,
  useShellHistoryList,
  useShellNewChat,
  type ShellHistoryActions,
} from '@/hooks/use-shell-history'
import { useSignInGate } from '@/hooks/use-sign-in-gate'
import { useStudioOperatorSelector } from '@/hooks/use-studio-operator-store'
import { Link, usePathname } from '@/i18n/navigation'
import {
  libraryCategoryFromPath,
  studioBenchHref,
} from '@/lib/studio-shell-route'
import { cn } from '@/lib/utils'
import {
  ASSISTANT_CONVERSATION_LIMITS,
  type AssistantConversationSummary,
} from '@/types/assistant-conversation'

const closeDrawer = () => setMobileDrawerOpen(false)

/** 抽屉里一行：44 高、左右各缩 8、圆角 10；当前那一行灰底加粗。 */
const DRAWER_ROW_CLASS =
  'touch-target-y flex h-11 w-full items-center gap-3 rounded-lg px-2.5 text-2sm text-foreground transition-colors duration-fast ease-standard hover:tint-hover active:bg-muted focus-visible:outline-none focus-visible:shadow-focus'

function DrawerLink({
  href,
  label,
  icon: Icon,
  active,
  compact = false,
  testId,
}: {
  href: string
  label: string
  icon: ShellNavItem['icon']
  active: boolean
  /** 「工作台」「库」摊开后那两列里的一格：矮一点、图标小一号。 */
  compact?: boolean
  testId: string
}) {
  return (
    <Link
      href={href}
      aria-current={active ? 'page' : undefined}
      data-testid={testId}
      onClick={closeDrawer}
      className={cn(
        DRAWER_ROW_CLASS,
        compact && 'h-10 gap-2',
        active && 'bg-row-selected font-semibold',
      )}
    >
      <Icon
        className={cn(
          'shrink-0',
          compact ? 'size-4' : 'size-4.5',
          active ? 'text-foreground' : 'text-ink-2',
        )}
        aria-hidden
      />
      <span className="min-w-0 flex-1 truncate">{label}</span>
    </Link>
  )
}

/** 「工作台 ▾」「库 ▾」同一个组件：一行标题，点开是两列图标加字；收着时右边写着在用哪一个。 */
function DrawerGroup({
  id,
  label,
  icon: Icon,
  items,
  activeId,
  badge,
  open,
  onToggle,
  hrefOf,
}: {
  id: 'studios' | 'library'
  label: string
  icon: ShellNavItem['icon']
  items: readonly ShellNavItem[]
  activeId: string | null
  badge?: string
  open: boolean
  onToggle(): void
  hrefOf(item: ShellNavItem): string
}) {
  const t = useTranslations()
  return (
    <section aria-label={label}>
      <button
        type="button"
        aria-expanded={open}
        data-testid={`studio-mobile-drawer-${id}-toggle`}
        onClick={onToggle}
        className={cn(
          'touch-target-y',
          DRAWER_ROW_CLASS,
          activeId && 'font-semibold',
        )}
      >
        <Icon
          className={cn(
            'size-4.5 shrink-0',
            activeId ? 'text-foreground' : 'text-ink-2',
          )}
          aria-hidden
        />
        <span className="min-w-0 flex-1 truncate text-left">{label}</span>
        {!open && badge ? (
          <span className="max-w-28 truncate text-2xs font-normal text-muted-foreground">
            {badge}
          </span>
        ) : null}
        <ChevronDown
          className={cn(
            'size-4 shrink-0 text-muted-foreground transition-transform duration-base ease-standard motion-reduce:transition-none',
            open && 'rotate-180',
          )}
          aria-hidden
        />
      </button>
      <div
        className="mobile-drawer-disclosure"
        data-open={open ? 'true' : 'false'}
      >
        <div inert={!open}>
          <div
            data-testid={`studio-mobile-drawer-${id}-grid`}
            className="grid grid-cols-2 pb-1"
          >
            {items.map((item) => (
              <DrawerLink
                key={item.id}
                compact
                href={hrefOf(item)}
                label={t(item.labelKey)}
                icon={item.icon}
                active={activeId === item.id}
                testId={`studio-mobile-drawer-${id}-${item.id}`}
              />
            ))}
          </div>
        </div>
      </div>
    </section>
  )
}

/**
 * 手机（<768）唯一的一层导航：左侧滑出的抽屉（暖石底），行直接排在底上，⛔ 套卡、⛔ 灰格。
 * 从上到下：
 * - 搜索 + 黑色新对话键（一直在最上面）；
 * - 去处：对话 · 画廊 · 素材 · 提示词 · 角色（顺序照桌面左栏「我的」）；
 * - 「工作台 ▾」：平时收着、写着最近那个台，人在台上才自己展开（台带着这段对话 `?c=` 走）；
 * - 「库 ▾」：平时就开着、不记开合；
 * - 屏幕矮到历史露不出三行时，这两组先收着（`MOBILE_DRAWER_FOLDED_HEIGHT`），工作台先占；
 * - 历史对话（今天 / 昨天 / 更早）；搜索时上面几组让开，只剩结果；
 * - 最底一根细线、一行「我的」（头像 + 名字）。
 *
 * 没登录：没有对话可搜可看，只留去处；最底下那一格是「登录」（登完回到这一页）。
 */
export function MobileChatDrawer() {
  const label = useTranslations('MobileNav')('drawer.label')
  const open = useMobileDrawerOpen()
  const history = useShellHistoryActions()
  const [deleteTarget, setDeleteTarget] =
    useState<AssistantConversationSummary | null>(null)

  // 全站手机页支持从屏幕左缘右滑单手呼出侧栏（有弹窗/查看器开着时不抢手势）。
  useEffect(() => {
    if (open) return
    let start: { x: number; y: number } | null = null
    const down = (event: TouchEvent) => {
      if (document.querySelector('[role="dialog"]')) return
      const touch = event.touches[0]
      start =
        event.touches.length === 1 && touch.clientX <= MOBILE_EDGE_SWIPE.edgePx
          ? { x: touch.clientX, y: touch.clientY }
          : null
    }
    const up = (event: TouchEvent) => {
      if (!start) return
      const touch = event.changedTouches[0]
      const dx = touch.clientX - start.x
      const dy = Math.abs(touch.clientY - start.y)
      start = null
      if (dx >= MOBILE_EDGE_SWIPE.triggerPx && dy <= MOBILE_EDGE_SWIPE.slopPx) {
        setMobileDrawerOpen(true)
      }
    }
    window.addEventListener('touchstart', down, { passive: true })
    window.addEventListener('touchend', up, { passive: true })
    return () => {
      window.removeEventListener('touchstart', down)
      window.removeEventListener('touchend', up)
    }
  }, [open])

  return (
    <>
      <Sheet open={open} onOpenChange={setMobileDrawerOpen}>
        <SheetContent
          side="left"
          showCloseButton={false}
          data-testid="studio-mobile-drawer"
          className="flex w-5/6 max-w-82 flex-col gap-0 border-r-0 bg-bubble p-0 dark:bg-background lg:hidden"
        >
          <SheetTitle className="sr-only">{label}</SheetTitle>
          <SheetDescription className="sr-only">{label}</SheetDescription>
          <MobileDrawerBody
            history={history}
            onRequestDelete={setDeleteTarget}
          />
        </SheetContent>
      </Sheet>

      <StudioOperatorSessionDeleteDialog
        target={deleteTarget}
        onClose={() => setDeleteTarget(null)}
        onDelete={async () =>
          deleteTarget ? history.remove(deleteTarget) : false
        }
      />
    </>
  )
}

/** 抽屉里面那一整块：拉开才挂上，收起就卸下（搜索词、折叠都从头来）。 */
function MobileDrawerBody({
  history,
  onRequestDelete,
}: {
  history: ShellHistoryActions
  onRequestDelete(session: AssistantConversationSummary): void
}) {
  const t = useTranslations()
  const tMobile = useTranslations('MobileNav')
  const tShell = useTranslations('StudioShell')
  const pathname = usePathname()
  const signedOut = useAuth().isSignedIn === false
  const { ensureSignedIn } = useSignInGate()
  const lastChatPath = useLastChatPath()
  const lastToolId = useLastStudioToolId()
  const sessionId = useStudioOperatorSelector((state) => state.sessionId)
  const { profile } = useMyProfile()
  const list = useShellHistoryList()
  const newChat = useShellNewChat()
  const scrollRef = useRef<HTMLDivElement>(null)
  const meLabel = t(MOBILE_DRAWER_ME_ITEM.labelKey)

  const activeTool = activeShellTool(pathname) ?? null
  const badgeTool =
    activeTool ??
    SHELL_NAV_TOOLS.find((item) => item.id === lastToolId) ??
    SHELL_NAV_TOOLS[0]
  const category = libraryCategoryFromPath(pathname)
  const activeLibrary =
    STUDIO_LIBRARY_TAB_ITEMS.find((item) => item.id === category) ?? null
  // 只在客户端点开后才挂上，读得到真窗口高。没登录没有历史要让，放得下多少都行。
  const roomFor = (height: number) =>
    signedOut || window.innerHeight >= MOBILE_DRAWER_FOLDED_HEIGHT + height
  const [studiosOpen, setStudiosOpen] = useState(
    () => activeTool !== null && roomFor(MOBILE_DRAWER_STUDIOS_HEIGHT),
  )
  const [libraryOpen, setLibraryOpen] = useState(() =>
    roomFor(
      MOBILE_DRAWER_LIBRARY_HEIGHT +
        (studiosOpen ? MOBILE_DRAWER_STUDIOS_HEIGHT : 0),
    ),
  )

  return (
    <>
      {signedOut ? (
        <div className="shrink-0 pt-safe-inset-top" />
      ) : (
        <div className="shrink-0 border-b border-border px-3 pt-safe-inset-top">
          <div className="flex items-center gap-2 py-2.5">
            <SearchField
              value={list.query}
              onChange={list.setQuery}
              label={tShell('historySearch')}
              placeholder={tShell('historySearch')}
              maxLength={ASSISTANT_CONVERSATION_LIMITS.titleMaxLength}
              data-testid="studio-mobile-drawer-search"
              className="h-10 flex-1 bg-card shadow-ring dark:bg-popover"
            />
            <Button
              size="icon-lg"
              disabled={newChat.disabled}
              aria-label={tShell('newChat')}
              data-testid="studio-mobile-drawer-new-chat"
              onClick={() => {
                closeDrawer()
                newChat.start()
              }}
            >
              <SquarePen className="size-4.5" aria-hidden />
            </Button>
          </div>
        </div>
      )}

      <div
        ref={scrollRef}
        className="scrollbar-none min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 py-2"
      >
        {list.query.trim() ? null : (
          <>
            <nav
              aria-label={tMobile('tabs.label')}
              data-testid="studio-mobile-drawer-nav"
            >
              <DrawerLink
                href={lastChatPath ?? MOBILE_DRAWER_CHAT_ITEM.href}
                label={t(MOBILE_DRAWER_CHAT_ITEM.labelKey)}
                icon={MOBILE_DRAWER_CHAT_ITEM.icon}
                active={isStudioChatPath(pathname)}
                testId="studio-mobile-drawer-link-chat"
              />
              {STUDIO_MINE_ITEMS.map((item) => (
                <DrawerLink
                  key={item.id}
                  href={item.href}
                  label={t(item.labelKey)}
                  icon={item.icon}
                  active={
                    category === item.id || isShellNavItemActive(item, pathname)
                  }
                  testId={`studio-mobile-drawer-link-${item.id}`}
                />
              ))}
            </nav>
            <DrawerGroup
              id="studios"
              label={tMobile('drawer.studios')}
              icon={Sparkles}
              items={SHELL_NAV_TOOLS}
              activeId={activeTool?.id ?? null}
              badge={t(badgeTool.labelKey)}
              open={studiosOpen}
              onToggle={() => setStudiosOpen((prev) => !prev)}
              hrefOf={(item) => studioBenchHref(item.href, sessionId)}
            />
            <DrawerGroup
              id="library"
              label={tShell('library')}
              icon={Library}
              items={STUDIO_LIBRARY_TAB_ITEMS}
              activeId={activeLibrary?.id ?? null}
              badge={activeLibrary ? t(activeLibrary.labelKey) : undefined}
              open={libraryOpen}
              onToggle={() => setLibraryOpen((prev) => !prev)}
              hrefOf={(item) => item.href}
            />
          </>
        )}

        {signedOut ? null : (
          <div data-testid="studio-mobile-drawer-history">
            <ShellHistoryRows
              list={list}
              actions={history}
              scrollRef={scrollRef}
              onPicked={closeDrawer}
              onRequestDelete={onRequestDelete}
              testId="studio-mobile-drawer-history"
            />
          </div>
        )}
      </div>

      <div
        className={cn(
          'shrink-0 border-t border-border pb-safe-bottom',
          signedOut ? 'px-3 pt-2' : 'px-2 pt-1',
        )}
      >
        {signedOut ? (
          <Button
            size="lg"
            data-testid="studio-mobile-drawer-sign-in"
            onClick={() => {
              closeDrawer()
              ensureSignedIn()
            }}
            className="w-full"
          >
            {t('Navbar.signIn')}
          </Button>
        ) : (
          <Link
            href={MOBILE_DRAWER_ME_ITEM.href}
            aria-current={
              isShellNavItemActive(MOBILE_DRAWER_ME_ITEM, pathname)
                ? 'page'
                : undefined
            }
            data-testid="studio-mobile-drawer-me"
            onClick={closeDrawer}
            className={cn(
              DRAWER_ROW_CLASS,
              'h-13 gap-2.5 font-semibold aria-[current=page]:bg-row-selected',
            )}
          >
            <ProfileAvatar
              avatarUrl={profile?.avatarUrl}
              name={profile?.displayName ?? profile?.username}
              size={32}
              className="size-8 shrink-0"
              iconClassName="size-4"
            />
            <span className="min-w-0 flex-1 truncate">
              {profile?.displayName ?? profile?.username ?? meLabel}
            </span>
            {/* 看得见的只有名字：读屏再补一句这一行去哪。 */}
            {profile ? <span className="sr-only">{meLabel}</span> : null}
          </Link>
        )}
      </div>
    </>
  )
}
