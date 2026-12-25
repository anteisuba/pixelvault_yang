import { fireEvent, render, screen } from '@testing-library/react'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import type { useImageUpload } from '@/hooks/use-image-upload'

import { LoraReferenceRows } from './LoraReferenceRows'

vi.mock('next-intl', () => ({
  useTranslations: () => (key: string) => `ImageChip:${key}`,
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
    uploadingCount: 0,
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
  autoOpen: true,
  className: '-mb-3',
  strength: 0.7,
  onStrengthChange: vi.fn(),
  strengthConfig: STRENGTH,
}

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

  it('手机：刚挂上的不自己展开，点开才出强度滑杆', () => {
    const one = upload([
      { url: 'https://example.com/a.png', disabledReason: null },
    ])
    const { rerender } = render(
      <LoraReferenceRows
        {...SETTINGS}
        autoOpen={false}
        imageUpload={upload([])}
      />,
    )
    rerender(
      <LoraReferenceRows {...SETTINGS} autoOpen={false} imageUpload={one} />,
    )
    const row = () => screen.getByRole('button', { expanded: false })
    expect(row()).toHaveTextContent('0.70')
    fireEvent.click(row())
    expect(screen.getByRole('button', { expanded: true })).toBeInTheDocument()
  })

  it('还在传：占住要落的那一行，写着上传中', () => {
    render(
      <LoraReferenceRows
        {...SETTINGS}
        imageUpload={upload([], { uploadingCount: 1 })}
      />,
    )
    expect(screen.getByRole('status')).toHaveTextContent('ImageChip:uploading')
  })
})
