import { useRef, useState } from 'react'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('next-intl', () => ({
  useTranslations: () => (key: string) => key,
}))

import type { PromptPolarity } from '@/types/prompt-tags'

import { PromptTagAutocomplete } from './PromptTagAutocomplete'

// lora-workbench.md §5/§10 S6：这些测试用真实 PROMPT_TAG_DEFINITIONS（未 mock
// searchPromptTags），验收条目本身就是"敲 long 出 Long Hair"——用真词库既测
// 组件行为，也顺带验证真数据里确有这条词，一举两得。

function Harness({
  polarity = 'positive',
  initialValue = '',
}: {
  polarity?: PromptPolarity
  initialValue?: string
}) {
  const [value, setValue] = useState(initialValue)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  return (
    <div>
      <textarea
        ref={textareaRef}
        aria-label="prompt"
        value={value}
        onChange={(event) => setValue(event.target.value)}
      />
      <PromptTagAutocomplete
        textareaRef={textareaRef}
        value={value}
        onChange={setValue}
        polarity={polarity}
      />
    </div>
  )
}

/** Fires a change event and places the caret at the end, like real typing. */
function typeInto(textarea: HTMLTextAreaElement, nextValue: string) {
  textarea.focus()
  fireEvent.change(textarea, { target: { value: nextValue } })
  textarea.setSelectionRange(nextValue.length, nextValue.length)
}

function getPromptTextarea(): HTMLTextAreaElement {
  return screen.getByLabelText('prompt') as HTMLTextAreaElement
}

