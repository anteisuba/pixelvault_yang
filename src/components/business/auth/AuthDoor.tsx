'use client'

import {
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useRef,
  useState,
  type Ref,
} from 'react'
import { useClerk } from '@clerk/nextjs'
import { useLocale, useTranslations } from 'next-intl'

import { AUTH_WALL, type AuthMethod } from '@/constants/auth'
import { HOME_V6_ASSETS } from '@/constants/homepage-v6'
import { ROUTES } from '@/constants/routes'
import { useEmailCodeAuth } from '@/hooks/use-email-code-auth'
import { Link } from '@/i18n/navigation'
import { authMethodFromStrategy } from '@/lib/auth-marks'
import {
  herMarkup,
  mountHer,
  type HerHandle,
  type HerMood,
} from '@/lib/home-v6/her-rig'
import type { DoorParts } from '@/lib/home-v6/open-door'
import { AuthConsent } from '@/components/business/auth/AuthConsent'
import { AuthFlow } from '@/components/business/auth/AuthFlow'

const HER_MARKUP = herMarkup(HOME_V6_ASSETS.her.still, true)
const isPhone = () => innerWidth <= 520
const isCalm = () => matchMedia('(prefers-reduced-motion: reduce)').matches

/** 盖在首页上时：`off` 备好没开，`open` 开着，`closing` 正在退。 */
export type AuthDoorPhase = 'off' | 'open' | 'closing'

interface AuthDoorProps {
  phase?: AuthDoorPhase
  /** 盖在首页上时给：返回首页 = 把门拉开。不给就是自己一页（`/sign-in`）。 */
  onHome?: () => void
  ref?: Ref<DoorParts>
}

/**
 * 登录：她站在左下问「是哪位？」，右边那面作品墙前面关着一扇门，门板上就是登录。
 * 首页盖上来的和 `/sign-in` `/sign-up` 是同一个（`docs/references/pages/auth.md`）。
 *
 * 登录成功门滑开，露出作品墙，她说「请进」，随后进工作台。
 */
