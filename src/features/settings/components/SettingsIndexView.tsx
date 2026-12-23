'use client'

import { useEffect } from 'react'
import { useSearchParams } from 'next/navigation'
import { useTranslations } from 'next-intl'
import {
  ArrowLeft,
  Gauge,
  ChevronRight,
  FileText,
  KeyRound,
  Link2,
  MessagesSquare,
  UserCircle,
  type Icon,
} from '@/components/icons'

import { STUDIO_LIBRARY_ITEMS } from '@/constants/navigation'
import { ROUTES, safeReturnPath, settingsPath } from '@/constants/routes'
import { STUDIO_LIBRARY_TAB_IDS } from '@/constants/studio-shell'
import {
  SETTINGS_DEFAULT_SECTION,
  SETTINGS_SECTIONS,
  SETTINGS_SECTION_IDS,
  SETTINGS_SECTION_ROUTES,
  type SettingsSection,
} from '@/features/settings/constants'
import { DESK_BREAKPOINT } from '@/hooks/use-mobile'
import { useMyProfile } from '@/hooks/use-my-profile'
import { useProviderKeyRows } from '@/features/settings/hooks/use-provider-key-rows'
import { Link, useRouter } from '@/i18n/navigation'

import { ProfileAvatar } from '@/components/layout/ProfileAvatar'
import { Skeleton } from '@/components/ui/skeleton'
import { SettingsPreferenceRows } from '@/features/settings/components/SettingsPreferencesSection'
import { MobileDrawerTrigger } from '@/components/layout/MobileDrawerTrigger'
import { SettingsSignOutButton } from '@/features/settings/components/SettingsShell'

const LIBRARY_ROWS = STUDIO_LIBRARY_ITEMS.filter((item) =>
  (STUDIO_LIBRARY_TAB_IDS as readonly string[]).includes(item.id),
)

const GROUP_CLASS =
  'mt-4 divide-y divide-border/60 overflow-hidden rounded-2xl bg-card shadow-ring'
const ROW_CLASS =
  'flex min-h-12 items-center gap-3 px-3.5 py-2.5 text-base transition-colors duration-fast active:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring'

/**
 * `/settings` 本身 = 手机的「我的」（iOS 稿 owner 2026-10-16：设置页取消，内容全部
 * 摊在「我的」上，退出登录放最底）。分组列表：主页卡 · 提示词 · 渠道与密钥 / 用量 ·
 * 助手 / 连接 / 账号 · 偏好（就地摊开）· 退出登录。
 *
 * 桌面：这条路由没有内容，进来就重定向到第一个分区（`/settings/keys`）。
 *
 * ⚠ 判据用**挂载时读一次 `innerWidth`**，不是 `useIsMobile()`：后者首帧恒为
 * false，手机上会先被弹去 keys 再也回不到列表。门槛与底栏、设置外壳同一档
 * （`DESK_BREAKPOINT`，`lg`）：底栏还在的宽度，「我的」就得停在这张列表上。
 */
