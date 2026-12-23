'use client'

import {
  isValidElement,
  createContext,
  useContext,
  Fragment,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { useReducedMotion } from 'motion/react'

import {
  letters,
  scheduleFrame,
  TextPacer,
  type StreamFrame,
} from '@/lib/stream-text'
import { paintStream } from '@/lib/stream-paint'

/** 正在往外写字的那几条往上报数（+1 / -1）：面板据此知道「话还没写完」。 */
export const StreamActivity = createContext<((change: number) => void) | null>(
  null,
)

/**
 * 把一段流过来的字按节奏放出来。`visible` 是此刻该画的那一截，`frame` 交给
 * `streamRun` 给还没定形的字挂上 `data-stream`；减少动效时直接给全文。
 */
export function useStreamText(text: string, streaming: boolean, chat: boolean) {
  const activity = useContext(StreamActivity)
  const reduced = useReducedMotion()
  const root = useRef<HTMLDivElement>(null)
  const state = useRef<{
    pacer: TextPacer
    shown: string
    moving: boolean
    done: boolean
    cancel?: () => void
  } | null>(null)
  useLayoutEffect(
    () => () => {
      state.current?.cancel?.()
      state.current = null
    },
    [],
  )
  const [frame, setFrame] = useState<StreamFrame | null>(() =>
    streaming && !reduced ? { text: '', now: 0, front: 0, units: [] } : null,
  )
  if (reduced && frame) setFrame(null)
  useLayoutEffect(() => {
    if (reduced || (!streaming && !state.current)) {
      state.current?.cancel?.()
      state.current = null
      return
    }
    const run = (state.current ??= {
      done: !streaming,
      pacer: new TextPacer(chat),
      shown: '',
      moving: false,
    })
    run.done = !streaming
    run.pacer.receive(text, run.done, performance.now())
    if (run.cancel) return
    const draw = (time: number) => {
      run.cancel = undefined
      const next = run.pacer.tick(time)
      if (!run.pacer.active && run.done) {
        state.current = null
        setFrame(null)
        return
      }
      if (
        next.text !== run.shown ||
        run.moving !== Boolean(next.units.length)
      ) {
        run.shown = next.text
        run.moving = Boolean(next.units.length)
        setFrame(next)
      } else if (root.current) paintStream(root.current, next)
      if (run.pacer.active) run.cancel = scheduleFrame(draw)
    }
    run.cancel = scheduleFrame(draw)
  }, [streaming, text, chat, reduced])
  useLayoutEffect(() => {
    if (root.current && frame && !reduced) paintStream(root.current, frame)
  }, [frame, reduced])
  const active = !reduced && (streaming || Boolean(frame))
  const live = active || streaming
  useLayoutEffect(() => {
    if (!live || !activity) return
    activity(1)
    return () => activity(-1)
  }, [live, activity])
  const visible = active ? (frame?.text ?? '') : text
  return {
    root,
    visible,
    frame: active ? frame : null,
    writing: live,
  }
}

/** 把还没定形的那几截包上 `data-stream`；已经定形的原样放回去，⛔ 不多包一层。 */
export function streamRun(
  value: ReactNode,
  offset: number,
  frame: StreamFrame | null | undefined,
): ReactNode {
  if (!frame?.units.length) return value
  if (
    isValidElement<{ children?: ReactNode }>(value) &&
    value.type === Fragment
  )
    return streamRun(value.props.children, offset, frame)
  if (Array.isArray(value)) {
    let start = offset
    return value.map((part, index) => {
      const child = streamRun(part, start, frame)
      if (typeof part === 'string') start += part.length
      return <Fragment key={index}>{child}</Fragment>
    })
  }
  if (
    typeof value !== 'string' ||
    !value ||
    offset + value.length <= frame.units[0].start
  )
    return value
  const result: ReactNode[] = []
  let cursor = 0
  for (const unit of frame.units) {
    if (unit.start >= offset + value.length) break
    if (unit.end <= offset) continue
    const start = Math.max(0, unit.start - offset)
    const end = Math.min(value.length, unit.end - offset)
    if (cursor < start) result.push(value.slice(cursor, start))
    const text = value.slice(start, end)
    const attrs = { 'data-stream': unit.effect, 'data-born': unit.born }
    if (!text.trim()) result.push(text)
    else if (unit.effect === 'blur') {
      result.push(
        <span key={unit.start} {...attrs}>
          {text}
        </span>,
      )
    } else {
      const nodes: ReactNode[] = []
      let word: ReactNode[] = []
      const finishWord = () => {
        if (word.length)
          nodes.push(
            <span key={nodes.length} className="whitespace-nowrap">
              {word}
            </span>,
          )
        word = []
      }
      for (const { segment, index } of letters(text)) {
        const pos = offset + start + index
        const glyph = (
          <span
            key={pos}
            {...attrs}
            data-index={unit.index + pos - unit.start + segment.length}
          >
            {segment}
          </span>
        )
        if (/^[a-z0-9_]$/i.test(segment)) word.push(glyph)
        else {
          finishWord()
          nodes.push(segment.trim() ? glyph : segment)
        }
      }
      finishWord()
      result.push(<Fragment key={unit.start}>{nodes}</Fragment>)
    }
    cursor = end
  }
  if (cursor < value.length) result.push(value.slice(cursor))
  return result
}
