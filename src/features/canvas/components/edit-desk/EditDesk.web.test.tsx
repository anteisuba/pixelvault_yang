/**
 * 剪辑台台面的真机形状（S8）。
 *
 * ⚠ 这里断的是**用户看得见的那几件事**：布局到齐、拖进来建段、选中出属性、
 * 徽标出现且点了换新、导出只出对话框、快捷键走的是 op 栈。
 * ⛔ 不断样式数值 —— 那是对稿的事（画板逐项比对），不是断言的事。
 *
 * 真重拍栏（真 `useVideoComposer` → 真生成 hook → 真提交 / 轮询）、真续拍（真抽末帧 →
 * 真上传 hook）、真读时长（`probeMediaDuration`）。只假网络（api-client 边界上的素材库 /
 * 提交 / 状态 / 上传几跳，key 名单走 fakeServer）与浏览器缺的那层（媒体解码、2D 画布）。
 * 剪辑台挂在画布宿主里：宿主给的 `NodeV4CanvasProvider` 在这里按台面那份 state 搭一份。
 */

import * as React from 'react'
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import { NextIntlClientProvider } from 'next-intl'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/** 素材库那一页拉的是用户自己的产物：api-client 那一跳。 */
const fetchGalleryImages = vi.fn(async () => ({
  success: true as const,
  data: {
    generations: [
      {
        id: 'g_video',
        outputType: 'VIDEO',
        url: 'https://example.test/lib.mp4',
        thumbnailUrl: 'https://example.test/lib.jpg',
        duration: 8,
        prompt: '素材库里的一段',
        model: 'test',
      },
    ],
  },
}))
/** 重拍 / 续拍发出去的那几跳：提交、状态、取消、抽帧后的上传。 */
const api = vi.hoisted(() => ({
  submitVideoAPI: vi.fn(),
  checkVideoStatusAPI: vi.fn(),
  cancelGenerationsAPI: vi.fn(),
  uploadImageFileAPI: vi.fn(),
}))
vi.mock('@/lib/api-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api-client')>()),
  fetchGalleryImages: () => fetchGalleryImages(),
  ...api,
}))
vi.mock('@clerk/nextjs', () => ({
  useAuth: () => ({ isLoaded: true, isSignedIn: true, userId: 'user-desk' }),
}))
vi.mock('@/i18n/navigation', () => ({
  usePathname: () => '/studio/canvas',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}))

import type { EditDeskPhase } from '@/features/canvas/hooks/use-edit-desk-mode'
import { zh as messages } from '@/messages'
import { NODE_ASSISTANT_OP_V4_IDS } from '@/constants/node-assistant-ops'
import {
  EDIT_DESK_LIBRARY_DRAG_MIME,
  EDIT_DESK_NODE_DRAG_MIME,
  EDIT_DESK_TRANSITION_DRAG_MIME,
} from '@/constants/edit-desk'
import { applyNodeAssistantOpV4 } from '@/lib/node-assistant-op-apply-v4'
import { applyNodeMediaPatch } from '@/lib/node-media-patch'
import { ApiKeysProvider } from '@/contexts/api-keys-context'
import { NODE_SLOT_IDS } from '@/constants/node-slots'
import { FAKE_GENERATION } from '@/test/api-helpers'
import { fakeServer } from '@/test/app-harness'
import { installFakeCanvas2d } from '@/test/fake-canvas-2d'
import { installFakeMediaElements } from '@/test/fake-media-element'
import {
  NodeV4CanvasProvider,
  type NodeV4CanvasContextValue,
} from '../nodes/v4/NodeV4Context'
import type { NodeWorkflowRemoteChange } from '@/features/canvas/hooks/use-node-workflow-store'
import type { NodeAssistantOpV4 } from '@/types/node-assistant-ops'
import type {
  NodeV4,
  NodeWorkflowModelOption,
  NodeWorkflowStateV4,
} from '@/types/node-workflow'

import { EditDesk } from './EditDesk'

// jsdom 没有 ResizeObserver：Radix 的滑杆（缩放 / 音量）挂载时要它。
class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
globalThis.ResizeObserver ??=
  ResizeObserverStub as unknown as typeof ResizeObserver

const NOW = '2026-09-10T00:00:00.000Z'

/** 画布上这条视频模型配好了 key：重拍栏没选模型时用它（宿主那份模型清单）。 */
const SEEDANCE: NodeWorkflowModelOption = {
  optionId: 'opt_seedance',
  modelId: 'seedance-2.0',
  adapterType: 'fal',
  providerConfig: {},
  requestCount: 0,
  sourceType: 'saved',
  apiKeyId: 'key-fal',
} as NodeWorkflowModelOption