export function AuthDoor({ phase = 'open', onHome, ref }: AuthDoorProps) {
  const t = useTranslations('Auth')
  const tCommon = useTranslations('Common')
  const locale = useLocale()
  const flow = useEmailCodeAuth()
  const lastUsed = useLastUsed(flow.ready, flow.email)
  const titleId = useId()
  const overlay = onHome !== undefined
  const open = phase === 'open'

  const root = useRef<HTMLDivElement>(null)
  const wall = useRef<HTMLDivElement>(null)
  const side = useRef<HTMLDivElement>(null)
  const herHost = useRef<HTMLDivElement>(null)
  const leaf = useRef<HTMLDivElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  useImperativeHandle(ref, () => ({
    root: root.current!,
    wall: wall.current!,
    side: side.current!,
    her: herHost.current!,
  }))

  /* ── 她：平时只看着你在填的地方，状态真的变了才换表情 ── */
  const her = useRef<HerHandle | null>(null)
  const calming = useRef(0)
  const feel = useCallback((mood: HerMood, ms?: number) => {
    clearTimeout(calming.current)
    her.current?.mood(mood)
    if (ms)
      calming.current = window.setTimeout(() => her.current?.mood('talk'), ms)
  }, [])
  const look = useCallback((at: number) => {
    if (isPhone()) her.current?.look(at * 200, 300)
    else her.current?.look(at * 500, 0)
  }, [])

  useEffect(() => {
    const handle = mountHer(herHost.current!, {
      ...HOME_V6_ASSETS.her,
      transparent: true,
    })
    her.current = handle
    return () => {
      clearTimeout(calming.current)
      her.current = null
      handle.destroy()
    }
  }, [])
  useEffect(() => her.current?.pause(phase === 'off'), [phase])

  useEffect(() => {
    if (!open) return
    if (flow.succeeded) feel('happy')
    else if (flow.step === 'code') feel('happy', 1000)
    else if (lastUsed) feel('happy', 1500)
    else feel('talk')
    look(flow.succeeded ? 0.5 : flow.step === 'code' ? 0.1 : 0.3)
  }, [feel, flow.step, flow.succeeded, lastUsed, look, open])
  useEffect(() => {
    if (flow.resent > 0) feel('happy', 900)
  }, [feel, flow.resent])

  /* 验证码不对：她难过一下，门推了没推开 */
  const wrongSerial = flow.step === 'code' ? flow.errorSerial : 0
  useEffect(() => {
    if (wrongSerial === 0) return
    feel('sad', 2400)
    look(0)
    if (isCalm()) return
    leaf.current?.animate(
      [
        { transform: 'none' },
        { transform: 'translateX(-14px)', offset: 0.24 },
        { transform: 'translateX(4px)', offset: 0.56 },
        { transform: 'none' },
      ],
      { duration: 420, easing: 'cubic-bezier(.32,.72,0,1)' },
    )
  }, [feel, look, wrongSerial])

  /* 焦点：门关上时要是没有别的地方可去（新访客），就落在她那句话上；登录成功也是。 */
  useEffect(() => {
    if (!open) return
    const inside = root.current?.contains(document.activeElement)
    if (flow.succeeded || (overlay && !inside))
      heading.current?.focus({ preventScroll: true })
  }, [flow.succeeded, open, overlay])

  useKeyboardFit(root, wall, herHost)

  const title = flow.succeeded
    ? 'comeIn'
    : flow.step === 'code'
      ? 'checkMail'
      : lastUsed
        ? 'helloBack'
        : 'hello'
  const Body = overlay ? 'div' : 'main'

  return (
    <div
      ref={root}
      className="auth-door"
      data-locale={locale}
      data-view={!open ? 'home' : flow.succeeded ? 'in' : 'login'}
      data-overlay={overlay || undefined}
      data-off={phase === 'off' || undefined}
      inert={!open}
      {...(overlay && {
        role: 'dialog',
        'aria-modal': true,
        'aria-labelledby': titleId,
      })}
    >
      <div className="page">
        <header className="nav">
          <Link
            className="plate"
            href={ROUTES.HOME}
            onClick={overlay ? homeInPlace(onHome) : undefined}
          >
            {tCommon('brand')}
          </Link>
          <Link
            className="home"
            href={ROUTES.HOME}
            onClick={overlay ? homeInPlace(onHome) : undefined}
          >
            {t('backHome')}
          </Link>
          <span className="state">{t('signedIn')}</span>
        </header>

        <div className="side" ref={side}>
          {/* 她的骨架和静态图直接进首个 HTML，WebGL 画好第一帧再换成会动的 */}
          <div
            className="her"
            ref={herHost}
            aria-hidden="true"
            dangerouslySetInnerHTML={{ __html: HER_MARKUP }}
          />
          {phase === 'open' ? (
            <div className="say" key={title}>
              <h1 id={titleId} ref={heading} tabIndex={-1}>
                {t.rich(title, { br: () => <br /> })}
              </h1>
            </div>
          ) : null}
        </div>

        <div className="wall" ref={wall}>
          <div className="cols" aria-hidden="true">
            {AUTH_WALL.map((column) => (
              <div key={column[0]}>
                {column.map((src) => (
                  // eslint-disable-next-line @next/next/no-img-element -- 装饰用的本地小图，按列宽原样铺
                  <img
                    key={src}
                    src={src}
                    alt=""
                    decoding="async"
                    loading="lazy"
                    fetchPriority="low"
                  />
                ))}
              </div>
            ))}
          </div>
          <div className="leaf" ref={leaf} inert={flow.succeeded}>
            <div className="face">
              <Body className="flow">
                <AuthFlow
                  flow={flow}
                  lastUsed={lastUsed}
                  active={open}
                  onLook={look}
                />
              </Body>
              <AuthConsent />
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

const homeInPlace = (onHome: () => void) => (event: React.MouseEvent) => {
  event.preventDefault()
  onHome()
}

/**
 * 上次怎么登录的（Clerk 自己记的，⛔ 我们不存）。Clerk 载入前不知道；知道的那一刻只认一次，
 * 已经开始填邮箱的人就不换版面了。
 */
function useLastUsed(ready: boolean, email: string): AuthMethod | null {
  const { client } = useClerk()
  const [last, setLast] = useState<AuthMethod | null>()
  if (ready && last === undefined)
    setLast(
      email ? null : authMethodFromStrategy(client?.lastAuthenticationStrategy),
    )
  return last ?? null
}

/** 手机键盘弹起来：可视高度变矮，她先缩回门后、门板上移；收起键盘再冒出来。 */
function useKeyboardFit(
  root: React.RefObject<HTMLElement | null>,
  wall: React.RefObject<HTMLElement | null>,
  her: React.RefObject<HTMLElement | null>,
) {
  useEffect(() => {
    const [door, board, girl] = [root.current!, wall.current!, her.current!]
    const box = window.visualViewport
    const fit = () => {
      const height = box?.height ?? innerHeight
      const kb = isPhone() && height < 540
      const was = door.classList.contains('kb')
      const apply = () => {
        door.style.setProperty('--vh', `${height}px`)
        door.style.setProperty('--vt', `${box?.offsetTop ?? 0}px`)
        const side = girl.parentElement
        // 键盘弹着时她照原来的大小躲着，⛔ 跟着变矮的屏幕缩小
        if (!kb) side?.style.removeProperty('--s')
        else if (girl.offsetWidth && !was)
          side?.style.setProperty('--s', `${girl.offsetWidth}px`)
        door.classList.toggle('kb', kb)
      }
      if (kb === was) apply()
      else slideFrom([board, girl], apply)
    }
    fit()
    box?.addEventListener('resize', fit)
    box?.addEventListener('scroll', fit)
    addEventListener('resize', fit)
    return () => {
      box?.removeEventListener('resize', fit)
      box?.removeEventListener('scroll', fit)
      removeEventListener('resize', fit)
    }
  }, [her, root, wall])
}

/** 版面跳到新位置时，从旧位置滑过去。 */
function slideFrom(els: HTMLElement[], change: () => void) {
  const old = els.map((e) => e.getBoundingClientRect())
  els.forEach((e) => e.getAnimations().forEach((a) => a.cancel()))
  change()
  if (isCalm()) return
  els.forEach((e, i) => {
    const now = e.getBoundingClientRect()
    const end = getComputedStyle(e).transform.replace('none', '')
    e.animate(
      [
        {
          transform: `translate(${old[i].left - now.left}px, ${old[i].top - now.top}px) ${end}`,
        },
        { transform: end || 'none' },
      ],
      { duration: 360, easing: 'cubic-bezier(.32,.72,0,1)' },
    )
  })
}
