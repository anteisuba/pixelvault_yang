export type Unit = 'letter' | 'word' | 'phrase'
export type Effect = 'soft' | 'decode' | 'blur'

/**
 * 助手逐字出现的三种出场，按内容自动选、⛔ 不给用户开关：
 * 长回答整句柔边推进（`soft`）· 短回答按词由糊变清（`blur`）· 代码与参数行逐字母定形（`decode`）。
 * 还没定形的那一小截带一点 `--highlight`（= 正在进行），定形后就是正文色。
 */
export const STREAM_EFFECTS = {
  soft: { speed: 110, unit: 'phrase', edge: 18, tint: 40 },
  decode: { speed: 110, unit: 'letter', tail: 7, flickerMs: 55, strength: 55 },
  blur: { speed: 110, unit: 'word', durationMs: 400, blur: 1.5 },
} as const satisfies Record<
  Effect,
  { speed: number; unit: Unit } & Record<string, number | string>
>

export type StreamUnit = {
  start: number
  end: number
  effect: Effect
  born: number
  index: number
}
export type StreamFrame = {
  text: string
  units: StreamUnit[]
  front: number
  now: number
}

const cjk =
  /[\p{Script=Han}\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}ー]/u
const closing = /^[、，。；：！？…」』】）〉》”’、,.!?:;)\]]+/u
const separator = /[,.;:!?，。；：！？、\n]/u
const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
export function letters(text: string) {
  return segmenter.segment(text)
}