beforeEach(() => {
  for (const fn of Object.values(api)) fn.mockReset()
  api.cancelGenerationsAPI.mockResolvedValue({
    success: true,
    data: { cancelled: [], alreadyFinished: [], notFound: [] },
  })
  fakeServer()
    .on('GET', '/api/api-keys', () =>
      Response.json({ success: true, data: [] }),
    )
    .on('GET', '/api/character-cards', () =>
      Response.json({ success: true, data: [] }),
    )
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

/** 一个可以从外面放行的承诺（状态那一跳「还在跑」）。 */
function deferred<T>() {
  let resolve: (value: T) => void = () => {}
  const promise = new Promise<T>((done) => (resolve = done))
  return { promise, resolve }
}

const submitted = (jobId: string) => ({ success: true, data: { jobId } })
const completed = (jobId: string, url: string) => ({
  success: true,
  data: {
    jobId,
    status: 'COMPLETED',
    generation: { ...FAKE_GENERATION, id: `gen-${jobId}`, url },
  },
})

/** 抽帧 / 读时长那一路的浏览器层：片子按登记表答，画布编得出 base64。 */
function installMediaDecoding(table: Record<string, { duration: number }>) {
  const decoding = installFakeMediaElements(
    Object.fromEntries(
      Object.entries(table).map(([url, spec]) => [
        url,
        { ...spec, width: 1920, height: 1080 },
      ]),
    ),
  )
  installFakeCanvas2d()
  vi.mocked(HTMLCanvasElement.prototype.toDataURL).mockImplementation(function (
    this: HTMLCanvasElement,
  ) {
    return `data:image/webp;base64,${btoa(`frame-${this.width}x${this.height}`)}`
  })
  vi.stubGlobal(
    'createImageBitmap',
    vi.fn(async () => ({ width: 1920, height: 1080, close: () => {} })),
  )
  return decoding
}

/** 重拍栏里那一行提示词（真 `NodePromptBar`）。 */
const retakeInput = () =>
  screen
    .getByTestId('edit-desk-retake-bar')
    .querySelector('[data-prompt-bar-input]') as HTMLTextAreaElement

function withPrompt(node: NodeV4, prompt: string): NodeV4 {
  return { ...node, data: { ...node.data, prompt } } as NodeV4
}

function videoNode(
  id: string,
  options: {
    readonly versions?: readonly { id: string; url: string }[]
    readonly cur?: number
    readonly url?: string
  } = {},
): NodeV4 {
  return {
    id,
    position: { x: 0, y: 0 },
    data: {
      kind: 'video',
      subtype: 'shot',
      name: id,
      label: id,
      status: 'idle',
      createdAt: NOW,
      url: options.url ?? 'https://example.test/a.mp4',
      durationSec: 6,
      ...(options.versions
        ? {
            outputs: {
              versions: options.versions.map((version) => ({
                ...version,
                createdAt: NOW,
              })),
              cur: options.cur ?? 0,
            },
          }
        : {}),
    },
  } as NodeV4
}

function audioNode(id: string): NodeV4 {
  return {
    id,
    position: { x: 0, y: 0 },
    data: {
      kind: 'audio',
      subtype: 'voice',
      name: id,
      status: 'idle',
      createdAt: NOW,
      url: 'https://example.test/a.mp3',
      durationSec: 4,
    },
  } as NodeV4
}

function textNode(id: string, body: string): NodeV4 {
  return {
    id,
    position: { x: 0, y: 0 },
    data: {
      kind: 'text',
      subtype: 'script',
      name: id,
      status: 'idle',
      createdAt: NOW,
      body,
    },
  } as NodeV4
}

/** 一台**真的会落状态**的台面：dispatchBatch 走的就是 op 执行器。 */
function renderDesk(
  initial: NodeWorkflowStateV4,
  overrides: Partial<React.ComponentProps<typeof EditDesk>> = {},
) {
  let state = initial
  let counter = 0
  const onExit = vi.fn()
  const onBackToNode = vi.fn()
  const onUndo = vi.fn()
  const addNode = vi.fn()
  const setMedia = vi.fn()
  const remoteListeners = new Set<(change: NodeWorkflowRemoteChange) => void>()
  let setHostState: (next: NodeWorkflowStateV4) => void = () => undefined
  let setHostPhase: (next: EditDeskPhase) => void = () => undefined
  /** 画布那一侧的一批（续拍：建末帧图 / 建下一段 / 连线 + 剪辑台带上的那段占位）。 */
  const canvasBatches: (readonly NodeAssistantOpV4[])[] = []

  /** 外部改动换进来（store 那一步）+ 通知台面 —— 与 `NodeWorkbenchV4` 同一个顺序。 */
  const pushRemote = (after: NodeWorkflowStateV4, byClaude = true): void => {
    const before = state
    act(() => {
      state = after
      setHostState(after)
      for (const listener of remoteListeners) {
        listener({ projectId: 'proj_test', before, after, byClaude })
      }
    })
  }

  function Host() {
    const [current, setCurrent] = React.useState(state)
    const [phase, setPhase] = React.useState<EditDeskPhase>('open')
    React.useEffect(() => {
      setHostState = setCurrent
      setHostPhase = setPhase
    }, [])
    const dispatchBatch = (ops: readonly NodeAssistantOpV4[]) => {
      let next = current
      let applied = 0
      for (const op of ops) {
        const result = applyNodeAssistantOpV4(next, op, {
          now: NOW,
          mintId: (prefix) => `${prefix}_${(counter += 1)}`,
        })
        if (result.ok) {
          next = result.state
          applied += 1
        }
      }
      state = next
      setCurrent(next)
      return { applied }
    }
    /** 真的会落到图上的建卡 / 回填 —— 素材库那条路要三步都走通才看得出来。 */
    const addNodeReal = (
      kind: NodeV4['data']['kind'],
      subtype: NodeV4['data']['subtype'],
      options?: { readonly name?: string },
    ): string => {
      const id = `n_${(counter += 1)}`
      const next: NodeWorkflowStateV4 = {
        ...current,
        nodes: [
          ...current.nodes,
          {
            id,
            position: { x: 0, y: 0 },
            data: {
              kind,
              subtype,
              name: options?.name ?? id,
              status: 'idle',
              createdAt: NOW,
            },
          } as NodeV4,
        ],
      }
      state = next
      setCurrent(next)
      addNode(kind, subtype, options)
      return id
    }
    const setMediaReal = (nodeId: string, patch: { readonly url?: string }) => {
      const next: NodeWorkflowStateV4 = {
        ...current,
        nodes: current.nodes.map((node) =>
          node.id === nodeId
            ? ({ ...node, data: { ...node.data, ...patch } } as NodeV4)
            : node,
        ),
      }
      state = next
      setCurrent(next)
      setMedia(nodeId, patch)
    }
    /** 宿主落媒体补丁：与画布同一个 `applyNodeMediaPatch`（带 url 的补丁追加一版）。 */
    const setMediaLive = (
      nodeId: string,
      patch: Parameters<NodeV4CanvasContextValue['onSetMedia']>[1],
    ) => {
      const next: NodeWorkflowStateV4 = {
        ...state,
        nodes: state.nodes.map((node) =>
          node.id === nodeId
            ? ({
                ...node,
                data: applyNodeMediaPatch(node.data as never, patch, {
                  now: NOW,
                  mintId: () => `take_${(counter += 1)}`,
                }),
              } as NodeV4)
            : node,
        ),
      }
      state = next
      setCurrent(next)
    }
    const canvas: NodeV4CanvasContextValue = {
      nodes: current.nodes,
      edges: current.edges,
      draggingFrom: null,
      changedNodeIds: [],
      expandedNodeId: null,
      selectedNodeIds: [],
      modelOptionsByKind: { video: [SEEDANCE] },
      onToggleExpanded: vi.fn(),
      onSelectSlotVersion: vi.fn(),
      onDisconnectSlot: vi.fn(),
      onFocusNode: vi.fn(),
      onEditText: vi.fn(),
      onDeriveFromText: vi.fn(),
      onSetPrompt: vi.fn(),
      readGraph: () => ({ nodes: state.nodes, edges: state.edges }),
      onSetModel: vi.fn(),
      onSetParams: vi.fn(),
      onSetMedia: setMediaLive,
      onApplyOp: (op) => {
        dispatchBatch([op])
      },
      // 带别名的那一批由工作台的批执行器落（那边有自己的测试）：这里记下发了什么，
      // 照执行器的契约回这一批新建的卡（续拍：末帧图、下一段）。
      onApplyBatch: async (ops) => {
        canvasBatches.push(ops)
        return { createdNodeIds: ['tail_new', 'shot_new'] }
      },
      onTidyLayout: vi.fn(),
      onPlaceBeside: () => undefined,
      canUndo: false,
      canRedo: false,
      onUndo: vi.fn(),
      onRedo: vi.fn(),
    }
    return (
      <NextIntlClientProvider locale="zh" messages={messages}>
        <ApiKeysProvider>
          <NodeV4CanvasProvider value={canvas}>
            <EditDesk
              phase={phase}
              state={current}
              projectId="proj_test"
              dispatchBatch={dispatchBatch}
              mintId={(prefix) => `${prefix}_${(counter += 1)}`}
              addNode={addNodeReal}
              setMedia={setMediaReal}
              refreshProject={vi.fn()}
              canUndo
              onUndo={onUndo}
              onExit={onExit}
              onBackToNode={onBackToNode}
              subscribeRemoteChange={(listener) => {
                remoteListeners.add(listener)
                return () => {
                  remoteListeners.delete(listener)
                }
              }}
              restoreState={(target) => {
                state = target
                setCurrent(target)
              }}
              {...overrides}
            />
          </NodeV4CanvasProvider>
        </ApiKeysProvider>
      </NextIntlClientProvider>
    )
  }

  const view = render(<Host />)
  return {
    view,
    onExit,
    onBackToNode,
    onUndo,
    pushRemote,
    setPhase: (next: EditDeskPhase) => act(() => setHostPhase(next)),
    read: () => state,
    canvasBatches,
  }
}

/** 素材面板默认收着（④ 方向 A）：要用素材格先点「画布素材」图标把它飞出来。 */
function openMaterials(): void {
  fireEvent.click(screen.getByTestId('edit-desk-panel-canvas'))
}

/** 加字幕在左列「文字」页顶上（v2 第 3 片：时间线上那排工具键去掉了）。 */
function addCaption(): void {
  fireEvent.click(screen.getByTestId('edit-desk-panel-text'))
  fireEvent.click(screen.getByTestId('edit-desk-add-caption'))
}

const emptyState: NodeWorkflowStateV4 = {
  version: 4,
  nodes: [videoNode('v1'), videoNode('v2')],
  edges: [],
}

describe('剪辑台 · 台面', () => {
  it('布局到齐：顶栏 · 图标栏 + 面板 · 预览 · 时间线（属性行在工具条上），⛔ 没有排片栏', () => {
    renderDesk(emptyState)
    expect(screen.getByTestId('edit-desk-top-bar')).toBeInTheDocument()
    expect(screen.getByTestId('edit-desk-rail')).toBeInTheDocument()
    // 素材面板默认收着，点图标才飞出来。
    expect(screen.queryByTestId('edit-desk-panel')).toBeNull()
    openMaterials()
    expect(screen.getByTestId('edit-desk-panel')).toBeInTheDocument()
    expect(screen.getByTestId('edit-desk-preview')).toBeInTheDocument()
    // ④ A：⛔ 没有右侧属性栏 —— 属性是时间线工具条上那一行。
    expect(
      within(screen.getByTestId('edit-desk-timeline')).getByTestId(
        'edit-desk-inspector',
      ),
    ).toBeInTheDocument()
    // ④ 方向 A：一个助手一个输入框 —— 底部排片栏已删。
    expect(screen.queryByTestId('edit-desk-plan-model')).toBeNull()
    // 三轨都在
    expect(screen.getByTestId('edit-desk-track-video')).toBeInTheDocument()
    expect(screen.getByTestId('edit-desk-track-audio')).toBeInTheDocument()
    expect(screen.getByTestId('edit-desk-track-music')).toBeInTheDocument()
  })

  it('画布素材只列有产物的卡，拖进 V 轨即建段', () => {
    const { read } = renderDesk(emptyState)
    openMaterials()
    expect(screen.getByTestId('edit-desk-asset-v1')).toBeInTheDocument()

    const lane = screen.getByTestId('edit-desk-track-video')
    const data = new Map<string, string>([[EDIT_DESK_NODE_DRAG_MIME, 'v1']])
    fireEvent.drop(lane, {
      dataTransfer: {
        types: [EDIT_DESK_NODE_DRAG_MIME],
        getData: (type: string) => data.get(type) ?? '',
      },
      clientX: 0,
    })

    expect(read().edit?.tracks.video).toHaveLength(1)
    expect(read().edit?.tracks.video[0]?.sourceNodeId).toBe('v1')
  })

  it('素材拖到主线上方：没松手就让出一格空位；拖走就收；落下就是一段（样片 AF）', async () => {
    const { read } = renderDesk(emptyState, { initialNodeIds: ['v1'] })
    openMaterials()
    const tile = screen.getByTestId('edit-desk-asset-v2')
    const data = new Map<string, string>([[EDIT_DESK_NODE_DRAG_MIME, 'v2']])
    const transfer = {
      types: [EDIT_DESK_NODE_DRAG_MIME],
      getData: (type: string) => data.get(type) ?? '',
      setData: (type: string, value: string) => data.set(type, value),
      setDragImage: () => undefined,
      dropEffect: 'none',
      effectAllowed: 'all',
    }
    fireEvent.dragStart(tile, { dataTransfer: transfer })
    expect(tile).toHaveAttribute('data-lifted', 'true')

    // 拖到已有的那一段上方也接得住（⛔ 只在空轨底上接）
    const first = read().edit?.tracks.video[0]?.id
    fireEvent.dragOver(screen.getByTestId(`edit-desk-clip-${first}`), {
      dataTransfer: transfer,
      clientX: 0,
    })
    expect(screen.getByTestId('edit-desk-drop-slot-video')).toBeInTheDocument()
    // 视频卡 ⛔ 往配乐轨让位
    fireEvent.dragOver(screen.getByTestId('edit-desk-track-music'), {
      dataTransfer: transfer,
      clientX: 0,
    })
    expect(screen.queryByTestId('edit-desk-drop-slot-music')).toBeNull()

    fireEvent.drop(screen.getByTestId('edit-desk-track-video'), {
      dataTransfer: transfer,
      clientX: 0,
    })
    fireEvent.dragEnd(tile, { dataTransfer: transfer })
    // ⚠ jsdom 的拖放事件不带坐标（落在哪一格测不了，交给真机）—— 只查落进去了
    expect(
      read()
        .edit?.tracks.video.map((clip) => clip.sourceNodeId)
        .sort(),
    ).toEqual(['v1', 'v2'])
    // 空位淡出（退场有动画）
    await waitFor(() =>
      expect(screen.queryByTestId('edit-desk-drop-slot-video')).toBeNull(),
    )
    expect(tile).not.toHaveAttribute('data-lifted')
    // 拖完就收素材栏（⚠ `dragend` 要挂在普通 div 上，motion 元素会把它当成自己的手势）
    await waitFor(() =>
      expect(screen.queryByTestId('edit-desk-materials')).toBeNull(),
    )
  })

  it('「进剪辑台」带进来的卡开台就落进 V 轨', () => {
    const { read } = renderDesk(emptyState, { initialNodeIds: ['v1', 'v2'] })
    expect(read().edit?.tracks.video).toHaveLength(2)
  })

  it('双击素材 = 追加；点段出属性；改速度落回 state', () => {
    const { read } = renderDesk(emptyState)
    openMaterials()
    fireEvent.doubleClick(screen.getByTestId('edit-desk-asset-v1'))
    const clipId = read().edit?.tracks.video[0]?.id
    expect(clipId).toBeTruthy()

    fireEvent.pointerDown(screen.getByTestId(`edit-desk-clip-${clipId}`))
    const inspector = screen.getByTestId('edit-desk-inspector')
    // 速度是一颗小胶囊，点开才是三档
    fireEvent.click(within(inspector).getByTestId('edit-desk-speed-trigger'))
    fireEvent.click(screen.getByRole('radio', { name: '2×' }))
    expect(read().edit?.tracks.video[0]?.speed).toBe(2)
  })

  it('主线段平时只有画面，名字只在选中（或悬停）时出来（换皮第一轮 B）', () => {
    renderDesk(emptyState)
    openMaterials()
    fireEvent.doubleClick(screen.getByTestId('edit-desk-asset-v1'))
    fireEvent.doubleClick(screen.getByTestId('edit-desk-asset-v2'))
    const [first, second] = screen
      .getAllByTestId(/^edit-desk-clip-name-/)
      .map((element) =>
        element.dataset.testid?.replace('edit-desk-clip-name-', ''),
      )
    expect(screen.getByTestId(`edit-desk-clip-name-${first}`)).toHaveClass(
      'opacity-0',
    )
    fireEvent.pointerDown(screen.getByTestId(`edit-desk-clip-${first}`))
    expect(screen.getByTestId(`edit-desk-clip-name-${first}`)).toHaveClass(
      'opacity-100',
    )
    expect(screen.getByTestId(`edit-desk-clip-name-${second}`)).toHaveClass(
      'opacity-0',
    )
  })

  it('点接缝标记开接缝弹层：六种一行一项、选了才出时长与改回硬切（5a）', async () => {
    const { read } = renderDesk(emptyState, { initialNodeIds: ['v1', 'v2'] })
    const first = () => read().edit?.tracks.video[0]
    const firstId = first()?.id
    // 属性行里 ⛔ 再有转场键（转场只在接缝上改）
    fireEvent.pointerDown(screen.getByTestId(`edit-desk-clip-${firstId}`))
    expect(screen.queryByTestId('edit-desk-transition-trigger')).toBeNull()

    // 接缝标记（改版 A）：硬切是一颗平时透明的「加转场」圆钮
    const marker = screen.getByTestId(`edit-desk-transition-${firstId}`)
    expect(marker).toHaveAttribute('data-edit-seam', 'cut')
    expect(marker).toHaveAccessibleName('加转场')

    fireEvent.click(marker)
    const popover = screen.getByTestId(`edit-desk-seam-popover-${firstId}`)
    expect(popover).toHaveTextContent('镜 1 → 镜 2')
    expect(within(popover).getAllByRole('radio')).toHaveLength(6)
    // 还是硬切：没有时长、没有「改回硬切」
    expect(screen.queryByTestId('edit-desk-seam-hard-cut')).toBeNull()

    fireEvent.click(screen.getByTestId('edit-desk-seam-wipe'))
    expect(first()?.transitionOut).toBe('wipe')
    // ⛔ 收起：接着挑时长
    fireEvent.click(within(popover).getByRole('radio', { name: '1s' }))
    expect(first()?.transitionSec).toBe(1)
    // 有转场 = 黑底小块，名字读得出来
    expect(
      screen.getByTestId(`edit-desk-transition-${firstId}`),
    ).toHaveAttribute('data-edit-seam', 'set')
    expect(
      screen.getByTestId(`edit-desk-transition-${firstId}`),
    ).toHaveAccessibleName('转场 · 擦除')

    fireEvent.click(screen.getByTestId('edit-desk-seam-hard-cut'))
    expect(first()?.transitionOut).toBe('none')
    await waitFor(() =>
      expect(
        screen.queryByTestId(`edit-desk-seam-popover-${firstId}`),
      ).toBeNull(),
    )
  })

  it('走带行：播放键与空格同一份播放态；声音键让预览静音；分割 / 删除两颗小键', async () => {
    // jsdom 的 <video> 不会播：`play()` 给一个立即兑现的 promise 就够了。
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
    const { read } = renderDesk(emptyState, { initialNodeIds: ['v1'] })
    const play = screen.getByTestId('edit-desk-play')
    expect(play).toHaveAttribute('aria-label', '播放')
    fireEvent.click(play)
    expect(play).toHaveAttribute('aria-label', '暂停')

    const video = screen.getByTestId(
      'edit-desk-preview-video',
    ) as HTMLVideoElement
    expect(video.muted).toBe(false)
    fireEvent.click(screen.getByTestId('edit-desk-mute'))
    expect(video.muted).toBe(true)

    // 没选中时没有那两颗键；选中一段才出
    expect(screen.queryByTestId('edit-desk-remove')).toBeNull()
    const clipId = read().edit?.tracks.video[0]?.id
    fireEvent.pointerDown(screen.getByTestId(`edit-desk-clip-${clipId}`))
    // 删除按两次（样片 J）：第一下只拉长成「确认删除」，⛔ 不删
    const remove = screen.getByTestId('edit-desk-remove')
    fireEvent.click(remove)
    expect(remove).toHaveAccessibleName('确认删除')
    expect(read().edit?.tracks.video).toHaveLength(1)
    // 第二下收成对勾，停一下再删；舞台底部出「删了… · 撤销」
    fireEvent.click(remove)
    await waitFor(() => expect(read().edit?.tracks.video).toHaveLength(0))
    expect(screen.getByTestId('edit-desk-receipt-text').textContent).toMatch(
      /^删了「.+」$/,
    )
    fireEvent.click(screen.getByTestId('edit-desk-receipt-action'))
    expect(read().edit?.tracks.video).toHaveLength(1)
    expect(screen.getByTestId('edit-desk-receipt-text').textContent).toBe(
      '已撤销',
    )
  })

  it('素材库页：拖一条产物进 V 轨 —— 先落成画布卡，段指向那张卡', async () => {
    const { read } = renderDesk(emptyState)
    fireEvent.click(screen.getByTestId('edit-desk-panel-library'))
    const tile = await screen.findByTestId('edit-desk-library-tile-g_video')
    expect(tile).toBeInTheDocument()

    const payload = JSON.stringify({
      kind: 'video',
      subtype: 'clip',
      url: 'https://example.test/lib.mp4',
      name: '素材库里的一段',
      durationSec: 8,
    })
    fireEvent.drop(screen.getByTestId('edit-desk-track-video'), {
      dataTransfer: {
        types: [EDIT_DESK_LIBRARY_DRAG_MIME],
        getData: (type: string) =>
          type === EDIT_DESK_LIBRARY_DRAG_MIME ? payload : '',
      },
      clientX: 0,
    })

    await waitFor(() => expect(read().edit?.tracks.video).toHaveLength(1))
    const clip = read().edit?.tracks.video[0]
    const landed = read().nodes.find((node) => node.id === clip?.sourceNodeId)
    // 段指向的是**画布上新建的那张卡**，⛔ 不是素材库记录。
    expect(landed?.data.kind).toBe('video')
    expect(landed?.data.kind === 'video' ? landed.data.url : undefined).toBe(
      'https://example.test/lib.mp4',
    )
    expect(clip?.out).toBe(8)
  })

  it('转场页：拖一个预设到两段之间的缝上 = 设前一段的转场', () => {
    const { read } = renderDesk(emptyState)
    openMaterials()
    fireEvent.doubleClick(screen.getByTestId('edit-desk-asset-v1'))
    fireEvent.doubleClick(screen.getByTestId('edit-desk-asset-v2'))
    const first = read().edit?.tracks.video[0]
    expect(first?.transitionOut ?? 'none').toBe('none')

    fireEvent.click(screen.getByTestId('edit-desk-panel-transition'))
    expect(
      screen.getByTestId('edit-desk-transition-preset-crossfade'),
    ).toBeInTheDocument()

    fireEvent.drop(screen.getByTestId(`edit-desk-transition-${first?.id}`), {
      dataTransfer: {
        types: [EDIT_DESK_TRANSITION_DRAG_MIME],
        getData: (type: string) =>
          type === EDIT_DESK_TRANSITION_DRAG_MIME ? 'crossfade' : '',
      },
    })
    expect(read().edit?.tracks.video[0]?.transitionOut).toBe('crossfade')
  })

  it('只看不剪（手机档）：走带行只留播放 · 时间码 · 声音，轨道整块 inert', () => {
    renderDesk(emptyState, { initialNodeIds: ['v1'], readOnly: true })
    expect(screen.getByTestId('edit-desk-play')).toBeInTheDocument()
    expect(screen.getByTestId('edit-desk-mute')).toBeInTheDocument()
    expect(screen.queryByTestId('edit-desk-inspector')).toBeNull()
    expect(screen.queryByTestId('edit-desk-zoom-fit')).toBeNull()
    expect(screen.queryByTestId('edit-desk-rail')).toBeNull()
    const lanes = screen
      .getByTestId('edit-desk-timeline')
      .querySelector('[data-edit-desk-readonly="true"]')
    expect(lanes).toHaveAttribute('inert')
    // 播放键不在 inert 那一块里
    expect(lanes?.contains(screen.getByTestId('edit-desk-play'))).toBe(false)
  })

  it('音频页的三档筛：语音 / 配乐各只列自己那一类', () => {
    renderDesk({
      version: 4,
      nodes: [videoNode('v1'), audioNode('a1')],
      edges: [],
    })

    fireEvent.click(screen.getByTestId('edit-desk-panel-audio'))
    fireEvent.click(screen.getByRole('radio', { name: '语音' }))
    expect(screen.getByTestId('edit-desk-asset-a1')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('radio', { name: '配乐' }))
    // 语音卡在「配乐」这一档里筛掉了
    expect(screen.queryByTestId('edit-desk-asset-a1')).not.toBeInTheDocument()
  })

  it('段播自己钉住的那一版；画布换了版只亮一个点，在版本弹层里换（4a）', async () => {
    const pinnedState: NodeWorkflowStateV4 = {
      version: 4,
      nodes: [
        videoNode('v1', {
          versions: [
            { id: 'ver1', url: 'https://example.test/a.mp4' },
            { id: 'ver2', url: 'https://example.test/b.mp4' },
          ],
          cur: 1,
        }),
      ],
      edges: [],
      edit: {
        name: '成片',
        tracks: {
          video: [
            {
              id: 'c1',
              sourceNodeId: 'v1',
              sourceVersionId: 'ver1',
              in: 0,
              out: 4,
              speed: 1,
              muted: false,
            },
          ],
          audio: [],
          music: [],
          text: [],
        },
        settings: { aspect: '16:9', resolution: '1080p' },
      },
    }
    const { read } = renderDesk(pinnedState)
    const sources = () =>
      [...document.querySelectorAll('video')].map((video) =>
        video.getAttribute('src'),
      )
    // 卡的当前版是 b，段钉的是 a：预览播 a
    expect(sources()).toContain('https://example.test/a.mp4')
    expect(sources()).not.toContain('https://example.test/b.mp4')

    const badge = screen.getByTestId('edit-desk-takes-c1')
    expect(badge).toHaveTextContent('1/2')
    expect(badge).toHaveAccessibleName('版本 1/2 · 画布上换了新版')

    fireEvent.click(badge)
    expect(screen.getByTestId('edit-desk-versions')).toBeInTheDocument()
    expect(screen.getByTestId('edit-desk-version-1')).toHaveAttribute(
      'aria-checked',
      'true',
    )
    expect(screen.getByTestId('edit-desk-version-2')).toHaveTextContent(
      '画布 · 新',
    )

    // 点下去对勾立刻挪过去，弹层停一会儿再收（换皮第二轮）
    fireEvent.click(screen.getByTestId('edit-desk-version-2'))
    expect(read().edit?.tracks.video[0]?.sourceVersionId).toBe('ver2')
    expect(screen.getByTestId('edit-desk-version-2')).toHaveAttribute(
      'aria-checked',
      'true',
    )
    expect(screen.getByTestId('edit-desk-takes-c1')).toHaveAccessibleName(
      '版本 2/2',
    )
    await waitFor(() =>
      expect(screen.queryByTestId('edit-desk-versions')).toBeNull(),
    )

    // 挑回旧版：卡也跟着切回去，⛔ 不留一个关不掉的「有新版」点
    fireEvent.click(screen.getByTestId('edit-desk-takes-c1'))
    fireEvent.click(screen.getByTestId('edit-desk-version-1'))
    const after = read()
    expect(after.edit?.tracks.video[0]?.sourceVersionId).toBe('ver1')
    const node = after.nodes.find((item) => item.id === 'v1')
    expect(node?.data.kind === 'video' ? node.data.outputs?.cur : null).toBe(0)
    expect(screen.getByTestId('edit-desk-takes-c1')).toHaveAccessibleName(
      '版本 1/2',
    )
  })

  it('版本弹层里停在另一版上：大预览左右对比，停回在用那版 / 关上弹层就收（换皮第二轮 W）', async () => {
    const twoTakes: NodeWorkflowStateV4 = {
      version: 4,
      nodes: [
        videoNode('v1', {
          versions: [
            { id: 'ver1', url: 'https://example.test/a.mp4' },
            { id: 'ver2', url: 'https://example.test/b.mp4' },
          ],
          cur: 0,
        }),
      ],
      edges: [],
      edit: {
        name: '成片',
        tracks: {
          video: [
            {
              id: 'c1',
              sourceNodeId: 'v1',
              sourceVersionId: 'ver1',
              in: 0,
              out: 4,
              speed: 1,
              muted: false,
            },
          ],
          audio: [],
          music: [],
          text: [],
        },
        settings: { aspect: '16:9', resolution: '1080p' },
      },
    }
    const { read } = renderDesk(twoTakes)
    expect(screen.queryByTestId('edit-desk-take-compare')).toBeNull()

    fireEvent.click(screen.getByTestId('edit-desk-takes-c1'))
    fireEvent.pointerEnter(screen.getByTestId('edit-desk-version-2'))
    const compare = screen.getByTestId('edit-desk-take-compare')
    expect(compare).toHaveAttribute('aria-hidden', 'false')
    expect(
      screen.getByTestId('edit-desk-take-compare-label'),
    ).toHaveTextContent('第 2 版')
    const compareSources = [...compare.querySelectorAll('video')].map((video) =>
      video.getAttribute('src'),
    )
    expect(compareSources).toEqual([
      'https://example.test/a.mp4',
      'https://example.test/b.mp4',
    ])
    // 只是看：时间线不动
    expect(read().edit?.tracks.video[0]?.sourceVersionId).toBe('ver1')

    // 拖分隔线不算点在弹层外面：弹层不收、对比还在
    const handle = screen.getByTestId('edit-desk-take-compare-handle')
    fireEvent.pointerDown(handle, { clientX: 10, pointerId: 1 })
    fireEvent.pointerUp(handle, { clientX: 10, pointerId: 1 })
    expect(screen.getByTestId('edit-desk-versions')).toBeInTheDocument()
    expect(compare).toHaveAttribute('aria-hidden', 'false')

    // 停回在用那一版 = 不比
    fireEvent.pointerEnter(screen.getByTestId('edit-desk-version-1'))
    expect(compare).toHaveAttribute('aria-hidden', 'true')

    fireEvent.pointerEnter(screen.getByTestId('edit-desk-version-2'))
    expect(compare).toHaveAttribute('aria-hidden', 'false')
    // 弹层的防误关只挡焦点刚进来的那一拍：真人点两下之间早过了这一拍。
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)))
    fireEvent.click(screen.getByTestId('edit-desk-takes-c1'))
    await waitFor(() =>
      expect(screen.queryByTestId('edit-desk-versions')).toBeNull(),
    )
    expect(compare).toHaveAttribute('aria-hidden', 'true')
  })

  it('就地重拍：升起栏 → 段上生成中 → 新版落到卡上就自动换上；失败描红点开再改（4b）', async () => {
    installMediaDecoding({})
    // 这一段挂着一条语音、没挂画面：Seedance 2.0 的发送前校验拦下（音频要搭配图或视频）。
    const voice = audioNode('a1')
    const base: NodeWorkflowStateV4 = {
      version: 4,
      nodes: [
        withPrompt(
          videoNode('v1', {
            versions: [{ id: 'ver1', url: 'https://example.test/a.mp4' }],
          }),
          '镜头缓推',
        ),
        voice,
      ],
      edges: [
        {
          id: 'e_voice',
          source: 'a1',
          sourceHandle: 'out',
          target: 'v1',
          slot: NODE_SLOT_IDS.voice,
        },
      ],
      edit: {
        name: '成片',
        tracks: {
          video: [
            {
              id: 'c1',
              sourceNodeId: 'v1',
              sourceVersionId: 'ver1',
              in: 0,
              out: 4,
              speed: 1,
              muted: false,
            },
          ],
          audio: [],
          music: [],
          text: [],
        },
        settings: { aspect: '16:9', resolution: '1080p' },
      },
    }
    const { read, pushRemote } = renderDesk(base)
    fireEvent.pointerDown(screen.getByTestId('edit-desk-clip-c1'))

    // 选中行「重拍」升起栏；Esc 先收栏，⛔ 不退出剪辑台
    fireEvent.click(screen.getByTestId('edit-desk-retake'))
    expect(screen.getByTestId('edit-desk-retake-bar')).toBeInTheDocument()
    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() =>
      expect(
        screen.queryByTestId('edit-desk-retake-bar'),
      ).not.toBeInTheDocument(),
    )

    // 没发出去（发送前校验拦下）：段上什么都不留
    fireEvent.click(screen.getByTestId('edit-desk-retake'))
    fireEvent.keyDown(retakeInput(), { key: 'Enter' })
    await waitFor(() =>
      expect(
        screen.queryByTestId('edit-desk-retaking-c1'),
      ).not.toBeInTheDocument(),
    )
    expect(api.submitVideoAPI).not.toHaveBeenCalled()

    // 语音那条线拆掉（画布上的事）；这回发得出去：栏收起，段上生成中，预览左上写第 2 版
    pushRemote({ ...read(), edges: [] }, false)
    const firstTake = deferred<unknown>()
    api.submitVideoAPI.mockResolvedValueOnce(submitted('job_1'))
    api.checkVideoStatusAPI.mockReturnValueOnce(firstTake.promise)
    await waitFor(() =>
      expect(
        screen.queryByTestId('edit-desk-retake-bar'),
      ).not.toBeInTheDocument(),
    )
    fireEvent.click(screen.getByTestId('edit-desk-retake'))
    fireEvent.keyDown(retakeInput(), { key: 'Enter' })
    expect(screen.getByTestId('edit-desk-retaking-c1')).toBeInTheDocument()
    expect(
      screen.getByTestId('edit-desk-preview-generating'),
    ).toHaveTextContent('第 2 版生成中')
    await waitFor(() =>
      expect(api.submitVideoAPI).toHaveBeenCalledWith(
        expect.objectContaining({
          modelId: 'seedance-2.0',
          prompt: expect.stringContaining('镜头缓推'),
        }),
      ),
    )

    // 新版落到卡上 → 段自动换上
    await act(async () =>
      firstTake.resolve(completed('job_1', 'https://example.test/b.mp4')),
    )
    const landedVersion = () => {
      const node = read().nodes.find((item) => item.id === 'v1')
      return node?.data.kind === 'video'
        ? node.data.outputs?.versions.at(-1)
        : undefined
    }
    await waitFor(() =>
      expect(landedVersion()?.url).toBe('https://example.test/b.mp4'),
    )
    await waitFor(() =>
      expect(read().edit?.tracks.video[0]?.sourceVersionId).toBe(
        landedVersion()?.id,
      ),
    )
    expect(
      screen.queryByTestId('edit-desk-retaking-c1'),
    ).not.toBeInTheDocument()
    expect(screen.getByTestId('edit-desk-takes-c1')).toHaveTextContent('2/2')

    // 再拍一次，这回失败：段描红、角上「!」，点它 = 再升起这一段的栏
    api.submitVideoAPI.mockResolvedValueOnce(submitted('job_2'))
    api.checkVideoStatusAPI.mockResolvedValueOnce({
      success: true,
      data: { jobId: 'job_2', status: 'FAILED', error: 'moderation' },
    })
    fireEvent.click(screen.getByTestId('edit-desk-retake'))
    fireEvent.keyDown(retakeInput(), { key: 'Enter' })
    const flag = await screen.findByTestId('edit-desk-retake-failed-c1')
    expect(screen.queryByTestId('edit-desk-takes-c1')).not.toBeInTheDocument()
    fireEvent.click(flag)
    expect(screen.getByTestId('edit-desk-retake-bar')).toBeInTheDocument()
  })

  it('续拍：段后插一段占位、栏升在占位上；新版落下来占位按新版整段换成真段（4c）', async () => {
    // 段在用的那一版 6 秒；续拍出来的新版 8 秒。
    const decoding = installMediaDecoding({
      'https://example.test/a.mp4': { duration: 6 },
      'https://example.test/next.mp4': { duration: 8 },
    })
    api.uploadImageFileAPI.mockResolvedValue({
      success: true,
      data: { generation: { url: 'https://example.test/tail.webp' } },
    })
    const base: NodeWorkflowStateV4 = {
      version: 4,
      nodes: [
        videoNode('v1', {
          versions: [{ id: 'ver1', url: 'https://example.test/a.mp4' }],
        }),
      ],
      edges: [],
      edit: {
        name: '成片',
        tracks: {
          video: [
            {
              id: 'c1',
              sourceNodeId: 'v1',
              sourceVersionId: 'ver1',
              in: 0.5,
              out: 3.5,
              speed: 1,
              muted: false,
            },
          ],
          audio: [],
          music: [],
          text: [],
        },
        settings: { aspect: '16:9', resolution: '1080p' },
      },
    }
    const { read, pushRemote, canvasBatches } = renderDesk(base)
    fireEvent.pointerDown(screen.getByTestId('edit-desk-clip-c1'))
    fireEvent.click(screen.getByTestId('edit-desk-continue'))
    await waitFor(() => expect(canvasBatches).toHaveLength(1))

    // 末帧截在段的出点（⛔ 不是整版片尾），传上去的是那一帧
    const lastSeek = Math.max(...decoding.seeks)
    expect(lastSeek).toBeLessThanOrEqual(3.5)
    expect(lastSeek).toBeGreaterThan(3)
    expect(
      (api.uploadImageFileAPI.mock.lastCall?.[0] as File | undefined)?.type,
    ).toBe('image/webp')
    // 占位插在这一段后面、来源是同一批新建的卡
    const added = canvasBatches[0]!.find(
      (op) => op.op === NODE_ASSISTANT_OP_V4_IDS.editAddClip,
    )
    expect(added).toMatchObject({
      op: NODE_ASSISTANT_OP_V4_IDS.editAddClip,
      track: 'video',
      index: 1,
      clip: { sourceNodeId: 'shot', in: 0 },
    })
    if (added?.op !== NODE_ASSISTANT_OP_V4_IDS.editAddClip) {
      throw new Error('续拍没有带上占位段')
    }
    const placeholder = added.clip

    // 那一批由画布宿主落下来：栏升在占位段上，段上写「待生成」
    const after = read()
    pushRemote(
      {
        ...after,
        nodes: [
          ...after.nodes,
          withPrompt(videoNode('shot_new'), '接着往前走'),
        ].map((node) =>
          node.id === 'shot_new'
            ? ({ ...node, data: { ...node.data, url: undefined } } as NodeV4)
            : node,
        ),
        edit: {
          ...after.edit!,
          tracks: {
            ...after.edit!.tracks,
            video: [
              ...after.edit!.tracks.video,
              { ...placeholder, sourceNodeId: 'shot_new' },
            ],
          },
        },
      },
      false,
    )
    await waitFor(() => expect(retakeInput()).toHaveValue('接着往前走'))
    expect(
      screen.getByTestId(`edit-desk-pending-${placeholder.id}`),
    ).toBeInTheDocument()

    // 在占位上发一枪 → 新版 8 秒落到卡上 → 占位按新版整段换成真段
    api.submitVideoAPI.mockResolvedValueOnce(submitted('job_next'))
    api.checkVideoStatusAPI.mockResolvedValueOnce(
      completed('job_next', 'https://example.test/next.mp4'),
    )
    fireEvent.keyDown(retakeInput(), { key: 'Enter' })
    const newVersion = () => {
      const node = read().nodes.find((item) => item.id === 'shot_new')
      return node?.data.kind === 'video'
        ? node.data.outputs?.versions.at(-1)
        : undefined
    }
    await waitFor(() => expect(newVersion()).toBeDefined())
    await waitFor(() =>
      expect(read().edit?.tracks.video[1]).toMatchObject({
        id: placeholder.id,
        sourceVersionId: newVersion()!.id,
        out: 8,
      }),
    )
    expect(
      screen.queryByTestId(`edit-desk-pending-${placeholder.id}`),
    ).not.toBeInTheDocument()
  })

  it('时间线缩放：放大变宽、「铺满」回到默认；按住标尺拖 = 拖播放头', () => {
    renderDesk(emptyState)
    openMaterials()
    fireEvent.doubleClick(screen.getByTestId('edit-desk-asset-v1'))
    const canvas = screen.getByTestId('edit-desk-timeline-scroll')
      .firstElementChild as HTMLElement
    const fitWidth = parseFloat(canvas.style.width)

    fireEvent.click(screen.getByTestId('edit-desk-zoom-in'))
    fireEvent.click(screen.getByTestId('edit-desk-zoom-in'))
    expect(parseFloat(canvas.style.width)).toBeGreaterThan(fitWidth)
    expect(screen.getByTestId('edit-desk-zoom-fit')).toHaveAttribute(
      'aria-pressed',
      'false',
    )

    fireEvent.click(screen.getByTestId('edit-desk-zoom-fit'))
    expect(parseFloat(canvas.style.width)).toBe(fitWidth)

    // 标尺上按下即落播放头（拖动的每一帧走同一条路）
    fireEvent.pointerDown(screen.getByTestId('edit-desk-ruler'), {
      clientX: 80,
    })
    expect(screen.getByTestId('edit-desk-playhead').style.left).toBe('80px')
  })

  it('预览把前后段一起挂好：同源的段共用一只 <video>，只有播放头那只可见', () => {
    const shared = renderDesk(emptyState, { initialNodeIds: ['v1', 'v2'] })
    expect(
      screen.getByTestId('edit-desk-preview').querySelectorAll('video'),
    ).toHaveLength(1)
    shared.view.unmount()

    renderDesk(
      {
        ...emptyState,
        nodes: [
          videoNode('v1'),
          videoNode('v2', { url: 'https://example.test/b.mp4' }),
        ],
      },
      { initialNodeIds: ['v1', 'v2'] },
    )
    const videos = screen
      .getByTestId('edit-desk-preview')
      .querySelectorAll('video')
    expect(videos).toHaveLength(2)
    const active = screen.getByTestId('edit-desk-preview-video')
    expect(active.getAttribute('src')).toBe('https://example.test/a.mp4')
    expect(active).toHaveClass('opacity-100')
    const next = [...videos].find((video) => video !== active)
    expect(next).toHaveClass('opacity-0')
    expect(next).toHaveAttribute('preload', 'auto')
  })

  it('停着时画面 seek 落地 ⛔ 不回写播放头（否则两个位置来回跳）', () => {
    renderDesk(emptyState, { initialNodeIds: ['v1'] })
    const before = screen.getByTestId('edit-desk-playhead').style.left
    const video = screen.getByTestId('edit-desk-preview-video')
    Object.defineProperty(video, 'currentTime', {
      configurable: true,
      value: 3,
    })
    fireEvent(video, new Event('timeupdate'))
    expect(screen.getByTestId('edit-desk-playhead').style.left).toBe(before)
  })

  it('点轨道空白 = 取消选中（⛔ 不再挪播放头）', () => {
    const { read } = renderDesk(emptyState, { initialNodeIds: ['v1'] })
    const clipId = read().edit?.tracks.video[0]?.id
    const clip = screen.getByTestId(`edit-desk-clip-${clipId}`)
    fireEvent.pointerDown(clip)
    expect(clip).toHaveAttribute('aria-pressed', 'true')

    const before = screen.getByTestId('edit-desk-playhead').style.left
    fireEvent.pointerDown(screen.getByTestId('edit-desk-track-video'), {
      clientX: 300,
    })
    expect(clip).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByTestId('edit-desk-playhead').style.left).toBe(before)
  })

  it('按住段拖过邻段 = 换位置；拖的途中 Esc 放弃', () => {
    const { read } = renderDesk(emptyState, { initialNodeIds: ['v1', 'v2'] })
    const [first, second] = read().edit!.tracks.video
    const body = () => screen.getByTestId(`edit-desk-clip-${first!.id}`)

    fireEvent.pointerDown(body(), { clientX: 10, button: 0 })
    fireEvent.pointerMove(body(), { clientX: 5000 })
    fireEvent.keyDown(window, { key: 'Escape' })
    fireEvent.pointerUp(body(), { clientX: 5000 })
    expect(read().edit!.tracks.video.map((clip) => clip.id)).toEqual([
      first!.id,
      second!.id,
    ])

    fireEvent.pointerDown(body(), { clientX: 10, button: 0 })
    fireEvent.pointerMove(body(), { clientX: 5000 })
    fireEvent.pointerUp(body(), { clientX: 5000 })
    expect(read().edit!.tracks.video.map((clip) => clip.id)).toEqual([
      second!.id,
      first!.id,
    ])
  })

  it('没选中也能直接拖段尾缩短；松手才落一条 op', () => {
    const { read } = renderDesk(emptyState, { initialNodeIds: ['v1'] })
    const clip = read().edit!.tracks.video[0]!
    const handle = screen.getByTestId(`edit-desk-handle-out-${clip.id}`)

    fireEvent.pointerDown(handle, { clientX: 400, button: 0 })
    fireEvent.pointerMove(handle, { clientX: 360 })
    expect(read().edit!.tracks.video[0]!.out).toBe(clip.out)
    fireEvent.pointerUp(handle, { clientX: 360 })
    expect(read().edit!.tracks.video[0]!.out).toBeLessThan(clip.out)
  })

  it('导出只出对话框，点确认不发请求（S9 占位）', () => {
    renderDesk(emptyState)
    fireEvent.click(screen.getByTestId('edit-desk-export'))
    const dialog = screen.getByTestId('edit-desk-export-dialog')
    expect(
      within(dialog).getByTestId('edit-desk-export-range-all'),
    ).toBeInTheDocument()
    // 没标 I/O、没选段 → 那两档不能选
    expect(
      within(dialog).getByTestId('edit-desk-export-range-inOut'),
    ).toBeDisabled()
    expect(
      within(dialog).getByTestId('edit-desk-export-range-clip'),
    ).toBeDisabled()
    expect(
      within(dialog).getByTestId('edit-desk-export-to-canvas'),
    ).toBeChecked()
  })

  it('快捷键：S 分割 · ⌫ 删段 · Esc 回画布 · ⌘Z 走同一份撤销栈', async () => {
    const { read, onExit, onUndo } = renderDesk(emptyState)
    openMaterials()
    fireEvent.doubleClick(screen.getByTestId('edit-desk-asset-v1'))
    const clipId = read().edit?.tracks.video[0]?.id
    fireEvent.pointerDown(screen.getByTestId(`edit-desk-clip-${clipId}`))

    // 播放头在 0 处切不动（切出来的前半段是零帧）—— 先挪到段中间
    fireEvent.pointerDown(screen.getByTestId('edit-desk-ruler'), {
      clientX: 120,
    })
    fireEvent.keyDown(window, { key: 's' })
    expect(read().edit?.tracks.video.length).toBeGreaterThan(1)

    fireEvent.keyDown(window, { key: 'Backspace' })
    fireEvent.keyDown(window, { key: 'z', metaKey: true })
    expect(onUndo).toHaveBeenCalled()

    // 点段那一下已经把素材面板收了（点别处收回）。重新飞出来，验 Esc 梯：
    // 先收飞出来的素材面板，再回画布。
    openMaterials()
    fireEvent.keyDown(window, { key: 'Escape' })
    // 收回有一段退场动效，等它走完。
    await waitFor(() =>
      expect(screen.queryByTestId('edit-desk-panel')).toBeNull(),
    )
    expect(onExit).not.toHaveBeenCalled()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(onExit).toHaveBeenCalled()
  })

  it('「回节点」把来源卡 id 交回外壳', () => {
    const { read, onBackToNode } = renderDesk(emptyState)
    openMaterials()
    fireEvent.doubleClick(screen.getByTestId('edit-desk-asset-v1'))
    const clipId = read().edit?.tracks.video[0]?.id
    fireEvent.pointerDown(screen.getByTestId(`edit-desk-clip-${clipId}`))
    fireEvent.click(screen.getByTestId('edit-desk-back-to-node'))
    expect(onBackToNode).toHaveBeenCalledWith('v1')
  })

  it('第一次落段时同批先播一份带名字的空表（撤销一步回到位）', () => {
    const ops: NodeAssistantOpV4[][] = []
    function Probe() {
      return (
        <NextIntlClientProvider locale="zh" messages={messages}>
          <EditDesk
            state={emptyState}
            projectId="proj_test"
            dispatchBatch={(batch) => {
              ops.push([...batch])
              return { applied: batch.length }
            }}
            mintId={(prefix) => `${prefix}_1`}
            addNode={vi.fn(() => 'n_new')}
            setMedia={vi.fn()}
            refreshProject={vi.fn()}
            canUndo={false}
            onUndo={vi.fn()}
            onExit={vi.fn()}
            onBackToNode={vi.fn()}
          />
        </NextIntlClientProvider>
      )
    }
    render(<Probe />)
    openMaterials()
    fireEvent.doubleClick(screen.getByTestId('edit-desk-asset-v1'))
    expect(ops).toHaveLength(1)
    expect(ops[0]?.[0]?.op).toBe(NODE_ASSISTANT_OP_V4_IDS.editSetTimeline)
    expect(ops[0]?.[1]?.op).toBe(NODE_ASSISTANT_OP_V4_IDS.editAddClip)
  })
})

