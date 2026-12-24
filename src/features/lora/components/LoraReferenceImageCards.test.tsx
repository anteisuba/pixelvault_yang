import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import type { useImageUpload } from '@/hooks/use-image-upload'

import {
  LoraReferenceImageCards,
  LoraReferenceRows,
} from './LoraReferenceImageCards'

// 弹层、素材库选择器都是真的，只把「最近素材」那一次取数换掉。
vi.mock('next-intl', () => ({
  useTranslations: () => (key: string) => `ImageChip:${key}`,
}))
vi.mock('@/i18n/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
}))
vi.mock('@/lib/api-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api-client')>()),
  fetchGalleryImages: vi.fn().mockResolvedValue({
    success: true,
    data: { generations: [] },
  }),
}))

const STRENGTH = { min: 0.01, max: 0.99, step: 0.01, default: 0.7 }

function makeImageUpload(
  referenceImages: string[],
): ReturnType<typeof useImageUpload> {
  return {
    referenceImage: referenceImages[0],
    referenceImages,
    referenceEntries: referenceImages.map((url) => ({
      url,
      disabledReason: null,
    })),
    setReferenceImage: vi.fn(),
    addReferenceImage: vi.fn(),
    removeReferenceImage: vi.fn(),
    clearAllImages: vi.fn(),
    addFromUrl: vi.fn(),
    setMaxImages: vi.fn(),
    isDragging: false,
    setIsDragging: vi.fn(),
    fileInputRef: { current: null },
    handleFileChange: vi.fn(),
    handleDrop: vi.fn(),
    handleDragEnter: vi.fn(),
    handleDragOver: vi.fn(),
    handleDragLeave: vi.fn(),
    openFilePicker: vi.fn(),
    handleInputChange: vi.fn(),
    clearImage: vi.fn(),
    isUploading: false,
  } as unknown as ReturnType<typeof useImageUpload>
}

// jsdom 没有 ResizeObserver，强度滑杆（Radix Slider）挂上时要用。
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

const SETTINGS = {
  strength: 0.7,
  onStrengthChange: vi.fn(),
  strengthConfig: STRENGTH,
}

describe('LoraReferenceImageCards · 挑图', () => {
  const open = async (
    props: Partial<Parameters<typeof LoraReferenceImageCards>[0]>,
  ) => {
    render(
      <LoraReferenceImageCards
        imageUpload={makeImageUpload(['https://example.com/a.png'])}
        {...props}
      />,
    )
    fireEvent.click(
      screen.getByRole('button', { name: 'ImageChip:referenceLabel' }),
    )
    await screen.findByText('ImageChip:recentAssetsEmpty')
  }

  it('桌面：弹层里只有加图的路子，强度在挂上的那一行里调', async () => {
    await open({})
    expect(
      screen.getByRole('button', { name: 'ImageChip:openLibrary' }),
    ).toBeInTheDocument()
    expect(screen.queryByText('ImageChip:referenceStrength')).toBeNull()
  })

  it('手机：挂了图，挑图页顶上带着强度；没挂就不给', async () => {
    await open({ settings: SETTINGS })
    expect(screen.getByText('ImageChip:referenceStrength')).toBeInTheDocument()
    expect(screen.getByText('0.70')).toBeInTheDocument()
    cleanup()
    await open({ settings: SETTINGS, imageUpload: makeImageUpload([]) })
    expect(screen.queryByText('ImageChip:referenceStrength')).toBeNull()
  })
})

describe('LoraReferenceRows', () => {
  const upload = (
    entries: { url: string; disabledReason: string | null }[],
    patch = {},
  ) =>
    ({
      ...makeImageUpload([]),
      referenceEntries: entries,
      ...patch,
    }) as unknown as ReturnType<typeof useImageUpload>

  it('一张一行：写着强度，刚挂上的自己展开；用不上的说明原因、不给调', () => {
    const removeReferenceImage = vi.fn()
    render(
      <LoraReferenceRows
        {...SETTINGS}
        imageUpload={upload(
          [
            { url: 'https://example.com/a.png', disabledReason: null },
            { url: 'https://example.com/b.png', disabledReason: 'over_limit' },
          ],
          { removeReferenceImage },
        )}
      />,
    )
    const rows = screen.getAllByTestId('lora-reference-row')
    expect(rows).toHaveLength(2)
    expect(rows[0]).toHaveTextContent('0.70')
    expect(rows[1]).toHaveTextContent('ImageChip:disabledOverLimit')
    expect(rows[1]).not.toHaveTextContent('0.70')

    fireEvent.click(
      screen.getAllByRole('button', {
        name: 'ImageChip:removeReferenceImage',
      })[1]!,
    )
    expect(removeReferenceImage).toHaveBeenCalledWith(1)
  })

  it('还在传：那一行下面写着上传中', () => {
    render(
      <LoraReferenceRows
        {...SETTINGS}
        imageUpload={upload([], { isUploading: true })}
      />,
    )
    expect(screen.getByRole('status')).toHaveTextContent('ImageChip:uploading')
  })
})
