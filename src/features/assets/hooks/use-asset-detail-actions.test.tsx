import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const deleteGenerationAPI = vi.fn()
const setLikeAPI = vi.fn()
const setGenerationVisibility = vi.fn()
const toastSuccess = vi.fn()
const toastError = vi.fn()

vi.mock('next-intl', () => ({
  useTranslations: () => (key: string) => key,
  useLocale: () => 'en',
}))
vi.mock('@/i18n/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }))
vi.mock('sonner', () => ({
  toast: {
    success: (...args: unknown[]) => toastSuccess(...args),
    error: (...args: unknown[]) => toastError(...args),
  },
}))
vi.mock('@/lib/api-client', () => ({
  createRecipeFromGenerationAPI: vi.fn(),
  deleteGenerationAPI: (...args: unknown[]) => deleteGenerationAPI(...args),
  downloadRemoteAsset: vi.fn(),
  setAudioCoverAPI: vi.fn(),
  setGenerationVisibility: (...args: unknown[]) =>
    setGenerationVisibility(...args),
  setLikeAPI: (...args: unknown[]) => setLikeAPI(...args),
}))

import { FEEDBACK_TIMING } from '@/constants/motion'
import { resetUndoableActionsForTest } from '@/lib/undoable-action'
import type { GenerationRecord } from '@/types'

import { useAssetDetailActions } from './use-asset-detail-actions'

const GENERATION = {
  id: 'gen_1',
  outputType: 'IMAGE',
  url: 'https://r2.example.com/a.png',
  mimeType: 'image/png',
} as GenerationRecord

function lastBarAction() {
  const options = toastSuccess.mock.calls.at(-1)?.[1] as {
    action: { label: string; onClick: () => void }
  }
  return options.action
}

function undoFromLastBar() {
  lastBarAction().onClick()
}

describe('useAssetDetailActions · remove with undo', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    deleteGenerationAPI.mockReset()
    toastSuccess.mockClear()
    toastError.mockClear()
  })
  afterEach(() => {
    resetUndoableActionsForTest()
    vi.useRealTimers()
  })

  function setup() {
    const onLeave = vi.fn()
    const onDeleted = vi.fn()
    const onRestored = vi.fn()
    const { result } = renderHook(() =>
      useAssetDetailActions({
        generation: GENERATION,
        onLeave,
        onDeleted,
        onRestored,
      }),
    )
    return { result, onLeave, onDeleted, onRestored }
  }

  it('hides the asset at once, offers Undo, and deletes only after the window', async () => {
    deleteGenerationAPI.mockResolvedValue({ success: true })
    const { result, onLeave, onDeleted } = setup()

    await act(() => result.current.remove())
    expect(onLeave).toHaveBeenCalledWith('delete')
    expect(onDeleted).toHaveBeenCalledWith('gen_1')
    expect(toastSuccess).toHaveBeenCalledWith(
      'detailDeleted',
      expect.objectContaining({
        action: expect.objectContaining({ label: 'undo' }),
      }),
    )
    expect(deleteGenerationAPI).not.toHaveBeenCalled()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(FEEDBACK_TIMING.undoWindowMs)
    })
    expect(deleteGenerationAPI).toHaveBeenCalledWith('gen_1')
  })

  it('Undo puts the asset back and never calls the delete API', async () => {
    const { result, onRestored } = setup()
    await act(() => result.current.remove())

    undoFromLastBar()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(FEEDBACK_TIMING.undoWindowMs)
    })
    expect(onRestored).toHaveBeenCalledWith(GENERATION)
    expect(deleteGenerationAPI).not.toHaveBeenCalled()
  })

  it('a failed delete says so and puts the asset back', async () => {
    deleteGenerationAPI.mockResolvedValue({ success: false })
    const { result, onRestored } = setup()
    await act(() => result.current.remove())
    await act(async () => {
      await vi.advanceTimersByTimeAsync(FEEDBACK_TIMING.undoWindowMs)
    })
    expect(toastError).toHaveBeenCalledWith('detailDeleteFailed')
    expect(onRestored).toHaveBeenCalledWith(GENERATION)
  })
})

