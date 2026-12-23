import { fireEvent, screen } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { describe, expect, it, vi } from 'vitest'

import { message, renderWithApp } from '@/test/app-harness'

import { PolaroidCard } from './PolaroidCard'

vi.mock('next/image', () => ({
  default: ({ src, alt }: { src: string; alt: string }) => (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={src} alt={alt} />
  ),
}))

type Work = ComponentProps<typeof PolaroidCard>['generation']

const WORK = {
  id: 'g1',
  url: 'https://cdn.test.com/a.png',
  mimeType: 'image/png',
  outputType: 'IMAGE',
  prompt: 'p',
  model: 'm',
  createdAt: new Date('2026-09-28'),
  width: 100,
  height: 100,
  likeCount: 0,
  isLiked: false,
  isFeatured: false,
  isPromptPublic: false,
} as unknown as Work

const T = (key: string) => message(key, 'en')

const renderCard = (overrides: Partial<Work> = {}) =>
  renderWithApp(
    <PolaroidCard
      generation={{ ...WORK, ...overrides }}
      totalImages={1}
      isOwnProfile
      onLike={vi.fn()}
      onPin={vi.fn()}
    />,
    { locale: 'en' },
  )

const openCard = () =>
  fireEvent.click(
    screen.getByRole('button', {
      name: new RegExp(T('CreatorProfile.imageBy')),
    }),
  )

describe('PolaroidCard', () => {
  it('放大后收藏与置顶说得出开没开', () => {
    const { unmount } = renderCard({ isLiked: true, isFeatured: true })
    openCard()
    expect(
      screen.getByRole('button', { name: T('GalleryCard.unlike') }),
    ).toHaveAttribute('aria-pressed', 'true')
    expect(
      screen.getByRole('button', { name: T('CreatorProfile.unpin') }),
    ).toHaveAttribute('aria-pressed', 'true')
    unmount()

    renderCard()
    openCard()
    expect(
      screen.getByRole('button', { name: T('GalleryCard.like') }),
    ).toHaveAttribute('aria-pressed', 'false')
  })

  it('声音与 3D 不拿文件地址当图片', () => {
    const { container, unmount } = renderCard({
      outputType: 'AUDIO',
      url: 'https://cdn.test.com/a.mp3',
      mimeType: 'audio/mpeg',
    })
    expect(container.querySelector('img')).toBeNull()
    openCard()
    expect(document.querySelector('audio')).toHaveAttribute(
      'src',
      'https://cdn.test.com/a.mp3',
    )
    unmount()

    const model = renderCard({
      outputType: 'MODEL_3D',
      url: 'https://cdn.test.com/a.glb',
      modelUrl: 'https://cdn.test.com/a.glb',
      mimeType: 'model/gltf-binary',
    })
    expect(model.container.querySelector('img')).toBeNull()
  })
})
