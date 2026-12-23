import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { AssetViewer } from '@/features/assets/components/AssetViewer'
import { FAKE_GENERATION } from '@/test/api-helpers'
import { openRadixMenu } from '@/test/radix-menu'
import type { GenerationRecord } from '@/types'

vi.mock('next-intl', () => ({
  useTranslations: (namespace: string) => (key: string) =>
    `${namespace}:${key}`,
  useFormatter: () => ({ dateTime: () => 'Sep 29, 02:10' }),
  useLocale: () => 'zh',
}))

vi.mock('@/i18n/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
}))

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    loading: vi.fn(),
    dismiss: vi.fn(),
  },
}))

vi.mock('@/lib/api-client/projects', () => ({
  getFolderMembershipsAPI: vi.fn(async () => ({ success: true, data: {} })),
}))

function image(id: string, overrides: Partial<GenerationRecord> = {}) {
  return {
    ...FAKE_GENERATION,
    id,
    outputType: 'IMAGE',
    prompt: `prompt of ${id}`,
    negativePrompt: null,
    model: 'anima-dit-runner',
    width: 960,
    height: 1280,
    seed: '130554060',
    snapshot: null,
    ...overrides,
  } as GenerationRecord
}

const images = [image('a'), image('b'), image('c')]

function renderViewer(
  generation: GenerationRecord,
  onNavigate = vi.fn(),
  list: readonly GenerationRecord[] = images,
) {
  const onDeleted = vi.fn()
  render(
    <AssetViewer
      generation={generation}
      images={list}
      onNavigate={onNavigate}
      onClose={vi.fn()}
      folders={[]}
      onCreateFolder={vi.fn(async () => null)}
      onFoldersChanged={vi.fn()}
      onFoldersUndone={vi.fn()}
      onDeleted={onDeleted}
      onRestored={vi.fn()}
      onUpdated={vi.fn()}
    />,
  )
  return { onNavigate, onDeleted }
}

async function pickFromMore(item: string) {
  openRadixMenu(screen.getByRole('button', { name: 'AssetsPage:viewer.more' }))
  const row = await screen.findByRole('menuitem', { name: item })
  await act(async () => {
    fireEvent.click(row)
  })
}