const dataLine =
  /^\s*(?:[|{[]|~~~|(?:negative\s+)?prompt\s*[:：]|(?:正向|反向|负面)?提示词[：:])|https?:\/\/|\d[.,]\d|[a-z0-9_]\.[a-z0-9_]|\|[^|]*\||^(?:[^,\n]+,){3}/i
const longAnswerLength = 180
const fence = /^\s{0,3}(\x60{3,}|~{3,})/
const inlineCode = /\x60+[^\x60\n]*(?:\x60+|$)/g

function rangesFor(text: string) {
  const ranges: [number, number][] = []
  let start = 0
  let open = ''
  for (const line of text.split('\n')) {
    const marker = fence.exec(line)?.[1]
    const end = start + line.length + 1
    if (open || marker || dataLine.test(line)) {
      ranges.push([start, end])
      if (marker) {
        if (!open) open = marker
        else if (marker.startsWith(open)) open = ''
      }
    } else {
      for (const match of line.matchAll(inlineCode)) {
        ranges.push([
          start + match.index,
          start + match.index + match[0].length,
        ])
      }
    }
    start = end
  }
  return ranges
}

export function nextUnit(text: string, unit: Unit, complete: boolean) {
  if (!text) return 0
  if (unit === 'phrase') {
    const stop = text.search(separator)
    return stop < 0 ? (complete ? text.length : 0) : stop + 1
  }
  if (unit === 'word') {
    if (/^\s/u.test(text)) return 1
    if (!cjk.test(String.fromCodePoint(text.codePointAt(0)!))) {
      const end = text.search(
        /[\s\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u,
      )
      return end < 0 ? (complete ? text.length : 0) : end
    }
  }
  const length =
    /^[\u0020-\u007e\u3041-\u3096\u30a1-\u30fa\u3400-\u9fff\uac00-\ud7af](?![\p{M}\u200d])/u.test(
      text,
    )
      ? 1
      : letters(text).containing(0)!.segment.length
  return (
    length +
    (unit === 'word' ? (closing.exec(text.slice(length))?.[0].length ?? 0) : 0)
  )
}

/** 还在定形的那一截有多长（字数）；`blur` 按时间收，没有这一截。 */
function trailSize(effect: Effect) {
  if (effect === 'decode') return STREAM_EFFECTS.decode.tail
  if (effect === 'soft') return STREAM_EFFECTS.soft.edge * 2.4
  return 0
}

export class TextPacer {
  private text = ''
  private offset = 0
  private count = 0
  private available = 0
  private rate = 0
  private last = 0
  private lastAdvance = 0
  private front = 0
  private pauseUntil = 0
  private deadline = Infinity
  private ranges: [number, number][] = []
  private units: StreamUnit[] = []
  private range = 0
  private ended = false

  constructor(private chat: boolean) {}

  receive(text: string, done: boolean, now: number) {
    if (!text.startsWith(this.text.slice(0, this.offset))) {
      let same = 0
      while (same < this.offset && this.text[same] === text[same]) same++
      this.offset = same
      this.units = this.units.filter((unit) => unit.end <= same)
      this.available = 0
    }
    if (!this.text || !this.active) this.last = now
    this.text = text
    this.ended = done
    if (done && this.deadline === Infinity) this.deadline = now + 285
    this.ranges = this.chat ? [] : rangesFor(text)
    this.range = 0
  }

  private current() {
    while (this.ranges[this.range]?.[1] <= this.offset) this.range++
    const range = this.ranges[this.range]
    const data = range && this.offset >= range[0]
    const effect: Effect = data
      ? 'decode'
      : !this.chat && this.text.length >= longAnswerLength
        ? 'soft'
        : 'blur'
    const unit: Unit = STREAM_EFFECTS[effect].unit
    const end = range ? range[data ? 1 : 0] : this.text.length
    const remaining = this.text.slice(this.offset, end)
    const size = nextUnit(remaining, unit, this.ended || end < this.text.length)
    return { effect, size }
  }

  tick(now: number): StreamFrame {
    const dt = Math.max(0, Math.min(0.1, (now - this.last) / 1000))
    this.last = now
    const backlog = this.text.length - this.offset
    let next = this.current()
    const speed = STREAM_EFFECTS[next.effect].speed
    if (!this.rate) this.rate = speed
    const target = Math.max(0.4 * speed, backlog / 0.4)
    this.rate += (target - this.rate) * Math.min(1, dt * 5)
    if (backlog && (now >= this.pauseUntil || this.deadline !== Infinity)) {
      this.available += this.rate * dt
      if (this.deadline !== Infinity) {
        this.available =
          now >= this.deadline
            ? backlog
            : Math.min(
                backlog,
                this.available +
                  ((backlog - this.available) * dt * 1000) /
                    (this.deadline - now + dt * 1000),
              )
      }
      while (next.size && next.size <= this.available) {
        const start = this.offset
        const end = start + next.size
        this.count = Math.max(this.count, Math.floor(this.front))
        this.units.push({
          start,
          end,
          born: now,
          effect: next.effect,
          index: this.count,
        })
        this.count += next.size
        this.lastAdvance = now
        this.offset = end
        this.available -= next.size
        if (
          this.chat &&
          this.text[end - 1] === '\n' &&
          this.deadline === Infinity
        ) {
          this.pauseUntil = now + 120
          break
        }
        next = this.current()
      }
    }
    if (this.offset === this.text.length) this.available = 0
    else
      this.available = Math.min(this.available, this.text.length - this.offset)
    const front = (this.front = Math.max(
      this.front,
      this.count + ((now - this.lastAdvance) * Math.max(80, this.rate)) / 1000,
    ))
    this.units = this.units.filter((u) => {
      const tail = trailSize(u.effect)
      return tail
        ? front - (u.index + u.end - u.start) < tail
        : now - u.born < STREAM_EFFECTS.blur.durationMs
    })
    return {
      text: this.text.slice(0, this.offset),
      units: this.units,
      front,
      now,
    }
  }

  get active() {
    return (
      this.units.length > 0 ||
      (this.offset < this.text.length && this.current().size > 0)
    )
  }
}

const tasks = new Set<(time: number) => void>()
let frameId = 0
function runFrame(time: number) {
  frameId = 0
  const batch = [...tasks]
  for (const task of batch) if (tasks.delete(task)) task(time)
}
export function scheduleFrame(task: (time: number) => void) {
  tasks.add(task)
  if (!frameId) frameId = requestAnimationFrame(runFrame)
  return () => {
    tasks.delete(task)
    if (!tasks.size && frameId) {
      cancelAnimationFrame(frameId)
      frameId = 0
    }
  }
}
