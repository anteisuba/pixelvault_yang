// ⚠ 用 `fireEvent` 不是 `user-event`：本仓没装 `@testing-library/user-event`。
import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { AssistantOperatorWebImage } from '@/types/assistant-operator'

import { openedLightbox } from '@/test/operator-lightbox'

import {
  closeOperatorLightbox,
  StudioOperatorLightbox,
} from './StudioOperatorLightbox'
import { StudioOperatorWebCandidateGrid } from './StudioOperatorWebCandidateGrid'

/**
 * **找到的图**那一格的回归闸（搜索期 → P4 第 12 项，owner 2026-10-16）。
 *
 *  ① 格子里画**缩略图**，⛔ 不带我们的 Referer；
 *  ② 点图 = 开灯箱看原图，一次保存都不发（拍板 21：浏览不是采购）；
 *  ③ 点圈只是选上，选了才浮出「选了 N 张 · #n / 清空 / 保存」，按「保存」才交出去；
 *     存好的圈变 ✓ 且点不动；
 *  ④ 电脑上按原比例铺行、先两行、多了「还有 N 张」；手机是胶片条；
 *  ⑤ 不可作输入的那格没有圈，底下写理由；回复点名的那格黑框、⛔ 没有「回复提到」字样。
 */

vi.mock('next-intl', () => ({
  useTranslations:
    () => (key: string, values?: Record<string, string | number>) =>
      values ? `${key} ${JSON.stringify(values)}` : key,
}))

/** 真的 `useIsMobile`：按窗口宽度判（< 768 = 手机）。 */
function setViewport(phone: boolean) {
  vi.stubGlobal('innerWidth', phone ? 390 : 1280)
  vi.stubGlobal(
    'matchMedia',
    (query: string) =>
      ({
        matches: phone,
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      }) as unknown as MediaQueryList,
  )
}

const USABLE: AssistantOperatorWebImage = {
  imageUrl: 'https://cdn.example.com/a.jpg',
  thumbnailUrl: 'https://tbn.example.com/a.jpg',
  pageUrl: 'https://example.com/post/a',
  domain: 'example.com',
  publisher: 'Example Blog',
  usableAsInput: true,
  sourceVerdict: 'unknownLicense',
  title: 'candidate A',
}

const BLOCKED: AssistantOperatorWebImage = {
  imageUrl: 'https://i.pinimg.com/c.jpg',
  pageUrl: 'https://www.pinterest.com/pin/1',
  domain: 'pinterest.com',
  publisher: 'Pinterest',
  usableAsInput: false,
  sourceVerdict: 'blocked',
}

type GridProps = Parameters<typeof StudioOperatorWebCandidateGrid>[0]

function renderGrid(
  images: GridProps['images'],
  overrides: Partial<GridProps> = {},
) {
  const onSave = vi.fn()
  const view = render(
    <>
      <StudioOperatorWebCandidateGrid
        entryId="run-1:step-1"
        query="初音未来 官方立绘"
        images={images}
        webImport={undefined}
        onSave={onSave}
        {...overrides}
      />
      <StudioOperatorLightbox />
    </>,
  )
  return { onSave, view }
}

function many(count: number): AssistantOperatorWebImage[] {
  return Array.from({ length: count }, (_, index) => ({
    ...USABLE,
    imageUrl: `https://cdn.example.com/${index}.jpg`,
    width: 1200,
    height: 800,
    n: index + 1,
  }))
}

afterEach(() => {
  closeOperatorLightbox()
  vi.unstubAllGlobals()
})

beforeEach(() => {
  vi.clearAllMocks()
  setViewport(false)
  vi.unstubAllEnvs()
  vi.stubEnv('NEXT_PUBLIC_CIVITAI_IMAGE_PROXY_BASE', '')
})

