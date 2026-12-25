import { useLayoutEffect } from 'react'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  useStudioVideoAssets,
  type UseStudioVideoAssetsReturn,
} from '@/hooks/use-studio-video-assets'
import { useStudioData } from '@/contexts/studio-context'
import { text } from '@/test/i18n-text'
import { fakeStudioServer, renderWithStudio } from '@/test/studio-harness'
import { stubBrowserLayout } from '@/test/browser-stubs'
import { DESKTOP_WIDTH, MOBILE_WIDTH, setViewportWidth } from '@/test/viewport'

import { StudioAddMenu, type StudioAddMenuRow } from './StudioAddMenu'

/**
 * 手机输入条的「＋」（owner 2026-10-02「Claude 式最简」）。锁的是**分派**：上半截挂
 * 素材按模态换（参考图身体 / 与桌面「素材」chip 同一份菜单），下半截由宿主给的行
 * 各去各处 —— `onSelect` 收起抽屉去别处，`page` 在抽屉里推进一页。
 *
 * 全程真工作台 + 真抽屉（手机宽），上半截是真参考图身体 / 真素材菜单。
 */

vi.mock('@clerk/nextjs', () => ({
  useAuth: () => ({ isLoaded: true, isSignedIn: true, userId: 'user-a' }),
}))
vi.mock('@/i18n/navigation', () => ({
  usePathname: () => '/studio/image',
  useRouter: () => ({ push: vi.fn() }),
}))

/** 加图那一段的标志。 */
const REFERENCE = () => text('ImageChip.menu.recent')
/** 素材菜单的标志：这里还没选型号，它只写一句「先选型号」。 */
const VIDEO_MENU = () => text('StudioVideoSlots.menu.pickModel')

const mockSelect = vi.fn()
const ROWS: StudioAddMenuRow[] = [
  { key: 'templates', icon: null, label: 'templates', onSelect: mockSelect },
  {
    key: 'characters',
    icon: null,
    label: 'characters',
    detail: '2',
    page: <div data-testid="characters-page" />,
  },
]

beforeEach(() => {
  mockSelect.mockClear()
  setViewportWidth(MOBILE_WIDTH, { touch: true })
  fakeStudioServer()
})
afterEach(() => vi.unstubAllGlobals())

async function openSheet() {
  fireEvent.click(screen.getByTestId('studio-mobile-add'))
  await waitFor(() => expect(sheetOpen()).toBe(true))
}

/** vaul 收起时有退场动画、节点会多留一会儿：看 data-state，不看节点在不在。 */
const sheetOpen = () =>
  screen.queryByRole('dialog')?.getAttribute('data-state') === 'open'

/** 图片档宿主：台上那一份参考图交给「＋」。 */
function ImageHost(props: { hasHiddenSetting?: boolean }) {
  const { imageUpload } = useStudioData()
  return <StudioAddMenu rows={ROWS} images={imageUpload} {...props} />
}

/** 视频档宿主：真 `useStudioVideoAssets()` 那一份交给「＋」。 */
function VideoHost({
  onAssets,
}: {
  onAssets?: (assets: UseStudioVideoAssetsReturn) => void
}) {
  const assets = useStudioVideoAssets()
  useLayoutEffect(() => onAssets?.(assets))
  return <StudioAddMenu rows={ROWS} videoAssets={assets} />
}

