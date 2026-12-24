'use client'

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
} from 'react'

import {
  HOME_V6_ASSETS,
  HOME_V6_ROSTER,
  HOME_V6_VOICE_LINES,
  HOME_V6_VOICES,
  type HomeV6Row,
  type HomeV6RowId,
  type HomeV6Voice,
} from '@/constants/homepage-v6'

import { useHomeV6Entry } from './HomeV6Door'
import { HomeV6Mark } from './HomeV6Mark'

type Lang = 'zh' | 'ja' | 'en'
type Zone = 'before' | 'list' | 'end'
const LANGS: readonly (readonly [Lang, string])[] = [
  ['zh', '中文'],
  ['ja', '日本語'],
  ['en', 'English'],
]

export interface HomeV6LineupCopy {
  title: string
  sub: string
  groups: Record<'image' | 'video' | 'audio', string>
  pro: string
  con: string
  guide: string
  /** 名单走完，她请你说第一句（后面跟一个「登录」链接）。 */
  invite: string
  loraSub: string
  /** 「{name} 画的」 */
  sampleAlt: string
  langs: string
  rows: Record<HomeV6RowId, { pro: string; con: string; say: string }>
}

/**
 * 「模型她来挑」：舞台松开以后的名单。停在一行上（手机是点）那一行往下展开它做过的素材，
 * 左下角的小鲸一个字一个字说一句她什么时候找它；离开收起。
 * 第一行先开着：不用等人碰，就看得出这是一份能翻的名单。
 * 施工图：`docs/references/pages/home.md` §v6「模型她来挑」。
 */
