/**
 * 角色页：真 useCharacterCards / 最近 / 模板 / 人设 / 用量 / chub hook，真视口；只在
 * api-client 边界上假那几跳（其余请求落到假服务器，没登记的当断网）。断言看发上去的东西。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { NextIntlClientProvider } from 'next-intl'

import { zh as zhMessages } from '@/messages'
import type { CharacterCardRecord, CharacterLookRecord } from '@/types'
import { __resetRecipesCacheForTests } from '@/features/prompts/hooks/use-recipes'
import { queryClient } from '@/lib/query-client'
import { fakeServer } from '@/test/app-harness'
import { DESKTOP_WIDTH, PHONE_WIDTH, setViewport } from '@/test/viewport'

import { CharacterRoster } from './CharacterRoster'

vi.mock('@clerk/nextjs', () => ({
  useUser: () => ({ user: null }),
  useAuth: () => ({ userId: 'user_roster', isSignedIn: true, isLoaded: true }),
}))

vi.mock('next/image', () => ({
  default: (props: React.ImgHTMLAttributes<HTMLImageElement>) => {
    const { src, alt, ...rest } = props
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={src as string} alt={alt} {...rest} />
  },
}))

// 直切（prefers-reduced-motion）：相位不经过中间档，断言只看结果。
vi.mock('motion/react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('motion/react')>()),
  useReducedMotion: () => true,
}))

const mockSearch = vi.hoisted(() => ({
  value: '',
  listeners: new Set<() => void>(),
}))
vi.mock('next/navigation', async () => {
  const { useSyncExternalStore } = await import('react')
  return {
    useSearchParams: () =>
      new URLSearchParams(
        useSyncExternalStore(
          (listener) => {
            mockSearch.listeners.add(listener)
            return () => mockSearch.listeners.delete(listener)
          },
          () => mockSearch.value,
        ),
      ),
  }
})
/** 地址栏变了、`useSearchParams` 跟着变（Next 认的那几种写法，和浏览器后退）。 */
function syncSearchParams() {
  act(() => {
    mockSearch.value = window.location.search.slice(1)
    mockSearch.listeners.forEach((listener) => listener())
  })
}

vi.mock('@/i18n/navigation', () => ({
  Link: ({ children, href }: { children: React.ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
  useRouter: () => ({ push: vi.fn() }),
}))

const api = vi.hoisted(() => ({
  cards: [] as unknown[],
  listFails: false,
  recent: [] as unknown[],
  create: vi.fn(),
  importTavern: vi.fn(),
  update: vi.fn(),
  searchChub: vi.fn(),
}))
vi.mock('@/lib/api-client', async (importOriginal) => {
  const { ASSISTANT_PERSONA_DEFAULTS } =
    await import('@/constants/assistant-persona')
  return {
    ...(await importOriginal<typeof import('@/lib/api-client')>()),
    listCharacterCardsAPI: async () =>
      api.listFails
        ? { success: false, error: 'offline' }
        : { success: true, data: api.cards },
    createCharacterCardAPI: api.create,
    importTavernCardAPI: api.importTavern,
    updateCharacterCardAPI: api.update,
    getCharacterRecentActivityAPI: async () => ({
      success: true,
      data: api.recent,
    }),
    getAssistantPersonaAPI: async () => ({
      success: true,
      data: { ...ASSISTANT_PERSONA_DEFAULTS },
    }),
    searchChubCardsAPI: api.searchChub,
  }
})
vi.mock('@/lib/api-client/recipes', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api-client/recipes')>()),
  listRecipesAPI: async () => ({
    success: true,
    data: { recipes: [], total: 0 },
  }),
}))
vi.mock('@/lib/api-client/cards', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api-client/cards')>()),
  getCharacterCardGenerationsAPI: async () => ({
    success: true,
    data: { generations: [], total: 0 },
  }),
}))

function look(
  id: string,
  label: string | null,
  isDefault: boolean,
  url: string,
): CharacterLookRecord {
  return {
    id,
    label,
    isDefault,
    description: null,
    tags: [],
    referenceSlots: [{ id: 'slot-1', role: 'identity', url, isPrimary: true }],
  }
}

