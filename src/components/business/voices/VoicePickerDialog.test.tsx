import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'

import { VOICE_CARD_PROVIDER } from '@/constants/voice-cards'
import { Drawer, DrawerContent, DrawerTitle } from '@/components/ui/drawer'
import type { VoiceCardRecord } from '@/types'
import { releaseOverlayLayers } from '@/lib/overlay-history'
import { renderWithApp } from '@/test/app-harness'
import { MOBILE_WIDTH, setViewportWidth } from '@/test/viewport'

import { VoicePickerDialog } from './VoicePickerDialog'

// 只假网络：真 `useVoiceLibrary`（收藏 / 公开库 / 收藏成卡）、真训练表单、真试听 hook。
const api = vi.hoisted(() => ({
  listVoiceCardsAPI: vi.fn(),
  listVoicesAPI: vi.fn(),
  createVoiceCardAPI: vi.fn(),
}))
vi.mock('@/lib/api-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api-client')>()),
  ...api,
}))

function voice(id: string, name: string): VoiceCardRecord {
  return {
    id,
    name,
    provider: VOICE_CARD_PROVIDER.FISH_AUDIO,
    coverImage: null,
    referenceAudioUrl: null,
    sampleAudioUrl: null,
    voiceId: `fish-${id}`,
  } as unknown as VoiceCardRecord
}

const CREATED = voice('v9', 'Narrator')

beforeEach(() => {
  api.listVoiceCardsAPI.mockResolvedValue({
    success: true,
    data: { items: [voice('v1', 'Warm'), voice('v2', 'Calm')], total: 2 },
  })
  api.listVoicesAPI.mockResolvedValue({
    success: true,
    data: {
      items: [
        {
          id: 'p1',
          title: 'Narrator',
          description: '',
          languages: ['zh'],
          tags: [],
          author: { nickname: 'fish' },
          coverImage: null,
          samples: [],
        },
      ],
      total: 1,
    },
  })
  api.createVoiceCardAPI.mockResolvedValue({ success: true, data: CREATED })
})
afterEach(() => {
  // jsdom 退历史不一定发 popstate：上一条测试压的层在这里放掉。
  releaseOverlayLayers()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

function renderPicker(props: Partial<Parameters<typeof VoicePickerDialog>[0]>) {
  const onPick = vi.fn()
  const onOpenChange = vi.fn()
  renderWithApp(
    <VoicePickerDialog
      open
      onOpenChange={onOpenChange}
      onPick={onPick}
      {...props}
    />,
  )
  return { onPick, onOpenChange }
}

describe('VoicePickerDialog（挑音色 ui-spec ㉔ · S26）', () => {
  it('点一格就选上、框关掉；已在场的写「已在」点不了', async () => {
    const { onPick, onOpenChange } = renderPicker({
      currentId: 'v1',
    })
    expect(screen.getAllByText('挑音色').length).toBeGreaterThan(0)
    expect(await screen.findByText('已在')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '挑 Warm' })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '挑 Calm' }))
    expect(onPick).toHaveBeenCalledWith(expect.objectContaining({ id: 'v2' }))
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('公开库的先收藏成一张卡，再把那张卡交出去', async () => {
    const { onPick } = renderPicker({})
    fireEvent.click(await screen.findByRole('button', { name: '挑 Narrator' }))
    await waitFor(() => expect(onPick).toHaveBeenCalledWith(CREATED))
    // 收藏那一下真发出去了：建的是这副公开嗓子的卡。
    expect(api.createVoiceCardAPI).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Narrator', voiceId: 'p1' }),
    )
  })

  it('首屏没拿到：一句话 + 重试（⛔ 只有红字）；重试成功就出格子', async () => {
    api.listVoicesAPI.mockResolvedValueOnce({ success: false, error: 'boom' })
    api.listVoiceCardsAPI.mockResolvedValue({
      success: true,
      data: { items: [], total: 0 },
    })
    renderPicker({})
    const retry = await screen.findByRole('button', { name: '重试' })
    fireEvent.click(retry)
    expect(
      await screen.findByRole('button', { name: '挑 Narrator' }),
    ).toBeInTheDocument()
    expect(api.listVoicesAPI).toHaveBeenCalledTimes(2)
  })

  it('滚到底接下一页没拿到：已看到的照留，尾巴上「重试」接着拿同一页', async () => {
    // 尾巴是「滚到底自动接」（同画廊 / 素材）：假一个观察器，手动报「进了视野」。
    const observers: IntersectionObserverCallback[] = []
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(callback: IntersectionObserverCallback) {
          observers.push(callback)
        }
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    )
    const reachBottom = () =>
      act(() => {
        for (const callback of observers)
          callback(
            [{ isIntersecting: true } as IntersectionObserverEntry],
            {} as IntersectionObserver,
          )
      })
    const asset = (id: string, title: string) => ({
      id,
      title,
      description: '',
      languages: ['zh'],
      tags: [],
      author: { nickname: 'fish' },
      coverImage: null,
      samples: [],
    })
    api.listVoicesAPI
      .mockResolvedValueOnce({
        success: true,
        data: { items: [asset('p1', 'Narrator')], total: 2 },
      })
      .mockResolvedValueOnce({ success: false, error: 'boom' })
      .mockResolvedValueOnce({
        success: true,
        data: { items: [asset('p2', 'Teller')], total: 2 },
      })
    renderPicker({})
    await screen.findByRole('button', { name: '挑 Narrator' })
    reachBottom()
    expect(await screen.findByTestId('feed-tail-error')).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: '挑 Narrator' }),
    ).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    expect(
      await screen.findByRole('button', { name: '挑 Teller' }),
    ).toBeInTheDocument()
    expect(api.listVoicesAPI.mock.calls[1]![0]).toMatchObject({ page: 2 })
    expect(api.listVoicesAPI.mock.calls[2]![0]).toMatchObject({ page: 2 })
  })

  it('位置满了：标题旁写一句，格子都点不了', async () => {
    renderPicker({ fullLabel: '最多 4 位' })
    expect(screen.getByText('最多 4 位')).toBeInTheDocument()
    await waitFor(() => expect(api.listVoicesAPI).toHaveBeenCalled())
    expect(await screen.findAllByText('Calm')).not.toHaveLength(0)
    expect(screen.queryByRole('button', { name: /^挑 / })).toBeNull()
  })
})

