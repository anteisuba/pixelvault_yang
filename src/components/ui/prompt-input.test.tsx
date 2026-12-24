import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import { PromptInput, PromptInputTextarea } from '@/components/ui/prompt-input'

// jsdom 没有这个方法；聚焦 300ms 后真会调它。
const scrollIntoView = vi.fn()
beforeEach(() => {
  scrollIntoView.mockClear()
  Element.prototype.scrollIntoView = scrollIntoView
})
afterEach(() => vi.useRealTimers())

function renderCard() {
  render(
    <PromptInput data-testid="card">
      <PromptInputTextarea aria-label="提示词" />
      <textarea aria-label="负面词" />
      <div data-testid="tool-row">
        <Popover>
          <PopoverTrigger>模型</PopoverTrigger>
          <PopoverContent>
            <p>名单</p>
          </PopoverContent>
        </Popover>
      </div>
    </PromptInput>,
  )
  return screen.getByRole('textbox', { name: '提示词' })
}

describe('PromptInput · 点哪儿把焦点给提示词', () => {
  it('点空白处聚焦；点药丸、别的输入框不抢', () => {
    const prompt = renderCard()
    fireEvent.click(screen.getByRole('textbox', { name: '负面词' }))
    expect(prompt).not.toHaveFocus()
    fireEvent.click(screen.getByRole('button', { name: '模型' }))
    expect(prompt).not.toHaveFocus()
    fireEvent.click(screen.getByTestId('tool-row'))
    expect(prompt).toHaveFocus()
  })

  it('在传到 body 的弹层里点一下，焦点不回提示词，弹层也不收', async () => {
    const prompt = renderCard()
    fireEvent.click(screen.getByRole('button', { name: '模型' }))
    fireEvent.click(await screen.findByText('名单'))
    expect(prompt).not.toHaveFocus()
    expect(screen.getByText('名单')).toBeInTheDocument()
  })

  it('触屏上点工具行的空处收起弹层', async () => {
    renderCard()
    fireEvent.click(screen.getByRole('button', { name: '模型' }))
    await screen.findByText('名单')
    // Radix 晚一拍才开始听「点了外面」。
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    const row = screen.getByTestId('tool-row')
    fireEvent.pointerDown(row, { pointerType: 'touch' })
    fireEvent.click(row)
    await waitFor(() => expect(screen.queryByText('名单')).toBeNull())
  })
})

describe('PromptInput · 键盘弹起后把输入框滚进来', () => {
  const focusField = () => {
    vi.useFakeTimers()
    const view = render(
      <PromptInput>
        <PromptInputTextarea aria-label="提示词" />
      </PromptInput>,
    )
    act(() => screen.getByRole('textbox', { name: '提示词' }).focus())
    return view
  }

  it('聚焦 300ms 后滚进来', () => {
    focusField()
    vi.advanceTimersByTime(300)
    expect(scrollIntoView).toHaveBeenCalledTimes(1)
  })

  it('这 300ms 里卸载了就不再滚', () => {
    focusField().unmount()
    vi.advanceTimersByTime(1000)
    expect(scrollIntoView).not.toHaveBeenCalled()
  })
})
