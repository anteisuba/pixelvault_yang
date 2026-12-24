'use client'

import { useEffect, useRef, useState } from 'react'

import { AUTH_CODE_LENGTH } from '@/constants/auth'
import { cn } from '@/lib/utils'

interface AuthCodeInputProps {
  invalid: boolean
  /** 每报一次错 +1；变了且 `invalid` 时清空重输。 */
  errorSerial: number
  /** 正在核对：锁住但不交出焦点。 */
  busy?: boolean
  /** 读屏名，比如「6 位验证码」。 */
  label: string
  /** 读屏：已发到哪个邮箱、报错那一行。 */
  describedBy?: string
  onComplete: (code: string) => void
  /** 又开始输了（红色可以退了）；带上现在几位。 */
  onEdit?: (length: number) => void
}

/**
 * 6 格验证码：看见的是六格，底下是**一个**透明输入框盖在上面。
 *
 * 一个框，所以粘贴、退格、手机键盘的「来自邮件的验证码」、读屏都是浏览器自己的行为，
 * ⛔ 六个框各管一位再自己搬焦点。填满就自己提交；输错清空，焦点一直在原处。
 */
export function AuthCodeInput({
  invalid,
  errorSerial,
  busy,
  label,
  describedBy,
  onComplete,
  onEdit,
}: AuthCodeInputProps) {
  const [value, setValue] = useState('')
  const [focused, setFocused] = useState(false)
  const input = useRef<HTMLInputElement>(null)

  /* 光标永远在最后一位后面：点中间的格子也从末尾接着输。 */
  const toEnd = () =>
    input.current?.setSelectionRange(AUTH_CODE_LENGTH, AUTH_CODE_LENGTH)

  useEffect(() => input.current?.focus({ preventScroll: true }), [])

  /* 输错：清空、焦点放回来。只认「又错了一次」，不认 invalid 本身一直为真。
     清空在渲染里做（React 文档「存前一次的值」写法）。 */
  const [seenSerial, setSeenSerial] = useState(errorSerial)
  if (seenSerial !== errorSerial) {
    setSeenSerial(errorSerial)
    if (invalid) setValue('')
  }
  useEffect(() => {
    if (errorSerial > 0) input.current?.focus({ preventScroll: true })
  }, [errorSerial])

  return (
    <div className={cn('code', invalid && 'bad', busy && 'busy')}>
      {Array.from({ length: AUTH_CODE_LENGTH }, (_, i) => (
        <i
          key={i}
          aria-hidden
          className={cn(
            i < value.length && 'has',
            focused &&
              !busy &&
              i === Math.min(value.length, AUTH_CODE_LENGTH - 1) &&
              'at',
          )}
        >
          {value[i]}
        </i>
      ))}
      <input
        ref={input}
        type="text"
        inputMode="numeric"
        pattern="[0-9]*"
        autoComplete="one-time-code"
        aria-label={label}
        aria-describedby={describedBy}
        aria-invalid={invalid || undefined}
        readOnly={busy}
        value={value}
        onChange={(event) => {
          const next = event.target.value
            .replace(/\D/g, '')
            .slice(0, AUTH_CODE_LENGTH)
          setValue(next)
          onEdit?.(next.length)
          if (next.length === AUTH_CODE_LENGTH && next !== value)
            onComplete(next)
        }}
        onFocus={() => {
          setFocused(true)
          toEnd()
        }}
        onBlur={() => setFocused(false)}
        onClick={toEnd}
      />
    </div>
  )
}