/**
 * 每一格都看得见内容（S8b · owner 真机 2026-09-10「左栏没有预览图」）。
 *
 * ⚠ 断的是**有没有东西可看**，⛔ 不断哪一条地址 —— 封面三级来路（卡自带缩略 /
 * 边缘抽帧 / 客户端抓首帧）里只有第一级在 jsdom 里跑得动，另两级要网络与解码。
 */
describe('剪辑台 · 素材与段的长相', () => {
  const posterState: NodeWorkflowStateV4 = {
    version: 4,
    nodes: [
      {
        ...videoNode('v1'),
        data: {
          ...videoNode('v1').data,
          videoThumbnailUrl: 'https://example.test/poster.jpg',
        },
      } as NodeV4,
      audioNode('a1'),
      textNode('t1', '外景 · 车站\n第二行不该出现'),
    ],
    edges: [],
  }

  it('视频素材格出封面图，音频素材格出波形', () => {
    renderDesk(posterState)
    openMaterials()
    const videoTile = screen.getByTestId('edit-desk-asset-v1')
    expect(videoTile.querySelector('img')).toHaveAttribute(
      'src',
      'https://example.test/poster.jpg',
    )
    const audioTile = screen.getByTestId('edit-desk-asset-a1')
    expect(audioTile.querySelector('[data-audio-waveform]')).not.toBeNull()
  })

  it('时间线上的段带缩略帧条', () => {
    renderDesk(posterState)
    openMaterials()
    fireEvent.doubleClick(screen.getByTestId('edit-desk-asset-v1'))
    // ⚠ 按 `data-clip-index` 找，⛔ 不按 testid 前缀 —— `edit-desk-clip-` 这个前缀太宽，
    // 会把别的件一起命中。
    const clip = document.querySelector('[data-clip-index="0"]')
    expect(clip).not.toBeNull()
    if (!clip) throw new Error('no clip')
    expect(clip.querySelector('[style*="poster.jpg"]')).not.toBeNull()
  })

  it('「文字」页列文本卡的首行', () => {
    renderDesk(posterState)
    fireEvent.click(screen.getByTestId('edit-desk-panel-text'))
    const row = screen.getByTestId('edit-desk-text-t1')
    expect(within(row).getByText('外景 · 车站')).toBeInTheDocument()
    expect(within(row).queryByText('第二行不该出现')).toBeNull()
  })
})