export function HomeV6Lineup({
  copy,
  hello,
  locale,
}: {
  copy: HomeV6LineupCopy
  /** 小鲸在舞台上的最后一句：换手时气泡里先还是这句。 */
  hello: string
  locale: string
}) {
  const entry = useHomeV6Entry()
  const secRef = useRef<HTMLElement>(null)
  const [open, setOpen] = useState<HomeV6RowId | null>('gpt')
  /** 她现在说哪一句：碰了哪行说哪行；没碰着的时候看走到哪（还没到 / 在名单里 / 走完）。 */
  const [line, setLine] = useState<Zone | HomeV6RowId>('before')
  const zone = useRef<Zone>('before')
  const [lang, setLang] = useState<Lang>(
    locale === 'ja' || locale === 'en' ? locale : 'zh',
  )
  const [speaking, setSpeaking] = useState<HomeV6Voice | null>(null)
  const [typing, setTyping] = useState({ text: hello, n: hello.length })
  const audioRef = useRef<HTMLAudioElement | null>(null)

  const say =
    line === 'before'
      ? hello
      : line === 'list'
        ? copy.guide
        : line === 'end'
          ? copy.invite
          : copy.rows[line].say
  const typed = typing.text === say ? say.slice(0, typing.n) : ''

  /* 小鲸说话慢：一个字一个字出；气泡先按整句占好大小，不跟着抖。减少动态效果时整句直接出现 */
  useEffect(() => {
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches
    let n = 0
    const id = setInterval(
      () => {
        n = reduce ? say.length : n + 1
        setTyping({ text: say, n })
        if (n >= say.length) clearInterval(id)
      },
      reduce ? 0 : 26,
    )
    return () => clearInterval(id)
  }, [say])

  const stopVoice = useCallback(() => {
    audioRef.current?.pause()
    setSpeaking(null)
  }, [])

  /* 名单露头了她才换话；最后一组走到屏幕上半截，她请你说第一句 */
  useEffect(() => {
    const main = secRef.current?.querySelector('.main')
    if (!main) return
    // 两条线各用一个 IntersectionObserver 看着，⛔ 在滚动事件里量尺寸（每次都是一次整页重排）
    const check = ([e]: IntersectionObserverEntry[]) => {
      const r = e.boundingClientRect
      const now: Zone =
        r.top > innerHeight * 0.75
          ? 'before'
          : r.bottom < innerHeight * 0.9
            ? 'end'
            : 'list'
      if (now === zone.current) return
      zone.current = now
      // 正说着某一行时，展开素材把名单撑长不算「走回来了」，⛔ 打断她
      setLine((cur) =>
        now === 'list' && cur !== 'before' && cur !== 'end' ? cur : now,
      )
    }
    const lines = ['0px 0px -25% 0px', '-90% 0px 0px 0px'].map(
      (rootMargin) => new IntersectionObserver(check, { rootMargin }),
    )
    lines.forEach((io) => io.observe(main))
    return () => lines.forEach((io) => io.disconnect())
  }, [])

  useEffect(() => () => audioRef.current?.pause(), [])

  const pick = (id: HomeV6RowId | null) => {
    setLine(id ?? zone.current)
    if (id === open) return
    if (open === 'fish' || id !== 'fish') stopVoice()
    setOpen(id)
  }

  const playVoice = (key: HomeV6Voice) => {
    if (speaking === key) return stopVoice()
    audioRef.current?.pause()
    const a = new Audio(HOME_V6_ASSETS.voiceAudio(key, lang))
    a.onended = () => setSpeaking(null)
    audioRef.current = a
    setSpeaking(key)
    a.play().catch(() => setSpeaking(null))
  }

  return (
    <section ref={secRef} className="lineup" aria-labelledby="hv6-lineup-title">
      <header className="lhead">
        <h2 id="hv6-lineup-title">{copy.title}</h2>
        <p>{copy.sub}</p>
      </header>
      {/* 离开整个名单才收：从一组挪到下一组时不先收起，⛔ 上面一收、下面整片往上跳 */}
      <div
        className="main"
        onPointerLeave={(e) => {
          if (e.pointerType === 'mouse') pick(null)
        }}
      >
        {HOME_V6_ROSTER.map(({ group, rows }) => (
          <div className="roster" key={group}>
            <div className="mhead">
              <b>{copy.groups[group]}</b>
              <span>{copy.pro}</span>
              <span>{copy.con}</span>
            </div>
            {rows.map((row) => (
              <Row
                key={row.id}
                row={row}
                copy={copy}
                isOpen={open === row.id}
                onPick={pick}
                lang={lang}
                onLang={(l) => {
                  stopVoice()
                  setLang(l)
                }}
                speaking={speaking}
                onPlay={playVoice}
              />
            ))}
          </div>
        ))}
      </div>
      <div className="gher" aria-hidden="true">
        {/* eslint-disable-next-line @next/next/no-img-element -- 透明底的角色图，跟着 sticky 走 */}
        <img src={HOME_V6_ASSETS.whale} alt="" />
      </div>
      <div className="gsay" aria-live="polite">
        <span className="ghost">
          {say}
          {line === 'end' ? <b className="ask">{entry.label}</b> : null}
        </span>
        <span className="live">
          {typed}
          {line === 'end' && typed === say ? (
            <button
              type="button"
              className="ask touch-target-y"
              {...entry.button}
            >
              {entry.label}
            </button>
          ) : null}
        </span>
      </div>
      {/* 手机：名单走完，她坐在页脚上沿说这句 */}
      <div className="gend">
        {/* eslint-disable-next-line @next/next/no-img-element -- 透明底的角色图 */}
        <img src={HOME_V6_ASSETS.whale} alt="" loading="lazy" />
        <p>
          {copy.invite}
          <button
            type="button"
            className="ask touch-target-y"
            {...entry.button}
          >
            {entry.label}
          </button>
        </p>
      </div>
    </section>
  )
}

interface RowProps {
  row: HomeV6Row
  copy: HomeV6LineupCopy
  isOpen: boolean
  onPick: (id: HomeV6RowId | null) => void
  lang: Lang
  onLang: (l: Lang) => void
  speaking: HomeV6Voice | null
  onPlay: (key: HomeV6Voice) => void
}

