import { fireEvent, render, screen } from '@testing-library/react'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import type { useImageUpload } from '@/hooks/use-image-upload'

import { LoraReferenceImageCards } from './LoraReferenceImageCards'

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

async function openPicker(referenceImages: string[]) {
  render(
    <LoraReferenceImageCards
      imageUpload={makeImageUpload(referenceImages)}
      strength={0.7}
      onStrengthChange={vi.fn()}
      strengthConfig={STRENGTH}
    />,
  )
  fireEvent.click(
    screen.getByRole('button', { name: 'ImageChip:referenceLabel' }),
  )
  await screen.findByText('ImageChip:recentAssetsEmpty')
}

describe('LoraReferenceImageCards', () => {
  it('没挂参考图：弹层里只有加图的路子，不给无效的强度', async () => {
    await openPicker([])

    expect(
      screen.getByRole('button', { name: 'ImageChip:openLibrary' }),
    ).toBeInTheDocument()
    expect(
      screen.queryByText('ImageChip:referenceStrength'),
    ).not.toBeInTheDocument()
  })

  it('挂了参考图：弹层里多一条参考强度', async () => {
    await openPicker(['https://example.com/a.png'])

    expect(screen.getByText('ImageChip:referenceStrength')).toBeInTheDocument()
    expect(screen.getByText('0.70')).toBeInTheDocument()
  })
})