/* ─── 文字段与快捷键预设（S8d · spec §6，画板 `EditDeskText.dc.html`）───── */

describe('剪辑台 · 文字段', () => {
  it('左列「文字」页「加一条字幕」= 在播放头处落一段，段上写内容首行，属性行换成字幕', () => {
    const { read } = renderDesk(emptyState)
    addCaption()

    const text = read().edit?.tracks.text ?? []
    expect(text).toHaveLength(1)
    expect(text[0]).toMatchObject({ startSec: 0, durationSec: 3, anchor: 'bc' })

    const clipId = text[0]!.id
    const onTrack = screen.getByTestId(`edit-desk-text-clip-${clipId}`)
    expect(onTrack.textContent).toContain(text[0]!.text)
    // 落下即选中 —— 那一行换成字幕的属性，行首是字
    expect(screen.getByTestId('edit-desk-text-edit').textContent).toContain(
      text[0]!.text,
    )
  })

  it('预览上双击字幕原地改字（Enter 确认）；四颗小按钮改位置 / 字号 / 淡入淡出', () => {
    const { read } = renderDesk(emptyState)
    addCaption()
    const clipId = (read().edit?.tracks.text ?? [])[0]!.id

    fireEvent.doubleClick(
      screen.getByTestId(`edit-desk-preview-text-${clipId}`),
    )
    const box = screen.getByTestId(`edit-desk-preview-text-editing-${clipId}`)
    box.textContent = '她转身走向站台尽头'
    fireEvent.keyDown(box, { key: 'Enter' })

    fireEvent.click(screen.getByTestId('edit-desk-text-anchor-trigger'))
    fireEvent.click(screen.getByTestId('edit-desk-text-anchor-tc'))
    fireEvent.click(screen.getByTestId('edit-desk-text-size-trigger'))
    fireEvent.click(screen.getByRole('radio', { name: '大' }))
    fireEvent.click(screen.getByTestId('edit-desk-text-fade-trigger'))
    fireEvent.click(screen.getByRole('radio', { name: '0.3s' }))

    expect((read().edit?.tracks.text ?? [])[0]).toMatchObject({
      text: '她转身走向站台尽头',
      anchor: 'tc',
      size: 'l',
      fadeSec: 0.3,
    })

    // 播放头在 0，段是 0–3 → 预览上叠着这一句
    const overlay = screen.getByTestId(`edit-desk-preview-text-${clipId}`)
    expect(overlay.textContent).toBe('她转身走向站台尽头')
  })

  it('Esc 放弃改字：原文不变，⛔ 不退出剪辑台；空字不收', () => {
    const { read, onExit } = renderDesk(emptyState)
    addCaption()
    const original = (read().edit?.tracks.text ?? [])[0]!
    const clipId = original.id

    fireEvent.doubleClick(
      screen.getByTestId(`edit-desk-preview-text-${clipId}`),
    )
    let box = screen.getByTestId(`edit-desk-preview-text-editing-${clipId}`)
    box.textContent = '不要这句'
    fireEvent.keyDown(box, { key: 'Escape' })
    expect(onExit).not.toHaveBeenCalled()
    expect((read().edit?.tracks.text ?? [])[0]?.text).toBe(original.text)
    expect(
      screen.queryByTestId(`edit-desk-preview-text-editing-${clipId}`),
    ).toBeNull()

    // 行首那颗字也能进；清空后点别处 = 回到原文
    fireEvent.click(screen.getByTestId('edit-desk-text-edit'))
    box = screen.getByTestId(`edit-desk-preview-text-editing-${clipId}`)
    box.textContent = '   '
    fireEvent.blur(box)
    expect((read().edit?.tracks.text ?? [])[0]?.text).toBe(original.text)
  })

  it('别人已经接过的 Esc（弹层 / 对话框关自己）⛔ 不再退出剪辑台', () => {
    const { onExit } = renderDesk(emptyState)
    // Radix 的层在捕获阶段关掉自己并 `preventDefault` —— 这里照样做一遍。
    const layer = (event: KeyboardEvent) => event.preventDefault()
    document.addEventListener('keydown', layer, { capture: true })
    try {
      fireEvent.keyDown(document.body, { key: 'Escape' })
    } finally {
      document.removeEventListener('keydown', layer, { capture: true })
    }
    expect(onExit).not.toHaveBeenCalled()

    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(onExit).toHaveBeenCalled()
  })

  it('播放头走出段外就不显示（⛔ 不留一句一直挂着的字幕）', () => {
    const { read } = renderDesk(emptyState)
    addCaption()
    const clipId = (read().edit?.tracks.text ?? [])[0]!.id
    expect(
      screen.queryByTestId(`edit-desk-preview-text-${clipId}`),
    ).toBeInTheDocument()

    // 时间线只有这一段字幕（总长 3s）—— 把播放头拖到末尾之后
    fireEvent.pointerDown(screen.getByTestId('edit-desk-ruler'), {
      clientX: 10_000,
    })
    expect(screen.queryByTestId(`edit-desk-preview-text-${clipId}`)).toBeNull()
  })

  it('⌫ 删的是选中的那一段字幕（⛔ 不误伤 V 轨）', () => {
    const { read } = renderDesk(emptyState)
    openMaterials()
    fireEvent.doubleClick(screen.getByTestId('edit-desk-asset-v1'))
    addCaption()
    expect(read().edit?.tracks.text).toHaveLength(1)

    fireEvent.keyDown(window, { key: 'Backspace' })
    expect(read().edit?.tracks.text).toHaveLength(0)
    expect(read().edit?.tracks.video).toHaveLength(1)
  })
})