describe('useAssetDetailActions · button results', () => {
  beforeEach(() => {
    setLikeAPI.mockReset()
    toastSuccess.mockClear()
    toastError.mockClear()
  })

  it('favorite resolves the result for the key instead of raising a bar', async () => {
    setLikeAPI.mockResolvedValue({
      success: true,
      data: { liked: true, likeCount: 1 },
    })
    const onUpdated = vi.fn()
    const { result } = renderHook(() =>
      useAssetDetailActions({ generation: GENERATION, onUpdated }),
    )
    let label: string | null = null
    await act(async () => {
      label = await result.current.toggleFavorite()
    })
    expect(setLikeAPI).toHaveBeenCalledWith('gen_1', true)
    expect(label).toBe('detailFavorited')
    expect(onUpdated).toHaveBeenCalledWith('gen_1', {
      isLiked: true,
      likeCount: 1,
    })
    expect(toastSuccess).not.toHaveBeenCalled()
  })

  it('pressing a filled mark asks for the like to be gone, not flipped', async () => {
    setLikeAPI.mockResolvedValue({
      success: true,
      data: { liked: false, likeCount: 0 },
    })
    const { result } = renderHook(() =>
      useAssetDetailActions({ generation: { ...GENERATION, isLiked: true } }),
    )
    await act(async () => {
      await result.current.toggleFavorite()
    })
    expect(setLikeAPI).toHaveBeenCalledWith('gen_1', false)
  })

  it('a failed favorite stays a red-dot bar and resolves null', async () => {
    setLikeAPI.mockResolvedValue({ success: false })
    const { result } = renderHook(() =>
      useAssetDetailActions({ generation: GENERATION }),
    )
    let label: string | null = 'unset'
    await act(async () => {
      label = await result.current.toggleFavorite()
    })
    expect(label).toBeNull()
    expect(toastError).toHaveBeenCalledWith('detailFavoriteFailed')
  })
})

describe('useAssetDetailActions · delete without a list behind it', () => {
  beforeEach(() => {
    deleteGenerationAPI.mockReset()
    toastSuccess.mockClear()
    toastError.mockClear()
  })

  it('leaves only once the asset is really gone', async () => {
    let finish: (result: { success: boolean }) => void = () => {}
    deleteGenerationAPI.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve
      }),
    )
    const onLeave = vi.fn()
    const { result } = renderHook(() =>
      useAssetDetailActions({ generation: GENERATION, onLeave }),
    )

    act(() => void result.current.remove())
    expect(onLeave).not.toHaveBeenCalled()

    await act(async () => finish({ success: true }))
    expect(onLeave).toHaveBeenCalledWith('delete')
  })

  it('stays put when the delete fails', async () => {
    deleteGenerationAPI.mockResolvedValue({ success: false })
    const onLeave = vi.fn()
    const { result } = renderHook(() =>
      useAssetDetailActions({ generation: GENERATION, onLeave }),
    )

    await act(() => result.current.remove())
    expect(onLeave).not.toHaveBeenCalled()
    expect(toastError).toHaveBeenCalledWith('detailDeleteFailed')
  })
})

describe('useAssetDetailActions · sharing', () => {
  const PUBLIC_LINK = `${window.location.origin}/en/gallery/gen_1`
  const writeText = vi.fn(async () => {})

  beforeEach(() => {
    writeText.mockClear()
    setGenerationVisibility.mockReset()
    toastSuccess.mockClear()
    toastError.mockClear()
    Object.assign(navigator, { clipboard: { writeText } })
  })

  it('copies the public gallery address, which anyone can open', async () => {
    const { result } = renderHook(() =>
      useAssetDetailActions({ generation: { ...GENERATION, isPublic: true } }),
    )
    await act(async () => {
      await result.current.copyLink()
    })
    expect(writeText).toHaveBeenCalledWith(PUBLIC_LINK)
  })

  it('hands over the link on the bar right after publishing', async () => {
    setGenerationVisibility.mockResolvedValue({
      success: true,
      data: { isPublic: true, isPromptPublic: false },
    })
    const onUpdated = vi.fn()
    const { result } = renderHook(() =>
      useAssetDetailActions({ generation: GENERATION, onUpdated }),
    )

    await act(() => result.current.applyPublishScope('asset'))
    expect(setGenerationVisibility).toHaveBeenCalledWith('gen_1', {
      isPublic: true,
      isPromptPublic: false,
    })
    expect(onUpdated).toHaveBeenCalledWith('gen_1', {
      isPublic: true,
      isPromptPublic: false,
    })
    expect(toastSuccess).toHaveBeenCalledWith(
      'detailPublished',
      expect.objectContaining({
        action: expect.objectContaining({ label: 'detailCopyLink' }),
      }),
    )

    await act(async () => lastBarAction().onClick())
    expect(writeText).toHaveBeenCalledWith(PUBLIC_LINK)
    expect(toastSuccess).toHaveBeenLastCalledWith('detailLinkCopied')
  })

  it('taking it back offers no link', async () => {
    setGenerationVisibility.mockResolvedValue({
      success: true,
      data: { isPublic: false, isPromptPublic: false },
    })
    const { result } = renderHook(() =>
      useAssetDetailActions({ generation: { ...GENERATION, isPublic: true } }),
    )
    await act(() => result.current.applyPublishScope('private'))
    expect(toastSuccess).toHaveBeenCalledWith('detailUnpublished')
  })
})
