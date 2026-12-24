import { fireEvent, render, screen } from '@testing-library/react'
import { NextIntlClientProvider } from 'next-intl'
import { describe, expect, it, vi } from 'vitest'

import { CHARACTER_PAGE_TABS } from '@/constants/cards/chub-library'
import { zh as zhMessages } from '@/messages'

import { CharacterPhoneBar } from './CharacterPhoneBar'

function renderBar(
  overrides: Partial<Parameters<typeof CharacterPhoneBar>[0]> = {},
) {
  const props = {
    tab: CHARACTER_PAGE_TABS.roster,
    onTabChange: vi.fn(),
    works: [],
    workKey: null,
    onWorkKeyChange: vi.fn(),
    query: '',
    onQueryChange: vi.fn(),
    searchPlaceholder: '搜角色',
    importing: false,
    onNew: vi.fn(),
    onImport: vi.fn(),
    ...overrides,
  }
  render(
    <NextIntlClientProvider locale="zh" messages={zhMessages}>
      <CharacterPhoneBar {...props} />
    </NextIntlClientProvider>,
  )
  return props
}

const work = (key: string, name: string) => ({
  key,
  label: name,
  entries: [],
  images: 0,
})

describe('CharacterPhoneBar（手机角色页顶栏：库骨架那两行）', () => {
  it('抽屉键 · 我的角色 / 卡库 ▾ · 搜索 · ＋；从 ▾ 换到卡库', () => {
    const props = renderBar()
    expect(screen.getByTestId('studio-mobile-drawer-trigger')).toBeTruthy()
    expect(screen.getByTestId('roster-phone-add')).toBeTruthy()
    fireEvent.keyDown(screen.getByRole('button', { name: /我的角色/ }), {
      key: 'Enter',
    })
    fireEvent.click(screen.getByRole('menuitem', { name: /卡库/ }))
    expect(props.onTabChange).toHaveBeenCalledWith(CHARACTER_PAGE_TABS.library)
  })

  it('搜索：点圆键展开、打字往外报；取消清空', () => {
    const props = renderBar()
    fireEvent.click(screen.getByTestId('library-search-open'))
    fireEvent.change(screen.getByRole('searchbox'), {
      target: { value: '鸣潮' },
    })
    expect(props.onQueryChange).toHaveBeenCalledWith('鸣潮')
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    expect(props.onQueryChange).toHaveBeenLastCalledWith('')
  })

  it('只有一部作品时不出切换条', () => {
    renderBar({ works: [work('a', '鸣潮')] })
    expect(screen.queryByText('鸣潮')).toBeNull()
  })

  it('不止一部：第二行切换条，点一部 = 只看它', () => {
    const props = renderBar({
      works: [work('a', '鸣潮'), work('b', '原神')],
    })
    fireEvent.click(screen.getByText('原神'))
    expect(props.onWorkKeyChange).toHaveBeenCalledWith('b')
  })
})
