/**
 * 首页 v6 的舞台引擎：一块钉住的整屏，舞台里的一切变化只由滚动位置算出来。
 * 施工图 `docs/references/pages/home.md` §v6。
 *
 * React 只画骨架（`HomeV6Stage`）和文案；会随滚动动的东西（作品墙、长带、LoRA、语音卡、画布、
 * 换角色那一段）都在这里建出来。
 *
 * 分工（改的时候别混）：
 * - `layout()` 只在挂载、尺寸变了、字体到了的时候跑：量尺寸、摆静止位置、排时间表。
 * - `apply(y)` 每帧跑：只写 transform / opacity / clip-path，⛔ 读任何尺寸。
 * - 手指和画面的比例、每一拍的长短都在 `HOME_V6_FEEL` / `HOME_V6_BEATS`。
 * - 外框（她多大、窗口四边、标题、她的话、字号）全在 `home-v6.css` 开头那组变量里，⛔ 在这里再算一遍。
 * 例外（不由滚动推）：作品墙图片载入时由糊变清、点语音卡播放、她的待机小动作、④ 的成片到位后自己播。
 */

import {
  HOME_V6_ASSETS,
  HOME_V6_BARS,
  HOME_V6_BEATS,
  HOME_V6_BLUR,
  HOME_V6_FEEL,
  HOME_V6_FILM_LINES,
  HOME_V6_HALL,
  HOME_V6_SEGS,
  HOME_V6_VOICES,
  HOME_V6_WALL_SPEED,
  type HomeV6Seg,
  type HomeV6Voice,
  type HomeV6WallShot,
} from '@/constants/homepage-v6'

import { mountHer, type HerHandle, type HerMood } from './her-rig'

export interface HomeV6StageCopy {
  wallAlt: string
  /** 「她出的第 {n} 张图」 */
  shotAlt: string
  loraStyles: readonly string[]
  /** 「同一张图，{style}」 */
  loraAlt: string
  voices: Readonly<Record<HomeV6Voice, string>>
  /** 「播放：{text}」 */
  play: string
  stop: string
  lines: Readonly<Record<HomeV6Seg, readonly [string, string]>>
  canvas: {
    castLabel: string
    castName: string
    castSub: string
    scriptLabel: string
    script: readonly string[]
    seconds: string
    shotCount: string
    shotChip: string
    clipChip: string
    shotDone: string
    clipDone: string
    /** 「镜头 {n} · {name}」 */
    shotLabel: string
    shotNames: readonly string[]
    /** 「片段 {n}」 */
    clipLabel: string
    /** 「台词 · {who}」 */
    lineLabel: string
    who: Readonly<Record<HomeV6Voice, string>>
    filmLabel: string
    caps: readonly string[]
  }
  char: {
    picAlt: string
    herName: string
    herWhen: string
    whaleName: string
    whaleWhen: string
    whaleQuote: string
  }
}

interface StageOptions {
  /** `.home-v6` 根：换角色后的海蓝底色、减少动态效果都挂在它的 class 上。 */
  page: HTMLElement
  /** 轨道（`.track`）：舞台钉在它上面。 */
  track: HTMLElement
  copy: HomeV6StageCopy
  shots: readonly HomeV6WallShot[]
  locale: string
}

const clamp = (v: number, a = 0, b = 1) => Math.min(b, Math.max(a, v))
const seg = (p: number, a: number, b: number) => clamp((p - a) / (b - a))
const ease = (t: number) => t * t * (3 - 2 * t)
/** 「走」用的匀速：头尾各一小截起步收步，中间画面和手指成固定比例。 */
const go = (x: number) => {
  const a = HOME_V6_FEEL.soft
  const n = 2 * a * (1 - a)
  if (x < a) return (x * x) / n
  if (x > 1 - a) return 1 - ((1 - x) * (1 - x)) / n
  return (x - a / 2) / (1 - a)
}
/** `go` 中间那段比平均速度快多少。 */
const PEAK = 1 / (1 - HOME_V6_FEEL.soft)
const mod = (a: number, n: number) => ((a % n) + n) % n
const mix = (a: number, b: number, t: number) => a + (b - a) * t
const px = (v: number) => v.toFixed(1) + 'px'
const fill = (tpl: string, vars: Record<string, string | number>) =>
  tpl.replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k] ?? ''))
