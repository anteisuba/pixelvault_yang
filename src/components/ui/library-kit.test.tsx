import { fireEvent, render, screen, within } from '@testing-library/react'
import { NextIntlClientProvider } from 'next-intl'
import type { ComponentProps, ReactElement } from 'react'
import { describe, expect, it, vi } from 'vitest'

import { zh as zhMessages } from '@/messages'

import { LibrarySortMenuGroup, LibraryToolbar } from './library-kit'

const wrap = (ui: ReactElement) => (
  <NextIntlClientProvider locale="zh" messages={zhMessages}>
    {ui}
  </NextIntlClientProvider>
)

const search = (
  onChange: (value: string) => void,
  value = '',
): ComponentProps<typeof LibraryToolbar>['search'] => ({
  value,
  onChange,
  placeholder: '搜素材',
  label: '搜素材',
})

describe('LibraryToolbar（手机两行）', () => {
  it('收进 ⋯ 的库：排序那颗药丸只留给桌面，⋯ 里挑一项就换排序', () => {
    const onSort = vi.fn()
    render(
      wrap(
        <LibraryToolbar
          leading={<button type="button">抽屉</button>}
          end={<span>排序药丸</span>}
          mobileMenu={
            <LibrarySortMenuGroup
              label="排序"
              value="new"
              options={[
                { value: 'new', label: '最新' },
                { value: 'old', label: '最早' },
              ]}
              onChange={onSort}
            />
          }
        />,
      ),
    )
    expect(screen.getByText('排序药丸').parentElement).toHaveClass(
      'max-md:hidden',
    )
    fireEvent.keyDown(screen.getByRole('button', { name: '更多' }), {
      key: 'Enter',
    })
    const menu = within(screen.getByRole('menu'))
    expect(menu.getByText('排序')).toBeInTheDocument()
    fireEvent.click(menu.getByText('最早'))
    expect(onSort).toHaveBeenCalledWith('old')
  })

  it('没有主动作的库：不给 ⋯，排序药丸手机也直接摆着', () => {
    render(wrap(<LibraryToolbar leading={null} end={<span>排序药丸</span>} />))
    expect(screen.getByText('排序药丸').parentElement).not.toHaveClass(
      'max-md:hidden',
    )
    expect(screen.queryByRole('button', { name: '更多' })).toBeNull()
  })

  it('点开搜索：主动作和 ⋯ 让出整行；取消 = 清空并收回', () => {
    const onChange = vi.fn()
    render(
      wrap(
        <LibraryToolbar
          search={search(onChange)}
          mobileAction={<button type="button">上传</button>}
          mobileMenu={<span>排序</span>}
        />,
      ),
    )
    fireEvent.click(screen.getByTestId('library-search-open'))
    expect(screen.queryByRole('button', { name: '上传' })).toBeNull()
    expect(screen.queryByTestId('library-phone-more')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    expect(onChange).toHaveBeenCalledWith('')
    expect(screen.getByRole('button', { name: '上传' })).toBeInTheDocument()
    expect(screen.getByTestId('library-phone-more')).toBeInTheDocument()
  })

  it('自己画的搜索框：取消清的是宿主给的那一份', () => {
    const onSearchClear = vi.fn()
    render(
      wrap(
        <LibraryToolbar
          search={<input aria-label="搜 LoRA" />}
          searchFilled
          onSearchClear={onSearchClear}
        />,
      ),
    )
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    expect(onSearchClear).toHaveBeenCalledOnce()
  })

  it('多选盖住工具行时：有搜索词也不占整行，全选 / 完成照样点得到', () => {
    render(
      wrap(
        <LibraryToolbar
          leading={null}
          search={search(vi.fn(), '猫')}
          searchYield
          end={<button type="button">完成</button>}
        />,
      ),
    )
    expect(
      screen.getByRole('button', { name: '完成' }).parentElement,
    ).not.toHaveClass('max-md:hidden')
  })
})