function card(
  id: string,
  name: string,
  overrides: Partial<CharacterCardRecord> = {},
): CharacterCardRecord {
  return {
    id,
    name,
    tags: [],
    handle: name,
    looks: [look(`${id}-look`, null, true, `https://cdn.test/${id}.png`)],
    persona: null,
    workOverride: null,
    summary: null,
    tavern: null,
    chatUserRole: '',
    voiceCardId: null,
    pinnedFields: [],
    generationCount: 0,
    isFavorite: false,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    ...overrides,
  }
}

const CARDS = [
  card('denia', 'Denia', {
    persona: {
      identity: '舞台魔术师',
      behavior: '先替别人撑好伞',
      speech: '叫对方「指挥官」',
      boundaries: '',
      catchphrases: [],
      learnedPhrases: [],
      relationship: '',
      interests: [],
      scenario: '',
      opening: '',
      examples: [],
      backstory: '',
    },
    tavern: {
      alternateGreetings: ['雨停了。'],
      characterBook: { entries: [{ key: 'a' }, { key: 'b' }] },
    },
    looks: [
      look('denia-look', null, true, 'https://cdn.test/denia.png'),
      look('denia-q', 'Q版', false, 'https://cdn.test/denia-q.png'),
    ],
  }),
  card('rixi', '里希'),
]

function renderRoster() {
  return render(
    <NextIntlClientProvider locale="zh" messages={zhMessages}>
      <CharacterRoster />
    </NextIntlClientProvider>,
  )
}

/** 角色名单那一跳回来了（总览的格子或直接打开的那一位已经画出来）。 */
async function renderLoaded() {
  const view = renderRoster()
  await screen.findAllByText(/Denia|里希/)
  return view
}