describe('找到的图 · 网格', () => {
  it('还在搜 = 灰块（按要的张数，最多 8 格），⛔ 没有按钮', () => {
    renderGrid(null, { placeholderCount: 6 })
    const grid = screen.getByTestId('operator-web-candidates')
    expect(grid.getAttribute('data-state')).toBe('loading')
    expect(
      screen.getAllByTestId('operator-web-candidate-skeleton'),
    ).toHaveLength(6)
    expect(screen.queryByTestId('operator-web-candidate')).toBeNull()
    expect(screen.queryByTestId('operator-web-bar')).toBeNull()
  })

  it('头上一行写搜了什么、找到几张；⭐ 先给 8 张', () => {
    renderGrid(many(10))
    expect(
      screen.getByTestId('operator-web-candidates-caption').textContent,
    ).toContain('"count":8')
    expect(screen.getAllByTestId('operator-web-candidate-tile')).toHaveLength(8)
  })

  it('格子里画缩略图，⛔ 不带 Referer；点图开灯箱、⛔ 不保存', () => {
    const { onSave } = renderGrid([USABLE])
    const img = screen
      .getByTestId('operator-web-candidate')
      .querySelector('img')!
    expect(img.getAttribute('src')).toBe(USABLE.thumbnailUrl)
    expect(img.getAttribute('referrerpolicy')).toBe('no-referrer')
    fireEvent.click(screen.getByTestId('operator-web-candidate'))
    // 真灯箱开的是原图，第三方图 ⛔ 不带 Referer。
    expect(openedLightbox()).toMatchObject({
      src: USABLE.imageUrl,
      referrerPolicy: 'no-referrer',
    })
    expect(onSave).not.toHaveBeenCalled()
  })

  it('⭐ 电脑：按原比例铺行，先露两行，「还有 N 张」放出来', () => {
    // 面板宽 ≈ 400：3:2 的图一行放两张，8 张排四行。
    const width = vi
      .spyOn(HTMLElement.prototype, 'clientWidth', 'get')
      .mockReturnValue(400)
    renderGrid(many(8))
    width.mockRestore()
    const grid = screen.getByTestId('operator-web-candidates')
    expect(grid.getAttribute('data-layout')).toBe('rows')
    const rows = screen
      .getByTestId('operator-web-candidate-rows')
      .querySelectorAll('ul')
    expect(rows.length).toBeGreaterThan(2)
    const hidden = [...rows].filter((row) => row.hidden)
    const hiddenTiles = hidden.reduce(
      (sum, row) => sum + row.querySelectorAll('li').length,
      0,
    )
    const more = screen.getByTestId('operator-web-more')
    expect(more.textContent).toContain(`"count":${hiddenTiles}`)
    fireEvent.click(more)
    expect(
      [
        ...screen
          .getByTestId('operator-web-candidate-rows')
          .querySelectorAll('ul'),
      ].some((row) => row.hidden),
    ).toBe(false)
    expect(screen.queryByTestId('operator-web-more')).toBeNull()
  })

  it('手机：仍是胶片条，站名写在格子下面', () => {
    setViewport(true)
    renderGrid([USABLE])
    expect(
      screen.getByTestId('operator-web-candidates').getAttribute('data-layout'),
    ).toBe('strip')
    expect(screen.getByTestId('operator-web-candidate-strip')).toBeTruthy()
    const source = screen.getByTestId('operator-web-candidate-source')
    expect(source.textContent).toBe('Example Blog')
    expect(source.getAttribute('href')).toBe(USABLE.pageUrl)
  })

  it('⭐ 点圈只是选上（⛔ 不保存）；选了才出那一条，「保存」交出去并清掉选择', () => {
    const images = many(3)
    const { onSave } = renderGrid(images)
    expect(screen.queryByTestId('operator-web-bar')).toBeNull()
    const circles = screen.getAllByTestId('operator-web-candidate-use')
    fireEvent.click(circles[2]!)
    fireEvent.click(circles[0]!)
    expect(onSave).not.toHaveBeenCalled()
    const title = screen.getByTestId('operator-web-bar-title').textContent
    expect(title).toContain('"count":2')
    expect(title).toContain('#3')
    expect(title).toContain('#1')
    fireEvent.click(screen.getByTestId('operator-web-save'))
    expect(onSave).toHaveBeenCalledWith('run-1:step-1', [images[2], images[0]])
    expect(screen.queryByTestId('operator-web-save')).toBeNull()
  })

  it('「交给她」把选上的号按选的先后交出去，并清掉选择（owner 11-06）', () => {
    const onHandOver = vi.fn()
    renderGrid(many(3), { onHandOver })
    const circles = screen.getAllByTestId('operator-web-candidate-use')
    fireEvent.click(circles[2]!)
    fireEvent.click(circles[0]!)
    fireEvent.click(screen.getByTestId('operator-web-hand-over'))
    expect(onHandOver).toHaveBeenCalledWith([3, 1])
    expect(screen.queryByTestId('operator-web-bar')).toBeNull()
  })

  it('选上的再点 = 取消；「清空」一次全清', () => {
    renderGrid(many(3))
    const circles = screen.getAllByTestId('operator-web-candidate-use')
    fireEvent.click(circles[0]!)
    fireEvent.click(circles[0]!)
    expect(screen.queryByTestId('operator-web-bar')).toBeNull()
    fireEvent.click(circles[0]!)
    fireEvent.click(circles[1]!)
    fireEvent.click(screen.getByTestId('operator-web-clear'))
    expect(screen.queryByTestId('operator-web-bar')).toBeNull()
  })

  it('存好的那张圈变 ✓、点不动；在存的转圈，底下那条写正在存几张', () => {
    const images = many(2)
    renderGrid(images, {
      webImport: {
        picks: [
          {
            imageUrl: images[0]!.imageUrl,
            status: 'saved',
            generationId: 'g1',
          },
          { imageUrl: images[1]!.imageUrl, status: 'saving' },
        ],
      },
    })
    const circles = screen.getAllByTestId('operator-web-candidate-use')
    expect(circles[0]!.getAttribute('data-state')).toBe('saved')
    expect(circles[0]).toBeDisabled()
    expect(circles[1]).toBeDisabled()
    expect(screen.getByTestId('operator-web-bar-title').textContent).toContain(
      'web.barSaving',
    )
  })

  it('存进去的是缩略图（11-19）：底下如实写「低清」，只写那一张', () => {
    const images = many(2)
    renderGrid(images, {
      webImport: {
        picks: [
          {
            imageUrl: images[0]!.imageUrl,
            status: 'saved',
            generationId: 'g1',
            fallback: 'thumbnail',
          },
          {
            imageUrl: images[1]!.imageUrl,
            status: 'saved',
            generationId: 'g2',
          },
        ],
      },
    })
    const notes = screen.getAllByTestId('operator-web-candidate-low-res')
    expect(notes).toHaveLength(1)
    expect(notes[0]!.textContent).toContain('web.savedThumbnail')
    expect(notes[0]!.textContent).toContain('#1')
  })

  it('失败写在底下（哪一张 + 原因），那一格还能再选上重试', () => {
    const images = many(2)
    renderGrid(images, {
      webImport: {
        picks: [
          { imageUrl: images[1]!.imageUrl, status: 'error', error: '403' },
        ],
      },
    })
    const error = screen.getByTestId('operator-web-candidate-error')
    expect(error.textContent).toContain('#2')
    expect(error.textContent).toContain('403')
    const circle = screen.getAllByTestId('operator-web-candidate-use')[1]!
    expect(circle).toBeEnabled()
  })

  it('⛔ 不可作输入：没有圈，格子自己挂「只能看原页」+ 原因；点了新标签开原页；底下一行汇总', () => {
    renderGrid([USABLE, BLOCKED])
    expect(screen.getAllByTestId('operator-web-candidate-tile')).toHaveLength(2)
    expect(screen.getAllByTestId('operator-web-candidate-use')).toHaveLength(1)
    const tile = screen.getAllByTestId('operator-web-candidate-tile')[1]!
    expect(
      tile.querySelector('[data-testid="operator-web-candidate-view-only"]')
        ?.textContent,
    ).toBe('web.viewOnlyBadge')
    expect(
      tile.querySelector(
        '[data-testid="operator-web-candidate-view-only-reason"]',
      )?.textContent,
    ).toBe('web.notUsable')
    const hit = screen.getAllByTestId('operator-web-candidate')[1]!
    expect(hit.tagName).toBe('A')
    expect(hit.getAttribute('href')).toBe(BLOCKED.pageUrl)
    expect(hit.getAttribute('target')).toBe('_blank')
    expect(hit.getAttribute('aria-label')).toContain('web.viewOnlyOpen')
    fireEvent.click(hit)
    expect(openedLightbox()).toBeNull()
    const summary = screen.getAllByTestId('operator-web-candidate-blocked')
    expect(summary).toHaveLength(1)
    expect(summary[0]!.textContent).toContain('pinterest.com')
    expect(summary[0]!.textContent).toContain('"count":1')
  })

  it('⭐ 灯箱底下一排动作：打开原页 · 保存 · 交给她，看得见的关闭（11-18）', () => {
    const onHandOver = vi.fn()
    const images = many(2)
    const { onSave } = renderGrid(images, { onHandOver })
    fireEvent.click(screen.getAllByTestId('operator-web-candidate')[1]!)
    expect(
      screen.getByTestId('operator-lightbox-open-page').getAttribute('href'),
    ).toBe(USABLE.pageUrl)
    fireEvent.click(screen.getByTestId('operator-lightbox-save'))
    expect(onSave).toHaveBeenCalledWith('run-1:step-1', [images[1]])
    expect(openedLightbox()).toBeNull()

    fireEvent.click(screen.getAllByTestId('operator-web-candidate')[0]!)
    fireEvent.click(screen.getByTestId('operator-lightbox-hand-over'))
    expect(onHandOver).toHaveBeenCalledWith([1])
    expect(openedLightbox()).toBeNull()

    fireEvent.click(screen.getAllByTestId('operator-web-candidate')[0]!)
    fireEvent.click(screen.getByRole('button', { name: 'lightboxClose' }))
    expect(openedLightbox()).toBeNull()
  })

  it('选中条是浅色浮层（⛔ 黑条），「交给她」是主钮', () => {
    renderGrid(many(2), { onHandOver: vi.fn() })
    fireEvent.click(screen.getAllByTestId('operator-web-candidate-use')[0]!)
    const bar = screen.getByTestId('operator-web-bar')
    expect(bar.className).toContain('bg-popover')
    expect(bar.className).not.toContain('bg-foreground')
    expect(
      screen.getByTestId('operator-web-hand-over').getAttribute('data-variant'),
    ).toBe('default')
    expect(
      screen.getByTestId('operator-web-save').getAttribute('data-variant'),
    ).toBe('secondary')
  })

  it('回复点名的那张：常驻黑框，⛔ 没有「回复提到」字样', () => {
    const images = many(2)
    renderGrid(images, { namedFinds: new Set(['run-1:step-1#2']) })
    const tiles = screen.getAllByTestId('operator-web-candidate-tile')
    expect(tiles[1]!.getAttribute('data-find-named')).toBe('true')
    expect(screen.queryByText('web.namedBadge')).toBeNull()
  })

  it('没有 onSave = 只能看：⛔ 不画圈', () => {
    renderGrid(many(2), { onSave: undefined })
    expect(screen.queryByTestId('operator-web-candidate-use')).toBeNull()
  })
})
