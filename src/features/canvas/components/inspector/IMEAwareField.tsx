'use client'

import {
  useCallback,
  useState,
  type ChangeEvent,
  type CompositionEvent as ReactCompositionEvent,
  type InputHTMLAttributes,
  type Ref,
} from 'react'

/**
 * Controlled inputs lose their IME composition buffer when the parent state
 * round-trips back into the `value` prop mid-composition — pinyin or kana
 * keystrokes get clobbered before the user can commit. The fix is to keep
 * the DOM under a local buffer until `compositionend`, then push the final
 * composed string up to the parent in one onChange.
 *
 * This wrapper is a drop-in replacement for `<input>` on the canvas nodes.
 * Outside of the canvas the shadcn primitives are fine — most surfaces don't
 * see CJK input.
 */

interface IMEControlledProps<TValue extends string> {
  value: TValue
  onValueChange: (value: TValue) => void
}

export type IMEAwareInputProps = Omit<
  InputHTMLAttributes<HTMLInputElement>,
  'value' | 'onChange'
> &
  IMEControlledProps<string> & {
    /**
     * Optional ref to the underlying `<input>`. A bare `ref` isn't part of a
     * plain destructured props object's type in React 19, so it rides an
     * explicit prop instead. Exposed so callers can imperatively focus the
     * field (e.g. an inline rename label entering edit mode) without reaching
     * past the IME buffer.
     */
    inputRef?: Ref<HTMLInputElement>
  }

export function IMEAwareInput({
  value,
  onValueChange,
  onCompositionStart,
  onCompositionEnd,
  inputRef,
  ...props
}: IMEAwareInputProps) {
  const [local, setLocal] = useState(value)
  // Track the last synced parent value to detect prop-driven changes during
  // render — derived state per the React 19 guidance for "adjusting state on
  // prop change" (https://react.dev/reference/react/useState#storing-information-from-previous-renders).
  const [lastSyncedValue, setLastSyncedValue] = useState(value)
  // Composition state is React state (not a ref) so we can read it during
  // render without violating the no-refs-during-render rule.
  const [isComposing, setIsComposing] = useState(false)

  // Sync down from parent only when the user is NOT mid-composition. If they
  // are, the parent's view is provisionally stale; we'll catch them back up
  // when compositionend fires.
  if (value !== lastSyncedValue && !isComposing) {
    setLastSyncedValue(value)
    setLocal(value)
  }

  const handleChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      const next = event.target.value
      setLocal(next)
      if (!isComposing) {
        onValueChange(next)
      }
    },
    [isComposing, onValueChange],
  )

  const handleCompositionStart = useCallback(
    (event: ReactCompositionEvent<HTMLInputElement>) => {
      setIsComposing(true)
      onCompositionStart?.(event)
    },
    [onCompositionStart],
  )

  const handleCompositionEnd = useCallback(
    (event: ReactCompositionEvent<HTMLInputElement>) => {
      setIsComposing(false)
      const next = event.currentTarget.value
      setLocal(next)
      onValueChange(next)
      onCompositionEnd?.(event)
    },
    [onCompositionEnd, onValueChange],
  )

  return (
    <input
      {...props}
      ref={inputRef}
      value={local}
      onChange={handleChange}
      onCompositionStart={handleCompositionStart}
      onCompositionEnd={handleCompositionEnd}
    />
  )
}