describe('CharacterRoster（角色页 · 方向 A）', () => {
  beforeEach(() => {
    mockSearch.value = ''
    window.localStorage.clear()
    __resetRecipesCacheForTests()
    queryClient.clear()
    setViewport(DESKTOP_WIDTH)
    fakeServer()
    api.cards = CARDS
    api.listFails = false
    api.recent = []
    api.create.mockReset()
    api.importTavern.mockReset()
    api.searchChub.mockReset()
    api.searchChub.mockResolvedValue({ success: false, error: 'offline' })
    api.update.mockReset()
    api.update.mockImplementation(async (id: string) => ({
      success: true,
      data: CARDS.find((item) => item.id === id),
    }))
  })

  const openDenia = (tab?: string) => {
    fireEvent.click(screen.getAllByTestId('roster-tile')[0]!)
    if (tab) fireEvent.click(screen.getByRole('tab', { name: tab }))
  }

  it('画布「在角色页打开」带 ?character= 进来：直接打开那一位', async () => {
    mockSearch.value = 'character=rixi'
    await renderLoaded()
    expect(screen.getByRole('region', { name: '里希' })).toBeTruthy()
  })

  it('总览一位角色一张卡；造型只在「模板」页签左列管，图片页签不再有造型条', async () => {
    await renderLoaded()
    expect(screen.getAllByTestId('roster-tile')).toHaveLength(2)
    openDenia('图片')
    expect(screen.queryByRole('group', { name: '造型' })).toBeNull()
    fireEvent.click(screen.getByRole('tab', { name: '造型' }))
    expect(
      await screen.findByText('还没有模板。在台上「存成模板」时挂到这套造型。'),
    ).toBeTruthy()
    const looks = screen.getByRole('group', { name: '造型' })
    expect(looks).toHaveTextContent('默认')
    expect(looks).toHaveTextContent('Q版')
  })

  it('点一个角色进整页详情：左栏她 + 右边页签（小房间 · 人物 · 图片 · 造型 · LoRA · 记忆 · 表情包），默认停在「人物」；「‹ 角色」回总览', async () => {
    await renderLoaded()
    openDenia()
    const detail = screen.getByRole('region', { name: 'Denia' })
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual([
      '小房间',
      '人物',
      '图片',
      '造型',
      'LoRA',
      '记忆',
      '表情包',
    ])
    expect(
      screen.getByRole('tab', { name: '人物' }).getAttribute('aria-selected'),
    ).toBe('true')
    expect(detail).toHaveTextContent('先替别人撑好伞')
    expect(screen.getByRole('button', { name: '和她聊' })).toBeTruthy()
    // 「用她出图」= 工作台深链，到了就带上她。
    expect(
      screen.getByRole('link', { name: '用她出图' }).getAttribute('href'),
    ).toBe('/studio/image?character=denia')
    fireEvent.click(screen.getByRole('button', { name: '角色' }))
    expect(screen.queryByRole('region', { name: 'Denia' })).toBeNull()
  })

  it('手机详情顶条也有「用她出图」：与电脑同一条深链、同一句文案，挨着「和她聊」', async () => {
    setViewport(PHONE_WIDTH)
    mockSearch.value = 'character=denia'
    await renderLoaded()
    expect(screen.getByRole('button', { name: '和她聊' })).toBeTruthy()
    expect(
      screen.getByRole('link', { name: '用她出图' }).getAttribute('href'),
    ).toBe('/studio/image?character=denia')
  })

  it('详情有自己的地址：打开压一条 `?character=`、标签页标题带上她；关掉后退回总览那一条', async () => {
    window.history.replaceState(null, '', '/library/cards')
    document.title = '角色'
    const back = vi.spyOn(window.history, 'back').mockImplementation(() => {})
    await renderLoaded()
    const pageTitle = document.title
    const before = window.history.length
    openDenia()
    expect(window.location.search).toBe('?character=denia')
    expect(window.history.length).toBe(before + 1)
    expect(document.title).toBe(`Denia · ${pageTitle}`)
    fireEvent.click(screen.getByRole('button', { name: '角色' }))
    expect(back).toHaveBeenCalledTimes(1)
    expect(document.title).toBe(pageTitle)
    back.mockRestore()
    window.history.replaceState(null, '', '/')
  })

  it('系统后退（手机边缘滑 / 安卓返回键）：地址里的她没了，详情跟着关', async () => {
    window.history.replaceState({ __NA: true }, '', '/library/cards')
    const pushState = window.history.pushState.bind(window.history)
    // Next 的规矩：历史状态带 `__NA` 的写法它当成自己的内部导航，⛔ 不更新 `useSearchParams`。
    const push = vi
      .spyOn(window.history, 'pushState')
      .mockImplementation((data: { __NA?: boolean } | null, unused, url) => {
        pushState(data, unused, url)
        if (!data?.__NA) syncSearchParams()
      })
    await renderLoaded()
    openDenia()
    expect(screen.getByRole('region', { name: 'Denia' })).toBeTruthy()
    window.history.replaceState(null, '', '/library/cards')
    syncSearchParams()
    expect(screen.queryByRole('region', { name: 'Denia' })).toBeNull()
    push.mockRestore()
    window.history.replaceState(null, '', '/')
  })

  it('设定里含酒馆字段（方向 3）：默认折叠进「背景故事与酒馆设定」，展开后可见系统提示词/世界书并可加备选开场白', async () => {
    await renderLoaded()
    openDenia('人物')
    const detail = screen.getByRole('region', { name: 'Denia' })
    const moreToggle = screen.getByTestId('character-setting-more-toggle')
    expect(moreToggle).toHaveAttribute('aria-expanded', 'false')
    expect(detail).not.toHaveTextContent('系统提示词')
    fireEvent.click(moreToggle)
    expect(moreToggle).toHaveAttribute('aria-expanded', 'true')
    expect(detail).toHaveTextContent('雨停了。')
    expect(detail).toHaveTextContent('系统提示词')
    expect(detail).toHaveTextContent('2 条')
    expect(detail).not.toHaveTextContent('只保存')
    fireEvent.click(screen.getByRole('button', { name: /加一条备选开场白/ }))
    fireEvent.change(screen.getByRole('textbox', { name: '备选开场白 2' }), {
      target: { value: '早上好。' },
    })
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await vi.waitFor(() =>
      expect(api.update).toHaveBeenCalledWith(
        'denia',
        expect.objectContaining({
          extensions: expect.objectContaining({
            'st.card': expect.objectContaining({
              alternateGreetings: ['雨停了。', '早上好。'],
            }),
          }),
        }),
      ),
    )
  })

  it('人物页每格有图钉：钉住写进 pv.pinnedFields，再点取消；人物组有「声音」格', async () => {
    await renderLoaded()
    openDenia('人物')
    const detail = screen.getByRole('region', { name: 'Denia' })
    expect(detail).toHaveTextContent('还没挑声音')
    fireEvent.click(screen.getByRole('button', { name: '钉住说话方式' }))
    await vi.waitFor(() =>
      expect(api.update).toHaveBeenCalledWith(
        'denia',
        expect.objectContaining({
          extensions: expect.objectContaining({
            'pv.pinnedFields': ['speech'],
          }),
        }),
      ),
    )
  })

  it('新角色 = 直接进空详情页，光标在名字；名字写好离开才建卡（只有名字、不带图）', async () => {
    api.create.mockResolvedValue({ success: true, data: card('shiye', '时夜') })
    await renderLoaded()
    fireEvent.click(screen.getByRole('button', { name: /新角色/ }))
    const name = screen.getByRole('textbox', { name: '名字' })
    expect(document.activeElement).toBe(name)
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.blur(name)
    expect(api.create).not.toHaveBeenCalled()
    fireEvent.change(name, { target: { value: '时夜' } })
    fireEvent.blur(name)
    await vi.waitFor(() =>
      expect(api.create).toHaveBeenCalledWith({
        name: '时夜',
      }),
    )
    // 草稿收起、换成她的详情（11-17 起默认停在「人物」，那页也有一格「名字」—— 不是草稿那格了）。
    await vi.waitFor(() =>
      expect(screen.queryByRole('textbox', { name: '名字' })).not.toBe(name),
    )
  })

  it('导入酒馆卡：选一个文件就导入，建好直接打开她', async () => {
    api.importTavern.mockResolvedValue({ success: true, data: CARDS[1] })
    const { container } = await renderLoaded()
    expect(screen.getByRole('button', { name: '导入酒馆卡' })).toBeTruthy()
    const input =
      container.querySelector<HTMLInputElement>('input[type="file"]')!
    const file = new File(['{}'], 'rixi.json', { type: 'application/json' })
    fireEvent.change(input, { target: { files: [file] } })
    await vi.waitFor(() =>
      expect(api.importTavern.mock.calls[0]?.[0]).toBe(file),
    )
    await vi.waitFor(() =>
      expect(screen.getByRole('region', { name: '里希' })).toBeTruthy(),
    )
  })

  it('把卡拖进总览也导入（只认第一个文件）', async () => {
    api.importTavern.mockResolvedValue({ success: false, error: 'bad card' })
    await renderLoaded()
    const board = screen.getAllByTestId('roster-tile')[0]!
    const file = new File(['png'], 'card.png', { type: 'image/png' })
    const dataTransfer = { types: ['Files'], files: [file] }
    fireEvent.dragOver(board, { dataTransfer })
    fireEvent.drop(board, { dataTransfer })
    await vi.waitFor(() =>
      expect(api.importTavern.mock.calls[0]?.[0]).toBe(file),
    )
  })

  it('桌面总览 = 书架：顶上计数 · 搜索 · 导入 · 新角色；chub 卡库搬去酒馆库（用户 10-25）', async () => {
    await renderLoaded()
    expect(screen.getByRole('searchbox')).toBeTruthy()
    expect(screen.getByRole('button', { name: /导入酒馆卡/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: /新角色/ })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /卡库/ })).toBeNull()
    expect(api.searchChub).not.toHaveBeenCalled()
  })

  it('名单一张都没拿到：整页「没拿到 · 重试」（⛔ 当成还没有角色劝人新建）；重试拿到就出书架', async () => {
    api.listFails = true
    renderRoster()
    const retry = await screen.findByRole(
      'button',
      { name: '重试' },
      { timeout: 4000 },
    )
    expect(screen.queryAllByTestId('roster-tile')).toHaveLength(0)
    api.listFails = false
    fireEvent.click(retry)
    expect(
      (await screen.findAllByTestId('roster-tile', {}, { timeout: 4000 }))
        .length,
    ).toBe(2)
  })

  it('桌面带 ?tab=library 进来也只是书架（卡库在酒馆库）', async () => {
    mockSearch.value = 'tab=library'
    await renderLoaded()
    expect(screen.queryAllByTestId('library-tile')).toHaveLength(0)
    expect(screen.getAllByTestId('roster-tile').length).toBeGreaterThan(0)
    expect(api.searchChub).not.toHaveBeenCalled()
  })

  it('新角色草稿没起名就返回 = 什么都没建', async () => {
    await renderLoaded()
    fireEvent.click(screen.getByRole('button', { name: /新角色/ }))
    fireEvent.click(screen.getByRole('button', { name: '角色' }))
    expect(screen.queryByRole('textbox', { name: '名字' })).toBeNull()
    expect(screen.getAllByTestId('roster-tile')).toHaveLength(2)
    expect(api.create).not.toHaveBeenCalled()
  })

  it('Esc 收起详情；叠在上面的弹层吃掉的 Esc 不收', async () => {
    await renderLoaded()
    fireEvent.click(screen.getAllByTestId('roster-tile')[0]!)
    const handled = new KeyboardEvent('keydown', {
      key: 'Escape',
      cancelable: true,
    })
    handled.preventDefault()
    window.dispatchEvent(handled)
    expect(screen.getByRole('region', { name: 'Denia' })).toBeTruthy()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByRole('region', { name: 'Denia' })).toBeNull()
  })

  it('点正文弹大编辑框：改性格点保存，整份设定带回（没改的格不丢）', async () => {
    await renderLoaded()
    openDenia('人物')
    fireEvent.click(screen.getByRole('button', { name: '编辑性格' }))
    fireEvent.change(screen.getByRole('textbox', { name: '性格' }), {
      target: { value: '会先把伞递给别人' },
    })
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await vi.waitFor(() => expect(api.update).toHaveBeenCalledTimes(1))
    const [id, data] = api.update.mock.calls[0]!
    expect(id).toBe('denia')
    expect(data.persona).toMatchObject({
      identity: '舞台魔术师',
      behavior: '会先把伞递给别人',
      speech: '叫对方「指挥官」',
    })
  })

  it('编辑框没改就保存不存；取消放弃这次改动，也不收起详情', async () => {
    await renderLoaded()
    openDenia('人物')
    fireEvent.click(screen.getByRole('button', { name: '编辑身份' }))
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await vi.waitFor(() =>
      expect(screen.queryByRole('textbox', { name: '身份' })).toBeNull(),
    )
    fireEvent.click(screen.getByRole('button', { name: '编辑身份' }))
    fireEvent.change(screen.getByRole('textbox', { name: '身份' }), {
      target: { value: '半截' },
    })
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    expect(screen.getByRole('region', { name: 'Denia' })).toBeTruthy()
    expect(api.update).not.toHaveBeenCalled()
  })

  it('桌面总览「最近」：每位最近一件事一张卡，点一张打开她', async () => {
    api.recent = [
      {
        cardId: 'rixi',
        kind: 'journal',
        text: '今天学了一首新歌',
        fields: [],
        at: new Date().toISOString(),
      },
    ]
    await renderLoaded()
    const recent = await screen.findByTestId('character-recent-card')
    expect(recent).toHaveTextContent('里希 · 写了日记 · 今天')
    expect(recent).toHaveTextContent('今天学了一首新歌')
    fireEvent.click(recent)
    expect(screen.getByRole('region', { name: '里希' })).toBeTruthy()
  })
})
