import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { CivitaiLoraLibraryItem } from '@/types'

import { LoraLibraryRowDetail } from './LoraLibraryRowDetail'

vi.mock('next-intl', () => ({
  useTranslations: (namespace: string) => {
    const t = (key: string, values?: Record<string, unknown>) =>
      values
        ? `${namespace}:${key}:${Object.values(values).join(',')}`
        : `${namespace}:${key}`
    return t
  },
  // 数字跟着界面语言走，不跟浏览器：这里只认它交给格式化的那个数。
  useFormatter: () => ({ number: (value: number) => `formatted:${value}` }),
}))

// 真 useCivitaiModelDescription；只假它问的那一跳（问不到 = 没有简介）。
vi.mock('@/lib/api-client/lora-assets', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api-client/lora-assets')>()),
  fetchCivitaiModelDescriptionAPI: vi.fn(async () => ({
    success: false,
    error: 'offline',
  })),
}))

afterEach(cleanup)

describe('LoraLibraryRowDetail — civitai branch', () => {
  it('draws a different bookmark once favorited, not just a different colour', () => {
    const item = {
      id: 'civitai:7:2',
      name: 'Roccia',
      baseModelFamily: 'Illustrious',
      triggerWord: 'roccia',
      triggerSource: 'official',
      modelId: 7,
      modelPageUrl: 'https://civitai.com/models/7',
      coverImageUrl: null,
      creatorName: 'yuki',
      downloadCount: 8100,
      thumbsUpCount: 1200,
      allowCommercialUse: [],
    } as unknown as CivitaiLoraLibraryItem
    const bookmark = (isFavorited: boolean) => {
      render(
        <LoraLibraryRowDetail
          source="civitai"
          item={item}
          isFavorited={isFavorited}
          onUse={vi.fn()}
          onFavorite={vi.fn()}
          sampleImages={[]}
          onSampleClick={vi.fn()}
          onPreviewCover={vi.fn()}
        />,
      )
      expect(screen.getByText('formatted:8100')).toBeInTheDocument()
      const svg = screen
        .getByRole('button', {
          name: isFavorited
            ? 'LoraWorkbench:unfavorite'
            : 'LoraWorkbench:favorite',
        })
        .querySelector('svg')!.innerHTML
      cleanup()
      return svg
    }
    expect(bookmark(true)).not.toBe(bookmark(false))
  })
})