export function SettingsIndexView() {
  const t = useTranslations('Settings')
  const tMobile = useTranslations('MobileNav')
  const tRoot = useTranslations()
  const router = useRouter()
  const searchParams = useSearchParams()
  const from = safeReturnPath(searchParams.get('from'))

  useEffect(() => {
    if (window.innerWidth >= DESK_BREAKPOINT) {
      router.replace(
        settingsPath(SETTINGS_SECTION_ROUTES[SETTINGS_DEFAULT_SECTION], from),
      )
    }
    // 只在挂载时判一次：窗口后来被拉宽不该把用户从列表里弹走。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return (
    <>
      {/* 桌面跳转 `/settings/keys` 前的过渡骨架：与 SettingsShell 同形，避免首帧闪空屏。 */}
      <div
        aria-hidden
        className="hidden min-h-svh flex-col bg-surface-sunken p-2 pl-0 lg:flex"
      >
        <div className="flex flex-1 overflow-hidden rounded-20 bg-background shadow-ring">
          <div className="flex w-settings-nav shrink-0 flex-col gap-2 border-r border-border/70 bg-surface-companion/75 px-3.5 py-6">
            <Skeleton className="mb-3 ml-2.5 h-5 w-14 rounded-sm" />
            {SETTINGS_SECTIONS.map((section) => (
              <Skeleton key={section} className="h-9 w-full rounded-lg" />
            ))}
          </div>
          <div className="min-w-0 flex-1 px-10 py-8">
            <div className="max-w-3xl space-y-4">
              <Skeleton className="h-6 w-28 rounded-sm" />
              <div className="overflow-hidden rounded-16 border border-border/70 bg-card p-4">
                {Array.from({ length: 6 }, (_, index) => (
                  <div
                    key={index}
                    className="flex items-center gap-3 border-t border-border/60 py-3 first:border-t-0"
                  >
                    <Skeleton className="size-2 rounded-full" />
                    <Skeleton className="h-3.5 w-28 rounded-sm" />
                    <Skeleton className="h-3 flex-1 rounded-sm" />
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>

      <main className="min-h-svh bg-bubble pb-safe-bottom dark:bg-background lg:hidden">
        <header className="sticky top-0 z-30 flex h-12 items-center border-b border-border/50 bg-bubble/90 px-3 backdrop-blur-md dark:bg-background/90">
          {/* 从别处带着 `from` 进来给 ← 返回，否则左上是全局侧栏呼出键（坐标锁死全站 x=12, y=6）。 */}
          {from ? (
            <Link
              href={from}
              aria-label={t('back')}
              className="touch-target grid size-9 shrink-0 place-items-center rounded-lg text-foreground transition-colors duration-fast active:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <ArrowLeft className="size-5" />
            </Link>
          ) : (
            <MobileDrawerTrigger />
          )}
          <h1 className="pointer-events-none absolute left-1/2 -translate-x-1/2 text-md font-semibold text-foreground">
            {tMobile('tabs.profile')}
          </h1>
        </header>

        <div className="px-4 pt-3 pb-6">
          <ProfileRow />

          <ul className={GROUP_CLASS}>
            <li>
              <HubRow
                href={ROUTES.PROMPTS}
                icon={FileText}
                label={tMobile('me.prompts')}
              />
            </li>
          </ul>

          {/* 「库」那一组（LoRA 模型 · 酒馆 · 标签词库 · 音色，同电脑左栏，`STUDIO_LIBRARY_TAB_IDS`）：
            底栏放不下，手机上从这里进 —— 之前音色管理页在手机上没有入口（2026-11-12）。 */}
          <ul className={GROUP_CLASS}>
            {LIBRARY_ROWS.map((item) => (
              <li key={item.id}>
                <HubRow
                  href={item.href}
                  icon={item.icon}
                  label={tRoot(item.labelKey)}
                />
              </li>
            ))}
          </ul>

          <SectionGroup
            sections={[SETTINGS_SECTION_IDS.keys, SETTINGS_SECTION_IDS.usage]}
            from={from}
          />
          <SectionGroup
            sections={[
              SETTINGS_SECTION_IDS.assistant,
              SETTINGS_SECTION_IDS.connections,
              SETTINGS_SECTION_IDS.account,
            ]}
            from={from}
          />

          <h2 className="mt-6 px-3.5 text-2xs font-semibold text-muted-foreground">
            {t('sections.preferences')}
          </h2>
          <div className="mt-1.5 overflow-hidden rounded-2xl bg-card px-3.5 shadow-ring">
            <SettingsPreferenceRows />
          </div>

          <div className="mt-6 flex justify-center rounded-2xl bg-card shadow-ring">
            <SettingsSignOutButton className="min-h-12 self-center px-3.5 text-destructive hover:text-destructive" />
          </div>
        </div>
      </main>
    </>
  )
}

const SECTION_ICONS: Partial<Record<SettingsSection, Icon>> = {
  [SETTINGS_SECTION_IDS.keys]: KeyRound,
  [SETTINGS_SECTION_IDS.usage]: Gauge,
  [SETTINGS_SECTION_IDS.assistant]: MessagesSquare,
  [SETTINGS_SECTION_IDS.connections]: Link2,
  [SETTINGS_SECTION_IDS.account]: UserCircle,
}

function SectionGroup({
  sections,
  from,
}: {
  sections: readonly SettingsSection[]
  from: string | null
}) {
  const t = useTranslations('Settings')
  const { invalidKeyCount } = useProviderKeyRows()

  return (
    <ul className={GROUP_CLASS}>
      {sections.map((section) => (
        <li key={section}>
          <HubRow
            href={settingsPath(SETTINGS_SECTION_ROUTES[section], from)}
            icon={SECTION_ICONS[section]}
            label={t(`sections.${section}`)}
          >
            {section === SETTINGS_SECTION_IDS.keys && invalidKeyCount > 0 ? (
              <span className="inline-flex items-center gap-1.5 text-destructive">
                <span className="size-2 shrink-0 rounded-full bg-destructive" />
                {t('keys.invalidSummary', { count: invalidKeyCount })}
              </span>
            ) : null}
          </HubRow>
        </li>
      ))}
    </ul>
  )
}

function HubRow({
  href,
  icon: RowIcon,
  label,
  children,
}: {
  href: string
  icon?: Icon
  label: string
  children?: React.ReactNode
}) {
  return (
    <Link href={href} className={ROW_CLASS}>
      {RowIcon ? (
        <RowIcon className="size-5 shrink-0 text-muted-foreground" />
      ) : null}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      <span className="flex items-center gap-2 text-xs text-muted-foreground">
        {children}
        <ChevronRight className="size-4" />
      </span>
    </Link>
  )
}

/** 主页卡：头像 + 名字 + @handle，点进 `/u/me`（主页与资料）。 */
function ProfileRow() {
  const tMobile = useTranslations('MobileNav')
  const { profile } = useMyProfile()
  const name = profile?.displayName ?? profile?.username

  return (
    <Link
      href={ROUTES.MY_PROFILE}
      className="flex items-center gap-3 rounded-2xl bg-card px-3.5 py-3 shadow-ring transition-colors duration-fast active:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <ProfileAvatar
        avatarUrl={profile?.avatarUrl}
        name={name}
        size={48}
        className="size-12"
      />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-base font-semibold">
          {name ?? tMobile('tabs.profile')}
        </span>
        <span className="truncate text-xs text-muted-foreground">
          {profile?.username ? (
            // @handle 是机器串，走等宽槽（ui-defaults.md §1）。
            <span className="font-mono">@{profile.username} · </span>
          ) : null}
          {tMobile('me.profileHint')}
        </span>
      </span>
      <ChevronRight className="size-4 text-muted-foreground" />
    </Link>
  )
}
