import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import * as Toolbar from '@radix-ui/react-toolbar'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { AI_MODELS } from '@/constants/models'
import { useStudioVideoAssets } from '@/hooks/use-studio-video-assets'
import { text } from '@/test/i18n-text'
import { fakeStudioServer, renderWithStudio } from '@/test/studio-harness'

import { StudioVideoAssetChip } from './StudioVideoAssetChip'

/**
 * 视频台工具行的「素材」chip（owner 2026-09-27 视频台 A）：
 *  ① 四样都在菜单里：从素材挑图 / 上传图片 / 挑参考视频 / 添加音频，每行一个图标；
 *  ② 这个型号不收的不画；挂满了的灰着写几个；原因整张菜单最多一句；
 *  ③ 上传与素材库都走宿主那一份 assets（与输入框里的素材排同一份）。
 */

vi.mock('@clerk/nextjs', () => ({
  useAuth: () => ({ isLoaded: true, isSignedIn: true, userId: 'user-a' }),
}))
vi.mock('@/i18n/navigation', () => ({
  usePathname: () => '/studio/video',
  useRouter: () => ({ push: vi.fn() }),
}))
// 只假上传那一跳（api-client 边界）：真 `useStudioVideoAssets` 拿回 URL 后自己落槽。
const uploadImageFileAPI = vi.hoisted(() => vi.fn())
vi.mock('@/lib/api-client/generation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api-client/generation')>()),
  uploadImageFileAPI,
}))

const T = (key: string, values?: Record<string, string | number>) =>
  text(`StudioVideoSlots.${key}`, values)
// 可灵 O3 Pro：首尾帧两格、不收参考图 / 视频 / 音频。
const KLING = () => text('Models.klingO3Pro.label')

/** 宿主：真 `useStudioVideoAssets()` 那一份交给 chip（与工具行同一接法）。 */
function Host() {
  const assets = useStudioVideoAssets()
  return (
    <Toolbar.Root>
      <StudioVideoAssetChip assets={assets} />
    </Toolbar.Root>
  )
}

/** 真工作台里挂 chip，选好型号（不选 = 还没选型号），打开菜单。 */
function renderChip({
  modelId,
  frames = [],
}: { modelId?: string; frames?: string[] } = {}) {
  const view = renderWithStudio(<Host />)
  act(() => {
    const { dispatch } = view.studio.current
    dispatch({ type: 'SET_OUTPUT_TYPE', payload: 'video' })
    dispatch({
      type: 'SET_OPTION_ID',
      payload: modelId ? `workspace:${modelId}` : '',
    })
    frames.forEach((url, index) =>
      dispatch({
        type: 'SET_VIDEO_FRAME_SLOT',
        payload: { slot: index === 0 ? 'first' : 'last', url },
      }),
    )
  })
  fireEvent.click(screen.getByRole('button', { name: T('chipLabel') }))
  return view.studio
}

const item = (key: string) =>
  screen.getByRole('button', { name: new RegExp(`^${T(key)}`) })
const upload = () => screen.getByTestId('image-source-upload')
const library = () => screen.getByTestId('image-source-library')

beforeEach(() => {
  fakeStudioServer()
  uploadImageFileAPI.mockReset()
})
afterEach(() => vi.unstubAllGlobals())

describe('视频台 · 「素材」chip', () => {
  it('这个型号不收参考视频和音频：那两行不画，也⛔ 各带一句原因', () => {
    renderChip({ modelId: AI_MODELS.KLING_O3_PRO })
    const rows = [library(), upload()]
    for (const row of rows) {
      expect(row).toBeEnabled()
      expect(row.querySelector('svg')).not.toBeNull()
    }
    expect(screen.queryByText(T('pickVideo'))).not.toBeInTheDocument()
    expect(screen.queryByText(T('addAudio'))).not.toBeInTheDocument()
    expect(
      screen.queryByText(T('menu.noVideo', { model: KLING() })),
    ).not.toBeInTheDocument()
    expect(screen.queryByTestId('studio-video-add-note')).toBeNull()
  })

  it('首尾帧两格都占了：上传与挑图灰着、写 2/2，原因只写一句', () => {
    renderChip({
      modelId: AI_MODELS.KLING_O3_PRO,
      frames: [
        'https://cdn.example.com/a.png',
        'https://cdn.example.com/b.png',
      ],
    })
    expect(upload()).toBeDisabled()
    expect(library()).toBeDisabled()
    expect(library()).toHaveTextContent('2/2')
    expect(
      screen.getAllByText(text('ImageChip.menu.full', { count: 2, max: 2 })),
    ).toHaveLength(1)
    expect(screen.queryByTestId('studio-video-add-note')).toBeNull()
  })

  it('还没选型号：只说「先选型号」，⛔ 不说一个空名字「不收」', () => {
    renderChip()
    expect(screen.getByTestId('studio-video-add-note')).toHaveTextContent(
      T('menu.pickModel'),
    )
    expect(
      screen.queryByText(T('menu.noImage', { model: '' })),
    ).not.toBeInTheDocument()
  })

  it('上传：选几张传几张，一张一张走宿主那份 assets', async () => {
    uploadImageFileAPI
      .mockResolvedValueOnce({
        success: true,
        data: { generation: { url: 'https://cdn.test/a.png' } },
      })
      .mockResolvedValueOnce({
        success: true,
        data: { generation: { url: 'https://cdn.test/b.png' } },
      })
    const studio = renderChip({ modelId: AI_MODELS.KLING_O3_PRO })
    const input = document.querySelector(
      'input[type="file"]',
    ) as HTMLInputElement
    const files = [
      new File(['a'], 'a.png', { type: 'image/png' }),
      new File(['b'], 'b.png', { type: 'image/png' }),
    ]
    Object.defineProperty(input, 'files', { value: files })
    fireEvent.change(input)
    // 按选的顺序落进首帧、尾帧。
    await waitFor(() =>
      expect(studio.current.state.videoFrameSlots).toEqual({
        first: 'https://cdn.test/a.png',
        last: 'https://cdn.test/b.png',
      }),
    )
  })

  it('素材库选参考视频：打开只列视频的素材库', async () => {
    renderChip({ modelId: AI_MODELS.SEEDANCE_25_VOLCENGINE })
    fireEvent.click(item('pickVideo'))
    expect(await screen.findByRole('dialog')).toBeInTheDocument()
  })

  it('添加音频：打开音频设置那一面板', () => {
    const studio = renderChip({ modelId: AI_MODELS.SEEDANCE_25_VOLCENGINE })
    fireEvent.click(item('addAudio'))
    expect(studio.current.state.panels.videoAudio).toBe(true)
  })
})
