'use client'

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react'
import { createPortal, flushSync } from 'react-dom'
import { useAuth } from '@clerk/nextjs'
import { useTranslations } from 'next-intl'

import { ROUTES } from '@/constants/routes'
import { useRouter } from '@/i18n/navigation'
import {
  createDoorMotion,
  type DoorMotion,
  type DoorParts,
} from '@/lib/home-v6/open-door'
import {
  AuthDoor,
  type AuthDoorPhase,
} from '@/components/business/auth/AuthDoor'
import { AuthOneTap } from '@/components/business/auth/AuthOneTap'

interface HomeV6DoorValue {
  show: () => void
  /** 指针碰到或焦点落到「登录」：先把门备好，点下去马上能关。 */
  warm: () => void
}

const HomeV6DoorContext = createContext<HomeV6DoorValue | null>(null)

/** 开门那一条历史记录的记号：浏览器的返回键、手机的返回手势 = 返回首页。 */
const atDoor = () => Boolean(window.history.state?.door)

/**
 * 首页的外壳 + 登录那扇门。页面不卸载，也不跳网址：门关在首页自己的窗口上，
 * 返回首页就是拉开（动法在 `src/lib/home-v6/open-door.ts`，施工图 `docs/references/pages/auth.md`）。
 *
 * Google 一键框也挂在这里：只有没登录的首页要它。
 */
export function HomeV6Door({
  locale,
  children,
}: {
  locale: string
  children: ReactNode
}) {
  const page = useRef<HTMLDivElement>(null)
  const parts = useRef<DoorParts>(null)
  const motion = useRef<DoorMotion | null>(null)
  const from = useRef<HTMLElement | null>(null)
  const [ready, setReady] = useState(false)
  const [phase, setPhase] = useState<AuthDoorPhase>('off')
  const now = useRef<AuthDoorPhase>('off')
  const go = useCallback((next: AuthDoorPhase) => {
    now.current = next
    // 门的样子必须和 `open-door` 摆好的位置在同一帧生效
    flushSync(() => setPhase(next))
  }, [])

  const warm = useCallback(() => setReady(true), [])

  const show = useCallback(() => {
    if (now.current === 'open') return
    from.current = document.activeElement as HTMLElement | null
    flushSync(() => setReady(true))
    if (!parts.current) return
    motion.current?.open(parts.current)
    go('open')
    // 按返回键关门时，首页停在原地
    window.history.scrollRestoration = 'manual'
    window.history.pushState({ door: 1 }, '')
  }, [go])

  const close = useCallback(() => {
    if (now.current !== 'open' || !parts.current) return
    if (document.activeElement instanceof HTMLElement)
      document.activeElement.blur()
    go('closing')
    motion.current?.close(parts.current, () => {
      go('off')
      from.current?.focus({ preventScroll: true })
      window.history.scrollRestoration = 'auto'
    })
  }, [go])

  /** 返回首页：走浏览器的返回，历史里不留下「登录」那一条。 */
  const leave = useCallback(() => {
    if (atDoor()) window.history.back()
    else close()
  }, [close])

  useEffect(() => {
    const door = createDoorMotion(page.current!)
    motion.current = door
    return () => {
      motion.current = null
      door.destroy()
      window.history.scrollRestoration = 'auto'
    }
  }, [])

  useEffect(() => {
    if (phase !== 'open') return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') return leave()
      const typing = (event.target as HTMLElement).matches?.('input, button, a')
      if (!typing && /^(Page|Arrow|Home|End| )/.test(event.key))
        event.preventDefault()
    }
    const onResize = () => {
      if (parts.current) motion.current?.realign(parts.current)
    }
    addEventListener('popstate', close)
    addEventListener('keydown', onKey)
    addEventListener('wheel', hold, { passive: false })
    addEventListener('touchmove', hold, { passive: false })
    addEventListener('resize', onResize)
    return () => {
      removeEventListener('popstate', close)
      removeEventListener('keydown', onKey)
      removeEventListener('wheel', hold)
      removeEventListener('touchmove', hold)
      removeEventListener('resize', onResize)
    }
  }, [close, leave, phase])

  const value = useMemo(() => ({ show, warm }), [show, warm])

  return (
    <HomeV6DoorContext.Provider value={value}>
      <div className="home-v6" data-locale={locale} ref={page}>
        {children}
      </div>
      <AuthOneTap />
      {ready
        ? createPortal(
            <AuthDoor ref={parts} phase={phase} onHome={leave} />,
            document.body,
          )
        : null}
    </HomeV6DoorContext.Provider>
  )
}

/** 门开着时首页不滚；登录内容自己放不下的时候照样能滚。 */
function hold(event: Event) {
  const fits = event
    .composedPath()
    .every(
      (n) =>
        !(n instanceof HTMLElement) ||
        n === document.body ||
        n === document.documentElement ||
        n.scrollHeight <= n.clientHeight + 1 ||
        getComputedStyle(n).overflowY !== 'auto',
    )
  if (fits) event.preventDefault()
}

/**
 * 首页上每一处「登录」共用的那颗键：没登录 = 开门，登录了 = 进工作台。
 *
 * 服务端没有登录态，首帧一律按「登录」画；页面接管以后再按登录态换字，不然已登录的人
 * 一打开首页就是一次 hydration 不匹配。
 */
export function useHomeV6Entry() {
  const door = useContext(HomeV6DoorContext)
  if (!door) throw new Error('useHomeV6Entry must be used inside HomeV6Door')
  const t = useTranslations('Auth')
  const router = useRouter()
  const { isLoaded, isSignedIn } = useAuth()
  const hydrated = useSyncExternalStore(
    noopSubscribe,
    () => true,
    () => false,
  )
  const isIn = Boolean(hydrated && isLoaded && isSignedIn)

  return {
    label: isIn ? t('enterStudio') : t('open'),
    button: isIn
      ? { onClick: () => router.push(ROUTES.STUDIO_IMAGE) }
      : {
          onClick: door.show,
          onPointerEnter: door.warm,
          onPointerDown: door.warm,
          onFocus: door.warm,
        },
  }
}

const noopSubscribe = () => () => {}
