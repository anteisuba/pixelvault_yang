import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { NextIntlClientProvider } from 'next-intl'

import { zh as zhMessages } from '@/messages'
import type { CharacterCardRecord } from '@/types'
import { ResponsiveMenuItem } from '@/components/ui/responsive-menu'
import { DESKTOP_WIDTH, PHONE_WIDTH, setViewport } from '@/test/viewport'

import {
  CharacterOverview,
  CharacterOverviewSkeleton,
  CharacterWorksSegmented,
  useCharacterWorks,
} from './CharacterOverview'

vi.mock('next/image', () => ({
  default: (props: React.ImgHTMLAttributes<HTMLImageElement>) => {
    const { src, alt, ...rest } = props
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={src as string} alt={alt} {...rest} />
  },
}))

function card(id: string, work: string, urls: string[]): CharacterCardRecord {
  return {
    id,
    name: id,
    tags: [],
    handle: id,
    looks: [
      {
        id: `${id}-look`,
        label: null,
        isDefault: true,
        description: null,
        tags: [],
        referenceSlots: urls.map((url, index) => ({
          id: `slot-${index + 1}`,
          role: 'identity',
          url,
          isPrimary: index === 0,
        })),
      },
    ],
    persona: null,
    workOverride: work,
    summary: null,
    tavern: null,
    chatUserRole: '',
    voiceCardId: null,
    pinnedFields: [],
    generationCount: 0,
    isFavorite: false,
    createdAt: new Date(0),
    updatedAt: new Date(0),
  }
}

const renderMenu = (record: CharacterCardRecord) => (
  <ResponsiveMenuItem>编辑 {record.name}</ResponsiveMenuItem>
)

/** 和 `CharacterRoster` 一样：作品切换条（桌面在库工具行里）与总览共用宿主手上的那一份 `workKey`。 */
function OverviewHost({
  cards,
  extra,
}: {
  cards: CharacterCardRecord[]
  extra: {
    onOpen?(id: string): void
    renderMenu?(card: CharacterCardRecord): React.ReactNode
    query?: string
    onClearSearch?(): void
  }
}) {
  const [workKey, setWorkKey] = useState<string | null>(null)
  const { groups } = useCharacterWorks(cards)
  return (
    <>
      <CharacterWorksSegmented
        groups={groups}
        workKey={workKey}
        onChange={setWorkKey}
      />
      <CharacterOverview
        cards={cards}
        reducedMotion
        onOpen={extra.onOpen ?? vi.fn()}
        query={extra.query ?? ''}
        onClearSearch={extra.onClearSearch ?? vi.fn()}
        workKey={workKey}
        onWorkKeyChange={setWorkKey}
        {...(extra.renderMenu ? { renderMenu: extra.renderMenu } : {})}
      />
    </>
  )
}

function renderOverview(
  cards: CharacterCardRecord[],
  extra: {
    onOpen?(id: string): void
    renderMenu?(card: CharacterCardRecord): React.ReactNode
    query?: string
    onClearSearch?(): void
  } = {},
) {
  return render(
    <NextIntlClientProvider locale="zh" messages={zhMessages}>
      <OverviewHost cards={cards} extra={extra} />
    </NextIntlClientProvider>,
  )
}

describe('CharacterOverview · 作品书架（owner 09-28：不放一样的图）', () => {
  it('一部作品只有一位、卡上一张图：扇形里只放那一张，⛔ 不重复三遍', () => {
    renderOverview([
      card('denia', '鸣潮', ['https://cdn.test/denia.png']),
      card('shiye', '无限大', ['https://cdn.test/shiye.png']),
    ])
    const shelf = screen.getByRole('button', { name: /鸣潮.*1 位/ })
    expect(shelf.querySelectorAll('img')).toHaveLength(1)
  })

  it('人不够三位就拿她卡上别的图补齐，三张各不相同', () => {
    renderOverview([
      card('denia', '鸣潮', [
        'https://cdn.test/d1.png',
        'https://cdn.test/d2.png',
        'https://cdn.test/d3.png',
      ]),
      card('shiye', '无限大', ['https://cdn.test/shiye.png']),
    ])
    const shelf = screen.getByRole('button', { name: /鸣潮.*1 位/ })
    const srcs = [...shelf.querySelectorAll('img')].map((img) =>
      img.getAttribute('src'),
    )
    expect(new Set(srcs).size).toBe(3)
  })
})

// 11-19 库走查：封面裁掉了头、加载时只有一个转圈。
describe('CharacterOverview · 封面与骨架', () => {
  it('全部角色与作品扇形的封面：主图、靠上裁', () => {
    renderOverview([
      card('denia', '鸣潮', [
        'https://cdn.test/denia-primary.png',
        'https://cdn.test/denia-2.png',
      ]),
      card('shiye', '无限大', ['https://cdn.test/shiye.png']),
    ])
    const tile = screen
      .getAllByTestId('roster-tile')
      .find((node) => node.textContent?.includes('denia'))!
    const tileImage = tile.querySelector('img')!
    expect(tileImage).toHaveAttribute(
      'src',
      'https://cdn.test/denia-primary.png',
    )
    expect(tileImage.className).toContain('object-top')
    const shelf = screen.getByRole('button', { name: /鸣潮.*1 位/ })
    for (const image of shelf.querySelectorAll('img')) {
      expect(image.className).toContain('object-top')
    }
    // 最上面那张（DOM 里最后画）= 第一名的主图。
    const layers = shelf.querySelectorAll('img')
    expect(layers[layers.length - 1]).toHaveAttribute(
      'src',
      'https://cdn.test/denia-primary.png',
    )
  })

  it('骨架：与真格子同一个网格，标着在加载', () => {
    render(<CharacterOverviewSkeleton />)
    const skeleton = screen.getByTestId('roster-skeleton')
    expect(skeleton).toHaveAttribute('aria-busy', 'true')
    expect(skeleton.querySelectorAll('.aspect-3\\/4').length).toBeGreaterThan(0)
  })
})

