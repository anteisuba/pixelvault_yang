import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'

import {
  readLibraryView,
  setLibraryViewCategory,
} from '@/hooks/use-library-view'
import { renderWithApp } from '@/test/app-harness'
import { openAddress } from '@/test/address-bar'
import { MOBILE_WIDTH, setViewport } from '@/test/viewport'

import { TagLibraryView } from './TagLibraryView'
import { TAG_LIBRARY_PARAM } from './tag-library-params'

/** 手机那一副（<768）：真参数 hook、真分页 / 详情 hook，只假 api-client、地址栏与窗口宽。 */
const router = vi.hoisted(() => ({
  replace: vi.fn(),
  push: vi.fn(),
  back: vi.fn(() => window.history.back()),
}))
vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/navigation')>()),
  ...(await import('@/test/address-bar')).nextNavigation,
}))
vi.mock('@/i18n/navigation', () => ({
  usePathname: () => '/library/tags',
  useRouter: () => router,
}))
vi.mock('@clerk/nextjs', () => ({
  useAuth: () => ({ isLoaded: true, isSignedIn: true, userId: 'user-a' }),
}))
vi.mock('next/image', () => ({
  default: ({ src, alt }: { src: string; alt: string }) => (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={src} alt={alt} />
  ),
}))
vi.mock('@/lib/api-client/danbooru-catalog', () => ({
  getDanbooruCatalogAPI: async () => ({
    candidates: [
      {
        name: 'hatsune_miku',
        count: 1200,
        category: 4,
        work: 'vocaloid',
        previews: ['https://cdn.donmai.us/p.jpg'],
        zh: '初音未来',
        ja: null,
      },
    ],
    nextPage: null,
  }),
}))
vi.mock('@/lib/api-client/danbooru-favorites', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('@/lib/api-client/danbooru-favorites')
  >()),
  listDanbooruFavoritesAPI: async () => [],
}))

const OPEN_QUERY = `${TAG_LIBRARY_PARAM.tag}=hatsune_miku&${TAG_LIBRARY_PARAM.of}=character`

describe('TagLibraryView · 手机', () => {
  beforeEach(() => {
    openAddress('/library/tags')
    setViewport(MOBILE_WIDTH)
    setLibraryViewCategory('tags')
  })
  afterEach(() => {
    setLibraryViewCategory(null)
    vi.unstubAllGlobals()
    vi.clearAllMocks()
  })

  it('还没拿到时画的是卡片格子，⛔ 详情页那两栏灰块', () => {
    renderWithApp(<TagLibraryView />)
    const skeleton = screen.getByRole('status')
    expect(skeleton.querySelectorAll('.aspect-3\\/4').length).toBeGreaterThan(3)
  })

  it('点开一个标签记一步历史；从格子点开的，‹ 就是后退那一步', async () => {
    renderWithApp(<TagLibraryView />)
    fireEvent.click(await screen.findByRole('button', { name: /hatsune miku/ }))
    const params = new URLSearchParams(window.location.search)
    expect(params.get(TAG_LIBRARY_PARAM.tag)).toBe('hatsune_miku')

    // 详情铺满这一层：只有它自己一颗返回，没有抽屉键。
    const back = await screen.findByRole('button', { name: '返回' })
    expect(screen.queryByTestId('studio-mobile-drawer-trigger')).toBeNull()
    fireEvent.click(back)
    expect(router.back).toHaveBeenCalledOnce()
    // 回到格子，格子还是那一份：⛔ 走 `router.push / replace`（直接打开的库会整页重挂）。
    expect(
      await screen.findByRole('button', { name: /hatsune miku/ }),
    ).toBeInTheDocument()
    expect(window.location.search).toBe('')
    expect(router.push).not.toHaveBeenCalled()
    expect(router.replace).not.toHaveBeenCalled()
  })

  it('直接打开的链接：‹ 去掉参数回到格子；开着时报给助手', async () => {
    openAddress(`/library/tags?${OPEN_QUERY}`)
    renderWithApp(<TagLibraryView />)
    const back = await screen.findByRole('button', { name: '返回' })
    await waitFor(() =>
      expect(readLibraryView()?.item).toEqual({
        kind: 'tag',
        name: 'hatsune_miku',
      }),
    )
    fireEvent.click(back)
    expect(router.back).not.toHaveBeenCalled()
    expect(window.location.pathname + window.location.search).toBe(
      '/library/tags',
    )
  })
})
