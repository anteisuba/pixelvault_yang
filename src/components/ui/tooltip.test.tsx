import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { IconTooltip } from '@/components/ui/tooltip'
import { stubBrowserObservers } from '@/test/fake-routes'

stubBrowserObservers()

function renderMenu() {
  render(
    <>
      <button type="button">前一颗</button>
      <DropdownMenu modal={false}>
        <IconTooltip label="更多">
          <DropdownMenuTrigger asChild>
            <button type="button" aria-label="菜单键" />
          </DropdownMenuTrigger>
        </IconTooltip>
        <DropdownMenuContent>
          <DropdownMenuItem>重命名</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </>,
  )
  const trigger = screen.getByRole('button', { name: '菜单键' })
  // 浏览器里按键之后的聚焦一律算 `:focus-visible`，jsdom 只认第一次，按浏览器补上。
  vi.spyOn(trigger, 'matches').mockReturnValue(true)
  return trigger
}

/** 用 `key` 关上菜单，等焦点回到键上再等一拍：提示要出早就出了。 */
async function closeWith(key: string, trigger: HTMLElement) {
  const item = await screen.findByRole('menuitem', { name: '重命名' })
  act(() => item.focus())
  fireEvent.keyDown(item, { key })
  await waitFor(() => expect(trigger).toHaveFocus())
  await act(() => new Promise((resolve) => setTimeout(resolve, 20)))
}

describe('IconTooltip', () => {
  it('键盘走到那颗键：出提示', async () => {
    const trigger = renderMenu()
    const before = screen.getByText('前一颗')
    act(() => before.focus())
    fireEvent.keyDown(before, { key: 'Tab' })
    act(() => trigger.focus())
    expect(await screen.findByRole('tooltip')).toHaveTextContent('更多')
  })

  it.each(['Escape', 'Enter'])(
    '%s 关上菜单、焦点回到键上：⛔ 再弹提示',
    async (key) => {
      const trigger = renderMenu()
      act(() => trigger.focus())
      fireEvent.keyDown(trigger, { key: 'Enter' })
      await closeWith(key, trigger)
      expect(screen.queryByRole('tooltip')).toBeNull()
    },
  )
})
