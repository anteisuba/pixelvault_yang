import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { AuthCodeInput } from './AuthCodeInput'

const box = () => screen.getByRole('textbox') as HTMLInputElement

function renderInput(
  props: Partial<React.ComponentProps<typeof AuthCodeInput>> = {},
) {
  const onComplete = vi.fn()
  const all = {
    label: '验证码',
    invalid: false,
    errorSerial: 0,
    onComplete,
    ...props,
  }
  const view = render(<AuthCodeInput {...all} />)
  const cells = () =>
    Array.from(view.container.querySelectorAll('i'), (i) => i.textContent)
  return { ...view, onComplete, all, cells }
}

describe('AuthCodeInput — 6 格验证码', () => {
  it('看见六格，底下是一个能自动填的输入框，一进来就在里面', () => {
    const { cells } = renderInput()
    expect(cells()).toHaveLength(6)
    expect(box()).toHaveFocus()
    expect(box()).toHaveAttribute('autocomplete', 'one-time-code')
    expect(box()).toHaveAttribute('inputmode', 'numeric')
  })

  it('一位一位出现在格子里，第六位填上就提交', () => {
    const { cells, onComplete } = renderInput()
    fireEvent.change(box(), { target: { value: '12345' } })
    expect(cells()).toEqual(['1', '2', '3', '4', '5', ''])
    expect(onComplete).not.toHaveBeenCalled()
    fireEvent.change(box(), { target: { value: '123456' } })
    expect(onComplete).toHaveBeenCalledExactlyOnceWith('123456')
  })

  it('粘贴带空格、带字的一串，只留六位数字', () => {
    const { onComplete } = renderInput()
    fireEvent.change(box(), { target: { value: '验证码 987 654 3' } })
    expect(onComplete).toHaveBeenCalledWith('987654')
  })

  it('又错了一次就清空，焦点还在；开始重输时告诉外面', () => {
    const onEdit = vi.fn()
    const { all, cells, rerender } = renderInput({ onEdit })
    fireEvent.change(box(), { target: { value: '111111' } })
    rerender(<AuthCodeInput {...all} invalid errorSerial={1} />)
    expect(cells().join('')).toBe('')
    expect(box()).toHaveAttribute('aria-invalid', 'true')
    expect(box()).toHaveFocus()

    fireEvent.change(box(), { target: { value: '4' } })
    expect(onEdit).toHaveBeenLastCalledWith(1)
  })

  it('核对的时候锁住，但不交出焦点', () => {
    const { all, rerender } = renderInput()
    rerender(<AuthCodeInput {...all} busy />)
    expect(box()).toHaveAttribute('readonly')
    expect(box()).toHaveFocus()
  })
})
