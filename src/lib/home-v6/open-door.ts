/**
 * 点「登录」：首页自己的窗口关上一扇门，门板上就是登录；返回首页 = 同一扇门原路拉开。
 * 施工图：`docs/references/pages/auth.md`「开门」。
 *
 * - 从舞台上点：门后一直是首页那个窗口、那个她，没有换页的感觉（`data-glass`）。
 * - 从名单和页脚点：那里没有窗口，整页淡成登录页再关门，她从底下升上来。
 *
 * 这里只管量位置和推动画；门上的内容是 `AuthDoor`，什么时候开关由 `HomeV6Door` 定。
 * 门板自己的滑动是 CSS（`auth-door.css` 的 `.leaf`）。
 */

const EASE = 'cubic-bezier(.32,.72,0,1)'
/** 门板滑一趟，和 `.leaf` 的 transition 同一个数。 */
const SLIDE_MS = 600
/** 首页的窗口和她挪到登录页的位置（手机才看得见，电脑上两边本来就对齐）。 */
const MOVE_MS = 460
const PHONE_MAX = 520

/** 门那一层里要一起动的几块。 */
export interface DoorParts {
  root: HTMLElement
  wall: HTMLElement
  side: HTMLElement
  her: HTMLElement
}

export interface DoorMotion {
  open: (door: DoorParts) => void
  /** `done`：门退完、首页完全接手以后。 */
  close: (door: DoorParts, done: () => void) => void
  /** 窗口改了大小：门的外框重新对齐首页的窗口。 */
  realign: (door: DoorParts) => void
  destroy: () => void
}

type Track = [
  el: HTMLElement,
  prop: 'transform' | 'clipPath',
  home: string,
  login: string,
]

export function createDoorMotion(page: HTMLElement): DoorMotion {
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches
  const part = (k: string) => page.querySelector<HTMLElement>(`[data-k="${k}"]`)
  let timer = 0
  let raf = 0
  let playing: Animation[] = []
  let tracks: Track[] = []

  /** 首页的她正站在原位（没在退场、没换成小鲸、没滚出舞台），门才能直接关在首页的窗口上。 */
  function standing() {
    const [her, stage] = [part('her'), part('stage')]
    if (!her || !stage || !part('win')) return false
    const r = her.getBoundingClientRect()
    const inset = innerWidth <= PHONE_MAX ? 0.08 : 0.1
    return (
      !page.matches('.sea, .free') &&
      her.style.visibility !== 'hidden' &&
      Math.abs(stage.getBoundingClientRect().top) < 1 &&
      Math.abs(r.left + r.width * inset) < 4
    )
  }

  /** 门这一层的外框照着首页窗口现在的位置摆（手机由登录页自己的版式定，再让首页去对它）。 */
  function align({ root }: DoorParts, glass: boolean) {
    const win = part('win')?.getBoundingClientRect()
    const set = (k: string, v: number) =>
      glass ? root.style.setProperty(k, `${v}px`) : root.style.removeProperty(k)
    set('--home-l', win?.left ?? 0)
    set('--home-r', document.documentElement.clientWidth - (win?.right ?? 0))
    set('--home-t', win?.top ?? 0)
    set('--home-b', innerHeight - (win?.bottom ?? 0))
    set('--home-her', part('her')?.offsetWidth ?? 0)
  }

  function halt() {
    cancelAnimationFrame(raf)
    playing.forEach((x) => x.cancel())
    playing = []
  }

  /**
   * 窗口、她、遮她的那道边必须同一帧走同一步，所以由这里一帧一帧推，⛔ 各走各的会露缝。
   * 每一趟都是新的一次「先快后慢」，⛔ 倒放：倒放会先慢后快，看着像卡住。
   */
  function run(home: boolean, now?: string[] | null) {
    const list = tracks.map(([el, prop, a, b], i) =>
      el.animate(
        [{ [prop]: now?.[i] ?? (home ? b : a) }, { [prop]: home ? a : b }],
        { duration: MOVE_MS, easing: EASE, fill: 'forwards' },
      ),
    )
    list.forEach((x) => x.pause())
    const t0 = performance.now()
    const step = () => {
      const at = calm ? MOVE_MS : Math.min(MOVE_MS, performance.now() - t0)
      list.forEach((x) => (x.currentTime = at))
      if (at < MOVE_MS) raf = requestAnimationFrame(step)
    }
    cancelAnimationFrame(raf)
    step()
    return list
  }

  /** 每一条轨走到哪了。 */
  const where = () => tracks.map(([el, prop]) => getComputedStyle(el)[prop])

  function glide(door: DoorParts, held: string[] | null) {
    const [win, herHome] = [part('win')!, part('her')!]
    const [w0, h0] = [win, herHome].map((e) => e.getBoundingClientRect())
    const [w1, h1, s1] = [door.wall, door.her, door.side].map((e) =>
      e.getBoundingClientRect(),
    )
    const t = getComputedStyle(win).transform.replace('none', '')
    const slot = `translate(${h0.left - h1.left}px, ${h0.top - h1.top}px) scale(${h0.width / h1.width})`
    door.her.style.transformOrigin = '0 0'
    tracks = [
      [win, 'transform', t || 'none', `translateY(${w1.top - w0.top}px) ${t}`],
      [door.her, 'transform', slot, 'none'],
    ]
    if (innerWidth <= PHONE_MAX) {
      /* 她站在窗口后面：照着窗口的圆角边把她遮住 */
      const edge = (top: number) => {
        const y = top - s1.top
        const [w, k] = [s1.width, 24]
        return `path("M-60 -900H${w + 60}V${y + k}H${w}A${k} ${k} 0 0 0 ${w - k} ${y}H${k}A${k} ${k} 0 0 0 0 ${y + k}H-60Z")`
      }
      tracks.push([door.side, 'clipPath', edge(w0.top), edge(w1.top)])
    }
    playing = run(false, held?.length === tracks.length ? held : null)
  }

  return {
    open(door) {
      clearTimeout(timer)
      /* 门还没退完又点了登录：记下走到哪儿了，接着往回走 */
      const held = playing.length ? where() : null
      halt()
      page.classList.remove('door-back')
      const glass = standing()
      door.root.toggleAttribute('data-glass', glass)
      align(door, glass)
      tracks = []
      if (glass) glide(door, held)
      else if (!calm)
        door.her.animate(
          [{ transform: 'translateY(100%)' }, { transform: 'none' }],
          {
            duration: 560,
            delay: 120,
            easing: 'cubic-bezier(.34,1.32,.5,1)',
            fill: 'backwards',
          },
        )
      page.classList.add('at-door')
      page.inert = true
      void door.wall.offsetWidth // 门先在外面摆好，再往里拉
    },
    close(door, done) {
      if (tracks.length) {
        const old = playing
        playing = run(true, where())
        old.forEach((x) => x.cancel())
      }
      page.classList.add('door-back')
      page.inert = false
      timer = window.setTimeout(
        () => {
          page.classList.remove('at-door', 'door-back')
          halt()
          door.her.getAnimations().forEach((x) => x.cancel())
          done()
        },
        calm ? 0 : SLIDE_MS,
      )
    },
    realign(door) {
      if (innerWidth > PHONE_MAX)
        align(door, door.root.hasAttribute('data-glass'))
    },
    destroy() {
      clearTimeout(timer)
      halt()
      page.classList.remove('at-door', 'door-back')
      page.inert = false
    },
  }
}