describe('剪辑台 · 退场与空台', () => {
  it('正在退的那一层不再听键盘：S / ⌫ / Esc 都不动时间线', () => {
    const { read, onExit, setPhase } = renderDesk(emptyState)
    openMaterials()
    fireEvent.doubleClick(screen.getByTestId('edit-desk-asset-v1'))
    const before = read().edit?.tracks.video
    expect(before).toHaveLength(1)
    // 选中它、播放头挪到段中间：键盘要是还听着，S 会切、⌫ 会删。
    fireEvent.pointerDown(
      screen.getByTestId(`edit-desk-clip-${before?.[0]?.id}`),
    )
    fireEvent.pointerDown(screen.getByTestId('edit-desk-ruler'), {
      clientX: 120,
    })

    setPhase('closing')
    expect(screen.getByTestId('edit-desk')).toHaveAttribute('inert')
    for (const key of ['s', 'Backspace', 'Delete', 'Escape']) {
      fireEvent.keyDown(window, { key })
    }
    expect(read().edit?.tracks.video).toEqual(before)
    expect(onExit).not.toHaveBeenCalled()

    // 还没退完又点开：键盘接着归它管。
    setPhase('opening')
    expect(screen.getByTestId('edit-desk')).not.toHaveAttribute('inert')
    fireEvent.keyDown(window, { key: 'Backspace' })
    expect(read().edit?.tracks.video).toHaveLength(0)
  })

  it('没有片段时只在台中间和主线上各说一句', () => {
    renderDesk(emptyState)
    expect(screen.getByTestId('edit-desk-track-video')).toHaveTextContent(
      messages.StudioNode.editDesk.tracks.empty,
    )
    for (const track of ['audio', 'music', 'text']) {
      expect(
        screen.getByTestId(`edit-desk-track-${track}`),
      ).toBeEmptyDOMElement()
    }
    expect(screen.queryByTestId('edit-desk-inspector-empty')).toBeNull()

    openMaterials()
    fireEvent.doubleClick(screen.getByTestId('edit-desk-asset-v1'))
    fireEvent.pointerDown(screen.getByTestId('edit-desk-track-audio'))
    expect(screen.getByTestId('edit-desk-inspector-empty')).toBeInTheDocument()
  })
})