describe('PromptTagAutocomplete', () => {
  const originalRequestAnimationFrame = window.requestAnimationFrame

  beforeEach(() => {
    window.requestAnimationFrame = vi.fn((callback: FrameRequestCallback) => {
      callback(0)
      return 1
    })
  })

  afterEach(() => {
    window.requestAnimationFrame = originalRequestAnimationFrame
    vi.useRealTimers()
  })

  /** 「过了防抖窗口还是没打开」：开头换假时钟，这里跳过窗口，不真等。 */
  function useFakeDebounce() {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  }
  async function passDebounce() {
    await act(() => vi.advanceTimersByTimeAsync(250))
  }

  it('opens the listbox with a matching tag after the debounce', async () => {
    render(<Harness />)
    const textarea = getPromptTextarea()
    typeInto(textarea, 'long')

    await waitFor(() => expect(screen.getByRole('listbox')).toBeInTheDocument())
    expect(
      screen
        .getAllByRole('option')
        .some((option) => option.textContent?.includes('Long Hair')),
    ).toBe(true)
  })

  it('does not open when the value is replaced programmatically while the textarea is focused (template / remix / undo)', async () => {
    useFakeDebounce()
    function External({ value }: { value: string }) {
      const textareaRef = useRef<HTMLTextAreaElement>(null)
      return (
        <div>
          <textarea
            ref={textareaRef}
            aria-label="prompt"
            value={value}
            onChange={() => {}}
          />
          <PromptTagAutocomplete
            textareaRef={textareaRef}
            value={value}
            onChange={() => {}}
            polarity="positive"
          />
        </div>
      )
    }
    const { rerender } = render(<External value="" />)
    const textarea = getPromptTextarea()
    textarea.focus()
    rerender(<External value="1girl, long" />)
    textarea.setSelectionRange(11, 11)

    await passDebounce()
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
  })

  it('does not open when the textarea lost focus before the debounce fired', async () => {
    useFakeDebounce()
    render(<Harness />)
    const textarea = getPromptTextarea()
    typeInto(textarea, 'long')
    textarea.blur()

    await passDebounce()
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
  })

  it('does not open for a query shorter than the minimum length', async () => {
    useFakeDebounce()
    render(<Harness />)
    const textarea = getPromptTextarea()
    typeInto(textarea, 'l')

    await passDebounce()
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
  })

  it('does not render a listbox when there are zero matches', async () => {
    useFakeDebounce()
    render(<Harness />)
    const textarea = getPromptTextarea()
    typeInto(textarea, 'zzqq')

    await passDebounce()
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
  })

  it('does not open while an IME composition is in progress, and opens right after it ends', async () => {
    useFakeDebounce()
    render(<Harness />)
    const textarea = getPromptTextarea()

    fireEvent.compositionStart(textarea)
    typeInto(textarea, 'long')
    await passDebounce()
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()

    vi.useRealTimers()
    fireEvent.compositionEnd(textarea)
    await waitFor(() => expect(screen.getByRole('listbox')).toBeInTheDocument())
  })

  it('ArrowDown moves the highlighted option', async () => {
    render(<Harness />)
    const textarea = getPromptTextarea()
    typeInto(textarea, 'hai') // matches multiple hair-related tags

    await waitFor(() => {
      const options = screen.getAllByRole('option')
      expect(options.length).toBeGreaterThan(1)
    })
    const options = screen.getAllByRole('option')
    expect(options[0]).toHaveAttribute('aria-selected', 'true')

    fireEvent.keyDown(textarea, { key: 'ArrowDown' })
    expect(options[0]).toHaveAttribute('aria-selected', 'false')
    expect(options[1]).toHaveAttribute('aria-selected', 'true')
  })

  it('Enter replaces the segment with promptText + ", " and lands the cursor at the tail', async () => {
    render(<Harness />)
    const textarea = getPromptTextarea()
    typeInto(textarea, 'long')

    await waitFor(() => expect(screen.getByRole('listbox')).toBeInTheDocument())
    fireEvent.keyDown(textarea, { key: 'Enter' })

    await waitFor(() => expect(textarea.value).toBe('long_hair, '))
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
  })

  it('Tab confirms the highlighted option the same way Enter does', async () => {
    render(<Harness />)
    const textarea = getPromptTextarea()
    typeInto(textarea, 'long')

    await waitFor(() => expect(screen.getByRole('listbox')).toBeInTheDocument())
    fireEvent.keyDown(textarea, { key: 'Tab' })

    await waitFor(() => expect(textarea.value).toBe('long_hair, '))
  })

  it('Escape closes the listbox and suppresses the same segment; continued typing re-triggers', async () => {
    render(<Harness />)
    const textarea = getPromptTextarea()
    typeInto(textarea, 'lon')

    await waitFor(() => expect(screen.getByRole('listbox')).toBeInTheDocument())
    fireEvent.keyDown(textarea, { key: 'Escape' })
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()

    // No further typing yet — same segment must stay suppressed.
    useFakeDebounce()
    await passDebounce()
    vi.useRealTimers()
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()

    // Continue typing → new segment text → suppression lifts.
    typeInto(textarea, 'long')
    await waitFor(() => expect(screen.getByRole('listbox')).toBeInTheDocument())
  })

  it('searches negative-polarity tags in the negative textarea', async () => {
    render(<Harness polarity="negative" />)
    const textarea = getPromptTextarea()
    typeInto(textarea, 'blur')

    await waitFor(() => expect(screen.getByRole('listbox')).toBeInTheDocument())
    expect(
      screen
        .getAllByRole('option')
        .some((option) => option.textContent?.includes('blurry')),
    ).toBe(true)
  })

  it('closes on blur without a pointerdown on an option', async () => {
    render(<Harness />)
    const textarea = getPromptTextarea()
    typeInto(textarea, 'long')

    await waitFor(() => expect(screen.getByRole('listbox')).toBeInTheDocument())
    fireEvent.blur(textarea)
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
  })

  it('flips the listbox upward when space below the textarea is tight', async () => {
    const originalInnerHeight = window.innerHeight
    Object.defineProperty(window, 'innerHeight', {
      configurable: true,
      value: 800,
    })
    try {
      render(<Harness />)
      const textarea = getPromptTextarea()
      vi.spyOn(textarea, 'getBoundingClientRect').mockReturnValue({
        top: 700,
        bottom: 760,
        left: 20,
        right: 420,
        width: 400,
        height: 60,
        x: 20,
        y: 700,
        toJSON: () => ({}),
      })
      typeInto(textarea, 'long')

      const listbox = await screen.findByRole('listbox')
      expect(listbox).toHaveAttribute('data-placement', 'top')
    } finally {
      Object.defineProperty(window, 'innerHeight', {
        configurable: true,
        value: originalInnerHeight,
      })
    }
  })
})