describe('VoicePickerDialog · 手机（底部抽屉 + 一行一副）', () => {
  beforeEach(() => setViewportWidth(MOBILE_WIDTH))

  const rowOf = (name: string) =>
    screen.getByText(name).closest<HTMLElement>('[data-testid="voice-tile"]')!

  it('点一行就选上、抽屉关掉；点头像只试听；正在用的写「已在」点不了；⛔ 收藏与 ⋯', async () => {
    api.listVoiceCardsAPI.mockResolvedValue({
      success: true,
      data: {
        items: [
          voice('v1', 'Warm'),
          {
            ...voice('v2', 'Calm'),
            sampleAudioUrl: 'https://cdn.example/calm.mp3',
          },
        ],
        total: 2,
      },
    })
    const play = vi
      .spyOn(HTMLMediaElement.prototype, 'play')
      .mockResolvedValue(undefined)
    const { onPick, onOpenChange } = renderPicker({ currentId: 'v1' })

    expect(await screen.findByText('已在')).toBeInTheDocument()
    expect(rowOf('Warm')).toHaveTextContent('已在')
    expect(screen.queryByRole('button', { name: '挑 Warm' })).toBeNull()

    const calm = within(rowOf('Calm'))
    // 头像 + 这一行，⛔ 第三颗键。
    expect(calm.getAllByRole('button')).toHaveLength(2)
    fireEvent.click(calm.getByRole('button', { name: '试听' }))
    await waitFor(() => expect(play).toHaveBeenCalled())
    expect(onPick).not.toHaveBeenCalled()

    fireEvent.click(calm.getByRole('button', { name: '挑 Calm' }))
    expect(onPick).toHaveBeenCalledWith(expect.objectContaining({ id: 'v2' }))
    expect(onOpenChange).toHaveBeenCalledWith(false)
    play.mockRestore()
  })

  it('「克隆音色」在搜索那一行', async () => {
    renderPicker({})
    await screen.findByRole('button', { name: '挑 Calm' })
    fireEvent.click(screen.getByRole('button', { name: '克隆音色' }))
    expect(
      await screen.findByRole('heading', { name: '克隆音色' }),
    ).toBeInTheDocument()
  })

  it('叠在另一张抽屉里：系统返回只关挑音色这一层', async () => {
    // jsdom 退历史不一定发 popstate，手动发。
    setViewportWidth(MOBILE_WIDTH, { touch: true })
    const closeOuter = vi.fn()
    function Nested() {
      const [picking, setPicking] = useState(false)
      return (
        <Drawer open onOpenChange={closeOuter} modal={false}>
          <DrawerContent aria-describedby={undefined}>
            <DrawerTitle>outer</DrawerTitle>
            <button type="button" onClick={() => setPicking(true)}>
              open picker
            </button>
            <VoicePickerDialog
              open={picking}
              onOpenChange={setPicking}
              onPick={() => {}}
            />
          </DrawerContent>
        </Drawer>
      )
    }
    renderWithApp(<Nested />)
    fireEvent.click(screen.getByRole('button', { name: 'open picker' }))
    const picker = (
      await screen.findByRole('button', { name: '挑 Calm' })
    ).closest('[role="dialog"]')
    expect(picker).toHaveAttribute('data-state', 'open')
    act(() => {
      window.dispatchEvent(new PopStateEvent('popstate', { state: null }))
    })
    // 离场动画在 jsdom 里不会播完，读状态不等它卸载。
    expect(picker).toHaveAttribute('data-state', 'closed')
    expect(closeOuter).not.toHaveBeenCalled()
  })
})
