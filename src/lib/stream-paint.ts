import { STREAM_EFFECTS, type StreamFrame } from './stream-text'

const hash = (position: number, tick: number) => {
  const seed =
    Math.imul(position + 1, 0x9e3779b1) ^ Math.imul(tick + 1, 0x85ebca6b)
  return Math.imul(seed ^ (seed >>> 16), 0x45d9f3b) >>> 0
}

function substitute(letter: string, position: number, tick: number) {
  const pool = /[ijlft rI1!.,;:'"|()[\]\-]/.test(letter)
    ? 'il1!:;|.'
    : /[\p{Script=Han}\p{Script=Hangul}\p{Script=Katakana}\p{Script=Hiragana}]/u.test(
          letter,
        )
      ? '天地日月山水花草风云明光行一二三'
      : 'acenorsuvxz0235689=+*'
  return pool[hash(position, tick) % pool.length]
}

function ease(x: number) {
  if (x >= 1) return 1
  let a = 0,
    b = 1
  for (let i = 0; i < 12; i++) {
    const t = (a + b) / 2
    if (t * t * (0.6 + 0.4 * t) < x) a = t
    else b = t
  }
  return b * b * (3 - 2 * b)
}

function paintUnit(node: HTMLElement, front: number, now: number) {
  const distance = Math.max(0, front - Number(node.dataset.index))
  const style = node.style
  if (node.dataset.stream === 'soft') {
    const { edge, tint } = STREAM_EFFECTS.soft
    const settled = Math.min(1, distance / (2.4 * edge))
    style.opacity = String(Math.min(1, distance / edge))
    style.color =
      settled === 1
        ? ''
        : `color-mix(in oklab, currentColor, var(--highlight) ${tint * (1 - settled * settled)}%)`
  } else if (node.dataset.stream === 'decode') {
    const { tail, flickerMs, strength } = STREAM_EFFECTS.decode
    const settled = distance / tail
    if (settled >= 1) {
      node.removeAttribute('data-substitute')
      return
    }
    node.dataset.substitute = substitute(
      node.textContent ?? '',
      Number(node.dataset.index),
      Math.floor(now / flickerMs),
    )
    style.setProperty(
      '--strength',
      String((strength / 100) * (0.55 + 0.45 * settled)),
    )
  } else {
    const { durationMs, blur } = STREAM_EFFECTS.blur
    const age = Math.max(0, now - Number(node.dataset.born))
    const progress = Math.min(1, age / durationMs)
    const radius = blur * 0.06 * (1 - ease(progress / 0.6))
    style.opacity = String(ease(progress))
    style.filter = radius > 0 ? `blur(${radius}em)` : ''
  }
}

/** 每帧只改样式：字已经在 DOM 里，这里把还没定形的那一截推进一步。 */
export function paintStream(root: HTMLElement, frame: StreamFrame) {
  for (const node of root.querySelectorAll<HTMLElement>('[data-stream]'))
    paintUnit(node, frame.front, frame.now)
}