const esc = (s: string) =>
  s.replace(
    /[&<>"]/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] ?? c,
  )

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls: string,
  html = '',
) {
  const e = document.createElement(tag)
  e.className = cls
  if (html) e.innerHTML = html
  return e
}
function box(e: HTMLElement, x: number, y: number, w?: number, h?: number) {
  e.style.left = px(x)
  e.style.top = px(y)
  if (w != null && h != null) {
    e.style.width = px(w)
    e.style.height = px(h)
  }
}
const move = (e: HTMLElement, x: number, y: number) => {
  e.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`
}
/** 图的「还在画」那一层：缩到 `w` 像素宽再放大，天然是糊的，但颜色都在、一眼认得出画的是什么。⛔ filter: blur，它每帧都让显卡整张重算。 */
function soften(img: HTMLImageElement, w: number, before: Element = img) {
  const c = el('canvas', 'soft')
  c.setAttribute('aria-hidden', 'true')
  before.before(c)
  const draw = async () => {
    const h = Math.round((w * img.naturalHeight) / img.naturalWidth)
    // 喂文件本身才会在后台解码；喂 <img> 是在主线程解，正好撞上刚开始滚
    const src = await fetch(img.src)
      .then((r) => r.blob())
      .then((b) =>
        createImageBitmap(b, {
          resizeWidth: w,
          resizeHeight: h,
          resizeQuality: 'medium',
        }),
      )
      .catch(() => img)
    c.width = w * 4
    c.height = h * 4
    const x = c.getContext('2d')
    if (!x) return
    x.imageSmoothingQuality = 'high'
    x.drawImage(src, 0, 0, c.width, c.height)
  }
  if (img.complete && img.naturalWidth) void draw()
  else img.addEventListener('load', () => void draw(), { once: true })
}
function fade(e: HTMLElement, o: number, dy = 0) {
  e.style.opacity = clamp(o).toFixed(3)
  e.style.transform = dy ? `translateY(${dy.toFixed(1)}px)` : ''
}
const PLAY_ICON =
  '<svg class="tri" viewBox="0 0 20 20"><path d="M6 3.5v13l11-6.5z"/></svg><svg class="pause" viewBox="0 0 20 20"><path d="M5 3h3.6v14H5zM11.4 3H15v14h-3.6z"/></svg>'

/** 把舞台挂起来；返回卸载函数。 */
export function mountStage(
  stageRoot: HTMLElement,
  opts: StageOptions,
): () => void {
  const { page, track, copy, locale } = opts
  const q = <T extends HTMLElement = HTMLElement>(k: string) =>
    stageRoot.querySelector<T>(`[data-k="${k}"]`)!
  const stage = q('stage')
  const win = q('win')
  const thread = q('thread')
  const wallEl = q('wall')
  const herHost = q('her')
  const her2 = q('her2')
  const say = q('say')
  const idEl = q('id')
  const headline = q('headline')
  const voicesBox = q('voices')
  const sys = q('sys')
  const me = [0, 1, 2, 3, 4, 5].map((k) => q('me' + k))
  /** 宽屏的左栏：你说的话压在她的回话上面。手机上没有左栏，你的话留在窗口里。 */
  const talkEl = el('div', 'talk')
  const ruler = el('div', 'say ruler')
  ruler.setAttribute('aria-hidden', 'true')
  stage.append(talkEl, ruler)
  const fadebot = q('fadebot')
  const hint = q('hint')
  const tide = q('tide')
  const tideline = q('tideline')
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches
  /** 和 home-v6.css 的手机断点是同一个：她在窗口上沿，窗口第一屏先低着、一滚就升上来。 */
  const phone = matchMedia('(max-width: 520px)')
  const cleanups: (() => void)[] = []

  /* 作品墙：垫在对话下面的单独一层。墙往后退时看得到的越来越多，所以两边各藏一列、整组多排几遍，⛔ 露白 */
  const wall = opts.shots.length ? opts.shots : []
  const wallIn = el('div', 'wallin')
  const wallDim = el('div', 'walldim')
  const slit = el('i', 'slit')
  wallEl.append(wallIn, wallDim, slit)
  const wcols = [0, 1, 2, 3, 4, 5].map(() => {
    const c = el('div', 'wcol')
    wallIn.append(c)
    return c
  })
  const copies = Math.ceil(36 / (wall.length || 1))
  const wtiles = Array.from({ length: copies }, () => wall)
    .flat()
    .map((x, i) => {
      const t = el('figure', 'wt')
      const img = new Image()
      img.alt = copy.wallAlt
      img.decoding = 'async'
      if (i >= 8) img.loading = 'lazy'
      img.onload = () => {
        const id = setTimeout(
          () => img.classList.add('ok'),
          still || i >= 8 ? 0 : 70 * i,
        )
        cleanups.push(() => clearTimeout(id))
      }
      img.src = x.src
      t.append(img)
      return { t, w: x.w ?? 3, h: x.h ?? 4 }
    })
  /** 画框一直在：连图都还没下载到时先露出垫底的糊图（一百来字节），⛔ 空白画框。 */
  const BL = HOME_V6_BLUR
  const under = (e: HTMLElement, blur: string) => {
    e.style.backgroundImage = `url(${blur})`
  }
  function tile(src: string, alt: string, blur: string) {
    const t = el(
      'figure',
      'tile',
      // ⛔ lazy：这几张躺在被 transform 推到窗口外的对话里，直接跳到 ⑤ 时懒加载来不及触发
      `<img src="${src}" alt="${esc(alt)}" decoding="async">`,
    )
    under(t, blur)
    thread.append(t)
    return t
  }
  const shots = HOME_V6_ASSETS.shots.map((src, i) =>
    tile(
      src,
      fill(copy.shotAlt, { n: i + 1 }),
      [BL.s0, BL.s1, BL.s2, BL.s3][i],
    ),
  )
  const shotImgs = shots.map((t) => t.querySelector('img')!)
  // 每张拆成两层：画框和墙先到，猫和桌子再从画框底下升上来；坐稳了才换成整张图
  const layer = (cls: string, src: string) => {
    const e = el('img', cls)
    e.alt = ''
    e.decoding = 'async'
    e.src = src
    return e
  }
  const cats = HOME_V6_ASSETS.layers.map(({ cat, room }, i) => {
    const c = layer('cat', cat)
    shotImgs[i].before(layer('room', room), c)
    return c
  })

  /* ② LoRA：四种画风叠在同一张卡里，上面几层用 clip-path 从左往右露出来 */
  const lora = el(
    'figure',
    'tile',
    copy.loraStyles
      .map(
        (s, i) =>
          `<div class="ly"><img src="${HOME_V6_ASSETS.lora[i]}" alt="${esc(fill(copy.loraAlt, { style: s }))}" decoding="async" loading="lazy"><span class="tag">${esc(s)}</span></div>`,
      )
      .join('') + '<i class="wipe" aria-hidden="true"></i>',
  )
  under(lora, BL.l)
  thread.append(lora)
  const layers = [...lora.querySelectorAll<HTMLElement>('.ly')]
  const loraImg = layers[0].querySelector('img')!
  soften(loraImg, 72)
  const wipeLine = lora.querySelector<HTMLElement>('.wipe')!
  const stys = copy.loraStyles.map((s, i) => {
    const e = el(
      'div',
      'sty',
      `<div class="in"><img src="${HOME_V6_ASSETS.lora[i]}" alt="" decoding="async" loading="lazy"><span>${esc(s)}</span></div>`,
    )
    thread.append(e)
    return e
  })
  const cells = stys.map((e) => e.querySelector<HTMLElement>('.in')!)
  cells.forEach((e) => soften(e.querySelector('img')!, 40, e))

  /* ③ 三条语音：波形从真实音频里量；量不到就用一组固定的高低 */
  interface Voice {
    el: HTMLElement
    bars: HTMLElement[]
    audio: HTMLAudioElement
    text: string
    load: () => void
    shown: number
  }
  let playing: Voice | null = null
  let rafTick = 0
  const blobUrls: string[] = []
  const voices: Voice[] = HOME_V6_VOICES.map((key, j) => {
    const text = copy.voices[key]
    const e = el(
      'div',
      'voice',
      `<img src="${HOME_V6_ASSETS.voiceAvatar(key)}" alt=""><div><div class="txt">${esc(text)}</div><div class="wave" aria-hidden="true">${'<i></i>'.repeat(HOME_V6_BARS)}</div></div><button type="button" class="play" aria-label="${esc(fill(copy.play, { text }))}">${PLAY_ICON}</button>`,
    )
    voicesBox.append(e)
    const bars = [...e.querySelectorAll<HTMLElement>('.wave i')]
    const src = HOME_V6_ASSETS.voiceAudio(key, locale)
    const setHeights = (hs: number[]) =>
      bars.forEach((b, i) => {
        b.style.height = Math.round(mix(14, 100, hs[i])) + '%'
      })
    setHeights(
      bars.map(
        (_, i) =>
          0.35 +
          0.65 * Math.abs(Math.sin(i * 1.7 + j * 2.1) * Math.cos(i * 0.37 + j)),
      ),
    )
    const audio = new Audio(src)
    audio.preload = 'none'
    // 画波形那次下载就留给播放用：点播放从内存里放，⛔ 再走一次网络（线上第一次带 Range 的请求可能等好几秒）
    const load = () =>
      fetch(src)
        .then((r) => r.blob())
        .then((blob) => {
          if (audio.paused && audio.currentTime === 0) {
            blobUrls.push((audio.src = URL.createObjectURL(blob)))
          }
          return blob.arrayBuffer()
        })
        .then((buf) => {
          // ⛔ new AudioContext()：它要开声卡，主线程原地等 100ms 以上（三次），正好卡在刚开始滚的时候
          return new OfflineAudioContext(1, 1, 44100).decodeAudioData(buf)
        })
        .then((a) => {
          const d = a.getChannelData(0)
          const step = Math.floor(d.length / HOME_V6_BARS)
          const peaks: number[] = []
          for (let i = 0; i < HOME_V6_BARS; i++) {
            let m = 0
            for (let k = i * step; k < (i + 1) * step; k += 32)
              m = Math.max(m, Math.abs(d[k]))
            peaks.push(m)
          }
          const top = Math.max(...peaks) || 1
          setHeights(peaks.map((v) => Math.sqrt(v / top)))
        })
        .catch(() => {})
    return { el: e, bars, audio, text, load, shown: 0 }
  })
  function paintPlayed(v: Voice) {
    const k = v.audio.duration ? v.audio.currentTime / v.audio.duration : 0
    v.bars.forEach((b, i) =>
      b.classList.toggle('played', v === playing && i / HOME_V6_BARS < k),
    )
  }
  function tick() {
    if (!playing) return
    paintPlayed(playing)
    rafTick = requestAnimationFrame(tick)
  }
  function stopVoice(v: Voice) {
    v.audio.pause()
    v.audio.currentTime = 0
    v.el.classList.remove('playing')
    if (playing === v) playing = null
    paintPlayed(v)
    v.el
      .querySelector('.play')
      ?.setAttribute('aria-label', fill(copy.play, { text: v.text }))
  }
  voices.forEach((v) => {
    const btn = v.el.querySelector<HTMLButtonElement>('.play')!
    btn.onclick = () => {
      if (playing === v) {
        stopVoice(v)
        mood = null
        return settle()
      }
      if (playing) stopVoice(playing)
      playing = v
      v.el.classList.add('playing')
      btn.setAttribute('aria-label', copy.stop)
      v.audio
        .play()
        .then(() => {
          her?.act('hum')
          tick()
        })
        .catch(() => stopVoice(v))
    }
    v.audio.onended = () => {
      stopVoice(v)
      mood = null
      settle()
    }
  })

  /* 今晚的画展：配音是给它配的。旁白说到「灯一盏盏亮了」，画也一张张亮起来 */
  const hall = el('div', 'hall')
  hall.setAttribute('aria-hidden', 'true')
  let hung = 0
  const works = HOME_V6_HALL.map((src) => {
    const w = el(
      'figure',
      'work',
      `<i class="lamp"></i><img src="${src}" alt="" decoding="async" loading="lazy">`,
    )
    hall.append(w)
    return {
      e: w,
      lamp: w.querySelector<HTMLElement>('.lamp')!,
      img: w.querySelector('img')!,
    }
  })
  thread.insertBefore(hall, voicesBox)

  /* ④ 画布：左边分镜、中间五个镜头、右边成片，全图从头到尾都看得到，最后推到成片上 */
  const C = copy.canvas
  const KF = HOME_V6_ASSETS.keyframes
  const cv = el('div', 'cv')
  const world = el('div', 'world')
  const grid = el('i', 'grid')
  cv.append(grid, world)
  thread.append(cv)
  const SVGNS = 'http://www.w3.org/2000/svg'
  const wsvg = document.createElementNS(SVGNS, 'svg')
  wsvg.setAttribute('class', 'no-rail')
  world.append(wsvg)
  interface Node {
    e: HTMLElement
    cd: HTMLElement
    pl: HTMLElement
    pr: HTMLElement
  }
  const N: Record<string, Node> = {}
  function node(
    key: string,
    name: string,
    cls: string,
    inner: string,
    extra = '',
    tail = '',
  ) {
    const e = el(
      'div',
      'nd ' + extra,
      `<span class="nm">${esc(name)}</span><div class="cd ${cls}">${inner}</div>${tail}<i class="port l"></i><i class="port r"></i>`,
    )
    world.append(e)
    N[key] = {
      e,
      cd: e.querySelector<HTMLElement>('.cd')!,
      pl: e.querySelector<HTMLElement>('.port.l')!,
      pr: e.querySelector<HTMLElement>('.port.r')!,
    }
  }
  node(
    'script',
    C.scriptLabel,
    'text',
    `<div class="cast no-rail"><i class="face"></i><div><b>${esc(C.castName)}</b><span>${esc(C.castSub)}</span></div></div>` +
      C.script
        .map((t, i) => `<p><span>${i + 1}</span><b>${esc(t)}</b></p>`)
        .join(''),
  )
  // ⛔ decoding async：分镜躺在被 transform 平移的画布里，直接跳过来时 Chrome 解完码也不重画，卡片一直是白的
  KF.forEach((src, i) => {
    const line = HOME_V6_FILM_LINES.find(([n]) => n === i)
    node(
      'img' + i,
      fill(C.shotLabel, { n: i + 1, name: C.shotNames[i] }),
      'media',
      `<img src="${src}" alt="" decoding="sync" loading="lazy"><span class="chip">${esc(C.clipChip)}</span>` +
        (line
          ? `<img class="who" src="${HOME_V6_ASSETS.voiceAvatar(line[1])}" alt="">`
          : ''),
      'shot',
      `<p class="ln only-rail">${esc(C.script[i])}</p>`,
    )
  })
  node(
    'out',
    C.filmLabel,
    'media film',
    `<video muted playsinline preload="none" poster="${KF[0]}" src="${HOME_V6_ASSETS.film}"></video><div class="cap"></div><span class="tc">00:00 / 00:30</span>`,
    'filmnd',
  )
  under(N.out.cd, BL.f)
  const scripts = [...N.script.cd.querySelectorAll<HTMLElement>('p')]
  interface Wire {
    p: SVGPathElement
    a: string
    b: string
    t0: number
    t1: number
  }
  const WIRES: Wire[] = []
  function wire(a: string, b: string, t0: number, t1: number, soft = false) {
    const p = document.createElementNS(SVGNS, 'path')
    p.setAttribute('pathLength', '1')
    if (soft) p.setAttribute('class', 'soft')
    wsvg.append(p)
    WIRES.push({ p, a, b, t0, t1 })
  }
  /* 一共两组线：分镜的每一行平着接到它的那个镜头；五个镜头收成一条，接到成片。⛔ 交叉、⛔ 一个节点拉五条线出去。
     线比它要接的那张节点早一点出发，节点到的时候线正好接上 */
  const CB = HOME_V6_BEATS.canvas
  const at = {
    img: (i: number) => CB.img + i * 6,
    vid: (i: number) => CB.vid + i * 3,
    out: CB.out,
  }
  const WIRE = 8
  KF.forEach((_, i) => {
    wire('row' + i, 'img' + i, at.img(i) - 3, at.img(i) - 3 + WIRE)
    wire('img' + i, 'out', at.out - 8, at.out - 8 + WIRE)
  })
  let cvMode = ''
  function placeNodes(
    rail: boolean,
    iw: number,
    cw: number,
    fw: number,
    ftop: number,
    top: number,
  ) {
    const mode = [rail, iw, cw, fw, ftop, top].join()
    if (mode === cvMode) return
    cvMode = mode
    cv.classList.toggle('rail', rail)
    if (rail) {
      /* 窄窗口：上面一条镜头带，下面一块成片（成片不进带子，一直在画面里） */
      ;['script', ...KF.map((_, i) => 'img' + i)].forEach((k, n) => {
        const s = N[k].e.style
        s.left = 12 + n * (cw + 12) + 'px'
        s.top = top + 'px'
        s.width = cw + 'px'
      })
      const o = N.out.e.style
      o.left = (iw - fw) / 2 + 'px'
      o.top = ftop + 'px'
      o.width = fw + 'px'
      return
    }
    /* 宽窗口：按窗口的真实大小摆，1:1 显示，字多大就是多大。分镜的五行和五个镜头对齐 */
    const AH = ftop
    const m = clamp(iw * 0.028, 18, 28)
    const gap = clamp(iw * 0.05, 30, 60)
    const sw = clamp(iw * 0.3, 206, 340)
    const y0 = m + 26 // 上面那行是节点名
    const ch = AH - y0 - m
    const head = 68
    const rh = (ch - head - 8) / 5
    const ih = Math.min(rh - 12, (iw * 0.24 * 9) / 16)
    const mw = (ih * 16) / 9
    const put = (key: string, x: number, y: number, w: number) => {
      const st = N[key].e.style
      st.left = px(x)
      st.top = px(y)
      st.width = px(w)
    }
    put('script', m, m, sw)
    N.script.cd.style.height = px(ch)
    scripts.forEach((p) => (p.style.height = px(rh)))
    const mid = (i: number) => y0 + head + (i + 0.5) * rh
    const x1 = m + sw + gap
    KF.forEach((_, i) => put('img' + i, x1, mid(i) - ih / 2, mw))
    const x2 = x1 + mw + gap
    const ow = iw - m - x2
    const yc = mid(2)
    put('out', x2, yc - (ow * 9) / 32 - 26, ow)
    N.out.pl.style.display = 'block'
    N.out.pl.style.top = px(26 + (ow * 9) / 32)
    WIRES.forEach(({ p, a, b }) => {
      const i = Number((b === 'out' ? a : b).slice(3))
      const y = mid(i)
      if (b !== 'out') {
        p.setAttribute('d', `M${m + sw} ${y} H${x1}`)
        return
      }
      const xs = x1 + mw + gap / 2
      const d = Math.sign(yc - y)
      const c = 14
      p.setAttribute(
        'd',
        d
          ? `M${x1 + mw} ${y} H${xs - c} Q${xs} ${y} ${xs} ${y + d * c} V${yc - d * c} Q${xs} ${yc} ${xs + c} ${yc} H${x2}`
          : `M${x1 + mw} ${y} H${x2}`,
      )
    })
  }
  /* 成片就在「成片」节点里放（第 50 轮拿掉了剪辑台）；到位后自己播，⛔ 跟着滚动拖（第 51 轮） */
  const filmV = N.out.cd.querySelector('video')!
  const capEl = N.out.cd.querySelector<HTMLElement>('.cap')!
  const tcEl = N.out.cd.querySelector<HTMLElement>('.tc')!
  filmV.loop = true
  filmV.muted = true
  filmV.ontimeupdate = () => {
    const sec = filmV.currentTime
    // 时间码和字幕等片子真的走起来才亮：⛔ 挂着 00:00 像坏了
    N.out.cd.classList.toggle('on', sec >= 1)
    tcEl.textContent = `00:${String(Math.floor(sec)).padStart(2, '0')} / 00:30`
    capEl.textContent = C.caps[Math.min(4, Math.floor(sec / 6))]
  }

  /* ⑤ 换角色：窗口里同一张图，ANTEI 上次说的和小鲸现在说的 */
  const ch = copy.char
  her2.innerHTML = `<img src="${HOME_V6_ASSETS.whale}" alt="">`
  const chPic = tile(HOME_V6_ASSETS.shots[1], ch.picAlt, BL.s1)
  const note = (cls: string, img: string, who: string, when: string) =>
    el(
      'div',
      'note ' + cls,
      `<div class="nb"><img class="av" src="${img}" alt=""><div><b>${esc(who)}<span>${esc(when)}</span></b><q><span class="ghost"></span><span class="live"></span></q></div></div>`,
    )
  const noteA = note('hers', HOME_V6_ASSETS.her.still, ch.herName, ch.herWhen)
  const noteB = note('whales', HOME_V6_ASSETS.whale, ch.whaleName, ch.whaleWhen)
  noteA.querySelector('q')!.textContent = copy.lines.shots[1]
  // 整句先占好位置，逐字出来时卡不长高
  noteB.querySelector('.ghost')!.textContent = ch.whaleQuote
  const nbA = noteA.querySelector<HTMLElement>('.nb')!
  const nbB = noteB.querySelector<HTMLElement>('.nb')!
  const whaleQ = noteB.querySelector<HTMLElement>('.live')!
  thread.append(noteA, noteB)

  /* 她 */
  const her: HerHandle | null = mountHer(herHost, {
    ...HOME_V6_ASSETS.her,
    transparent: true,
  })
  let mood: HerMood | null = null
  function setMood(m: HerMood) {
    if (playing) return
    if (m !== mood) {
      mood = m
      her?.mood(m)
    }
  }
  const shown = new Map<HTMLElement, string>()
  function setText(e: HTMLElement, text: string) {
    if (shown.get(e) === text) return
    shown.set(e, text)
    e.textContent = text
    if (!still)
      e.animate([{ translate: '0 5px' }, { translate: '0 0' }], {
        duration: 220,
        easing: 'ease-out',
      })
  }
  function typeText(e: HTMLElement, text: string, t: number) {
    const part = text.slice(0, Math.round(text.length * clamp(t)))
    if (e.textContent !== part) e.textContent = part
  }

  /* 版面。外框全在 CSS 里，这里只读窗口有多大、排窗口里面的东西，再排一张时间表。
     窗口里每一段占一屏窗口高（第 k 段从 k×H 开始）。
     slim = 窗口窄（手机、680 的窗格、竖着的平板）：按窗口宽判断，⛔ 按屏幕宽。
     ⛔ 在滚动路径里调用：这里又写又读，每次都是一次整页重排。 */
  const F = HOME_V6_FEEL
  const B = HOME_V6_BEATS
  function layout() {
    const vw = innerWidth
    const vh = stage.clientHeight
    const onTop = phone.matches
    const W = win.offsetWidth
    const H = win.offsetHeight
    /** 她在上：第一屏窗口低这么多，收小以后她是原来的几分之几。.her = 大的那档，.her2 = 小的那档，都只写在 CSS 里。 */
    const peek = onTop
      ? {
          drop: herHost.offsetTop + herHost.offsetHeight - win.offsetTop,
          small: her2.offsetWidth / herHost.offsetWidth,
        }
      : null
    const idTop = idEl.offsetTop
    /* 左栏的对话：你一句、她一句，坐在她头顶，最高不过窗口的上沿；放不下就整体收小一点 */
    const side = !onTop
    ;[...me, sys].forEach((e) => {
      const to = side ? talkEl : thread
      if (e.parentNode !== to)
        to.insertBefore(e, to === thread ? voicesBox : null)
    })
    page.style.removeProperty('--say-k')
    const measure = () => {
      const h = (t: string) => ((ruler.textContent = t), ruler.offsetHeight)
      const say = HOME_V6_SEGS.map((key) => copy.lines[key].map(h))
      const foot = vh - ruler.offsetTop - ruler.offsetHeight
      const tall = Math.max(
        ...say.map((x, i) => Math.max(...x) + 12 + me[i].offsetHeight),
        say[4][1] + 24 + me[5].offsetHeight + sys.offsetHeight,
      )
      return { say, foot, over: tall / (vh - foot - win.offsetTop) }
    }
    let said = measure()
    if (side && said.over > 1) {
      page.style.setProperty(
        '--say-k',
        (0.98 / Math.sqrt(said.over)).toFixed(3),
      )
      said = measure()
    }
    const band = me.map((e) => e.offsetHeight)
    const need = Math.max(nbA.offsetHeight, nbB.offsetHeight) + 24
    const slim = W < 600
    const pad = slim ? 16 : 28
    const g = slim ? 8 : 14
    const iw = W - 2 * pad
    // 你的话在左栏时，窗口整块都给作品
    const aTop = band.slice(0, 5).map((h) => (side ? pad : pad + h + g))
    // 换角色那一段：你一句、一行「换人了」、你再一句
    if (!side) aTop[4] = pad + band[4] + 40 + band[5] + g
    // 她在上时窗口铺到屏幕底，名单那一页会盖住最后 24px：最后一段多留这一截
    const aH = aTop.map((t, i) => H - pad - t - (onTop && i === 4 ? 24 : 0))

    /* ① 长带：画框的高永远用满内容区、宽跟着 3:4 走（±一点裁切）：放得下两张就两张撑满，
       放不下就一张大的。⛔ 按屏幕宽写死一张，窗口一矮就被裁成横条 */
    const two = (iw - g) / 2
    const shotW = two >= Math.min(iw, aH[0] * 0.75) * 0.72 ? two : iw
    const shotH = Math.min(aH[0], shotW * 1.9)
    const slots = Math.round((iw + g) / (shotW + g))
    shots.forEach((t) => box(t, pad, H + aTop[0], shotW, shotH))

    /* 第一屏：作品墙。两边各藏一列，往后退的时候才露出来 */
    const n = W < 600 ? 2 : W < 840 ? 3 : 4
    const cols = n + 2
    const wg = 10
    // 边距等于间距，藏着的两列才不会露边
    const cw = (W - 2 * wg - (n - 1) * wg) / n
    const wallW = cols * (cw + wg) - wg
    const x0 = (W - wallW) / 2
    const zoom = iw / wallW
    /** 墙一共会露出多高；再往下的图不摆，省得白占显存。 */
    const reach = shotH / zoom + 0.46 * H
    const hs = new Array<number>(cols).fill(wg)
    // 先排看得见的几列，藏在两边的后排
    const order = hs
      .map((_, k) => k)
      .sort((a, b) => +(a < 1 || a > n) - +(b < 1 || b > n) || a - b)
    wallEl.style.height = px(H)
    wcols.forEach((c, k) => {
      c.style.display = k < cols ? '' : 'none'
      c.style.left = px(x0 + k * (cw + wg))
      c.style.width = px(cw)
    })
    wtiles.forEach((x) => {
      const min = Math.min(...hs)
      const k = order.find((i) => hs[i] === min)!
      const h = cw * Math.min(x.h / x.w, 1.5)
      if (x.t.parentNode !== wcols[k]) wcols[k].append(x.t)
      x.t.style.display = hs[k] > reach ? 'none' : ''
      x.t.style.top = px(hs[k])
      x.t.style.height = px(h)
      hs[k] += h + wg
    })
    box(slit, pad + shotW, 0, g, H)
    slit.style.display = slots > 1 ? '' : 'none'

    /* 你说的话 */
    me.forEach((e, k) => {
      e.style.right = side ? '' : px(pad)
      e.style.top = side
        ? ''
        : px(k < 5 ? (k + 1) * H + pad : 5 * H + pad + band[4] + 40)
      if (!side) e.style.opacity = e.style.transform = e.style.translate = ''
    })
    sys.style.top = side ? '' : px(5 * H + pad + band[4] + 10)
    if (!side)
      sys.style.opacity = sys.style.transform = sys.style.translate = ''

    /* ② LoRA：左边那一张图被刷三次换画风，右边记下四种：宽窗口 2×2，窄窗口竖着一列四张。全身图一律头脚都在 */
    const tw = clamp(iw * 0.2, 56, 96)
    const loraW = slim
      ? iw - tw - g
      : clamp(aH[1] * 0.75, iw * 0.44, (iw - g) * 0.56)
    {
      const top = 2 * H + aTop[1]
      const h = Math.min(aH[1], loraW * (slim ? 2.6 : 2))
      box(lora, pad, top, loraW, h)
      const nc = slim ? 1 : 2
      const nr = 4 / nc
      const w1 = (iw - loraW - nc * g) / nc
      const h1 = (h - (nr - 1) * g) / nr
      stys.forEach((se, i) => {
        se.classList.toggle('mini', slim)
        box(
          se,
          pad + loraW + g + (i % nc) * (w1 + g),
          top + Math.floor(i / nc) * (h1 + g),
          w1,
          h1,
        )
      })
    }

    /* ③ 上面是今晚的画展，下面三张语音卡：宽的并排，窄的一行一张。卡是多大就多大，⛔ 拉高了去填满窗口 */
    {
      const top = 3 * H + aTop[2]
      const row = iw >= 640
      voicesBox.classList.toggle('row', row)
      voicesBox.style.gap = px(row ? g : 8)
      voicesBox.style.width = px(iw)
      const ch = voicesBox.offsetHeight
      const hh = aH[2] - ch - g
      const show = hh >= 84
      hall.style.display = show ? '' : 'none'
      box(voicesBox, pad, show ? top + hh + g : top)
      if (show) {
        box(hall, pad, top, iw, hh)
        /* 挂几张、挂一排还是两排：哪种把墙挂得最满就用哪种，⛔ 高墙上孤零零一排小画 */
        const gap = iw * 0.036
        const mat = row ? 10 : 6
        const hangs = [1, 2].flatMap((rows) =>
          (row ? [3, 4] : hh < 150 ? [4] : [2, 3]).map((n) => {
            const ww = Math.min(
              (iw * 0.88 - (n - 1) * gap) / n,
              ((hh * 0.8 - (rows - 1) * gap) / rows - 2 * mat) * 0.75 + 2 * mat,
            )
            const wh = (ww - 2 * mat) / 0.75 + 2 * mat
            // 两排要明显更满才值得：矮墙上宁可一排大的
            return { rows, n, ww, wh, full: (rows * n * ww * wh) / rows ** 0.4 }
          }),
        )
        const { rows, n, ww, wh } = hangs.reduce((a, b) =>
          b.full > a.full ? b : a,
        )
        const x0 = (iw - n * ww - (n - 1) * gap) / 2
        const top0 = hh * 0.44 - (rows * wh + (rows - 1) * gap) / 2
        hall.style.setProperty('--mat', px(mat))
        hung = rows * n
        works.forEach((w, i) => {
          w.e.style.display = i < hung ? '' : 'none'
          box(
            w.e,
            x0 + (i % n) * (ww + gap),
            top0 + Math.floor(i / n) * (wh + gap),
            ww,
            wh,
          )
        })
      }
    }

    /* ④ 画布：节点先摆好，镜头要用的尺寸一次量齐。窄窗口：上面一条镜头带，下面一块成片一直在 */
    const u = vh / 100
    const AH = aH[3]
    const fw = Math.round(Math.min(iw - 24, ((AH * 0.5 - 12) * 16) / 9))
    const low = AH < 360 // 矮：镜头图下面那句话不放
    const room = AH - (fw * 9) / 16 - (low ? 24 : 52) - 36
    const cw4 = Math.round(Math.min(iw * 0.78, (room * 16) / 9))
    // 高的窗口里镜头图从 16:9 放到最多 4:3，再有多的平均分成上、中、下三道空
    const ih = Math.round(clamp(room, (cw4 * 9) / 16, cw4 * 0.75))
    const air = Math.max(0, Math.round((room - ih) / 3))
    box(cv, pad, 4 * H + aTop[3], iw, AH)
    cv.classList.toggle('low', low)
    cv.classList.toggle('tight', slim && cw4 < 236) // 分镜卡窄：一句一行，⛔ 折行后长到成片底下去
    cv.style.setProperty('--ih', px(ih))
    placeNodes(
      slim,
      iw,
      cw4,
      fw,
      slim ? Math.round(AH - (fw * 9) / 16 - 12 - air) : AH,
      12 + air,
    )
    const out = N.out.e
    const film = N.out.cd
    /** 手指走 1vh，横着走的带子平均走多少 px（最快的那一段正好是手指的 `across` 倍）。 */
    const lateral = (F.across * u) / PEAK
    // 镜头带走到第三个镜头整张露出来、第四个露个边
    const railRun = Math.max(0, 12 + 4 * (cw4 + 12) + 24 - iw)
    const cam = {
      AH,
      k2: Math.min(
        (iw * 0.94) / out.offsetWidth,
        (AH * 0.92) / film.offsetHeight,
      ),
      ox: out.offsetLeft + out.offsetWidth / 2,
      oy: out.offsetTop + film.offsetTop + film.offsetHeight / 2,
      railRun,
      railLen: railRun / lateral,
    }
    grid.style.width = px(iw + 36)
    grid.style.height = px(AH + 36)

    /* ⑤ 宽窗口：图占满高，右边两张等高的卡；窄窗口：图在上、两张卡在下；又窄又矮：左图右卡 */
    {
      const top = 5 * H + aTop[4]
      const h = aH[4]
      const stack = slim && h - 2 * (need + g) >= 120
      const pw = stack
        ? iw
        : slim
          ? iw * 0.4
          : clamp(h * 0.75, iw * 0.4, iw * 0.52)
      const ph = stack ? h - 2 * (need + g) : h
      const nx = stack ? pad : pad + pw + g
      const nw = stack ? iw : iw - pw - g
      const ny = stack ? top + ph + g : top
      const nh = stack ? need : (h - g) / 2
      box(chPic, pad, top, pw, ph)
      box(noteA, nx, ny, nw, nh)
      box(noteB, nx, ny + nh + g, nw, nh)
    }

    /* 时间表：每段什么时候开始推、什么时候推到位（vh，从轨道顶上算）。
       推和横移的路程由窗口多高、画多宽算出来，所以画面和手指的比例在哪个尺寸上都一样 */
    const k = slim ? F.narrow : 1
    const push = H / u / (slim ? F.push.narrow : F.push.wide)
    const nudge = side ? 0 : (2.2 * pad + band[4]) / H
    /** 第一屏：手机先等窗口 1:1 跟着手指升到位；然后墙往后退。 */
    const from0 = peek ? peek.drop / u : B.wall.from * k
    const land0 = from0 + (peek ? B.wall.runPhone : B.wall.run * k)
    /** ① 长带每走一格的起点（离推到位多少 vh）。两张并排时一口气走完；一次一张时每张停 `rest`。 */
    const steps = shots.length - slots
    const stride = (shotW + g) / lateral
    const rest = slots > 1 ? 0 : B.shots.rest
    const strip = (B.wall.own[1] + (slots - 1) * B.wall.next) * k + (rest || 8)
    const marks = Array.from(
      { length: steps },
      (_, i) => strip + i * (stride + rest),
    )
    const ends: Record<HomeV6Seg, number> = {
      shots: strip + steps * (stride + rest) - rest - 3,
      lora: (B.lora.wipe + 3 * (B.lora.each + B.lora.gap) - B.lora.gap - 4) * k,
      voice: B.voice.end * k,
      canvas: slim
        ? B.canvas.rail.from * k + cam.railLen - 3
        : (B.canvas.end - 3) * k,
      char: (B.char.push + 18) * k + (1 - nudge) * push,
    }
    const T = {} as Record<
      HomeV6Seg,
      { from: number; land: number; end: number; out: number }
    >
    let y = from0
    HOME_V6_SEGS.forEach((key, i) => {
      const from = y
      const land = key === 'char' ? from : i ? from + push : land0
      const end = land + ends[key]
      y = end + B[key].hold
      T[key] = { from, land, end, out: y }
    })
    const total = y
    /** 左栏：每一句从哪开始出现，她又从哪开始回。第一句得等大标题让开。 */
    const idFoot = idTop + idEl.offsetHeight
    const free = (h: number) =>
      Math.min(
        idFoot - (vh - said.foot - h) + 8,
        Math.max(8, idTop - 84) + 60,
      ) / u
    const asks = HOME_V6_SEGS.map((key, i) =>
      i === 0
        ? Math.max(T.shots.land + (B.reply - 12) * k, free(band[0]))
        : T[key].from + (key === 'char' ? 3 : 10) * k,
    )
    const replies = HOME_V6_SEGS.map((key, i) =>
      key === 'char'
        ? T.char.land + (B.char.reply + (side ? 3 : 0)) * k
        : i === 0 && side
          ? Math.max(
              asks[0] + 9 * k,
              free(band[0] + 12 + Math.max(...said.say[0])),
            )
          : T[key].land + B.reply * k,
    )
    /** 减少动态效果时一档一档换：每一档直接是那一段演完的样子（画布停在看得到全图的时候）。 */
    const stops = [
      0,
      // `end` 是她开口的时刻，画面还差最后几 vh 才收完
      T.shots.end + 6,
      T.lora.end + 6,
      T.voice.end + 6,
      slim ? T.canvas.end + 6 : T.canvas.land + (B.canvas.out + 9) * k,
      total,
    ]
    const span = (still ? (stops.length - 0.5) * B.still : total) * u
    track.style.height = px(span + vh)
    return {
      vw,
      vh,
      u,
      k,
      slim,
      peek,
      W,
      H,
      pad,
      g,
      idTop,
      iw,
      aTop,
      shotW,
      shotH,
      loraW,
      slots,
      steps,
      strip,
      stride,
      rest,
      marks,
      wg,
      zoom,
      cam,
      nudge,
      side,
      said: said.say,
      band,
      asks,
      replies,
      charLand: ends.char / k - 18,
      T,
      total,
      stops,
      /** 舞台一共钉住多少 px：滚过这里它就松开、名单上来。 */
      span,
      top: track.offsetTop,
      /** 分段点：改窗口大小时，用它把「演到哪」换算成新的滚动位置。 */
      knots: [
        0,
        ...HOME_V6_SEGS.flatMap((key) => [T[key].from, T[key].land]),
        total,
      ],
    }
  }
  let dead = false
  let L = layout()

  /** 图和片子提前一段开始下载，⛔ 一打开页面就全下。 */
  const ahead = (() => {
    const lazy = (root: ParentNode[]) => () =>
      root.forEach((r) =>
        r
          .querySelectorAll<HTMLImageElement>('img[loading="lazy"]')
          .forEach((img) => (img.loading = 'eager')),
      )
    const jobs: [() => number, () => void][] = [
      [() => 1, lazy([lora, ...stys])],
      [() => L.T.lora.from, () => voices.forEach((v) => v.load())],
      [() => L.T.lora.land, lazy([cv])],
      [
        () => L.T.voice.from,
        () => {
          filmV.preload = 'auto'
          filmV.load()
        },
      ],
    ]
    const idle = (fn: () => void) =>
      'requestIdleCallback' in window
        ? requestIdleCallback(fn, { timeout: 600 })
        : setTimeout(fn, 60)
    // 墙上其余的图：第一屏那几张一到就接着下，⛔ 等滚起来才下（墙一退就露出空格子）
    const first = [...wallEl.querySelectorAll('img')].filter(
      (img) => img.loading !== 'lazy',
    )
    void Promise.allSettled(first.map((img) => img.decode())).then(() => {
      if (!dead) idle(lazy([wallEl]))
    })
    return (y: number) => {
      while (jobs.length && y >= jobs[0][0]()) idle(jobs.shift()![1])
    }
  })()

  /** 每帧：y 是滚了多少 vh。只写 transform / opacity / clip-path，⛔ 读尺寸。 */
  function apply(y: number) {
    const { H, W, g, pad, T, k: scale, u } = L
    const beat = F.beat
    /** 离这一段推到位还有 / 已经过了多远。 */
    const since = (key: HomeV6Seg) => (y - T[key].land) / scale
    const pushed = (key: HomeV6Seg) => go(seg(y, T[key].from, T[key].land))
    const tc = since('char')
    /** 她在上：窗口先 1:1 跟着手指升到位（rise 0→1），停稳了墙才往后退。 */
    const rise = L.peek ? seg(y, 0, T.shots.from) : 1
    const first = pushed('shots')
    const s =
      first +
      pushed('lora') +
      pushed('voice') +
      pushed('canvas') +
      // ⑤ 分两下推：先让你那句从底下露头，成片还在上面播着；她换完人，再把剩下的推上来
      L.nudge * go(seg(tc, B.char.nudge[0], B.char.nudge[1])) +
      (1 - L.nudge) * go(seg(tc, B.char.push, L.charLand))
    move(thread, 0, -s * H)
    if (L.peek) move(win, 0, L.peek.drop * (1 - rise))
    /** 第 n 屏现在露不露得出来；露不出来就不用算。 */
    const near = (n: number) => Math.abs(s - n) < 1

    /* 那一句和普通网页一样跟着手指滚走，碰到顶栏之前淡掉 */
    hint.style.opacity = (1 - seg(y, 1, 6)).toFixed(3)
    fadebot.style.opacity = (1 - seg(y, 3, 12)).toFixed(3)
    const edge = Math.max(8, L.idTop - 84)
    const up = Math.min(y * u, edge + 60)
    move(headline, 0, -up)
    headline.style.opacity = (1 - seg(up, edge, edge + 60)).toFixed(3)

    /* 第一屏：几列以不同的速度往上走 */
    const tw = since('shots')
    /** 第 i 只猫坐稳以后，画里自己的墙接上来。 */
    const own = (i: number) =>
      ease(
        seg(
          tw,
          B.wall.own[0] + i * B.wall.next,
          B.wall.own[1] + i * B.wall.next,
        ),
      )
    /** 都接完了，作品墙最后淡掉（画框圆角外面那几个角），下班。 */
    const last = B.wall.own[1] + (L.slots - 1) * B.wall.next
    const off = seg(tw, last, last + 3)
    wallEl.style.visibility = off >= 1 ? 'hidden' : ''
    if (off < 1) {
      const w0 = seg(y, 0, T.shots.land)
      // 藏在左边的那一列不算，第一列还是第一列的快慢
      const S = HOME_V6_WALL_SPEED
      wcols.forEach((col, k) => move(col, 0, -w0 * H * S[(k + 3) % 4]))
      /* 退：裁剪框从整个窗口收到画框那么大，墙自己缩得比框快，所以越退看到的墙越多 */
      const t = first
      const top = L.aTop[0]
      const z = mix(1, L.zoom, t)
      const ty = mix(0, top - L.wg * z, t)
      wallIn.style.transform = `translate(${((W / 2) * (1 - z)).toFixed(1)}px, ${ty.toFixed(1)}px) scale(${z.toFixed(4)})`
      wallEl.style.clipPath = `inset(${px(top * t)} ${px(pad * t)} ${px((H - top - L.shotH) * t)} ${px(pad * t)} round ${px(mix(20, L.slim ? 12 : 16, t))})`
      wallEl.style.opacity = (1 - off).toFixed(3)
      wallDim.style.opacity = ease(seg(t, 0.45, 1)).toFixed(3)
      slit.style.transform = `scaleX(${ease(seg(t, 0.8, 1)).toFixed(3)})`
    }

    /* ① 出图：画框先到，猫再从里面升上来，坐稳了换成整张图；长带往左走，后面的也是这样一张张来 */
    if (near(1)) {
      const ta = y - T.shots.land
      const cam = L.rest
        ? L.marks.reduce((n, m) => n + go(seg(ta, m, m + L.stride)), 0)
        : L.steps * go(seg(ta, L.strip, L.strip + L.steps * L.stride))
      shots.forEach((e, i) => {
        const head = i < L.slots
        // 头上这几张的画框不跟着推，等在墙要退到的地方，底边一直贴着墙的底边
        const wait = head ? (Math.min(1, s) - 1) * (L.aTop[0] + L.shotH) : 0
        move(e, (i - cam) * (L.shotW + g), wait)
        e.classList.toggle('back', head)
        const m = head ? 0 : L.marks[i - L.slots] / scale
        const run = L.stride / scale
        const [c0, c1] = head
          ? [B.wall.cat[0] + i * B.wall.next, B.wall.cat[1] + i * B.wall.next]
          : [m - 0.2 * run, m + 0.55 * run]
        const c = ease(seg(tw, c0, c1))
        cats[i].style.transform = `translateY(${((1 - c) * 68).toFixed(2)}%)`
        // 换成画里自己的墙：一道边从上往下走过去，停在半路也只有一面墙。⛔ 两面墙半透明叠着
        if (head)
          shotImgs[i].style.clipPath =
            `inset(0 0 ${((1 - own(i)) * 100).toFixed(2)}% 0)`
        else shotImgs[i].style.opacity = seg(tw, c1, c1 + 2).toFixed(3)
      })
    }

    /* ② LoRA：一张图被刷三次换画风，右边那一格和它同一道线一起刷出来 */
    if (near(2)) {
      const t = since('lora')
      const { clear, wipe, each, gap } = B.lora
      const r0 = ease(seg(t, clear, clear + beat))
      loraImg.style.opacity = r0.toFixed(3)
      const wipes = [0, 1, 2].map((n) =>
        seg(t, wipe + n * (each + gap), wipe + n * (each + gap) + each),
      )
      const cut = (e: HTMLElement, v: number) =>
        (e.style.clipPath = `inset(0 ${((1 - v) * 100).toFixed(2)}% 0 0)`)
      const live = wipes.findIndex((v) => v > 0 && v < 1)
      wipeLine.style.opacity = live < 0 ? '0' : '1'
      if (live >= 0)
        wipeLine.style.transform = `translateX(${(wipes[live] * L.loraW).toFixed(1)}px)`
      const cur = live >= 0 ? live + 1 : wipes.filter((v) => v >= 1).length
      layers.forEach((ly, i) => i && cut(ly, wipes[i - 1]))
      cells.forEach((e, i) =>
        i ? cut(e, wipes[i - 1]) : (e.style.opacity = r0.toFixed(3)),
      )
      stys.forEach((e, i) => e.classList.toggle('on', i === cur && r0 > 0.5))
    }

    /* ③ 配音：三张卡一直在、先淡着，说到谁谁走到跟前；波形跟着长出来 */
    if (near(3)) {
      const t = since('voice')
      voices.forEach((v, j) => {
        const t0 = B.voice.card + j * B.voice.next
        const r = ease(seg(t, t0, t0 + beat))
        v.el.style.opacity = mix(0.4, 1, r).toFixed(3)
        v.el.classList.toggle('live', r > 0.9)
        const n = Math.round(HOME_V6_BARS * seg(t, t0 + 3, t0 + 18))
        if (n !== v.shown) {
          v.shown = n
          v.bars.forEach((x, i) => x.classList.toggle('on', i < n))
        }
      })
      works.forEach((w, i) => {
        const t0 = B.voice.lamp + (i * 13) / Math.max(1, hung - 1)
        const r = ease(seg(t, t0, t0 + 5))
        w.img.style.opacity = mix(0.34, 1, r).toFixed(3)
        w.lamp.style.opacity = r.toFixed(3)
      })
    } else if (playing) stopVoice(playing)

    /* ④ 画布：边推边写分镜；摆节点（镜头先贴近左上，再拉远看全图）→ 推到「成片」节点上 → 片子自己播 */
    const td = since('canvas')
    if (near(4)) {
      const t = td
      const c4 = L.cam
      const rail = L.slim
      let k = 1
      let tx: number
      let ty = 0
      let close = 1
      if (rail) {
        const r0 = T.canvas.land + B.canvas.rail.from * scale
        tx = -go(seg(y, r0, r0 + c4.railLen)) * c4.railRun
        // 成片不跟镜头带走，一直在下面停着首帧，到点开始放
        N.out.e.style.transform = `translateX(${(-tx).toFixed(1)}px)`
        N.out.e.style.opacity = '1'
      } else {
        close = ease(seg(t, B.canvas.dive[0], B.canvas.dive[1]))
        k = mix(1, c4.k2, close)
        tx = mix(0, L.iw / 2 - c4.ox * c4.k2, close)
        ty = mix(0, c4.AH / 2 - c4.oy * c4.k2, close)
      }
      world.style.transform = `translate(${tx.toFixed(1)}px, ${ty.toFixed(1)}px) scale(${k.toFixed(4)})`
      N.out.e.style.setProperty('--close', close.toFixed(3))
      // 点阵单独一层，只挪一格以内；⛔ 改 background-size / position，那是每帧重画整块底
      const c = 18 * k
      grid.style.transform = `translate(${(mod(tx, c) - c).toFixed(1)}px, ${(mod(ty, c) - c).toFixed(1)}px) scale(${k.toFixed(4)})`
      scripts.forEach((p, i) => {
        const t0 = (rail ? B.canvas.scriptSlim : B.canvas.script) + i * 5
        p.style.opacity = seg(t, t0, t0 + 5).toFixed(2)
      })
      // 推到成片上的时候，别的节点和线先退掉，⛔ 放大了的线头留在片子边上
      const rest = rail ? 1 : 1 - seg(close, 0, 0.45)
      const show = (key: string, t0: number, dim = 1) => {
        const r = rail ? 1 : ease(seg(t, t0, t0 + beat * 0.6))
        const st = N[key].e.style
        st.opacity = (r * dim).toFixed(3)
        st.transform = r < 1 ? `translateY(${((1 - r) * 12).toFixed(1)}px)` : ''
      }
      KF.forEach((_, i) => {
        show('img' + i, at.img(i), rest)
        N['img' + i].e.classList.toggle('clip', !rail && t >= at.vid(i))
      })
      N.script.e.style.opacity = rest.toFixed(3)
      N.script.e.classList.toggle('in', t >= CB.script)
      if (!rail) {
        // 成片的位置一开始就空在那里等着，⛔ 右边先空一大块再凭空冒出来
        const got = ease(seg(t, at.out, at.out + beat * 0.6))
        N.out.e.style.opacity = mix(0.45, 1, got).toFixed(3)
        filmV.style.opacity = got.toFixed(3)
        wsvg.style.opacity = N.out.pl.style.opacity = rest.toFixed(3)
        WIRES.forEach((w) => {
          w.p.style.strokeDashoffset = (1 - ease(seg(t, w.t0, w.t1))).toFixed(3)
        })
      }
    }
    {
      const on = L.slim ? B.canvas.rail.film + 3 : B.canvas.dive[0] + 12
      const live = !still && td > on && s < 4.95
      if (live && filmV.paused) filmV.play().catch(() => {})
      if (!live && !filmV.paused) filmV.pause()
    }

    /* ⑤ 换角色：她退场 → 整页底色从左往右被刷成小鲸的颜色 → 小鲸从同一位置出来。
       她在左下时往角上退；她在上时往窗口后面一缩（下边一直被窗口挡着，⛔ 露出裁口） */
    {
      const { leave, tide: sweep, enter, hello } = B.char
      const out = ease(seg(tc, leave, leave + 14))
      const wp = seg(tc, sweep[0], sweep[1])
      const inn = ease(seg(tc, enter, enter + 16))
      if (L.peek) {
        const { drop, small } = L.peek
        herHost.style.transform = `translateY(${(-drop * rise).toFixed(1)}px) scale(${mix(1, small, rise).toFixed(4)}) translate(-8%, ${(14 + 90 * out).toFixed(1)}%)`
        her2.style.transform = `translate(-8%, ${(14 + 90 * (1 - inn)).toFixed(1)}%)`
      } else {
        herHost.style.transform = `translate(${(-10 - 70 * out).toFixed(1)}%, ${(10 + 70 * out).toFixed(1)}%)`
        her2.style.transform = `translate(${(-10 - 70 * (1 - inn)).toFixed(1)}%, ${(10 + 70 * (1 - inn)).toFixed(1)}%)`
      }
      herHost.style.visibility = out >= 1 ? 'hidden' : ''
      her?.pause(out >= 1 || !onStage)
      her2.style.opacity = inn > 0 ? '1' : '0'
      tide.style.clipPath = `inset(0 ${((1 - wp) * 100).toFixed(2)}% 0 0)`
      tideline.style.opacity = wp > 0 && wp < 1 ? '1' : '0'
      tideline.style.transform = `translateX(${(wp * L.vw).toFixed(1)}px)`
      page.classList.toggle('sea', wp >= 1)
      stage.classList.toggle('seab', wp > 0.8)
      // 她的卡一露头就在写，推到位时已经写完：⛔ 她话都说了、蓝框还空着
      const [q0, q1] = [mix(B.char.push, L.charLand, 0.42), L.charLand - 6]
      if (near(5)) typeText(whaleQ, ch.whaleQuote, still ? 1 : seg(tc, q0, q1))
      // 减少动态效果时画布停在看得到全图的那一刻：片子已经好了，说的也得是好了的话
      const ty = still && y === L.stops[4] ? T.canvas.end + 6 : y
      talk(ty, tc, hello)
      asked(ty, tc, hello[0])
    }
  }

  /* 她的表情和回话：开头答应一句，干活时不出声，结束时说一句有偏好的话。
     上一句留到下一段推起来才淡掉，⛔ 一帧之内消失 */
  function talk(y: number, tc: number, hello: readonly [number, number]) {
    const { T, k } = L
    const IN = 5 * k
    let from = Infinity
    let to = Infinity
    let text = ''
    let next: HerMood = y < T.shots.from + 14 ? 'happy' : 'read'
    if (tc >= hello[0] - 2) {
      from = T.char.land + (hello[0] - 2) * k
      typeText(say, copy.lines.char[1], still ? 1 : seg(tc, hello[0], hello[1]))
      shown.set(say, say.textContent ?? '')
    } else if (y >= L.replies[4]) {
      from = L.replies[4]
      to = T.char.land + (B.char.leave + 6) * k
      text = copy.lines.char[0]
      next = 'happy'
    } else {
      for (const key of ['canvas', 'voice', 'lora', 'shots'] as const) {
        const start = L.replies[HOME_V6_SEGS.indexOf(key)]
        if (y < start) continue
        from = start
        to = T[key].out + (L.side && key === 'canvas' ? 4 : 11) * k
        const done = y >= T[key].end
        text = copy.lines[key][done ? 1 : 0]
        next = done
          ? key === 'shots'
            ? 'wow'
            : 'proud'
          : y < T[key].land - 6 * k
            ? 'read'
            : 'work'
        break
      }
    }
    if (text) setText(say, text)
    const o =
      ease(seg(y, from, from + IN)) *
      (to === Infinity ? 1 : 1 - ease(seg(y, to - IN, to)))
    fade(say, y < from ? 0 : o, (1 - o) * 10)
    say.classList.toggle('whale', tc >= hello[0] - 2)
    setMood(next)
  }

  /* 左栏里你说的话：先是你一句，她回了就往上让一让；这一段推走时和她的话一起往上淡掉 */
  function asked(y: number, tc: number, hello0: number) {
    if (!L.side) return
    const { T, k } = L
    const IN = 6 * k
    const put = (e: HTMLElement, from: number, to: number, lift: number) => {
      const a = ease(seg(y, from, from + IN))
      const b = to === Infinity ? 0 : ease(seg(y, to - IN, to))
      e.style.opacity = (a * (1 - b)).toFixed(3)
      e.style.transform = `translateY(${((1 - a) * 28 - b * 28).toFixed(1)}px)`
      const up = `0 ${-lift}px`
      if (e.style.translate !== up) e.style.translate = up
    }
    HOME_V6_SEGS.forEach((key, i) => {
      const last = key === 'char'
      const to = last
        ? T.char.land + (B.char.leave + 6) * k
        : T[key].out + (key === 'canvas' ? 4 : 11) * k
      const line = !last && y >= T[key].end ? 1 : 0
      put(me[i], L.asks[i], to, y < L.replies[i] ? 0 : L.said[i][line] + 12)
    })
    const lift = tc >= hello0 - 2 ? L.said[4][1] + 12 : 0
    const at = T.char.land + (B.char.enter - 2) * k
    put(me[5], at + 4 * k, Infinity, lift)
    put(sys, at, Infinity, lift + L.band[5] + 10)
  }

  /* 舞台松开的那一刻，换成名单里那个同样大小、同样位置的小鲸接着站在左下角：窗口走了，她不走
     （以前是大的滚走、小的再冒出来，中间会露出她下边的裁口） */
  function handOver(free: boolean) {
    if (page.classList.contains('free') === free) return
    const bob = (h: ParentNode, k: string) =>
      h.querySelector(k)?.getAnimations()[0]
    const from = bob(page, free ? '.her2 img' : '.gher img')
    const to = bob(page, free ? '.gher img' : '.her2 img')
    if (from && to) to.currentTime = from.currentTime
    page.classList.toggle('free', free)
  }

  /* 跟手：滚动位置照抄浏览器的，⛔ 改它。画面摆在 `target + lag`，`lag` 是还没演完的那一截（欠账），平时是 0。
     两种情况才欠账：滚轮一格一帧跳一大截（像一根不回弹的弹簧，settle 毫秒里还清）；
     手机松手以后的惯性太快（每秒最多演 cap，落下的在惯性尾巴里追平）。手指按着时一点新账都不记。 */
  let onStage = true
  let raf = 0
  let target = 0
  let lastY = 0
  /** 上一帧的时刻；0 = 刚从停着醒过来。 */
  let lastT = 0
  let speed = 0
  let lag = 0
  let lagV = 0
  const omega = 4.74 / F.glide.settle
  const touch = window.matchMedia('(hover: none)')
  let finger = false
  /** 画面上一帧走得多快（px/ms）：松手的那一下从手指的速度平顺落到上限，⛔ 突然刹住。 */
  let pace = 0
  // 手指动了才算它在推：刚按下的那一帧，滚的还是惯性的最后一截，⛔ 算到手指头上（画面会冲一下）
  const onFinger = (e: TouchEvent) => {
    finger = e.type === 'touchmove'
  }
  /** 手机：滚动走了 d px 以后，还欠多少没演。 */
  function coast(d: number, dt: number) {
    const max =
      Math.max((F.flick.cap / 100000) * L.vh, pace * Math.exp(-dt / 70)) * dt
    const owed = Math.abs(lag) * (1 - Math.exp(-dt / F.flick.tail))
    // 往回甩、而画面还没追到：站着等它回来，⛔ 一边往回甩一边还往前演
    const turning = lag !== 0 && Math.sign(d) === Math.sign(lag)
    if (finger)
      return turning ? lag : lag - Math.sign(lag) * Math.min(max, owed)
    const gap = lag - d
    if (turning && Math.sign(gap) === Math.sign(lag)) return gap
    const own = turning ? Math.abs(gap) : Math.abs(d)
    return (
      Math.sign(gap) *
      Math.max(0, Math.abs(gap) - Math.min(max, own + (turning ? 0 : owed)))
    )
  }
  function frame(now: number) {
    raf = 0
    const dt = lastT ? Math.min(50, Math.max(1, now - lastT)) : 16
    const d = target - lastY
    const size = Math.abs(d)
    const was = lastY + lag
    let early = 0
    if (still || size > F.glide.cut * L.vh) lag = lagV = 0
    else if (touch.matches) {
      lag = coast(d, dt)
      early = F.flick.early
    } else {
      const same = Math.sign(speed) === Math.sign(d) ? Math.abs(speed) * dt : 0
      const over = size - Math.max(F.glide.free, same * 1.8)
      if (over > 0) lag -= Math.sign(d) * over
      const c = lagV + omega * lag
      const e = Math.exp(-omega * dt)
      lag = (lag + c * dt) * e
      lagV = (lagV - omega * c * dt) * e
    }
    // 靠近舞台头尾必须追平：欠账不许超过剩下的路，⛔ 没演完就松开
    const behind = Math.max(0, L.span - early - target)
    const beyond = Math.min(Math.max(0, target), Math.max(0, L.span - target))
    lag = clamp(lag, -behind, beyond)
    if (Math.abs(lag) < 0.4 && Math.abs(lagV) < 0.02) lag = lagV = 0
    speed = d / dt
    pace = Math.abs(target + lag - was) / dt
    lastY = target
    show(target + lag)
    if (lag || d) {
      lastT = now
      queue()
    } else lastT = pace = 0
  }
  /** 把舞台摆到滚了 `at` px 的样子。 */
  let stop = -1
  function show(at: number) {
    let y = clamp(at / L.u, 0, L.total)
    if (still) {
      // 减少动态效果：不推不移，走满一档直接换到下一段演完的样子，只淡一下
      const i = clamp(Math.floor(at / L.u / B.still), 0, L.stops.length - 1)
      if (i !== stop && stop >= 0)
        thread.animate([{ opacity: 0.2 }, { opacity: 1 }], 200)
      stop = i
      y = L.stops[i]
    }
    apply(y)
    ahead(y)
    handOver(target >= L.span - 1) // 看真实滚动位置，⛔ 看平滑以后的
  }
  function queue() {
    if (!raf) raf = requestAnimationFrame(frame)
  }
  function onScroll() {
    // 在滚动事件里读 scrollY：这时还没人写过样式，读它不会逼出一次重排
    target = scrollY - L.top
    queue()
  }
  /** 直接摆到现在这个滚动位置，不补间。 */
  function settle() {
    target = lastY = scrollY - L.top
    lag = lagV = speed = pace = lastT = 0
    show(target)
  }
  function relayout() {
    const old = L
    const y = (scrollY - old.top) / old.u
    L = layout()
    // 窗口中途改大小：演到哪还停在哪。⛔ 让同一个滚动位置跳到别的段落去
    if (!still && y > 0 && y < old.total) {
      const i = Math.max(
        1,
        old.knots.findIndex((v) => v > y),
      )
      const [a, b] = [old.knots[i - 1], old.knots[i]]
      const now = mix(L.knots[i - 1], L.knots[i], seg(y, a, b))
      scrollTo({ top: L.top + now * L.u, behavior: 'instant' })
    }
    settle()
  }
  function onResize() {
    // 手机收起地址栏也会触发 resize，但舞台（100svh）没变，不用重排
    if (innerWidth !== L.vw || stage.clientHeight !== L.vh) relayout()
  }
  // 网页字体载入后字宽会变，节点高度跟着变：重新摆一次
  void document.fonts?.ready.then(() => {
    if (dead) return
    cvMode = ''
    relayout()
  })
  const seen = new IntersectionObserver(([e]) => {
    onStage = e.isIntersecting
    settle()
  })
  seen.observe(stage)
  // 键盘 Tab 到播放键：直接滚到三张配音卡都摆好的地方，⛔ 焦点在、画面却还在别的段落
  const onKeyFocus = (e: FocusEvent) => {
    if (!(e.target as HTMLElement).matches(':focus-visible')) return
    const at = still ? 3 * B.still + 1 : L.T.voice.end + 6
    requestAnimationFrame(() =>
      scrollTo({ top: L.top + at * L.u, behavior: 'instant' }),
    )
  }
  voicesBox.addEventListener('focusin', onKeyFocus)
  addEventListener('scroll', onScroll, { passive: true })
  addEventListener('touchmove', onFinger, { passive: true })
  addEventListener('touchend', onFinger, { passive: true })
  addEventListener('touchcancel', onFinger, { passive: true })
  addEventListener('resize', onResize)
  settle()

  return () => {
    dead = true
    removeEventListener('scroll', onScroll)
    voicesBox.removeEventListener('focusin', onKeyFocus)
    removeEventListener('touchmove', onFinger)
    removeEventListener('touchend', onFinger)
    removeEventListener('touchcancel', onFinger)
    removeEventListener('resize', onResize)
    seen.disconnect()
    cancelAnimationFrame(raf)
    cancelAnimationFrame(rafTick)
    cleanups.forEach((fn) => fn())
    voices.forEach((v) => v.audio.pause())
    blobUrls.forEach((u) => URL.revokeObjectURL(u))
    filmV.pause()
    her?.destroy()
    page.classList.remove('sea', 'free')
    track.style.height = ''
    ;[wallEl, voicesBox, her2].forEach((x) => (x.innerHTML = ''))
    ;[
      ...shots,
      lora,
      ...stys,
      cv,
      hall,
      talkEl,
      ruler,
      chPic,
      noteA,
      noteB,
    ].forEach((x) => x.remove())
  }
}
