import { fireEvent, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { SharedWork } from '@/components/business/viewer/SharedWork'
import { message, renderWithApp } from '@/test/app-harness'
import type { GenerationRecord } from '@/types'

const auth = vi.hoisted(() => ({ isLoaded: true, isSignedIn: false }))
const downloadRemoteAsset = vi.hoisted(() => vi.fn())
const fetchFile = vi.fn()

vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/navigation')>()),
  useRouter: () => ({ push: vi.fn() }),
}))
vi.mock('@clerk/nextjs', () => ({ useAuth: () => auth }))
vi.mock('@/lib/api-client', () => ({
  downloadRemoteAsset,
  batchGetLikesAPI: vi
    .fn()
    .mockResolvedValue({ success: true, data: { likedIds: [] } }),
  setLikeAPI: vi.fn(),
}))

const T = (key: string) => message(key, 'en')

const WORK = {
  id: 'gen_shared_001',
  url: 'https://r2.example.com/w.png',
  mimeType: 'image/png',
  outputType: 'IMAGE',
  status: 'COMPLETED',
  width: 1024,
  height: 768,
  prompt: 'a lighthouse at dusk',
  negativePrompt: null,
  model: 'flux-dev',
  provider: 'huggingface',
  requestCount: 1,
  isPublic: true,
  isPromptPublic: true,
  createdAt: new Date('2026-01-15T00:00:00.000Z'),
  creator: { username: 'alice', displayName: 'Alice W.', avatarUrl: null },
} as unknown as GenerationRecord

const renderWork = (overrides: Partial<GenerationRecord> = {}) =>
  renderWithApp(
    <SharedWork
      generation={{ ...WORK, ...overrides }}
      headline="a lighthouse · Flux"
      alt="a lighthouse at dusk"
    />,
    { locale: 'en' },
  )

describe('SharedWork', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    auth.isSignedIn = false
    fetchFile.mockRejectedValue(new TypeError('offline'))
    vi.stubGlobal('fetch', fetchFile)
  })

  it('摆出作品、作者与做同款', () => {
    renderWork()
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
      'a lighthouse · Flux',
    )
    expect(
      screen.getByRole('img', { name: 'a lighthouse at dusk' }),
    ).toHaveAttribute('src', WORK.url)
    expect(screen.getByText('Alice W.').closest('a')).toHaveAttribute(
      'href',
      '/en/u/alice',
    )
    expect(
      screen.getByRole('link', { name: T('GalleryPage.viewer.remix') }),
    ).toHaveAttribute('href', expect.stringContaining('remix=gen_shared_001'))
  })

  it('作者没公开提示词：只说一句，没有做同款', () => {
    renderWork({ isPromptPublic: false, prompt: '' })
    expect(
      screen.getByText(T('GalleryPage.viewer.promptPrivate')),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('link', { name: T('GalleryPage.viewer.remix') }),
    ).not.toBeInTheDocument()
  })

  it('没登录也能下载，不经过要登录的接口', async () => {
    // 取不到字节（跨域被拦）也要存得下来：退到链接。
    const saved: string[] = []
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(function (this: HTMLAnchorElement) {
        saved.push(`${this.href} ${this.download}`)
      })
    renderWork()
    fireEvent.click(
      screen.getByRole('button', { name: T('ImageDetail.download') }),
    )
    await waitFor(() =>
      expect(saved).toEqual([`${WORK.url} antei-gen_shar.png`]),
    )
    expect(downloadRemoteAsset).not.toHaveBeenCalled()
    click.mockRestore()
  })

  it('登录了走下载接口', async () => {
    auth.isSignedIn = true
    downloadRemoteAsset.mockResolvedValue({ success: true })
    renderWork()
    fireEvent.click(
      screen.getByRole('button', { name: T('ImageDetail.download') }),
    )
    await waitFor(() => expect(downloadRemoteAsset).toHaveBeenCalled())
    expect(fetchFile).not.toHaveBeenCalled()
  })

  it('音频放播放器，不当图片摆', () => {
    renderWork({
      outputType: 'AUDIO',
      url: 'https://r2.example.com/a.mp3',
      mimeType: 'audio/mpeg',
      width: 0,
      height: 0,
    })
    expect(document.querySelector('audio')).toHaveAttribute(
      'src',
      'https://r2.example.com/a.mp3',
    )
    expect(screen.queryByRole('img')).not.toBeInTheDocument()
  })
})