describe('StudioAddMenu', () => {
  it('上半截是加图，下半截是宿主给的那几行', async () => {
    renderWithStudio(<ImageHost />)
    await openSheet()

    expect(screen.getByText(REFERENCE())).toBeInTheDocument()
    expect(screen.queryByText(VIDEO_MENU())).toBeNull()
    expect(
      screen.getByTestId('studio-mobile-add-templates'),
    ).toBeInTheDocument()
    expect(
      screen.getByTestId('studio-mobile-add-characters'),
    ).toHaveTextContent('2')
  })

  it('`onSelect` 的行：收起抽屉再去别处', async () => {
    renderWithStudio(<ImageHost />)
    await openSheet()
    fireEvent.click(screen.getByTestId('studio-mobile-add-templates'))
    expect(mockSelect).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(sheetOpen()).toBe(false))
  })

  it('`page` 的行在抽屉里推进一页，‹ 回到上一层；收起再开回到第一层', async () => {
    renderWithStudio(<ImageHost />)
    await openSheet()
    fireEvent.click(screen.getByTestId('studio-mobile-add-characters'))
    expect(screen.getByTestId('characters-page')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByText(REFERENCE())).toBeNull())

    fireEvent.click(
      screen.getByRole('button', { name: text('StudioMobile.back') }),
    )
    expect(screen.getByText(REFERENCE())).toBeInTheDocument()

    // 推进一页后收起，再开回到第一层。
    fireEvent.click(screen.getByTestId('studio-mobile-add-characters'))
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    await waitFor(() => expect(sheetOpen()).toBe(false))
    await openSheet()
    expect(screen.getByText(REFERENCE())).toBeInTheDocument()
  })

  it('挂了输入框里看不见的东西时「＋」变灰底', () => {
    const { rerender } = renderWithStudio(<ImageHost />)
    expect(screen.getByTestId('studio-mobile-add')).not.toHaveAttribute(
      'data-set',
    )
    rerender(<ImageHost hasHiddenSetting />)
    expect(screen.getByTestId('studio-mobile-add')).toHaveAttribute('data-set')
  })

  it('视频档：上半截是与桌面「素材」chip 同一份菜单', async () => {
    renderWithStudio(<VideoHost />)
    await openSheet()
    expect(screen.getByText(VIDEO_MENU())).toBeInTheDocument()
    expect(screen.queryByText(REFERENCE())).toBeNull()
  })
})

/** 桌面台输入卡工具行最左那颗（owner 2026-12-24 共用左栏）。 */
describe('StudioAddMenu · 桌面台', () => {
  const onEnter = vi.fn()
  const BENCH_ROWS: StudioAddMenuRow[] = [
    {
      key: 'base',
      icon: null,
      label: 'base',
      page: (close) => (
        <button type="button" onClick={close}>
          picked
        </button>
      ),
    },
    { key: 'edit', icon: null, label: 'edit', onSelect: onEnter },
  ]
  beforeEach(() => {
    onEnter.mockClear()
    stubBrowserLayout()
    setViewportWidth(DESKTOP_WIDTH)
  })

  const openMenu = async () => {
    fireEvent.click(screen.getByTestId('studio-mobile-add'))
    await screen.findByTestId('studio-mobile-add-base')
  }

  it('只有宿主给的那几行，没有挂素材那半截；去别处的行点了就收', async () => {
    renderWithStudio(<StudioAddMenu look="bench" rows={BENCH_ROWS} />)
    const trigger = screen.getByRole('button', {
      name: text('StudioMobile.add'),
    })
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    await openMenu()
    expect(trigger).toHaveAttribute('aria-expanded', 'true')
    expect(screen.queryByText(REFERENCE())).toBeNull()

    fireEvent.click(screen.getByTestId('studio-mobile-add-edit'))
    expect(onEnter).toHaveBeenCalledTimes(1)
    await waitFor(() =>
      expect(trigger).toHaveAttribute('aria-expanded', 'false'),
    )
  })

  it('挑图那一页挑完了能把整张菜单收起来，再开回到第一层', async () => {
    renderWithStudio(<StudioAddMenu look="bench" rows={BENCH_ROWS} />)
    await openMenu()
    fireEvent.click(screen.getByTestId('studio-mobile-add-base'))
    fireEvent.click(await screen.findByRole('button', { name: 'picked' }))
    await waitFor(() =>
      expect(screen.getByTestId('studio-mobile-add')).toHaveAttribute(
        'aria-expanded',
        'false',
      ),
    )
    await openMenu()
    expect(screen.queryByRole('button', { name: 'picked' })).toBeNull()
  })
})