describe('AssetViewer', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    // jsdom 没有这个 API：缩略轨把当前那一张滚到中间用的。
    Element.prototype.scrollIntoView = vi.fn()
  })

  it('pages through the loaded images and stops at the ends', () => {
    const { onNavigate } = renderViewer(images[0])

    expect(
      screen.getByRole('button', { name: 'AssetsPage:detailPreviousImage' }),
    ).toBeDisabled()
    fireEvent.click(
      screen.getByRole('button', { name: 'AssetsPage:detailNextImage' }),
    )
    expect(onNavigate).toHaveBeenCalledWith(images[1])
    expect(screen.getByText('1 / 3')).toBeInTheDocument()
  })

  it('turns pages with the arrow keys, never past the last one', () => {
    const { onNavigate } = renderViewer(images[2])

    fireEvent.keyDown(document, { key: 'ArrowRight' })
    expect(onNavigate).not.toHaveBeenCalled()
    fireEvent.keyDown(document, { key: 'ArrowLeft' })
    expect(onNavigate).toHaveBeenCalledWith(images[1])
  })

  it('shows the recipe: prompt, model, size with seed', () => {
    renderViewer(images[1])

    expect(screen.getByText('prompt of b')).toBeInTheDocument()
    // 「模型」写目录里的显示名（Models 文案），⛔ 内部 id（11-19 库走查）。
    expect(screen.getByText(/^Models:.+\.label$/)).toBeInTheDocument()
    expect(screen.queryByText('anima-dit-runner')).not.toBeInTheDocument()
    expect(
      screen.getByText('960×1280 · AssetsPage:viewer.seed'),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: /AssetsPage:detailRemix/ }),
    ).toBeInTheDocument()
  })

  it('falls back to the raw id for a model outside the catalog', () => {
    renderViewer(image('x', { model: 'my-custom-model' }), vi.fn(), [
      image('x', { model: 'my-custom-model' }),
    ])
    expect(screen.getByText('my-custom-model')).toBeInTheDocument()
  })

  it('shows what the user typed, not the compiled character prefix', () => {
    const typed = image('p', {
      prompt: 'compiled prefix text',
      snapshot: { freePrompt: 'just a cat' } as GenerationRecord['snapshot'],
    })
    renderViewer(typed, vi.fn(), [typed])
    expect(screen.getByText('just a cat')).toBeInTheDocument()
  })

  it('copies the recipe and says so on the key itself', async () => {
    const writeText = vi.fn(async () => {})
    Object.assign(navigator, { clipboard: { writeText } })
    renderViewer(images[0])

    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', { name: /AssetsPage:viewer\.copyRecipe/ }),
      )
    })

    expect(writeText).toHaveBeenCalledWith(
      'prompt of a\nSeed: 130554060, Size: 960x1280, Model: anima-dit-runner',
    )
    expect(
      screen.getByRole('button', { name: /AssetsPage:viewer\.copied/ }),
    ).toBeInTheDocument()
  })

  it('先搜再画出的图：「发布」置灰，原因写在下面一行', () => {
    renderViewer(image('g', { searchGrounded: true, isPublic: false }))

    const publish = screen.getByRole('button', {
      name: 'AssetsPage:viewer.publish',
    })
    expect(publish).toBeDisabled()
    expect(publish).toHaveAttribute('aria-describedby', 'asset-publish-note')
    expect(screen.getByRole('note')).toHaveTextContent(
      'SearchGrounding:publishWhy',
    )
  })

  it('普通出图照常能发布，原因行收起', () => {
    renderViewer(image('p', { isPublic: false }))

    expect(
      screen.getByRole('button', { name: 'AssetsPage:viewer.publish' }),
    ).toBeEnabled()
    expect(
      document.getElementById('asset-publish-note')?.closest('[data-open]'),
    ).toHaveAttribute('data-open', 'false')
  })

  it('删除先弹居中小弹窗，确认了才删', async () => {
    const { onDeleted } = renderViewer(images[0])

    await pickFromMore('AssetsPage:detailDelete')
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog).toHaveTextContent('AssetsPage:deleteTitle')
    expect(dialog).toHaveTextContent('Feedback:deleteDialog.irreversible')
    expect(onDeleted).not.toHaveBeenCalled()

    fireEvent.click(
      within(dialog).getByRole('button', {
        name: 'Feedback:deleteDialog.confirm',
      }),
    )
    expect(onDeleted).toHaveBeenCalledWith('a')
  })

  it('私密作品点「复制链接」：先给公开的两项，不把打不开的地址写进剪贴板', async () => {
    const writeText = vi.fn(async () => {})
    renderViewer(image('p', { isPublic: false }))
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    })

    await pickFromMore('AssetsPage:detailCopyLink')
    expect(
      await screen.findByText('AssetsPage:detailShareNeedsPublic'),
    ).toBeInTheDocument()
    expect(
      screen.getAllByRole('menuitemradio').map((item) => item.textContent),
    ).toEqual([
      'AssetsPage:detailPublishScopeAsset',
      'AssetsPage:detailPublishScopeAssetAndPrompt',
    ])
    expect(writeText).not.toHaveBeenCalled()
  })

  it('公开的作品点「复制链接」：写进去的是画廊里的公开地址', async () => {
    const writeText = vi.fn(async () => {})
    renderViewer(image('p', { isPublic: true }))
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    })

    await pickFromMore('AssetsPage:detailCopyLink')
    expect(writeText).toHaveBeenCalledWith(
      `${window.location.origin}/zh/gallery/p`,
    )
  })

  it('has no rail or arrows for a video, and brings its analysis panel', () => {
    renderViewer(
      image('v', {
        outputType: 'VIDEO',
        url: 'https://cdn.test.com/clip.mp4',
        mimeType: 'video/mp4',
      }),
    )

    expect(
      screen.queryByRole('button', { name: 'AssetsPage:detailNextImage' }),
    ).not.toBeInTheDocument()
    expect(screen.getByText('VideoAnalysis:title')).toBeInTheDocument()
  })
})