describe('CharacterOverview · 桌面（角色大项目 ①，样件 O4）', () => {
  const cards = () => [
    card('denia', '鸣潮', ['https://cdn.test/denia.png']),
    card('carlotta', '鸣潮', ['https://cdn.test/carlotta.png']),
    card('shiye', '无限大', ['https://cdn.test/shiye.png']),
  ]

  it('⛔「用得最多」：作品扇形下面就是全部角色，每位都在', () => {
    renderOverview(cards())
    expect(screen.queryByRole('heading', { name: '用得最多' })).toBeNull()
    expect(screen.getByRole('heading', { name: '作品' })).toBeTruthy()
    const section = screen.getByRole('heading', { name: '全部角色' })
      .parentElement!.parentElement!
    expect(
      section.querySelectorAll('[data-testid="roster-tile"]'),
    ).toHaveLength(3)
  })

  it('作品是切换条：切到一部作品只留它的角色格', () => {
    renderOverview(cards())
    fireEvent.click(screen.getByRole('tab', { name: /无限大/ }))
    expect(screen.queryByRole('heading', { name: '全部角色' })).toBeNull()
    const tiles = screen.getAllByTestId('roster-tile')
    expect(tiles).toHaveLength(1)
    expect(tiles[0]).toHaveTextContent('shiye')
    fireEvent.click(screen.getByRole('tab', { name: '全部' }))
    expect(screen.getByRole('heading', { name: '全部角色' })).toBeTruthy()
  })

  it('搜不到 = 库共用的「没找到」+ 清除搜索（⛔ 一个「搜索结果 0」的空网格）', () => {
    const onClearSearch = vi.fn()
    renderOverview(cards(), { query: '不存在的人', onClearSearch })
    expect(screen.getByTestId('library-no-results')).toHaveTextContent(
      '不存在的人',
    )
    expect(screen.queryAllByTestId('roster-tile')).toHaveLength(0)
    fireEvent.click(screen.getByRole('button', { name: '清除搜索' }))
    expect(onClearSearch).toHaveBeenCalled()
  })
})

describe('CharacterOverview · 手机（iOS 稿 v16）', () => {
  afterEach(() => {
    setViewport(DESKTOP_WIDTH)
    vi.useRealTimers()
  })

  it('名字写在图下面：图那一格里没有字', () => {
    setViewport(PHONE_WIDTH)
    renderOverview([
      card('denia', '鸣潮', ['https://cdn.test/denia.png']),
      card('shiye', '无限大', ['https://cdn.test/shiye.png']),
    ])
    const tile = screen.getAllByTestId('roster-tile')[0]!
    const picture = tile.querySelector('img')!.parentElement!
    expect(picture.textContent).toBe('')
    expect(tile.textContent).toContain('denia')
  })

  it('长按一张：出操作菜单，紧跟的那一下点击不打开详情', () => {
    setViewport(PHONE_WIDTH)
    vi.useFakeTimers()
    const onOpen = vi.fn()
    renderOverview(
      [
        card('denia', '鸣潮', ['https://cdn.test/denia.png']),
        card('shiye', '无限大', ['https://cdn.test/shiye.png']),
      ],
      { onOpen, renderMenu },
    )
    const tile = screen.getAllByTestId('roster-tile')[0]!
    fireEvent.pointerDown(tile, {
      pointerType: 'touch',
      isPrimary: true,
      clientX: 10,
      clientY: 10,
    })
    act(() => {
      vi.advanceTimersByTime(600)
    })
    expect(screen.getByRole('menu').textContent).toBe('编辑 denia')
    fireEvent.click(tile)
    expect(onOpen).not.toHaveBeenCalled()
    fireEvent.click(tile)
    expect(onOpen).toHaveBeenCalledWith('denia')
  })

  it('每张卡名字右边一颗 ⋯：点它出操作菜单，不打开详情', () => {
    setViewport(PHONE_WIDTH)
    const onOpen = vi.fn()
    renderOverview([card('denia', '鸣潮', ['https://cdn.test/denia.png'])], {
      onOpen,
      renderMenu,
    })
    const key = screen.getByRole('button', { name: 'denia 的操作' })
    fireEvent.keyDown(key, { key: 'Enter' })
    expect(screen.getByRole('menu').textContent).toBe('编辑 denia')
    // 菜单挂在这颗键上：没有触发键的菜单会被定位到屏幕外（手机上点了没反应）。
    expect(key.getAttribute('aria-expanded')).toBe('true')
    expect(onOpen).not.toHaveBeenCalled()
  })
})
