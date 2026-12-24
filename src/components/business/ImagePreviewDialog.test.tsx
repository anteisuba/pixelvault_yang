import { fireEvent, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { renderWithApp } from '@/test/app-harness'

import { ImagePreviewDialog } from './ImagePreviewDialog'
import { ThirdPartyImage } from './ThirdPartyImage'

const URL = 'https://cdn.donmai.us/sample/sample-1.jpg'
const SMALL = 'https://cdn.donmai.us/360x360/1.jpg'

/** 页面上那张缩略图：第一个地址取不到，换了下一个才读出来。 */
function loadThumb(thumb: HTMLImageElement) {
  const first = thumb.src
  fireEvent.error(thumb)
  expect(thumb.src).not.toBe(first)
  Object.defineProperty(thumb, 'naturalWidth', { value: 850 })
  Object.defineProperty(thumb, 'naturalHeight', { value: 1200 })
}

function preview(thumbUrl: string, open: boolean) {
  return (
    <>
      <ThirdPartyImage src={thumbUrl} fallback={SMALL} alt="缩略图" />
      <ImagePreviewDialog
        images={[
          { url: URL, alt: '样图', thirdParty: true, fallbackUrl: SMALL },
        ]}
        openIndex={open ? 0 : null}
        onClose={() => {}}
      />
    </>
  )
}

function openPreview(thumbUrl: string) {
  const { rerender } = renderWithApp(preview(thumbUrl, false))
  loadThumb(screen.getByRole<HTMLImageElement>('img', { name: '缩略图' }))
  rerender(preview(thumbUrl, true))
  return screen.getByRole('img', { name: '样图' })
}

describe('ImagePreviewDialog · 先占好图的尺寸', () => {
  it('大图还在从第一个地址试起，就按页面上那张的比例占位', () => {
    expect(openPreview(URL).style.aspectRatio).toBe('850 / 1200')
  })

  it('页面上那张不是同一张图：不占，图读出来是多大就多大', () => {
    expect(
      openPreview('https://cdn.donmai.us/sample/sample-2.jpg').style
        .aspectRatio,
    ).toBe('')
  })
})
