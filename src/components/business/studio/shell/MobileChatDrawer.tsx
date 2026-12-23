'use client'

import { useEffect, useRef, useState } from 'react'
import { useAuth } from '@clerk/nextjs'
import { useTranslations } from 'next-intl'

import {
  MOBILE_EDGE_SWIPE,
  MOBILE_TABS,
  SHELL_NAV_TOOLS,
  activeShellTool,
  isShellNavItemActive,
  isStudioChatPath,
  type ShellNavItem,
} from '@/constants/navigation'
import { ROUTES } from '@/constants/routes'
import {
  ChevronDown,
  ChevronRight,
  Sparkles,
  SquarePen,
} from '@/components/icons'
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
import { studioBenchHref } from '@/lib/studio-shell-route'
import { cn } from '@/lib/utils'
import {
  ASSISTANT_CONVERSATION_LIMITS,
  type AssistantConversationSummary,
} from '@/types/assistant-conversation'

const CHAT_TAB_ITEM = MOBILE_TABS.find((item) => item.id === 'chat')!
const PROFILE_TAB_ITEM = MOBILE_TABS.find((item) => item.id === 'profile')!
const DRAWER_GO_ITEMS = MOBILE_TABS.filter(
  (item) => item.id !== 'chat' && item.id !== 'profile',
)

const INSET_CARD_CLASS = 'rounded-20 bg-card p-1.5 shadow-ring dark:bg-popover'

/** 抽屉里一行：44 高，当前那一行灰底加粗。 */
const DRAWER_ROW_CLASS =
  'touch-target-y flex h-11 w-full items-center gap-3 rounded-lg px-2.5 text-2sm text-foreground transition-colors duration-fast ease-standard hover:tint-hover active:bg-muted focus-visible:outline-none focus-visible:shadow-focus'

function SpaceRow({
  href,
  label,
  icon: Icon,
  active,
  testId,
  onSelect,
}: {
  href: string
  label: string
  icon: ShellNavItem['icon']
  active: boolean
  testId: string
  onSelect: () => void
}) {
  return (
    <Link
      href={href}
      aria-current={active ? 'page' : undefined}
      data-testid={testId}
      onClick={onSelect}
      className={cn(
        DRAWER_ROW_CLASS,
        active && 'bg-row-selected font-semibold',
      )}
    >
      <Icon
        className={cn(
          'size-4.5 shrink-0',
          active ? 'text-foreground' : 'text-ink-2',
        )}
        aria-hidden
      />
      <span className="min-w-0 flex-1 truncate">{label}</span>
    </Link>
  )
}