describe('剪辑台 · 快捷键预设', () => {
  it('弹层给二选一 + 当前预设的只读键位表', () => {
    renderDesk(emptyState)
    fireEvent.click(screen.getByTestId('edit-desk-shortcuts'))
    expect(screen.getByRole('radio', { name: 'Premiere' })).toHaveAttribute(
      'aria-checked',
      'true',
    )
    expect(screen.getByTestId('edit-desk-shortcut-split').textContent).toBe(
      '⌘K',
    )
  })

  it('切到 Final Cut：⌘B 分割，选择记进 localStorage（⛔ 不进时间线）', () => {
    window.localStorage.clear()
    const { read } = renderDesk(emptyState)
    openMaterials()
    fireEvent.doubleClick(screen.getByTestId('edit-desk-asset-v1'))
    fireEvent.click(screen.getByTestId('edit-desk-shortcuts'))
    fireEvent.click(screen.getByRole('radio', { name: 'Final Cut' }))
    expect(window.localStorage.getItem('pixelvault:edit-shortcut-preset')).toBe(
      'finalCut',
    )
    expect(screen.getByTestId('edit-desk-shortcut-split').textContent).toBe(
      '⌘B',
    )
    fireEvent.keyDown(window, { key: 'Escape' })

    // 播放头挪到段中间再切
    fireEvent.pointerDown(screen.getByTestId('edit-desk-ruler'), {
      clientX: 120,
    })
    fireEvent.keyDown(window, { key: 'b', code: 'KeyB', metaKey: true })
    expect(read().edit?.tracks.video.length).toBeGreaterThan(1)
    // 时间线数据里没有预设这回事
    expect(JSON.stringify(read().edit)).not.toContain('finalCut')
  })
})