function Row({
  row,
  copy,
  isOpen,
  onPick,
  lang,
  onLang,
  speaking,
  onPlay,
}: RowProps) {
  const text = copy.rows[row.id]
  const videoRef = useRef<HTMLVideoElement>(null)
  const mouse = useRef(false)
  const peek =
    row.tray === 'pics'
      ? row.samples[0].src
      : row.tray === 'clip'
        ? row.poster
        : HOME_V6_ASSETS.voiceAvatar('qing')

  /* 视频那一行：展开就播（静音、循环），收起就停；片子快要用到才加载 */
  useEffect(() => {
    const v = videoRef.current
    if (!v || row.tray !== 'clip') return
    if (isOpen) {
      if (!v.getAttribute('src')) v.src = row.src
      v.play().catch(() => {})
    } else v.pause()
  }, [isOpen, row])

  return (
    <div
      className={`mrow${isOpen ? ' on' : ''}`}
      id={`hv6-row-${row.id}`}
      onPointerEnter={(e) => {
        mouse.current = e.pointerType === 'mouse'
        // ⛔ 登录页收回时鼠标还停在原处，底下露出来的那行不算「停上来」：展开会把页面顶走
        if (mouse.current && !e.currentTarget.closest('.at-door'))
          onPick(row.id)
      }}
      onClick={(e) => {
        if ((e.target as HTMLElement).closest('.tray')) return
        // 鼠标停上来就开了，点一下不收；手指点和键盘回车（detail 0）是开 / 收
        if (mouse.current && e.detail > 0) return
        onPick(isOpen ? null : row.id)
      }}
    >
      <div className="who">
        <button type="button" className="name" aria-expanded={isOpen}>
          <span className="mk">
            <HomeV6Mark mark={row.mark} name={row.name} />
          </span>
          {row.name}
        </button>
        {row.id === 'lora' ? <small>{copy.loraSub}</small> : null}
      </div>
      {/* eslint-disable-next-line @next/next/no-img-element -- 窄窗口里行尾那张 72px 小样 */}
      <img className="peek" src={peek} alt="" loading="lazy" />
      <p className="pro">
        <i>{copy.pro}</i>
        {text.pro}
      </p>
      <p className="con">
        <i>{copy.con}</i>
        {text.con}
      </p>
      <div className="tray">
        <div className="tin">
          {row.tray === 'pics'
            ? row.samples.map((s) => (
                // eslint-disable-next-line @next/next/no-img-element -- 高度固定、宽按比例的一排小图
                <img
                  key={s.src}
                  src={s.src}
                  alt={copy.sampleAlt.replace('{name}', row.name)}
                  loading="lazy"
                  style={
                    {
                      aspectRatio: s.ar,
                      '--ar': arOf(s.ar),
                    } as CSSProperties
                  }
                />
              ))
            : null}
          {row.tray === 'clip' ? (
            <span className="vid">
              <video
                ref={videoRef}
                muted
                loop
                playsInline
                preload="none"
                poster={row.poster}
              />
            </span>
          ) : null}
          {row.tray === 'voice' ? (
            <div className="vbox">
              <div className="langs" role="group" aria-label={copy.langs}>
                {LANGS.map(([k, label]) => (
                  <button
                    type="button"
                    key={k}
                    aria-pressed={lang === k}
                    onClick={() => onLang(k)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <div className="vchips">
                {HOME_V6_VOICES.map((key) => (
                  <button
                    type="button"
                    key={key}
                    className={`vchip${speaking === key ? ' playing' : ''}`}
                    onClick={() => onPlay(key)}
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element -- 40px 圆头像 */}
                    <img src={HOME_V6_ASSETS.voiceAvatar(key)} alt="" />
                    <span lang={lang}>{HOME_V6_VOICE_LINES[key][lang]}</span>
                  </button>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      </div>
      {/* 手机：这一行里她说的那句（电脑上由左下角的她说） */}
      <p className="quote">
        {/* eslint-disable-next-line @next/next/no-img-element -- 40px 头像 */}
        <img src={HOME_V6_ASSETS.whale} alt="" loading="lazy" />
        {text.say}
      </p>
    </div>
  )
}

/** '3/4' → 0.75：素材条按宽高比分一整行。 */
const arOf = (ar: string) => {
  const [w, h] = ar.split('/').map(Number)
  return w / h
}
