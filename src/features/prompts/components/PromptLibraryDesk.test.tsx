import type { ReactNode } from 'react'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { openAddress } from '@/test/address-bar'

import {
  PromptLibraryDesk,
  type PromptTemplateListItem,
} from './PromptLibraryDesk'

/** 提示词库桌面（ui-spec §9）：左栏全部 / 收藏、切换条、收藏落库。 */

vi.mock('next-intl', () => {
  const t = Object.assign(
    (key: string, values?: Record<string, unknown>) =>
      values ? `${key}:${JSON.stringify(values)}` : key,
    { rich: (key: string) => key },
  )
  return { useLocale: () => 'zh', useTranslations: () => t }
})
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
vi.mock('@/lib/api-client/novelai-tags', () => ({
  getNovelAiTagSuggestionsAPI: vi.fn(),
}))
vi.mock(
  'next/navigation',
  async () => (await import('@/test/address-bar')).nextNavigation,
)
vi.mock('@/i18n/navigation', () => ({
  useRouter: () => ({
    push: vi.fn(),
    refresh: vi.fn(),
    back: () => window.history.back(),
  }),
  Link: ({ children, href }: { children: ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
}))

const mockSetFavorite = vi.fn()
vi.mock('@/lib/api-client/recipes', () => ({
  setRecipeFavoriteAPI: (...args: unknown[]) => mockSetFavorite(...args),
  markRecipeUsedAPI: vi.fn(),
  createRecipeAPI: vi.fn(),
  getRecipeAPI: vi.fn(async () => ({ success: false })),
  listRecipeGenerationsAPI: vi.fn(async () => ({ success: false })),
}))

beforeAll(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
})

beforeEach(() => {
  vi.clearAllMocks()
  mockSetFavorite.mockResolvedValue({ success: true })
  openAddress('/library/prompts')
})

function item(
  overrides: Partial<PromptTemplateListItem>,
): PromptTemplateListItem {
  return {
    id: 'r1',
    outputType: 'IMAGE',
    name: '海边堤岸',
    compiledPrompt: 'a seaside embankment at dusk',
    modelId: 'flux-2-pro',
    version: 1,
    createdAt: '2026-10-20T00:00:00.000Z',
    templateKind: 'IMAGE',
    tagSource: null,
    lora: null,
    lastUsedAt: null,
    isFavorite: false,
    ...overrides,
  }
}

const RECIPES = [
  item({ id: 'r1', name: '海边堤岸', isFavorite: true }),
  item({
    id: 'r2',
    name: '三视图',
    compiledPrompt: '1girl, standing, white background',
    templateKind: 'TAGS',
    tagSource: 'tags',
  }),
  item({
    id: 'r3',
    name: '雨夜推镜',
    outputType: 'VIDEO',
    templateKind: 'VIDEO',
  }),
]

describe('PromptLibraryDesk', () => {
  it('shows the scope pill and every template on 全部提示词', () => {
    render(<PromptLibraryDesk locale="zh" recipes={RECIPES} />)
    expect(screen.getByTestId('library-scope-select')).toHaveTextContent(
      'library.all',
    )
    expect(screen.getByText('海边堤岸')).toBeInTheDocument()
    expect(screen.getByText('三视图')).toBeInTheDocument()
    expect(screen.getByText('library.metaTags:{"count":3}')).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'library.new' }),
    ).toBeInTheDocument()
  })

  it('only lists favorites on 收藏', () => {
    render(<PromptLibraryDesk locale="zh" recipes={RECIPES} />)
    fireEvent.pointerDown(screen.getByTestId('library-scope-select'), {
      button: 0,
      ctrlKey: false,
    })
    fireEvent.click(
      screen.getByRole('menuitem', { name: /library\.favorites/ }),
    )
    expect(screen.getByTestId('library-scope-select')).toHaveTextContent(
      /library\.favorites/,
    )
    expect(screen.getByText('海边堤岸')).toBeInTheDocument()
    expect(screen.queryByText('三视图')).not.toBeInTheDocument()
  })

  it('saves a favorite through the API', async () => {
    render(<PromptLibraryDesk locale="zh" recipes={RECIPES} />)
    fireEvent.click(
      screen.getAllByRole('button', { name: 'library.favorite' })[0],
    )
    await waitFor(() =>
      expect(mockSetFavorite).toHaveBeenCalledWith('r2', true),
    )
  })

  it('详情记在网址里：浏览器返回回到列表，⛔ 离开提示词库', async () => {
    render(<PromptLibraryDesk locale="zh" recipes={RECIPES} />)
    const before = window.history.length
    fireEvent.click(screen.getByRole('button', { name: 'viewDetail: 三视图' }))
    expect(window.location.search).toBe('?template=r2')
    expect(window.history.length).toBe(before + 1)
    expect(screen.getByTestId('prompt-template-detail')).toBeInTheDocument()

    act(() => window.history.back())
    await waitFor(() =>
      expect(screen.queryByTestId('prompt-template-detail')).toBeNull(),
    )
    expect(window.location.pathname).toBe('/library/prompts')
    expect(screen.getByText('海边堤岸')).toBeInTheDocument()
  })
})
