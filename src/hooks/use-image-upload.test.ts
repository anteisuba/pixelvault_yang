// @vitest-environment jsdom
/**
 * 真 hook + 真上传前压图（`prepareImageUpload` / `compressImageToLimit`）；只假网络（api-client）。
 * 测试里的图都很小，压图那一步直接放行原文件；大 GIF 压不了，正好走「传不了」那条。
 */
import { act, renderHook } from '@testing-library/react'
import { describe, expect, it, vi, beforeEach } from 'vitest'

import { FAKE_GENERATION } from '@/test/api-helpers'

vi.mock('next-intl', () => ({
  useTranslations: () => (key: string) => key,
}))

const toastError = vi.hoisted(() => vi.fn())
vi.mock('sonner', () => ({
  toast: {
    error: toastError,
    success: vi.fn(),
    loading: vi.fn(),
    dismiss: vi.fn(),
  },
}))

vi.mock('@/lib/api-client', () => ({
  uploadImageFileAPI: vi.fn(),
}))

import { useImageUpload } from '@/hooks/use-image-upload'
import { uploadImageFileAPI } from '@/lib/api-client'

const mockUpload = vi.mocked(uploadImageFileAPI)

describe('useImageUpload', () => {
  describe('initial state', () => {
    it('starts empty', () => {
      const { result } = renderHook(() => useImageUpload())
      expect(result.current.referenceImages).toEqual([])
      expect(result.current.referenceEntries).toEqual([])
      expect(result.current.referenceImage).toBeUndefined()
    })

    it('treats unconfigured cap as unlimited so the first add lands enabled', () => {
      const { result } = renderHook(() => useImageUpload())
      act(() => {
        result.current.addReferenceImage('a.png')
      })
      expect(result.current.referenceImages).toEqual(['a.png'])
      expect(result.current.referenceEntries[0]?.disabledReason).toBeNull()
    })
  })

  describe('add + remove (multi-image mode)', () => {
    it('notifies the prompt binding on removal and clear, but preserves it for in-place edits', () => {
      const onReferencesRemoved = vi.fn()
      const { result } = renderHook(() =>
        useImageUpload({ onReferencesRemoved }),
      )
      act(() => result.current.addReferenceImage('a'))
      act(() => result.current.addReferenceImage('b'))
      act(() => result.current.replaceReferenceImage(1, 'edited-b'))
      expect(onReferencesRemoved).not.toHaveBeenCalled()
      act(() => result.current.removeReferenceImage(8))
      expect(onReferencesRemoved).not.toHaveBeenCalled()
      act(() => result.current.removeReferenceImage(0))
      expect(onReferencesRemoved).toHaveBeenLastCalledWith(0)
      expect(result.current.referenceImages).toEqual(['edited-b'])
      act(() => result.current.clearAllImages())
      expect(onReferencesRemoved).toHaveBeenLastCalledWith()
    })

    it('deduplicates shared inputs and retains excess images as disabled instead of dropping them', () => {
      const { result } = renderHook(() => useImageUpload())
      act(() => result.current.setMaxImages(1))
      act(() => {
        result.current.addReferenceImage('a')
        result.current.addReferenceImage('a')
        result.current.addReferenceImage('b')
      })
      expect(result.current.referenceEntries).toEqual([
        { url: 'a', disabledReason: null },
        { url: 'b', disabledReason: 'over_limit' },
      ])
      expect(result.current.referenceImages).toEqual(['a'])
      act(() => result.current.setMaxImages(2))
      expect(result.current.referenceImages).toEqual(['a', 'b'])
    })

    it('appends entries up to the configured max', () => {
      const { result } = renderHook(() => useImageUpload())
      act(() => result.current.setMaxImages(3))
      act(() => result.current.addReferenceImage('a'))
      act(() => result.current.addReferenceImage('b'))
      act(() => result.current.addReferenceImage('c'))
      expect(result.current.referenceImages).toEqual(['a', 'b', 'c'])
    })

    // ⚠ 编辑参考图的落点：owner 2026-08-18 定「就地替换该槽位」。守的是
    // **位置不动** —— 先删后加会把它挪到队尾，槽满时还会被判 over_limit，
    // 于是「改好这张再拿去生成」就变成了「改好的那张不参与生成」。
    it('replaces a slot in place, keeping its position and enabled state', () => {
      const { result } = renderHook(() => useImageUpload())
      act(() => result.current.setMaxImages(3))
      act(() => result.current.addReferenceImage('a'))
      act(() => result.current.addReferenceImage('b'))
      act(() => result.current.addReferenceImage('c'))
      act(() => result.current.setMaxImages(2))

      act(() => result.current.replaceReferenceImage(0, 'a-edited'))

      expect(result.current.referenceEntries.map((e) => e.url)).toEqual([
        'a-edited',
        'b',
        'c',
      ])
      // 仍然是第 0 槽、仍然启用，所以仍然进 referenceImages
      expect(result.current.referenceImages).toEqual(['a-edited', 'b'])
      expect(result.current.referenceEntries[0]?.disabledReason).toBeNull()
      // 超限那条不受影响
      expect(result.current.referenceEntries[2]?.disabledReason).toBe(
        'over_limit',
      )
    })

    it('ignores out-of-range slots and no-op replacements', () => {
      const { result } = renderHook(() => useImageUpload())
      act(() => result.current.setMaxImages(2))
      act(() => result.current.addReferenceImage('a'))
      const before = result.current.referenceEntries

      act(() => result.current.replaceReferenceImage(5, 'x'))
      act(() => result.current.replaceReferenceImage(-1, 'x'))
      act(() => result.current.replaceReferenceImage(0, 'a'))

      expect(result.current.referenceEntries).toBe(before)
    })

    it('keeps new entries disabled once the configured max is full', () => {
      const { result } = renderHook(() => useImageUpload())
      act(() => result.current.setMaxImages(2))
      act(() => result.current.addReferenceImage('a'))
      act(() => result.current.addReferenceImage('b'))
      act(() => result.current.addReferenceImage('c'))
      expect(result.current.referenceImages).toEqual(['a', 'b'])
      expect(result.current.referenceEntries).toHaveLength(3)
      expect(result.current.referenceEntries[2].disabledReason).toBe(
        'over_limit',
      )
    })

    it('removeReferenceImage uses the entries index and shifts disabled flags', () => {
      const { result } = renderHook(() => useImageUpload())
      act(() => result.current.setMaxImages(4))
      act(() => result.current.addReferenceImage('a'))
      act(() => result.current.addReferenceImage('b'))
      act(() => result.current.addReferenceImage('c'))
      // Tighten cap so c becomes over_limit
      act(() => result.current.setMaxImages(2))
      expect(result.current.referenceImages).toEqual(['a', 'b'])
      // Remove b → c should graduate to enabled
      act(() => result.current.removeReferenceImage(1))
      expect(result.current.referenceImages).toEqual(['a', 'c'])
      expect(result.current.referenceEntries.map((e) => e.url)).toEqual([
        'a',
        'c',
      ])
    })
  })

  describe('single-image mode (max=1)', () => {
    it('retains another reference without replacing the active single image', () => {
      const { result } = renderHook(() => useImageUpload())
      act(() => result.current.setMaxImages(1))
      act(() => result.current.addReferenceImage('a'))
      act(() => result.current.addReferenceImage('b'))
      expect(result.current.referenceImages).toEqual(['a'])
      expect(result.current.referenceEntries).toHaveLength(2)
      expect(result.current.referenceEntries[1].disabledReason).toBe(
        'over_limit',
      )
    })
  })

  describe('preservation on model switch', () => {
    it('preserves over-limit entries when narrowing the cap', () => {
      const { result } = renderHook(() => useImageUpload())
      act(() => result.current.setMaxImages(4))
      act(() => result.current.addReferenceImage('a'))
      act(() => result.current.addReferenceImage('b'))
      act(() => result.current.addReferenceImage('c'))
      act(() => result.current.addReferenceImage('d'))
      // Switch to a model that only accepts 2
      act(() => result.current.setMaxImages(2))
      // referenceImages drops to the enabled prefix
      expect(result.current.referenceImages).toEqual(['a', 'b'])
      // ...but the full state stays, with c/d flagged
      expect(
        result.current.referenceEntries.map((e) => e.disabledReason),
      ).toEqual([null, null, 'over_limit', 'over_limit'])
    })

    it('restores entries when the cap widens again', () => {
      const { result } = renderHook(() => useImageUpload())
      act(() => result.current.setMaxImages(4))
      act(() => result.current.addReferenceImage('a'))
      act(() => result.current.addReferenceImage('b'))
      act(() => result.current.addReferenceImage('c'))
      act(() => result.current.setMaxImages(2))
      // Switch back to a higher-capacity model
      act(() => result.current.setMaxImages(4))
      expect(result.current.referenceImages).toEqual(['a', 'b', 'c'])
      expect(
        result.current.referenceEntries.every((e) => e.disabledReason === null),
      ).toBe(true)
    })

    it('flips all entries to unsupported when the model accepts none', () => {
      const { result } = renderHook(() => useImageUpload())
      act(() => result.current.setMaxImages(4))
      act(() => result.current.addReferenceImage('a'))
      act(() => result.current.addReferenceImage('b'))
      act(() => result.current.setMaxImages(0))
      expect(result.current.referenceImages).toEqual([])
      expect(
        result.current.referenceEntries.every(
          (e) => e.disabledReason === 'unsupported',
        ),
      ).toBe(true)
    })

    it('keeps new adds unsupported while in unsupported mode', () => {
      const { result } = renderHook(() => useImageUpload())
      act(() => result.current.setMaxImages(0))
      act(() => result.current.addReferenceImage('a'))
      expect(result.current.referenceImages).toEqual([])
      expect(result.current.referenceEntries).toHaveLength(1)
      expect(result.current.referenceEntries[0]?.disabledReason).toBe(
        'unsupported',
      )

      act(() => result.current.setMaxImages(1))
      expect(result.current.referenceImages).toEqual(['a'])
    })

    it('does not churn state when setMaxImages is a no-op', () => {
      const { result } = renderHook(() => useImageUpload())
      act(() => result.current.setMaxImages(4))
      act(() => result.current.addReferenceImage('a'))
      const before = result.current.referenceEntries
      act(() => result.current.setMaxImages(4))
      // Same array reference proves we short-circuited.
      expect(result.current.referenceEntries).toBe(before)
    })
  })

  describe('legacy helpers', () => {
    it('setReferenceImage replaces the list with a single entry', () => {
      const { result } = renderHook(() => useImageUpload())
      act(() => result.current.setMaxImages(4))
      act(() => result.current.addReferenceImage('a'))
      act(() => result.current.addReferenceImage('b'))
      act(() => result.current.setReferenceImage('c'))
      expect(result.current.referenceImages).toEqual(['c'])
    })

    it('setReferenceImage(undefined) clears all', () => {
      const { result } = renderHook(() => useImageUpload())
      act(() => result.current.addReferenceImage('a'))
      act(() => result.current.setReferenceImage(undefined))
      expect(result.current.referenceEntries).toEqual([])
    })

    it('clearAllImages empties the entries', () => {
      const { result } = renderHook(() => useImageUpload())
      act(() => result.current.setMaxImages(4))
      act(() => result.current.addReferenceImage('a'))
      act(() => result.current.addReferenceImage('b'))
      act(() => result.current.clearAllImages())
      expect(result.current.referenceEntries).toEqual([])
    })

    it('addFromUrl is just addReferenceImage', async () => {
      const { result } = renderHook(() => useImageUpload())
      act(() => result.current.setMaxImages(4))
      await act(async () => {
        await result.current.addFromUrl('https://cdn.example.com/x.jpg')
      })
      expect(result.current.referenceImages).toEqual([
        'https://cdn.example.com/x.jpg',
      ])
    })
  })

  describe('local file upload (R2)', () => {
    beforeEach(() => {
      vi.clearAllMocks()
    })

    const imageFile = () => new File(['x'], 'photo.png', { type: 'image/png' })

    it.each([true, false])(
      'keeps feedback active until upload settles (success=%s)',
      async (success) => {
        let finish!: () => void
        mockUpload.mockImplementation(
          () =>
            new Promise((resolve) => {
              finish = () =>
                resolve(
                  success
                    ? { success: true, data: { generation: FAKE_GENERATION } }
                    : { success: false, error: 'boom' },
                )
            }),
        )
        const { result } = renderHook(() => useImageUpload())
        let pending!: Promise<void>
        await act(async () => {
          pending = result.current.handleFileChange(imageFile())
        })
        expect(result.current.isUploading).toBe(true)
        expect(result.current.referenceImages).toEqual([])
        await act(async () => {
          finish()
          await pending
        })
        expect(result.current.isUploading).toBe(false)
      },
    )

    it.each(['user-a:image-tags', 'user-b:image-natural'])(
      '不把旧上传写进切换后的 %s',
      async (nextScope) => {
        let resolveUpload!: (
          value: Awaited<ReturnType<typeof uploadImageFileAPI>>,
        ) => void
        mockUpload.mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              resolveUpload = resolve
            }),
        )
        const file = new File(['image'], 'test.png', { type: 'image/png' })
        const view = renderHook(
          ({ scope }) => useImageUpload({ scopeKey: scope }),
          { initialProps: { scope: 'user-a:image-natural' } },
        )
        let upload!: Promise<void>
        await act(async () => {
          upload = view.result.current.handleFileChange(file)
        })
        expect(view.result.current.isUploading).toBe(true)
        view.rerender({ scope: nextScope })
        expect(view.result.current.isUploading).toBe(false)
        await act(async () => {
          resolveUpload({
            success: true,
            data: {
              generation: {
                ...FAKE_GENERATION,
                url: 'https://example.com/old.png',
              },
            },
          })
          await upload
        })
        expect(view.result.current.referenceImages).toEqual([])
      },
    )

    describe.each(['drop', 'picker'] as const)('%s batch', (entry) => {
      it.each(['user-a:image-tags', 'user-b:image-natural'])(
        'stops the remaining files after switching to %s',
        async (nextScope) => {
          let resolveUpload!: (
            value: Awaited<ReturnType<typeof uploadImageFileAPI>>,
          ) => void
          mockUpload
            .mockImplementationOnce(
              () =>
                new Promise((resolve) => {
                  resolveUpload = resolve
                }),
            )
            .mockResolvedValue({
              success: true,
              data: { generation: FAKE_GENERATION },
            })
          const files = [imageFile(), imageFile()]
          const view = renderHook(
            ({ scope }) => useImageUpload({ scopeKey: scope }),
            { initialProps: { scope: 'user-a:image-natural' } },
          )
          let upload!: Promise<void>
          await act(async () => {
            upload =
              entry === 'drop'
                ? view.result.current.handleDrop({
                    preventDefault: vi.fn(),
                    dataTransfer: { types: [], files },
                  } as unknown as React.DragEvent<HTMLDivElement>)
                : view.result.current.handleInputChange({
                    target: { files },
                  } as unknown as React.ChangeEvent<HTMLInputElement>)
          })
          expect(view.result.current.isUploading).toBe(true)
          view.rerender({ scope: nextScope })
          act(() => view.result.current.addReferenceImage('new-scope.png'))
          expect(view.result.current.isUploading).toBe(false)
          await act(async () => {
            resolveUpload({
              success: true,
              data: { generation: FAKE_GENERATION },
            })
            await upload
          })
          expect(mockUpload).toHaveBeenCalledTimes(1)
          expect(view.result.current.referenceImages).toEqual(['new-scope.png'])
          expect(view.result.current.isUploading).toBe(false)
        },
      )
    })

    it('ignores a saved single-file callback after leaving and returning to its scope', async () => {
      mockUpload.mockResolvedValue({
        success: true,
        data: { generation: FAKE_GENERATION },
      })
      const view = renderHook(
        ({ scope }) => useImageUpload({ scopeKey: scope }),
        { initialProps: { scope: 'user-a:image-natural' } },
      )
      const staleUpload = view.result.current.handleFileChange
      view.rerender({ scope: 'user-a:image-tags' })
      view.rerender({ scope: 'user-a:image-natural' })
      await act(async () => {
        await staleUpload(imageFile())
      })
      expect(mockUpload).not.toHaveBeenCalled()
      expect(view.result.current.referenceImages).toEqual([])
      expect(view.result.current.isUploading).toBe(false)
    })

    it('一次选几张：每张占一格转圈，传完一张少一格；放不下的不传、说一声', async () => {
      const finish: (() => void)[] = []
      mockUpload.mockImplementation(
        () =>
          new Promise((resolve) => {
            const index = finish.length
            finish.push(() =>
              resolve({
                success: true,
                data: {
                  generation: {
                    ...FAKE_GENERATION,
                    url: `https://cdn/r2/${index}.png`,
                  },
                },
              }),
            )
          }),
      )
      const { result } = renderHook(() => useImageUpload())
      act(() => {
        result.current.setMaxImages(3)
        result.current.addReferenceImage('held.png')
      })
      let pending!: Promise<void>
      await act(async () => {
        pending = result.current.uploadFiles([
          imageFile(),
          imageFile(),
          imageFile(),
        ])
      })
      expect(result.current.uploadingCount).toBe(2)
      expect(toastError).toHaveBeenCalledWith('limitReached')

      // 还在路上的也占名额：这时再加就放不下了。
      await act(async () => {
        await result.current.uploadFiles([imageFile()])
      })
      expect(result.current.uploadingCount).toBe(2)

      await act(async () => finish[0]!())
      expect(result.current.uploadingCount).toBe(1)
      await act(async () => {
        finish[1]!()
        await pending
      })
      expect(result.current.uploadingCount).toBe(0)
      expect(mockUpload).toHaveBeenCalledTimes(2)
      expect(result.current.referenceImages).toEqual([
        'held.png',
        'https://cdn/r2/0.png',
        'https://cdn/r2/1.png',
      ])
    })

    it('uploads to R2 and stores the url — never inline base64', async () => {
      mockUpload.mockResolvedValue({
        success: true,
        data: {
          generation: { ...FAKE_GENERATION, url: 'https://cdn/r2/photo.png' },
        },
      })

      const { result } = renderHook(() => useImageUpload())
      await act(async () => {
        await result.current.handleFileChange(imageFile())
      })

      expect(mockUpload).toHaveBeenCalledTimes(1)
      expect(result.current.referenceImages).toEqual([
        'https://cdn/r2/photo.png',
      ])
      // The reference is an R2 url, never a multi-MB inline base64 data URL.
      expect(result.current.referenceImages[0]).not.toMatch(/^data:/)
    })

    it('adds no reference when the R2 upload fails', async () => {
      mockUpload.mockResolvedValue({ success: false, error: 'boom' })

      const { result } = renderHook(() => useImageUpload())
      await act(async () => {
        await result.current.handleFileChange(imageFile())
      })

      expect(result.current.referenceImages).toEqual([])
    })

    it('skips upload when the file cannot be shrunk under the cap', async () => {
      // 动图 GIF 一重编码就只剩一帧，超了上限只能拒收。
      const gif = new File(['gif'], 'big.gif', { type: 'image/gif' })
      Object.defineProperty(gif, 'size', { value: 200 * 1024 * 1024 })

      const { result } = renderHook(() => useImageUpload())
      await act(async () => {
        await result.current.handleFileChange(gif)
      })

      expect(toastError).toHaveBeenCalledWith('gifTooLarge')
      expect(mockUpload).not.toHaveBeenCalled()
      expect(result.current.referenceImages).toEqual([])
    })

    it('ignores non-image files', async () => {
      const { result } = renderHook(() => useImageUpload())
      await act(async () => {
        await result.current.handleFileChange(
          new File(['x'], 'doc.pdf', { type: 'application/pdf' }),
        )
      })

      expect(mockUpload).not.toHaveBeenCalled()
      expect(result.current.referenceImages).toEqual([])
    })
  })

  describe('referenceImage (back-compat single getter)', () => {
    it('returns the first enabled entry', () => {
      const { result } = renderHook(() => useImageUpload())
      act(() => result.current.setMaxImages(3))
      act(() => result.current.addReferenceImage('a'))
      act(() => result.current.addReferenceImage('b'))
      expect(result.current.referenceImage).toBe('a')
    })

    it('skips over disabled entries when picking the first', () => {
      const { result } = renderHook(() => useImageUpload())
      act(() => result.current.setMaxImages(2))
      act(() => result.current.addReferenceImage('a'))
      act(() => result.current.addReferenceImage('b'))
      // Tighten to 0 → both become unsupported
      act(() => result.current.setMaxImages(0))
      expect(result.current.referenceImage).toBeUndefined()
    })
  })
})
