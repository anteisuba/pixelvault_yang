'use client'

import TextareaAutosize from 'react-textarea-autosize'

import { TooltipProvider } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import { focusUnlessTouch } from '@/lib/touch'
import React, {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react'

type PromptInputContextType = {
  isLoading: boolean
  value: string
  setValue: (value: string) => void
  maxHeight: number | string
  onSubmit?: () => void
  disabled?: boolean
  textareaRef: React.RefObject<HTMLTextAreaElement | null>
}

/** 这些上面的点击各管各的，不把焦点让给提示词框。 */
const OWN_CLICK_SELECTOR =
  'button, a, input, textarea, select, label, [role="button"], [contenteditable]'

const PromptInputContext = createContext<PromptInputContextType>({
  isLoading: false,
  value: '',
  setValue: () => {},
  maxHeight: 240,
  onSubmit: undefined,
  disabled: false,
  textareaRef: React.createRef<HTMLTextAreaElement>(),
})

function usePromptInput() {
  return useContext(PromptInputContext)
}

export type PromptInputProps = {
  isLoading?: boolean
  value?: string
  onValueChange?: (value: string) => void
  maxHeight?: number | string
  onSubmit?: () => void
  children: React.ReactNode
  className?: string
  disabled?: boolean
} & React.ComponentProps<'div'>

function PromptInput({
  className,
  isLoading = false,
  maxHeight = 240,
  value,
  onValueChange,
  onSubmit,
  children,
  disabled = false,
  onClick,
  ...props
}: PromptInputProps) {
  const [internalValue, setInternalValue] = useState(value || '')
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  const handleChange = (newValue: string) => {
    setInternalValue(newValue)
    onValueChange?.(newValue)
  }

  const handleClick: React.MouseEventHandler<HTMLDivElement> = (e) => {
    // 桌面上点卡里的空白 = 点提示词框（触屏不抢，见 `focusUnlessTouch`）。
    // ⛔ 靠子行 `stopPropagation` 挡：Radix 的浮层在触屏上等 `document` 收到那一下
    //    click 才算「点了外面」，挡掉之后按工具行就关不掉弹层。
    // ⚠ React 的点击沿组件树冒上来，传到 body 的弹层里点一下也会到这儿。
    const target = e.target as Element
    const onBlankArea =
      e.currentTarget.contains(target) && !target.closest(OWN_CLICK_SELECTOR)
    if (!disabled && onBlankArea) focusUnlessTouch(textareaRef.current)
    onClick?.(e)
  }

  const { style: incomingStyle, ...restProps } = props
  const resolvedMaxHeight =
    typeof maxHeight === 'number' ? `${maxHeight}px` : maxHeight

  return (
    <TooltipProvider>
      <PromptInputContext.Provider
        value={{
          isLoading,
          value: value ?? internalValue,
          setValue: onValueChange ?? handleChange,
          maxHeight,
          onSubmit,
          disabled,
          textareaRef,
        }}
      >
        <div
          onClick={handleClick}
          style={
            {
              '--prompt-max-h': resolvedMaxHeight,
              ...incomingStyle,
            } as React.CSSProperties
          }
          className={cn(
            'border-input bg-background cursor-text rounded-3xl border p-2',
            disabled && 'cursor-not-allowed opacity-60',
            className,
          )}
          {...restProps}
        >
          {children}
        </div>
      </PromptInputContext.Provider>
    </TooltipProvider>
  )
}

export type PromptInputTextareaProps = Omit<
  React.ComponentProps<typeof TextareaAutosize>,
  'ref' | 'value' | 'onChange'
>

function PromptInputTextarea({
  className,
  onKeyDown,
  onCompositionStart,
  onCompositionEnd,
  onFocus,
  ...props
}: PromptInputTextareaProps) {
  const { value, setValue, onSubmit, disabled, textareaRef } = usePromptInput()
  const [isComposing, setIsComposing] = useState(false)
  const revealTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  )
  useEffect(() => () => clearTimeout(revealTimer.current), [])

  const handleChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    setValue(e.target.value)
  }

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    onKeyDown?.(e)
    if (e.defaultPrevented) return

    if (e.key === 'Enter') {
      // IME guard: don't submit while composing CJK characters. Both the
      // tracked state and the native flag are checked because some browsers
      // (Safari) emit keydown without isComposing during the final commit.
      if (isComposing || e.nativeEvent.isComposing) return
      if (e.shiftKey) return
      e.preventDefault()
      onSubmit?.()
    }
  }

  const handleCompositionStart = (
    e: React.CompositionEvent<HTMLTextAreaElement>,
  ) => {
    setIsComposing(true)
    onCompositionStart?.(e)
  }

  const handleCompositionEnd = (
    e: React.CompositionEvent<HTMLTextAreaElement>,
  ) => {
    setIsComposing(false)
    onCompositionEnd?.(e)
  }

  const handleFocus = (e: React.FocusEvent<HTMLTextAreaElement>) => {
    onFocus?.(e)
    // On mobile, scroll the input into view when virtual keyboard appears.
    const field = e.target
    clearTimeout(revealTimer.current)
    revealTimer.current = setTimeout(() => {
      field.scrollIntoView({ behavior: 'smooth', block: 'center' })
    }, 300)
  }

  return (
    <TextareaAutosize
      ref={textareaRef}
      value={value}
      onChange={handleChange}
      onKeyDown={handleKeyDown}
      onCompositionStart={handleCompositionStart}
      onCompositionEnd={handleCompositionEnd}
      onFocus={handleFocus}
      disabled={disabled}
      minRows={1}
      className={cn(
        'text-primary placeholder:text-muted-foreground flex min-h-11 w-full resize-none border-none bg-transparent px-3 py-2 text-base shadow-none outline-none transition-[color,box-shadow] focus-visible:ring-0 focus-visible:ring-offset-0 disabled:cursor-not-allowed disabled:opacity-50 md:text-md',
        '[max-height:var(--prompt-max-h)]',
        className,
      )}
      {...props}
    />
  )
}

export { PromptInput, PromptInputTextarea }