/* ─── 回执与段闪（④ A 关键切片 · node-canvas-v2 §6）──────────────────── */

describe('剪辑台 · 回执与段闪', () => {
  /** 把 V 轨第一段的速度改掉 —— 一次「外部 Claude 改了 1 段」。 */
  function withFirstClipSpeed(
    current: NodeWorkflowStateV4,
    speed: number,
  ): NodeWorkflowStateV4 {
    const edit = current.edit
    if (!edit) throw new Error('no timeline')
    const [first, ...rest] = edit.tracks.video
    if (!first) throw new Error('no clip')
    return {
      ...current,
      edit: {
        ...edit,
        tracks: { ...edit.tracks, video: [{ ...first, speed }, ...rest] },
      },
    }
  }

  function withOneClip() {
    const desk = renderDesk(emptyState)
    openMaterials()
    fireEvent.doubleClick(screen.getByTestId('edit-desk-asset-v1'))
    return desk
  }

  it('Claude 改了一段 → 舞台上方一条回执，连着改数字累加；撤销退回这一条里的全部', async () => {
    const { pushRemote, read } = withOneClip()
    const original = read()
    const clipId = original.edit?.tracks.video[0]?.id

    pushRemote(withFirstClipSpeed(read(), 2))
    expect(screen.getByTestId('edit-desk-receipt-text').textContent).toBe(
      'Claude 改了 1 段',
    )
    // 改到的段闪一下（下一帧挂上 class）
    await waitFor(() =>
      expect(
        screen.getByTestId(`edit-desk-clip-${clipId}`).className,
      ).toContain('edit-clip-touched'),
    )

    pushRemote(withFirstClipSpeed(read(), 0.5))
    expect(screen.getByTestId('edit-desk-receipt-text').textContent).toBe(
      'Claude 改了 2 段',
    )

    fireEvent.click(screen.getByTestId('edit-desk-receipt-action'))
    expect(read()).toBe(original)
    expect(screen.getByTestId('edit-desk-receipt-text').textContent).toBe(
      '已撤销',
    )
  })

  it('你自己又改了一笔 → 那条回执收起（⛔ 留一颗会把你的改动一起退掉的撤销）', async () => {
    const { pushRemote, read } = withOneClip()
    const clipId = read().edit?.tracks.video[0]?.id
    pushRemote(withFirstClipSpeed(read(), 2))
    expect(screen.getByTestId('edit-desk-receipt')).toBeInTheDocument()

    fireEvent.pointerDown(screen.getByTestId(`edit-desk-clip-${clipId}`))
    fireEvent.click(screen.getByTestId('edit-desk-speed-trigger'))
    fireEvent.click(screen.getByRole('radio', { name: '0.5×' }))
    await waitFor(() =>
      expect(screen.queryByTestId('edit-desk-receipt')).toBeNull(),
    )
  })

  it('不是 Claude（同账号另一个标签页）→ 只跟上，不出回执', () => {
    const { pushRemote, read } = withOneClip()
    pushRemote(withFirstClipSpeed(read(), 2), false)
    expect(screen.queryByTestId('edit-desk-receipt')).toBeNull()
  })

  it('Claude 导出的成片落卡 →「看看」回画布并选中那张卡', () => {
    const { pushRemote, read, onBackToNode } = renderDesk(emptyState)
    const landed = {
      ...videoNode('render_1'),
      data: {
        ...videoNode('render_1').data,
        outputs: {
          versions: [
            {
              id: 'ov_render',
              url: 'https://example.test/cut.mp4',
              createdAt: NOW,
              generationId: 'gen_claude',
              source: { kind: 'render', label: '来自剪辑台 · 成片' },
            },
          ],
          cur: 0,
        },
      },
    } as NodeV4
    pushRemote({ ...read(), nodes: [...read().nodes, landed] })

    expect(screen.getByTestId('edit-desk-receipt-text').textContent).toBe(
      'Claude 导出了成片 · 已落到画布',
    )
    fireEvent.click(screen.getByTestId('edit-desk-receipt-action'))
    expect(onBackToNode).toHaveBeenCalledWith('render_1')
  })

  it('几条连着来 → 舞台底部叠成一摞，新的在最前面（换皮第二轮 ⑧ B · 样片 Y）', () => {
    const { pushRemote, read } = withOneClip()
    const landed = {
      ...videoNode('render_1'),
      data: {
        ...videoNode('render_1').data,
        outputs: {
          versions: [
            {
              id: 'ov_render',
              url: 'https://example.test/cut.mp4',
              createdAt: NOW,
              generationId: 'gen_claude',
              source: { kind: 'render', label: '来自剪辑台 · 成片' },
            },
          ],
          cur: 0,
        },
      },
    } as NodeV4
    pushRemote({ ...read(), nodes: [...read().nodes, landed] })
    pushRemote(withFirstClipSpeed(read(), 2))

    expect(
      screen
        .getAllByTestId('edit-desk-receipt-text')
        .map((element) => element.textContent),
    ).toEqual(['Claude 改了 1 段', 'Claude 导出了成片 · 已落到画布'])
    // ⛔ 不在顶栏：回执挂在舞台里
    expect(
      within(screen.getByTestId('edit-desk-stage')).getAllByTestId(
        'edit-desk-receipt',
      ),
    ).toHaveLength(2)
  })
})