/**
 * 手机全站统一 Apple HIG 分组侧滑抽屉（S1 暖石底 + 浮白圆角分组卡 + 一体顺滑竖滚）：
 * - **顶部磨砂条**：全圆纯白搜索胶囊 + 黑色圆形新对话键（与全站 `rounded-full` 控件同源）；
 * - **一体滚动主体**：
 *   1. 白卡 1 · 主空间（对话 · 素材 · 画廊 · 角色）；
 *   2. 白卡 2 · 创作台原生折叠组（在创作台上自动展开、平时收起只占一行并展示最近台胶囊，展开为对称双列 7 台，带 `?c=` 同会话继承）；
 *   3. 分组白卡 · 历史对话（今天 / 昨天 / 更早；输入搜索词时自动隐藏上方导航聚焦结果）；
 * - **底部磨砂栏**：常驻纯白「我的（主页 · 提示词 · 设置）」卡片。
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
        event.touches.length === 1 &&
        touch.clientX <= MOBILE_EDGE_SWIPE.edgePx + 4
          ? { x: touch.clientX, y: touch.clientY }
          : null
    }
    const up = (event: TouchEvent) => {
      if (!start) return
      const touch = event.changedTouches[0]
      const dx = touch.clientX - start.x
      const dy = Math.abs(touch.clientY - start.y)
      start = null
      if (dx >= 64 && dy <= MOBILE_EDGE_SWIPE.slopPx) {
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

const closeDrawer = () => setMobileDrawerOpen(false)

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

  const activeTool = activeShellTool(pathname) ?? null
  const activeToolId = activeTool?.id ?? null
  const [studiosOpen, setStudiosOpen] = useState(Boolean(activeToolId))
  const chatActive = isStudioChatPath(pathname)
  const chatHref = lastChatPath ?? CHAT_TAB_ITEM.href
  const profileActive = isShellNavItemActive(PROFILE_TAB_ITEM, pathname)
  const badgeTool =
    activeTool ??
    SHELL_NAV_TOOLS.find((item) => item.id === lastToolId) ??
    SHELL_NAV_TOOLS[0]

  return (
    <>
      {signedOut ? (
        <div className="shrink-0 pt-safe-inset-top" />
      ) : (
        /* 顶部磨砂操作条：全圆纯白搜索胶囊 + 黑色圆形新对话 */
        <div className="shrink-0 border-b border-border bg-bubble/90 px-3 pt-safe-inset-top backdrop-blur-md dark:bg-background/90">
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

      {/* 整页一体竖滚主体（Apple Notes / Files 分组白卡规范） */}
      <div
        ref={scrollRef}
        className="scrollbar-none min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain px-3 py-3"
      >
        {list.query.trim() ? null : (
          <>
            {/* 白卡 1：主空间（对话 · 素材 · 画廊 · 角色） */}
            <nav
              aria-label={tMobile('tabs.label')}
              data-testid="studio-mobile-drawer-nav"
              className={cn(INSET_CARD_CLASS, 'flex flex-col gap-0.5')}
            >
              <SpaceRow
                href={chatHref}
                label={t(CHAT_TAB_ITEM.labelKey)}
                icon={CHAT_TAB_ITEM.icon}
                active={chatActive}
                testId="studio-mobile-drawer-link-chat"
                onSelect={closeDrawer}
              />
              {DRAWER_GO_ITEMS.map((item) => {
                const label =
                  item.id === 'cards' ? tMobile('tabs.cards') : t(item.labelKey)
                return (
                  <SpaceRow
                    key={item.id}
                    href={item.href}
                    label={label}
                    icon={item.icon}
                    active={isShellNavItemActive(item, pathname)}
                    testId={`studio-mobile-drawer-link-${item.id}`}
                    onSelect={closeDrawer}
                  />
                )
              })}
            </nav>

            {/* 白卡 2：创作台原生折叠组（7 台对称双列，带当前会话 ?c=） */}
            <section
              aria-label={tMobile('drawer.studios')}
              className={INSET_CARD_CLASS}
            >
              <button
                type="button"
                aria-expanded={studiosOpen}
                data-testid="studio-mobile-drawer-studios-toggle"
                onClick={() => setStudiosOpen((prev) => !prev)}
                className={cn(
                  'touch-target-y',
                  DRAWER_ROW_CLASS,
                  activeToolId && 'font-semibold',
                )}
              >
                <Sparkles
                  className={cn(
                    'size-4.5 shrink-0',
                    activeToolId ? 'text-foreground' : 'text-ink-2',
                  )}
                  aria-hidden
                />
                <span className="min-w-0 flex-1 truncate text-left">
                  {tMobile('drawer.studios')}
                </span>
                {!studiosOpen && badgeTool ? (
                  <span className="max-w-24 truncate rounded-full bg-muted px-2.5 py-0.5 text-2xs font-normal text-ink-2">
                    {t(badgeTool.labelKey)}
                  </span>
                ) : null}
                <ChevronDown
                  className={cn(
                    'size-4 shrink-0 text-muted-foreground transition-transform duration-base ease-standard',
                    studiosOpen && 'rotate-180',
                  )}
                  aria-hidden
                />
              </button>

              <div
                className="mobile-drawer-disclosure"
                data-open={studiosOpen ? 'true' : 'false'}
              >
                <div inert={!studiosOpen}>
                  <div
                    data-testid="studio-mobile-drawer-studios-grid"
                    className="grid grid-cols-2 gap-1.5 px-1 pt-1.5 pb-1"
                  >
                    {SHELL_NAV_TOOLS.map((item, index) => {
                      const Icon = item.icon
                      const active = activeToolId === item.id
                      const spanFull =
                        index === SHELL_NAV_TOOLS.length - 1 &&
                        SHELL_NAV_TOOLS.length % 2 === 1
                      return (
                        <Link
                          key={item.id}
                          href={studioBenchHref(item.href, sessionId)}
                          aria-current={active ? 'page' : undefined}
                          data-testid={`studio-mobile-drawer-tool-${item.id}`}
                          onClick={closeDrawer}
                          className={cn(
                            'touch-target-y flex h-10 items-center gap-2 rounded-lg px-3 text-2sm text-foreground transition-[background-color,color,scale] duration-fast ease-standard hover:tint-hover active:scale-98 focus-visible:outline-none focus-visible:shadow-focus motion-reduce:active:scale-100',
                            spanFull && 'col-span-2',
                            active
                              ? 'bg-row-selected font-semibold'
                              : 'bg-muted',
                          )}
                        >
                          <Icon
                            className={cn(
                              'size-4 shrink-0',
                              active ? 'text-foreground' : 'text-ink-2',
                            )}
                            aria-hidden
                          />
                          <span className="min-w-0 truncate">
                            {t(item.labelKey)}
                          </span>
                        </Link>
                      )
                    })}
                  </div>
                </div>
              </div>
            </section>
          </>
        )}

        {/* 区块 3：最近对话（按时间分桶的纯白圆角卡） */}
        {signedOut ? null : (
          <div data-testid="studio-mobile-drawer-history" className="space-y-2">
            <ShellHistoryRows
              list={list}
              actions={history}
              scrollRef={scrollRef}
              groupClassName="rounded-20 bg-card p-1 shadow-ring dark:bg-popover"
              onPicked={closeDrawer}
              onRequestDelete={onRequestDelete}
              testId="studio-mobile-drawer-history"
            />
          </div>
        )}
      </div>

      {/* 底部磨砂栏：常驻纯白「我的」卡片；没登录就是「登录」 */}
      <div className="shrink-0 border-t border-border bg-bubble/90 px-3 pt-2 pb-safe-bottom backdrop-blur-md dark:bg-background/90">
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
            href={ROUTES.SETTINGS}
            aria-current={profileActive ? 'page' : undefined}
            data-testid="studio-mobile-drawer-me"
            onClick={closeDrawer}
            className="touch-target-y flex h-13 w-full items-center gap-2.5 rounded-20 bg-card px-2.5 shadow-ring transition-colors duration-fast ease-standard active:bg-muted focus-visible:outline-none focus-visible:shadow-focus aria-[current=page]:bg-row-selected dark:bg-popover"
          >
            <ProfileAvatar
              avatarUrl={profile?.avatarUrl}
              name={profile?.displayName ?? profile?.username}
              size={32}
              className="size-8 shrink-0"
              iconClassName="size-4"
            />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-2sm font-semibold text-foreground">
                {profile?.displayName ??
                  profile?.username ??
                  tMobile('tabs.profile')}
              </span>
              <span className="block truncate text-2xs text-muted-foreground">
                {tMobile('drawer.meSubtitle')}
              </span>
            </span>
            <ChevronRight
              className="size-4 shrink-0 text-muted-foreground"
              aria-hidden
            />
          </Link>
        )}
      </div>
    </>
  )
}