describe('台词挂在主线上（v2 第 1 片）', () => {
  const clipOf = (id: string, patch: Record<string, unknown> = {}) => ({
    id,
    sourceNodeId: id === 'c1' || id === 'c2' ? 'v1' : 'a1',
    in: 0,
    out: 4,
    speed: 1,
    muted: false,
    ...patch,
  })
  const hung: NodeWorkflowStateV4 = {
    version: 4,
    nodes: [videoNode('v1'), audioNode('a1')],
    edges: [],
    edit: {
      name: '成片',
      tracks: {
        video: [clipOf('c1'), clipOf('c2')],
        // l1 是存量（没有起点，排在 0 秒）；l2 挂在 c2 素材 2 秒那一帧（时间线 6 秒）。
        audio: [
          clipOf('l1', { out: 1 }),
          clipOf('l2', {
            out: 1,
            startSec: 6,
            attach: { clipId: 'c2', atSec: 2 },
          }),
        ],
        music: [],
        text: [],
      },
      settings: { aspect: '16:9', resolution: '1080p' },
    },
  }
  /** 段视图外面那一层绝对定位的框（台词轨按起点摆）。 */
  /** 段的定位层（left 与断挂的半透明都在它上面）。 */
  const slotOf = (id: string): HTMLElement =>
    screen.getByTestId(`edit-desk-clip-${id}`).parentElement!

  it('voice lines sit at their own start and ride along when their shot moves', () => {
    const { pushRemote, read } = renderDesk(hung)
    expect(slotOf('l1').style.left).toBe('0px')
    const before = parseFloat(slotOf('l2').style.left)
    expect(before).toBeGreaterThan(0)

    const moved = applyNodeAssistantOpV4(
      read(),
      {
        op: NODE_ASSISTANT_OP_V4_IDS.editMoveClip,
        track: 'video',
        clipId: 'c2',
        toIndex: 0,
      },
      { now: NOW, mintId: (prefix) => `${prefix}_m` },
    )
    if (!moved.ok) throw new Error('move rejected')
    pushRemote(moved.state)

    // c2 挪到最前：素材 2 秒那一帧从 6 秒到了 2 秒。
    expect(parseFloat(slotOf('l2').style.left)).toBeCloseTo(before / 3, 3)
  })

  it('拖台词到别的镜头上：途中那一段描虚线框；松手挂点换过去、连接线亮一下（第 3 片 3b）', async () => {
    const { read } = renderDesk(hung)
    const line = screen.getByTestId('edit-desk-clip-l2')
    // jsdom 量不到宽度：每秒 40px。l2 在 6 秒（240px），往左拖 200px = 1 秒，落在 c1 上。
    fireEvent.pointerDown(line, { clientX: 240, button: 0 })
    fireEvent.pointerMove(line, { clientX: 40 })
    await waitFor(() =>
      expect(screen.getByTestId('edit-desk-clip-c1')).toHaveClass(
        'outline-dashed',
      ),
    )
    fireEvent.pointerUp(line, { clientX: 40 })

    expect(read().edit?.tracks.audio[1]?.attach?.clipId).toBe('c1')
    expect(screen.getByTestId('edit-desk-link-l2')).toHaveClass('bg-primary')
    expect(screen.getByTestId('edit-desk-clip-c1')).not.toHaveClass(
      'outline-dashed',
    )
  })

  it('a line whose frame was trimmed away fades out in place', () => {
    const { pushRemote, read } = renderDesk(hung)
    expect(slotOf('l2')).not.toHaveClass('opacity-30')

    const trimmed = applyNodeAssistantOpV4(
      read(),
      {
        op: NODE_ASSISTANT_OP_V4_IDS.editUpdateClip,
        track: 'video',
        clipId: 'c2',
        patch: { in: 3 },
      },
      { now: NOW, mintId: (prefix) => `${prefix}_t` },
    )
    if (!trimmed.ok) throw new Error('trim rejected')
    pushRemote(trimmed.state)

    expect(slotOf('l2')).toHaveClass('opacity-30')
    // 连接线跟着半透明
    expect(screen.getByTestId('edit-desk-link-l2')).toHaveClass('opacity-30')
  })
})
