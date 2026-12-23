import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState, type ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// 视频卡：真上传 hook、真抽帧（真 `video-frame-capture`）、真生成 hook（真 plan / 提交 /
// 轮询）、真模型选择器、真素材库弹窗、真写作助手栏。只假网络（上传 / 提交 / 状态 / 取消
// 几跳在 api-client 边界上假，其余走 fakeServer）与浏览器缺的那层（媒体解码、2D 画布）。

/** 时长滑杆是 Radix Slider —— 它量 thumb 尺寸要 ResizeObserver（jsdom 没有）。 */
class MockResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
globalThis.ResizeObserver ??=
  MockResizeObserver as unknown as typeof ResizeObserver

vi.mock('next-intl', () => ({
  useTranslations: () =>
    Object.assign(
      (key: string, values?: Record<string, unknown>) =>
        values ? `${key}:${Object.values(values).join('/')}` : key,
      {
        has: () => false,
        rich: (key: string) => key,
        markup: (key: string) => key,
        raw: (key: string) => key,
      },
    ),
  useLocale: () => 'zh',
  useFormatter: () => ({
    number: (value: number) => String(value),
    dateTime: () => 'date',
    relativeTime: () => 'relative-time',
  }),
}))

vi.mock('@xyflow/react', () => ({
  // S6e：卡壳从 RF 拿自己的 id（拖线反馈）。桩里给一个固定值就够。
  useNodeId: () => 'node-1',
  // 加载态 A：卡在屏幕上窄没窄按画布缩放算 —— 桩里固定 100%。
  useStore: <T,>(
    selector: (state: { transform: [number, number, number] }) => T,
  ) => selector({ transform: [0, 0, 1] }),
  Handle: (props: Record<string, unknown>) => (
    <span data-testid="handle" data-slot={props['data-slot'] as string} />
  ),
  Position: { Left: 'left', Right: 'right', Top: 'top', Bottom: 'bottom' },
  NodeToolbar: (props: Record<string, unknown>) =>
    props.isVisible ? (
      <div data-testid={`flow-toolbar-${String(props.position)}`}>
        {props.children as ReactNode}
      </div>
    ) : null,
}))

vi.mock('@clerk/nextjs', () => ({
  useAuth: () => ({ isLoaded: true, isSignedIn: true, userId: 'user-video' }),
}))
vi.mock('@/i18n/navigation', () => ({
  usePathname: () => '/studio/canvas',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}))

/** 网络边界：上传（直传 R2 那一整条）、提交、状态、取消。 */
const api = vi.hoisted(() => ({
  uploadImageFileAPI: vi.fn(),
  uploadVideoFileAPI: vi.fn(),
  submitVideoAPI: vi.fn(),
  checkVideoStatusAPI: vi.fn(),
  cancelGenerationsAPI: vi.fn(),
  submitRenderAPI: vi.fn(),
  getRenderJobAPI: vi.fn(),
}))
vi.mock('@/lib/api-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api-client')>()),
  ...api,
}))
const uploadReferenceAudioAPI = vi.hoisted(() => vi.fn())
vi.mock('@/lib/api-client/voices', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api-client/voices')>()),
  uploadReferenceAudioAPI,
}))

import { NODE_ASSISTANT_OP_V4_IDS } from '@/constants/node-assistant-ops'
import { AI_MODELS } from '@/constants/models'
import { AI_ADAPTER_TYPES } from '@/constants/providers'
import { applyCanvasBatchV4 } from '@/lib/node-canvas-batch-v4'
import { applyInverseV4 } from '@/lib/node-assistant-op-apply-v4'
import { NodeWorkflowStateV4Schema } from '@/types/node-workflow'
import type { NodeAssistantOpV4 } from '@/types/node-assistant-ops'
import { NODE_SLOT_IDS } from '@/constants/node-slots'
import {
  VIDEO_SEND_MODE_IDS,
  videoRailCapacity,
  videoSendMode,
} from '@/constants/video-node-modes'
import { API_ENDPOINTS, VIDEO_GENERATION } from '@/constants/config'
import { ApiKeysProvider } from '@/contexts/api-keys-context'
import { fakeServer } from '@/test/app-harness'
import { installFakeCanvas2d } from '@/test/fake-canvas-2d'
import {
  installFakeMediaElements,
  type FakeMediaElements,
} from '@/test/fake-media-element'
import {
  fakeAssetLibraryRoutes,
  stubBrowserObservers,
} from '@/test/fake-routes'
import type {
  NodeV4,
  NodeWorkflowEdgeV4,
  NodeWorkflowModelSelection,
} from '@/types/node-workflow'

import {
  NodeCanvasActionsProvider,
  type NodeCanvasActions,
} from './NodeV4ActionsBridge'
import {
  NodeV4CanvasProvider,
  type NodeV4CanvasContextValue,
} from './NodeV4Context'
import { markRetakeAutostart } from './retake-autostart'
import { VideoNodeV4 } from './VideoNodeV4'
import { NodePromptDockTargetProvider } from './chrome/NodePromptDock'
import {
  videoCardHeight,
  videoEffectiveParams,
  videoFrameChipLabel,
  videoFrameReadout,
  videoSupportsGeneratedAudio,
} from './video/video-node-model'

const NOW = '2026-09-10T00:00:00.000Z'
/** 目录里真实存在的一个视频模型 —— 档位与声音开关都读它的能力表。 */
const MODEL_ID = 'seedance-2.0-volcengine'

function videoNode(id: string, data: Record<string, unknown> = {}): NodeV4 {
  return {
    id,
    position: { x: 0, y: 0 },
    data: {
      kind: 'video',
      subtype: 'shot',
      label: id,
      name: id,
      status: 'idle',
      createdAt: NOW,
      ...data,
    },
  } as NodeV4
}

function imageNode(id: string, url?: string): NodeV4 {
  return {
    id,
    position: { x: 0, y: 0 },
    data: {
      kind: 'image',
      subtype: 'shot',
      name: id,
      status: 'idle',
      createdAt: NOW,
      ...(url ? { url } : {}),
    },
  } as NodeV4
}

function audioNode(id: string, url: string): NodeV4 {
  return {
    id,
    position: { x: 0, y: 0 },
    data: {
      kind: 'audio',
      subtype: 'voice',
      name: id,
      status: 'done',
      createdAt: NOW,
      url,
    },
  } as NodeV4
}

function harness(
  nodes: readonly NodeV4[],
  overrides: Partial<NodeV4CanvasContextValue> = {},
): NodeV4CanvasContextValue {
  return {
    nodes,
    edges: [],
    draggingFrom: null,
    changedNodeIds: [],
    expandedNodeId: null,
    selectedNodeIds: [],
    modelOptionsByKind: {},
    onToggleExpanded: vi.fn(),
    onSelectSlotVersion: vi.fn(),
    onDisconnectSlot: vi.fn(),
    onFocusNode: vi.fn(),
    onEditText: vi.fn(),
    onDeriveFromText: vi.fn(),
    onSetPrompt: vi.fn(),
    // 卡在发送那一下读「op 之后的图」—— 测试里就是这份上下文自己的 nodes / edges。
    readGraph() {
      return { nodes: this.nodes, edges: this.edges }
    },
    onSetModel: vi.fn(),
    onSetParams: vi.fn(),
    onSetMedia: vi.fn(),
    onApplyOp: vi.fn(),
    onApplyBatch: vi.fn(async () => ({ createdNodeIds: ['new_1'] })),
    onTidyLayout: vi.fn(),
    onPlaceBeside: vi.fn(() => undefined),
    canUndo: false,
    canRedo: false,
    onUndo: vi.fn(),
    onRedo: vi.fn(),
    ...overrides,
  }
}

/** 画布动作出口由宿主（工作台）注入；⋯「加入剪辑台」走它的 `openEditDesk`。 */
const actions = new Map<string, ReturnType<typeof vi.fn>>()
const CANVAS_ACTIONS = new Proxy(
  {},
  {
    get: (_target, key: string) => {
      if (!actions.has(key)) actions.set(key, vi.fn())
      return actions.get(key)
    },
  },
) as NodeCanvasActions

/** 画布区底部的停靠区（工作台里由 `CanvasPromptDock` 提供）：提示词栏传送到这里。 */
function PromptDockHost({ children }: { children: ReactNode }) {
  const [target, setTarget] = useState<HTMLDivElement | null>(null)
  return (
    <NodePromptDockTargetProvider value={target}>
      {children}
      <div ref={setTarget} data-canvas-prompt-dock />
    </NodePromptDockTargetProvider>
  )
}

function Host({ children }: { children: ReactNode }) {
  return (
    <ApiKeysProvider>
      <NodeCanvasActionsProvider value={CANVAS_ACTIONS}>
        <PromptDockHost>{children}</PromptDockHost>
      </NodeCanvasActionsProvider>
    </ApiKeysProvider>
  )
}

function renderVideo(
  context: NodeV4CanvasContextValue,
  nodeId = 'v_1',
  selected = false,
) {
  const target = context.nodes.find((item) => item.id === nodeId)!
  return render(
    <NodeV4CanvasProvider value={context}>
      {/* @ts-expect-error NodeProps 的其余字段本组测试用不到 */}
      <VideoNodeV4 id={nodeId} data={target.data} selected={selected} />
    </NodeV4CanvasProvider>,
    { wrapper: Host },
  )
}

const ok = (data: unknown) => Response.json({ success: true, data })
/** 抽出来的那一帧传上去之后的地址。 */
const FRAME_URL = 'https://cdn.test/frame.webp'
let decoding: FakeMediaElements

beforeEach(() => {
  stubBrowserObservers()
  actions.clear()
  for (const fn of Object.values(api)) fn.mockReset()
  uploadReferenceAudioAPI.mockReset()
  // 片子能读：7 秒、1920×1080（抽帧那只 `<video>` 照这个答）。
  decoding = installFakeMediaElements({
    'https://cdn.test/a.mp4': { duration: 7, width: 1920, height: 1080 },
  })
  installFakeCanvas2d()
  // 画布编出来的那一帧（`dataUrlToFile` 要能解得开的 base64）。
  vi.mocked(HTMLCanvasElement.prototype.toDataURL).mockImplementation(function (
    this: HTMLCanvasElement,
  ) {
    return `data:image/webp;base64,${btoa(`frame-${this.width}x${this.height}`)}`
  })
  vi.stubGlobal(
    'createImageBitmap',
    vi.fn(async () => ({ width: 1920, height: 1080, close: () => {} })),
  )
  URL.createObjectURL ??= () => 'blob:local'
  URL.revokeObjectURL ??= () => {}
  api.uploadImageFileAPI.mockResolvedValue({
    success: true,
    data: { generation: { url: FRAME_URL } },
  })
  api.uploadVideoFileAPI.mockResolvedValue({
    success: true,
    data: { generation: { url: 'https://cdn.test/up.mp4' } },
  })
  uploadReferenceAudioAPI.mockResolvedValue({
    success: true,
    data: { url: 'https://cdn.test/up.wav', sizeBytes: 5 },
  })
  api.submitVideoAPI.mockResolvedValue({ success: false, error: 'failed' })
  fakeAssetLibraryRoutes(fakeServer())
    .on('GET', API_ENDPOINTS.API_KEYS, () => ok([]))
    .on('GET', API_ENDPOINTS.CHARACTER_CARDS, () => ok([]))
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

/** 抽帧之后传上去的那一张（文件本身）。 */
const uploadedFrame = () =>
  api.uploadImageFileAPI.mock.lastCall?.[0] as File | undefined

const READY = {
  url: 'https://cdn.test/a.mp4',
  videoThumbnailUrl: 'https://cdn.test/a.png',
  durationSec: 7,
  params: { duration: '7', aspectRatio: '16:9', resolution: '1080p' },
  model: { optionId: 'opt_a', modelId: MODEL_ID, adapterType: 'volcengine' },
}
/** 档位和模型都齐、但还没出过片：再按生成就在本卡上出（有片的卡会长新卡，§1 第 18 条）。 */
const READY_EMPTY = { params: READY.params, model: READY.model }

describe('Kling 4.5 直连', () => {
  const model = {
    optionId: 'kling_key',
    modelId: AI_MODELS.KLING_45_PREVIEW,
    adapterType: AI_ADAPTER_TYPES.KLING,
    providerConfig: {
      label: 'Kling AI',
      baseUrl: 'https://api-singapore.klingai.com',
    },
    sourceType: 'saved' as const,
    apiKeyId: 'key_kling',
    requestCount: 6,
  }
  const renderShot = (expiresAt?: string) =>
    renderVideo(
      harness(
        [
          videoNode('k1', {
            ...(expiresAt ? READY : READY_EMPTY),
            model,
            prompt: 'pan slowly',
            generationId: 'k_draft',
            klingDraftExpiresAt: expiresAt,
            params: {
              resolution: '480p',
              duration: '45',
              aspectRatio: '9:16',
              klingPromptMode: 'precision',
            },
          }),
        ],
        { modelOptionsByKind: { video: [model] } },
      ),
      'k1',
      true,
    )
  it('带自备密钥发送 45 秒精准模式', async () => {
    renderShot()
    expect(screen.getByTestId('kling-mode')).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'promptLabel' }), {
      key: 'Enter',
    })
    await waitFor(() => expect(api.submitVideoAPI).toHaveBeenCalledTimes(1))
    expect(api.submitVideoAPI.mock.calls[0]![0]).toMatchObject({
      modelId: model.modelId,
      apiKeyId: 'key_kling',
      duration: 45,
      resolution: '480p',
      klingPromptMode: 'precision',
    })
  })
  it('过期草稿无升清入口', () => {
    renderShot(NOW)
    expect(
      screen
        .getByTestId('flow-toolbar-top')
        .querySelector('[data-toolbar-action="refine"]'),
    ).toBeNull()
  })
  it('当前版本有效时只按站内作品 ID 升清', async () => {
    renderShot(new Date(Date.now() + 3600000).toISOString())
    fireEvent.click(
      screen
        .getByTestId('flow-toolbar-top')
        .querySelector('[data-toolbar-action="refine"]') as HTMLElement,
    )
    await waitFor(() => expect(api.submitVideoAPI).toHaveBeenCalledTimes(1))
    const sent = api.submitVideoAPI.mock.calls[0]![0]
    expect(sent).toMatchObject({
      modelId: model.modelId,
      resolution: '1080p',
      klingDraftGenerationId: 'k_draft',
    })
    expect(sent.klingPromptMode).toBeUndefined()
    expect(sent.apiKeyId).toBeUndefined()
    expect(sent.referenceImages).toBeUndefined()
  })
})

describe('H3 整镜续拍', () => {
  const runner = {
    optionId: 'opt_prism',
    modelId: AI_MODELS.MINIMAX_H3_PRISM_RUNNER,
    adapterType: AI_ADAPTER_TYPES.RUNNER,
    providerConfig: { label: 'Runner', baseUrl: 'https://runner.test' },
    sourceType: 'workspace' as const,
    requestCount: 0,
  }
  const pin = {
    sourceNodeId: 'v_1',
    generationId: 'gen_a',
    expiresAt: new Date(Date.now() + 86400000).toISOString(),
  }
  const meta = {
    checkpointId: 'prism_uncensored',
    mode: 'two_pass',
    pass1Key: 'private-a',
    pass2Key: 'private-b',
    pass1Width: 544,
    pass1Height: 960,
    pass2Width: 1088,
    pass2Height: 1920,
    expiresAt: pin.expiresAt,
  }
  const parent = (h3Latents = meta) =>
    videoNode('v_1', {
      ...READY,
      generationId: pin.generationId,
      h3Latents,
    })
  const child = (h3Continuation = pin) =>
    videoNode('v_2', {
      prompt: '她回头',
      model: runner,
      params: {
        duration: '5',
        resolution: '1080p',
        aspectRatio: '9:16',
        h3Continuation,
      },
    })
  const start = () =>
    fireEvent.click(
      screen
        .getByTestId('flow-toolbar-top')
        .querySelector('[data-toolbar-action="continue"]') as HTMLElement,
    )
  const send = () =>
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'promptLabel' }), {
      key: 'Enter',
    })
  const modelOptionsByKind = { video: [runner] }

  it('从产物继承底模和画幅，整批可撤销，保存重载不丢父版，不自动取帧或生成', async () => {
    const onApplyBatch = vi.fn(async (ops: readonly NodeAssistantOpV4[]) => {
      let i = 0
      const context = {
        mintId: () => 'shot_' + ++i,
        resolveModel: () => runner,
      }
      const batch = applyCanvasBatchV4(
        { version: 4, nodes: [], edges: [] },
        ops,
        context,
      )
      return { ...batch, context }
    })
    renderVideo(
      harness([parent()], { onApplyBatch, modelOptionsByKind }),
      'v_1',
      true,
    )
    start()
    await waitFor(() => expect(onApplyBatch).toHaveBeenCalledTimes(1))
    const batch = await onApplyBatch.mock.results[0]!.value
    expect(batch.failures).toEqual([])
    expect(batch.state.edges).toEqual([])
    const reloaded = NodeWorkflowStateV4Schema.parse(
      JSON.parse(JSON.stringify(batch.state)),
    )
    expect(reloaded.nodes).toHaveLength(1)
    expect(reloaded.nodes[0]?.data).toMatchObject({
      kind: 'video',
      model: { modelId: runner.modelId },
      params: { aspectRatio: '9:16', resolution: '1080p', h3Continuation: pin },
    })
    expect(JSON.stringify(reloaded)).not.toContain('private-')
    expect(
      applyInverseV4(reloaded, batch.inverse!, batch.context).nodes,
    ).toHaveLength(0)
    expect(api.uploadImageFileAPI).not.toHaveBeenCalled()
    expect(api.submitVideoAPI).not.toHaveBeenCalled()
  })

  it('过期时直接取末帧，不给 H3 接参考视频，不再锁定参数', async () => {
    const onApplyBatch = vi.fn()
    renderVideo(
      harness([parent({ ...meta, expiresAt: NOW })], {
        onApplyBatch,
        modelOptionsByKind,
      }),
      'v_1',
      true,
    )
    start()
    await waitFor(() => expect(onApplyBatch).toHaveBeenCalledTimes(1))
    const [ops, media] = onApplyBatch.mock.calls[0]!
    expect(media).toEqual([{ url: FRAME_URL }])
    expect(ops.filter((op: NodeAssistantOpV4) => op.op === 'connect')).toEqual([
      expect.objectContaining({ slot: NODE_SLOT_IDS.firstFrame }),
    ])
    expect(JSON.stringify(ops)).not.toContain('h3Continuation')
    expect(api.submitVideoAPI).not.toHaveBeenCalled()
  })

  it('手动降级在原卡接首帧并解除锁定，媒体和参数同一批撤销', async () => {
    const onApplyBatch = vi.fn()
    renderVideo(
      harness([parent(), child()], { onApplyBatch, modelOptionsByKind }),
      'v_2',
      true,
    )
    expect(screen.getByText('h3Locked')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'h3UseTail' }))
    await waitFor(() =>
      expect(onApplyBatch).toHaveBeenCalledWith(
        [
          expect.objectContaining({ op: 'add_node', kind: 'image' }),
          expect.objectContaining({
            op: 'connect',
            slot: NODE_SLOT_IDS.firstFrame,
            target: 'v_2',
          }),
          {
            op: 'set_params',
            target: 'v_2',
            params: { h3Continuation: undefined },
          },
        ],
        [{ url: FRAME_URL }],
      ),
    )
    expect(api.submitVideoAPI).not.toHaveBeenCalled()
  })

  it('续拍可单独传两轮权重，工作流存名字，提交只发本镜的挂载参数', async () => {
    const url = 'https://cdn.test/rain.safetensors'
    const loras = [
      { url, scale: 0.85, pass: 'pass1' as const },
      { url, scale: 0.4, pass: 'pass2' as const },
    ]
    const shot = child()
    if (shot.data.kind !== 'video') throw new Error('expected video')
    shot.data.params = {
      ...shot.data.params,
      loras: loras.map((item) => ({ ...item, name: 'Rain' })),
    }
    renderVideo(harness([parent(), shot], { modelOptionsByKind }), 'v_2', true)
    expect(screen.getByTestId('video-lora-chip')).toBeInTheDocument()
    send()
    await waitFor(() => expect(api.submitVideoAPI).toHaveBeenCalledTimes(1))
    expect(api.submitVideoAPI.mock.calls[0]![0]).toMatchObject({
      h3ContinueParentGenerationId: pin.generationId,
      loras,
    })
    expect(api.submitVideoAPI.mock.calls[0]![0].loras).toEqual(loras)
  })

  it('续拍只发送固定的父作品 ID，不发送私有键或视频地址', async () => {
    renderVideo(
      harness([parent(), child()], { modelOptionsByKind }),
      'v_2',
      true,
    )
    send()
    await waitFor(() => expect(api.submitVideoAPI).toHaveBeenCalledTimes(1))
    const request = api.submitVideoAPI.mock.calls[0]![0]
    expect(request).toMatchObject({
      h3ContinueParentGenerationId: pin.generationId,
      modelId: runner.modelId,
      aspectRatio: '9:16',
      resolution: '1080p',
      duration: 5,
    })
    expect(request.h3RefineParentGenerationId).toBeUndefined()
    expect(request.videoUrls).toBeUndefined()
    expect(JSON.stringify(request)).not.toContain('private-')
    expect(api.uploadImageFileAPI).not.toHaveBeenCalled()
  })

  it('精修续拍出来的草稿，只发本镜的精修 ID，上一镜过期也不截帧', async () => {
    const continuedDraft = videoNode('v_2', {
      ...READY,
      model: runner,
      generationId: 'gen_draft_b',
      prompt: '她回头',
      h3Latents: { ...meta, mode: 'pass1', frames: 121, pass2Key: undefined },
      params: {
        resolution: '480p',
        aspectRatio: '9:16',
        h3Continuation: { ...pin, expiresAt: NOW },
      },
    })
    renderVideo(
      harness([parent(), continuedDraft], { modelOptionsByKind }),
      'v_2',
      true,
    )
    fireEvent.click(
      screen
        .getByTestId('flow-toolbar-top')
        .querySelector('[data-toolbar-action="refine"]') as HTMLElement,
    )
    await waitFor(() => expect(api.submitVideoAPI).toHaveBeenCalledTimes(1))
    const request = api.submitVideoAPI.mock.calls[0]![0]
    expect(request.h3RefineParentGenerationId).toBe('gen_draft_b')
    expect(request.resolution).toBe('1080p')
    expect(request.h3ContinueParentGenerationId).toBeUndefined()
    expect(api.uploadImageFileAPI).not.toHaveBeenCalled()
  })

  it('建卡后才过期且原卡已切版，发送时从原版本取帧', async () => {
    const switched = videoNode('v_1', {
      ...READY,
      url: 'https://cdn.test/other.mp4',
      generationId: 'gen_b',
      outputs: {
        cur: 1,
        versions: [
          {
            id: 'a',
            url: READY.url,
            generationId: pin.generationId,
            createdAt: NOW,
          },
          {
            id: 'b',
            url: 'https://cdn.test/other.mp4',
            generationId: 'gen_b',
            createdAt: NOW,
          },
        ],
      },
    })
    renderVideo(
      harness([switched, child({ ...pin, expiresAt: NOW })], {
        modelOptionsByKind,
      }),
      'v_2',
      true,
    )
    send()
    await waitFor(() => expect(api.submitVideoAPI).toHaveBeenCalledTimes(1))
    const request = api.submitVideoAPI.mock.calls[0]![0]
    expect(request.referenceImages).toEqual([FRAME_URL])
    expect(request.h3ContinueParentGenerationId).toBeUndefined()
  })
})

/** 视频卡「裁剪」的落卡宿主（工作台给的那两样）。 */
const TRIM_HOST = () => ({ projectId: 'proj_1', refresh: vi.fn() })

describe('空卡 / 有片两态（spec §5）', () => {
  it('空卡是 16:9 虚线框 + 说明与两颗字键，⛔ 没有封面', () => {
    renderVideo(harness([videoNode('v_1')]))
    const card = document.querySelector('[data-node-chrome="card"]')
    expect(card?.getAttribute('data-empty')).toBe('true')
    expect(card?.querySelector('[data-node-card-surface]')).toHaveClass(
      'border-dashed',
      'bg-transparent',
    )
    expect(screen.getByText('emptyHint')).toHaveClass('text-2sm')
    expect(
      screen.getByRole('button', { name: 'chrome.emptyUpload' }),
    ).toHaveClass('h-7', 'px-2.75')
    expect(
      screen.getByRole('button', { name: 'chrome.emptyLibrary' }),
    ).toHaveClass('h-7', 'px-2.75')
    expect(document.querySelector('img')).toBeNull()
  })

  it('选中空卡只有提示词栏，没有工具条、无内容参考轨', () => {
    renderVideo(
      harness([videoNode('v_1')], { selectedNodeIds: ['v_1'] }),
      'v_1',
      true,
    )
    expect(screen.queryByTestId('flow-toolbar-top')).toBeNull()
    expect(screen.getByTestId('flow-toolbar-bottom')).toBeInTheDocument()
    expect(document.querySelector('[data-video-ref-rail]')).toBeNull()
    expect(document.querySelector('textarea')).toHaveAttribute(
      'placeholder',
      'emptyPromptPlaceholder',
    )
  })

  it('文件拖进空卡时虚线变实线、填充加深', () => {
    renderVideo(harness([videoNode('v_1')]))
    const root = document.querySelector('[data-node-kind="video"]')!
    const surface = document.querySelector('[data-node-card-surface]')!
    fireEvent.dragEnter(root, { dataTransfer: { types: ['Files'] } })
    expect(surface).toHaveClass('border-solid', 'bg-surface-fill-hover')
    fireEvent.dragLeave(root)
    expect(surface).toHaveClass('border-dashed', 'bg-transparent')
  })

  it('卡高恒定 16:9 —— ⛔ 不按回填的媒体尺寸变形', () => {
    expect(videoCardHeight(320)).toBe(180)
  })

  it('有片收起态 = 封面 + 右下角时长，⛔ 没有播放钮、没有槽', () => {
    renderVideo(harness([videoNode('v_1', READY)]))
    expect(
      document.querySelector('[data-video-surface="ready"]'),
    ).not.toBeNull()
    expect(document.querySelector('img')?.getAttribute('src')).toBe(
      READY.videoThumbnailUrl,
    )
    const duration = screen.getByText('0:07')
    expect(duration.parentElement).toHaveClass('right-2.5', 'bottom-2.25')
    expect(duration).not.toHaveClass('rounded-sm')
    expect(duration.style.borderRadius).toBe(
      'calc(var(--radius-node-thumb) / 2)',
    )
    // 压在画面上的读数两档都是暗底白字（暗色主题模块）。
    expect(duration).toHaveClass('bg-black/45', 'text-white', 'text-2xs')
    expect(document.querySelector('[data-video-ref-rail]')).toBeNull()
    // 没填景别运镜 = 不出角标。
    expect(document.querySelector('[data-video-shot-spec]')).toBeNull()
  })

  it('镜头卡角标「景别 · 运镜」排在时长左边，两格读 shot 字段（owner 11-03）', () => {
    renderVideo(
      harness([
        videoNode('v_1', {
          ...READY,
          shot: { size: 'medium', move: '缓慢推近' },
        }),
      ]),
    )
    const badge = document.querySelector('[data-video-shot-spec]')!
    expect(badge.textContent).toBe('sizes.medium · 缓慢推近')
    expect(badge).toHaveClass('bg-black/45', 'text-white', 'truncate')
    expect(badge.nextElementSibling?.textContent).toBe('0:07')
  })

  it('没片的镜头卡也写角标（owner 11-05），只填了一格就只写那一格', () => {
    renderVideo(harness([videoNode('v_1', { shot: { move: '手持' } })]))
    const badge = document.querySelector('[data-video-shot-spec]')!
    expect(badge.textContent).toBe('手持')
    expect(badge).toHaveClass('text-muted-foreground', 'right-2.5')
  })

  it('首帧到达前只露灰底 ▶，图或视频首帧到达后线性淡入', () => {
    const { unmount } = renderVideo(harness([videoNode('v_1', READY)]))
    const pending = document.querySelector('[data-video-first-frame-pending]')
    expect(pending).toHaveAttribute('data-video-first-frame-pending', 'true')
    const image = document.querySelector('img') as HTMLImageElement
    expect(image.style.opacity).toBe('0')
    expect(image.getAttribute('src')).toBe(READY.videoThumbnailUrl)
    fireEvent.load(image)
    expect(
      document.querySelector('[data-video-first-frame-pending]'),
    ).toBeNull()

    unmount()
    renderVideo(
      harness([videoNode('v_1', { url: 'https://cdn.test/no-poster.mp4' })]),
    )
    const video = document.querySelector(
      '[data-video-still]',
    ) as HTMLVideoElement
    expect(
      document.querySelector('[data-video-first-frame-pending]'),
    ).toHaveAttribute('data-video-first-frame-pending', 'true')
    expect(video.style.opacity).toBe('0')
    fireEvent.loadedData(video)
    expect(
      document.querySelector('[data-video-first-frame-pending]'),
    ).toBeNull()
  })

  it('同 URL 加载失败后重试，会重挂灰底并隐藏尚未解码的新首帧', async () => {
    const fetchStub = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      status: 503,
    } as Response)
    try {
      renderVideo(harness([videoNode('v_1', READY)]))
      const first = document.querySelector('img') as HTMLImageElement
      fireEvent.load(first)
      expect(
        document.querySelector('[data-video-first-frame-pending]'),
      ).toBeNull()
      fireEvent.error(first)
      const retry = await screen.findByRole('button', {
        name: 'retry',
      })
      fireEvent.click(retry)
      const next = document.querySelector('img') as HTMLImageElement
      expect(next).not.toBe(first)
      expect(next.style.opacity).toBe('0')
      expect(
        document.querySelector('[data-video-first-frame-pending]'),
      ).toHaveAttribute('data-video-first-frame-pending', 'true')
    } finally {
      fetchStub.mockRestore()
    }
  })

  it('同一封面但视频换版时仍重新等待这一版首帧', () => {
    const firstNode = videoNode('v_1', READY)
    const view = renderVideo(harness([firstNode]))
    const first = document.querySelector('img') as HTMLImageElement
    fireEvent.load(first)
    expect(
      document.querySelector('[data-video-first-frame-pending]'),
    ).toBeNull()

    const nextNode = videoNode('v_1', {
      ...READY,
      url: 'https://cdn.test/new-version.mp4',
    })
    view.rerender(
      <NodeV4CanvasProvider value={harness([nextNode])}>
        {/* @ts-expect-error NodeProps 的其余字段本组测试用不到 */}
        <VideoNodeV4 id="v_1" data={nextNode.data} selected={false} />
      </NodeV4CanvasProvider>,
    )
    const next = document.querySelector('img') as HTMLImageElement
    expect(next).not.toBe(first)
    expect(next.style.opacity).toBe('0')
    expect(
      document.querySelector('[data-video-first-frame-pending]'),
    ).toHaveAttribute('data-video-first-frame-pending', 'true')
  })

  it('悬停 = 静音自动播 + 底部细进度线 + 右上声音键', () => {
    renderVideo(harness([videoNode('v_1', READY)]))
    const surface = document.querySelector('[data-video-surface="ready"]')!
    expect(document.querySelector('[data-video-hover-preview]')).toBeNull()

    fireEvent.load(document.querySelector('img') as HTMLImageElement)
    fireEvent.mouseEnter(surface)
    const preview = document.querySelector(
      '[data-video-hover-preview]',
    ) as HTMLVideoElement
    expect(preview).not.toBeNull()
    expect(preview.muted).toBe(true)
    expect(preview.autoplay).toBe(true)
    expect(document.querySelector('[data-video-hover-progress]')).not.toBeNull()
    expect(document.querySelector('[data-video-sound-toggle]')).not.toBeNull()
    // 悬停时时长让位给进度线（画板：两者不同时出现）。
    expect(document.querySelector('[data-video-duration]')).toBeNull()

    fireEvent.mouseLeave(surface)
    expect(document.querySelector('[data-video-hover-preview]')).toBeNull()
  })
})

describe('选中：工具条与批操作', () => {
  // 方向 B（owner 2026-09-29）：第一件事写成带字的黑胶囊 ——视频卡是「续拍」。
  // §4 shot（owner 2026-11-03）：续拍（带字）· 裁剪 · 抽帧 · 展开 · ⋯，下载挪进 ⋯。
  it('工具条第一键 = 带字的「续拍」，其后 裁剪 · 抽帧 · 展开 · ⋯', () => {
    renderVideo(
      harness([videoNode('v_1', READY)], { videoTrim: TRIM_HOST() }),
      'v_1',
      true,
    )
    const toolbar = screen.getByTestId('flow-toolbar-top')
    expect(
      [...toolbar.querySelectorAll('[data-toolbar-action]')].map((element) =>
        element.getAttribute('data-toolbar-action'),
      ),
    ).toEqual(['continue', 'trim', 'extract', 'expand', 'more'])
    expect(
      toolbar.querySelector('[data-toolbar-action="continue"]')?.textContent,
    ).toBe('toolbar.continue')
  })

  it('宿主没接落卡（预览 / 单测画布）= 不摆「裁剪」', () => {
    renderVideo(harness([videoNode('v_1', READY)]), 'v_1', true)
    const toolbar = screen.getByTestId('flow-toolbar-top')
    expect(
      [...toolbar.querySelectorAll('[data-toolbar-action]')].map((element) =>
        element.getAttribute('data-toolbar-action'),
      ),
    ).toEqual(['continue', 'extract', 'expand', 'more'])
  })

  it('续拍 = 抓末帧 + 一批四条（建末帧图 / 建下一段 / 落首帧 / 接续边），末帧图随批落库', async () => {
    const onApplyBatch = vi.fn()
    renderVideo(
      harness([videoNode('v_1', READY)], { onApplyBatch }),
      'v_1',
      true,
    )
    fireEvent.click(
      screen
        .getByTestId('flow-toolbar-top')
        .querySelector('[data-toolbar-action="continue"]') as HTMLElement,
    )

    await waitFor(() => expect(onApplyBatch).toHaveBeenCalled())
    // 末帧是贴着片尾抽的那一张，传上去的是一张 webp。
    expect(Math.max(...decoding.seeks)).toBeGreaterThan(6.5)
    expect(uploadedFrame()?.type).toBe('image/webp')
    const ops = onApplyBatch.mock.calls[0]?.[0] as unknown as readonly Record<
      string,
      unknown
    >[]
    expect(ops.map((op) => op.op)).toEqual([
      NODE_ASSISTANT_OP_V4_IDS.addNode,
      NODE_ASSISTANT_OP_V4_IDS.addNode,
      NODE_ASSISTANT_OP_V4_IDS.connect,
      NODE_ASSISTANT_OP_V4_IDS.connect,
    ])
    expect(ops[2]).toMatchObject({ slot: NODE_SLOT_IDS.firstFrame })
    // 接续边从这一段的 `tailFrame` 出口出去 —— 画布上因此看得见「接着上一段」。
    expect(ops[3]).toMatchObject({ source: 'v_1', sourceHandle: 'tailFrame' })
    expect(onApplyBatch.mock.calls[0]?.[1]).toEqual([{ url: FRAME_URL }])
  })

  it('抽帧 = 截当前画面落成图片卡，连线**指回**这一段的参考槽', async () => {
    const onApplyBatch = vi.fn(
      async (ops: readonly unknown[]) => (
        void ops,
        { createdNodeIds: ['img_new'] }
      ),
    )
    const onSetMedia = vi.fn()
    renderVideo(
      harness([videoNode('v_1', READY)], { onApplyBatch, onSetMedia }),
      'v_1',
      true,
    )
    // 真实路径：悬停放到某一秒 → 手挪去工具条（预览卸掉）→ 点抽帧。
    fireEvent.load(document.querySelector('img') as HTMLImageElement)
    const surface = document.querySelector(
      '[data-video-surface="ready"]',
    ) as HTMLElement
    fireEvent.mouseEnter(surface)
    const preview = document.querySelector(
      '[data-video-hover-preview]',
    ) as HTMLVideoElement
    Object.defineProperty(preview, 'currentTime', { value: 2.5 })
    fireEvent.mouseLeave(surface)
    expect(document.querySelector('[data-video-hover-preview]')).toBeNull()
    fireEvent.click(
      screen
        .getByTestId('flow-toolbar-top')
        .querySelector('[data-toolbar-action="extract"]') as HTMLElement,
    )
    // 卡上停住、提示词栏换成选帧条，从刚才看到的那一秒起。
    expect(document.querySelector('[data-video-frame-pick]')).not.toBeNull()
    expect(
      document.querySelector('[data-video-frame-pick-clock]')?.textContent,
    ).toContain('0:02.5')
    fireEvent.click(
      document.querySelector('[data-video-frame-pick-confirm]') as HTMLElement,
    )

    await waitFor(() => expect(onApplyBatch).toHaveBeenCalled())
    // 抽的就是刚才看到的那一秒。
    expect(decoding.seeks).toContain(2.5)
    expect(uploadedFrame()?.type).toBe('image/webp')
    const ops = onApplyBatch.mock.calls[0]?.[0] as unknown as readonly Record<
      string,
      unknown
    >[]
    expect(ops[1]).toMatchObject({
      op: NODE_ASSISTANT_OP_V4_IDS.connect,
      target: 'v_1',
      slot: NODE_SLOT_IDS.reference,
    })
    await waitFor(() =>
      expect(onSetMedia).toHaveBeenCalledWith('img_new', { url: FRAME_URL }),
    )
  })
})

// owner 2026-09-29：「这两个都是视频节点」—— 片段卡（上传 / 素材库落下的那段）与镜头卡
// 同一套入口：一样摆参考轨、抽帧连回自己、续拍走末帧出口。差别只剩它不进镜头带。
describe('片段卡与镜头卡同一套', () => {
  const CLIP = { ...READY, subtype: 'clip' } as const

  it('没有挂载参考时提示词栏省去空轨', () => {
    renderVideo(harness([videoNode('v_1', CLIP)]), 'v_1', true)
    const dock = document.querySelector('[data-canvas-prompt-dock]')!
    expect(dock.querySelector('[data-prompt-bar-input]')).not.toBeNull()
    expect(dock.querySelector('[data-video-ref-rail]')).toBeNull()
  })

  it('抽帧落成图并连回这一段的参考槽', async () => {
    const onApplyBatch = vi.fn(
      async (ops: readonly unknown[]) => (
        void ops,
        { createdNodeIds: ['img_new'] }
      ),
    )
    renderVideo(
      harness([videoNode('v_1', CLIP)], { onApplyBatch }),
      'v_1',
      true,
    )
    // 没悬停放过：从封面那一帧（第 0 秒）起选，⛔ 不再要求先把它放起来。
    fireEvent.click(
      screen
        .getByTestId('flow-toolbar-top')
        .querySelector('[data-toolbar-action="extract"]') as HTMLElement,
    )
    fireEvent.click(
      document.querySelector('[data-video-frame-pick-confirm]') as HTMLElement,
    )
    await waitFor(() => expect(onApplyBatch).toHaveBeenCalled())
    expect(decoding.seeks).toContain(0)
    const ops = onApplyBatch.mock.calls[0]?.[0] as unknown as readonly Record<
      string,
      unknown
    >[]
    expect(ops[1]).toMatchObject({
      op: NODE_ASSISTANT_OP_V4_IDS.connect,
      target: 'v_1',
      slot: NODE_SLOT_IDS.reference,
    })
  })

  it('续拍从末帧出口接到下一段', async () => {
    const onApplyBatch = vi.fn(
      async (ops: readonly unknown[]) => (
        void ops,
        { createdNodeIds: ['img_new'] }
      ),
    )
    renderVideo(
      harness([videoNode('v_1', CLIP)], { onApplyBatch }),
      'v_1',
      true,
    )
    fireEvent.click(
      screen
        .getByTestId('flow-toolbar-top')
        .querySelector('[data-toolbar-action="continue"]') as HTMLElement,
    )
    await waitFor(() => expect(onApplyBatch).toHaveBeenCalled())
    const ops = onApplyBatch.mock.calls[0]?.[0] as unknown as readonly Record<
      string,
      unknown
    >[]
    expect(ops[3]).toMatchObject({ source: 'v_1', sourceHandle: 'tailFrame' })
  })
})

describe('提示词栏', () => {
  it('回车 = 生成（空卡在本卡上出）', async () => {
    const onSetPrompt = vi.fn()
    renderVideo(
      harness(
        [videoNode('v_1', { ...READY_EMPTY, prompt: '她转身走向站台尽头' })],
        {
          onSetPrompt,
        },
      ),
      'v_1',
      true,
    )
    const input = document.querySelector(
      '[data-canvas-prompt-dock] textarea',
    ) as HTMLTextAreaElement
    const bar = input.closest('[data-node-chrome="prompt-bar"]')
    expect(bar).toHaveClass('w-full')
    expect(
      document
        .querySelector('[data-prompt-dock-target]')
        ?.getAttribute('aria-label'),
    ).toMatch(/^dockTarget:/)
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() =>
      expect(api.submitVideoAPI).toHaveBeenCalledWith(
        expect.objectContaining({
          modelId: MODEL_ID,
          prompt: expect.stringContaining('她转身走向站台尽头'),
        }),
      ),
    )
  })

  it('有片的卡回车 = 长同镜号新卡，⛔ 在本卡上叠版本', async () => {
    const context = harness([
      videoNode('v_1', { ...READY, prompt: '她转身走向站台尽头' }),
    ])
    renderVideo(context, 'v_1', true)
    const input = document.querySelector(
      '[data-canvas-prompt-dock] textarea',
    ) as HTMLTextAreaElement
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => expect(context.onApplyBatch).toHaveBeenCalledTimes(1))
    expect(vi.mocked(context.onApplyBatch).mock.calls[0]![0][0]).toMatchObject({
      op: NODE_ASSISTANT_OP_V4_IDS.addNode,
      kind: 'video',
      subtype: 'shot',
    })
    expect(api.submitVideoAPI).not.toHaveBeenCalled()
  })

  it('参考轨在栏首行：图组第 1 项带「首」角标，退格删断的是那条边', () => {
    const edges: NodeWorkflowEdgeV4[] = [
      {
        id: 'e1',
        source: 'i_kf',
        sourceHandle: 'out',
        target: 'v_1',
        slot: NODE_SLOT_IDS.firstFrame,
      },
    ]
    const onApplyOp = vi.fn()
    renderVideo(
      harness(
        [
          videoNode('v_1', {
            ...READY,
            slots: {
              [NODE_SLOT_IDS.firstFrame]: {
                versions: [
                  {
                    id: 'sv_e1',
                    edgeId: 'e1',
                    sourceNodeId: 'i_kf',
                    blocked: false,
                    addedAt: NOW,
                  },
                ],
                cur: 'sv_e1',
              },
            },
          }),
          imageNode('i_kf', 'https://cdn.test/kf.png'),
        ],
        { edges, onApplyOp },
      ),
      'v_1',
      true,
    )
    const chip = document.querySelector(
      '[data-video-rail-slot="firstFrame"]',
    ) as HTMLElement
    expect(chip).not.toBeNull()
    expect(chip.getAttribute('data-video-rail-index')).toBe('1')
    expect(
      chip.querySelector('[data-video-rail-role="firstFrame"]'),
    ).not.toBeNull()

    fireEvent.keyDown(chip, { key: 'Backspace' })
    expect(onApplyOp).toHaveBeenCalledWith({
      op: NODE_ASSISTANT_OP_V4_IDS.disconnect,
      edgeId: 'e1',
    })
  })

  it('+ 菜单直接显示画布缩略，图 / 视频落参考、语音落语音', async () => {
    const onApplyOp = vi.fn()
    renderVideo(
      harness(
        [
          videoNode('v_1', READY),
          imageNode('i_1', 'https://cdn.test/ref.png'),
          videoNode('v_2', { url: 'https://cdn.test/ref.mp4' }),
          audioNode('a_1', 'https://cdn.test/ref.mp3'),
        ],
        { onApplyOp },
      ),
      'v_1',
      true,
    )
    expect(document.querySelector('[data-video-rail-add]')).toBeNull()
    expect(document.querySelectorAll('[data-prompt-bar-add]')).toHaveLength(1)
    const open = async () => {
      fireEvent.pointerDown(document.querySelector('[data-prompt-bar-add]')!, {
        button: 0,
        pointerType: 'mouse',
      })
      await waitFor(() =>
        expect(
          document.querySelector('[data-prompt-bar-add-menu]'),
        ).toBeTruthy(),
      )
    }
    const pick = async (source: string, slot: string) => {
      const tile = await waitFor(
        () =>
          document.querySelector(`[data-video-slot-candidate="${source}"]`)!,
      )
      fireEvent.click(tile)
      expect(onApplyOp).toHaveBeenLastCalledWith({
        op: NODE_ASSISTANT_OP_V4_IDS.connect,
        source,
        target: 'v_1',
        slot,
      })
      await waitFor(() =>
        expect(document.querySelector('[data-prompt-bar-add-menu]')).toBeNull(),
      )
    }
    await open()
    expect(document.querySelector('[data-video-add-group]')).toBeNull()
    await pick('i_1', NODE_SLOT_IDS.reference)
    await open()
    await pick('v_2', NODE_SLOT_IDS.reference)
    await open()
    await pick('a_1', NODE_SLOT_IDS.voice)
  })
})

describe('画面弹层（spec §5）', () => {
  it('H3 Max Turbo 默认 768p，读数使用自身价档且不提供音频开关', () => {
    const params = videoEffectiveParams(undefined, 'minimax-h3-max-turbo')
    expect(params).toMatchObject({
      duration: '5',
      aspectRatio: '16:9',
      resolution: '768p',
    })
    expect(videoFrameReadout('minimax-h3-max-turbo', params)).toBe(
      '1365×768 · 5s · $0.20',
    )
    expect(videoSupportsGeneratedAudio('minimax-h3-max-turbo')).toBe(false)
  })

  it('生成声音开关只在模型发得出这个字段时可点', () => {
    expect(videoSupportsGeneratedAudio(undefined)).toBe(false)
    expect(videoSupportsGeneratedAudio(MODEL_ID)).toBe(true)
  })

  it('Seedance 2.5 把存量 3s 吸附成 4s，1080p 在档上原样留着', () => {
    const snapped = videoEffectiveParams(
      { duration: '3', resolution: '1080p', aspectRatio: '9:16' },
      'seedance-2.5-volcengine',
    )
    expect(snapped.duration).toBe('4')
    expect(snapped.resolution).toBe('1080p')
    expect(snapped.aspectRatio).toBe('9:16')
    expect(
      videoFrameChipLabel(snapped, {
        modeLabel: '全能参考',
        fallback: '选模型',
      }),
    ).toBe('全能参考 · 4s · 9:16 · 1080p')
  })

  it('540p 不在 Seedance 2.5 档上：等距时向下吸到 480p', () => {
    expect(
      videoEffectiveParams({ resolution: '540p' }, 'seedance-2.5-volcengine')
        .resolution,
    ).toBe('480p')
  })

  it('chip 首位是推出来的模式，其后 `7s · 16:9 · 720p`，开了声音再接「· 有声」', () => {
    const params = { duration: '7', aspectRatio: '16:9', resolution: '720p' }
    expect(
      videoFrameChipLabel(params, {
        modeLabel: '文生视频',
        fallback: '选模型',
      }),
    ).toBe('文生视频 · 7s · 16:9 · 720p')
    expect(
      videoFrameChipLabel(
        { ...params, generateAudio: true },
        { modeLabel: '全能参考', audioLabel: '有声', fallback: '选模型' },
      ),
    ).toBe('全能参考 · 7s · 16:9 · 720p · 有声')
    // 一个数都不知道时退回 fallback（没模型时那是「选模型」）。
    expect(videoFrameChipLabel(undefined, { fallback: '选模型' })).toBe(
      '选模型',
    )
  })

  it('模式由挂了什么推出来（spec §5「不设模式页签」）', () => {
    const empty = {
      firstFrame: false,
      lastFrame: false,
      referenceImages: 0,
      videos: 0,
      voices: 0,
    }
    expect(videoSendMode(empty)).toBe(VIDEO_SEND_MODE_IDS.textToVideo)
    expect(videoSendMode({ ...empty, firstFrame: true })).toBe(
      VIDEO_SEND_MODE_IDS.imageToVideo,
    )
    expect(videoSendMode({ ...empty, firstFrame: true, lastFrame: true })).toBe(
      VIDEO_SEND_MODE_IDS.firstLastFrame,
    )
    // 任何一项参考（图 / 视频 / 语音）都把它推到全能参考 —— 首尾帧也让位。
    expect(videoSendMode({ ...empty, referenceImages: 1 })).toBe(
      VIDEO_SEND_MODE_IDS.omniReference,
    )
    expect(videoSendMode({ ...empty, videos: 1 })).toBe(
      VIDEO_SEND_MODE_IDS.omniReference,
    )
    expect(
      videoSendMode({
        ...empty,
        firstFrame: true,
        lastFrame: true,
        voices: 1,
      }),
    ).toBe(VIDEO_SEND_MODE_IDS.omniReference)
  })

  it('每组上限来自发送契约的参考变体，⛔ 不是另列的一份数字', () => {
    const capacity = videoRailCapacity({
      optionId: 'opt_a',
      modelId: MODEL_ID,
      adapterType: 'volcengine',
      providerConfig: {
        label: 'VolcEngine',
        baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
      },
    } as never)
    // Seedance 2.0 的参考变体：图 9 · 视频 3 · 语音 3（send-plan 的
    // `SEEDANCE_20_REFERENCE_SLOTS`）。
    expect(capacity).toMatchObject({ images: 9, videos: 3, voices: 3 })
    expect(capacity.referenceUnavailable).toBe(false)
    // 没模型 = 上限未知（⛔ 不编一个数把加号灰掉）。
    expect(videoRailCapacity(undefined).images).toBeNull()
  })

  it('底部读数 = 尺寸 · 时长 · 估价；缺价那一截不写', () => {
    expect(
      videoFrameReadout(MODEL_ID, {
        duration: '7',
        aspectRatio: '16:9',
        resolution: '1080p',
      }),
    ).toBe('1920×1080 · 7s · $2.44')
    // 480p 这一档 fal 没标价 —— 报尺寸与时长，⛔ 不拿 720p 的数去顶。
    // （fal Seedance 2.0 已退役，价表仍在，正好是「缺价」的样本；火山 480p 有价。）
    expect(
      videoFrameReadout('seedance-2.0', {
        duration: '7',
        aspectRatio: '9:16',
        resolution: '480p',
      }),
      // 竖幅时短边是**宽**：480p 的 9:16 就是 480×853。
    ).toBe('480×853 · 7s')
  })

  it('4K 底部读数沿用 2160 短边估算，缺价不回落到低档', () => {
    expect(
      videoFrameReadout(MODEL_ID, {
        duration: '5',
        aspectRatio: '16:9',
        resolution: '4k',
      }),
    ).toBe('3840×2160 · 5s')
    expect(
      videoFrameReadout('kling-v3-pro', {
        duration: '5',
        aspectRatio: '9:16',
        resolution: '4k',
      }),
    ).toBe('2160×3840 · 5s · $2.10')
  })

  it('底部读数带每组的 已挂 / 上限；上限不可得时只写已挂数', () => {
    expect(
      videoFrameReadout(
        MODEL_ID,
        { duration: '7', aspectRatio: '16:9', resolution: '1080p' },
        [
          { label: '图', current: 4, limit: 9 },
          { label: '视频', current: 2, limit: 3 },
          { label: '语音', current: 1, limit: null },
        ],
      ),
    ).toBe('1920×1080 · 7s · $2.44 · 图 4/9 · 视频 2/3 · 语音 1')
  })

  // ⭐ 2026-09-18（第 12 项）：弹层换成共用的 `SpecChip` —— 比例 / 清晰度 / 时长
  // 滚动条三段直接摆出来，「已挂 N / 上限」读数在虚线以下（owner 2026-09-20「没必要
  // 做收放」后不再折叠）；「这次按 ×」与那段解释 owner 2026-09-29 删掉。
  // ⛔ 声音开关**不在弹层里**：它是提示词栏上一颗独立图标（定案点 6）。
  it('弹层里时长滚动条常驻；读数在虚线以下直接露着，⛔ 没有「这次按」', () => {
    renderVideo(harness([videoNode('v_1', READY)]), 'v_1', true)
    const chip = document.querySelector(
      '[data-testid="video-frame-chip"]',
    ) as HTMLElement
    fireEvent.pointerDown(chip, { button: 0 })
    fireEvent.click(chip)
    expect(document.querySelector('[data-spec-duration-slider]')).not.toBeNull()
    expect(document.querySelector('[data-video-generate-audio]')).toBeNull()
    expect(document.querySelector('[data-video-frame-readout]')).not.toBeNull()
    expect(document.querySelector('[data-video-frame-mode]')).toBeNull()
  })

  // ── 声音开关（D2 ④ 定案点 6：提示词栏上的独立图标，不进 chip、不进「更多」）
  it('模型契约给了 generateAudio 时，声音图标长在 chip 与发送钮之间', () => {
    renderVideo(harness([videoNode('v_1', READY)]), 'v_1', true)
    const toggle = document.querySelector('[data-video-audio-toggle]')
    expect(toggle).not.toBeNull()
    expect(toggle).toHaveAttribute('role', 'switch')
  })

  it('点一下把 `generateAudio` 写成反值（⛔ 不是本地 state）', () => {
    const context = harness([
      videoNode('v_1', {
        ...READY,
        params: { ...READY.params, generateAudio: true },
      }),
    ])
    renderVideo(context, 'v_1', true)

    fireEvent.click(
      document.querySelector('[data-video-audio-toggle]') as HTMLElement,
    )
    expect(context.onSetParams).toHaveBeenCalledWith(
      'v_1',
      expect.objectContaining({ generateAudio: false }),
    )
  })

  it('这条端点发不出 `generateAudio` 时整颗不渲染 —— ⛔ 不画一颗点了没反应的开关', () => {
    expect(videoSupportsGeneratedAudio('kling-o3-standard-v2v-edit')).toBe(
      false,
    )
  })
})

describe('参考轨（spec §5，画板 `VideoRefs.dc.html` 方向 A）', () => {
  it.each([
    ['image/png', 'image', NODE_SLOT_IDS.reference],
    ['video/mp4', 'video', NODE_SLOT_IDS.reference],
    ['audio/wav', 'audio', NODE_SLOT_IDS.voice],
  ] as const)(
    '公共 + 上传 %s 落对应参考轨而非覆盖成片',
    async (mime, kind, slot) => {
      const onApplyBatch = vi.fn(async (ops: readonly unknown[]) => {
        void ops
        return { createdNodeIds: ['new_1'] }
      })
      const onSetMedia = vi.fn()
      renderVideo(
        harness([videoNode('v_1', READY)], {
          selectedNodeIds: ['v_1'],
          onApplyBatch,
          onSetMedia,
        }),
        'v_1',
        true,
      )
      fireEvent.pointerDown(document.querySelector('[data-prompt-bar-add]')!, {
        button: 0,
        pointerType: 'mouse',
      })
      fireEvent.click(document.querySelector('[data-video-add="upload"]')!)
      const file = new File(['media'], 'source', { type: mime })
      const input = document.querySelector(
        'input[type="file"][accept="video/*,image/*,audio/*"]',
      )!
      fireEvent.change(input, { target: { files: [file] } })

      await waitFor(() => expect(onApplyBatch).toHaveBeenCalledTimes(1))
      const uploader = {
        image: api.uploadImageFileAPI,
        video: api.uploadVideoFileAPI,
        audio: uploadReferenceAudioAPI,
      }[kind]
      expect(uploader.mock.lastCall?.[0]).toBe(file)
      expect(onApplyBatch.mock.calls[0]?.[0]).toEqual([
        {
          op: NODE_ASSISTANT_OP_V4_IDS.addNode,
          kind,
          subtype:
            kind === 'image' ? 'shot' : kind === 'video' ? 'clip' : 'voice',
          ref: 'asset',
        },
        {
          op: NODE_ASSISTANT_OP_V4_IDS.connect,
          source: 'asset',
          target: 'v_1',
          slot,
        },
      ])
      expect(onSetMedia).not.toHaveBeenCalledWith('v_1', expect.anything())
    },
  )

  const railEdges: NodeWorkflowEdgeV4[] = [
    {
      id: 'e1',
      source: 'i_kf',
      sourceHandle: 'out',
      target: 'v_1',
      slot: NODE_SLOT_IDS.firstFrame,
    },
  ]
  const railNode = () =>
    videoNode('v_1', {
      ...READY,
      slots: {
        [NODE_SLOT_IDS.firstFrame]: {
          versions: [
            {
              id: 'sv_e1',
              edgeId: 'e1',
              sourceNodeId: 'i_kf',
              blocked: false,
              addedAt: NOW,
            },
          ],
          cur: 'sv_e1',
        },
      },
    })

  it('换角色 = 一批 `disconnect + connect`（**一条撤销**，⛔ 不发两个 op）', async () => {
    const onApplyBatch = vi.fn(
      async (ops: readonly unknown[]) => (
        void ops,
        { createdNodeIds: [] as string[] }
      ),
    )
    renderVideo(
      harness([railNode(), imageNode('i_kf', 'https://cdn.test/kf.png')], {
        edges: railEdges,
        onApplyBatch,
      }),
      'v_1',
      true,
    )
    const item = document.querySelector(
      '[data-video-rail-slot="firstFrame"]',
    ) as HTMLElement
    fireEvent.pointerDown(item, { button: 0, ctrlKey: false })
    fireEvent.click(item)
    const action = await screen.findByText('rail.setRole.reference')
    fireEvent.click(action)

    await waitFor(() => expect(onApplyBatch).toHaveBeenCalledTimes(1))
    expect(onApplyBatch.mock.calls[0]?.[0]).toEqual([
      { op: NODE_ASSISTANT_OP_V4_IDS.disconnect, edgeId: 'e1' },
      {
        op: NODE_ASSISTANT_OP_V4_IDS.connect,
        source: 'i_kf',
        target: 'v_1',
        slot: NODE_SLOT_IDS.reference,
      },
    ])
  })

  it('模型没有参考变体 → 视频 / 语音候选灰掉有原因，图仍可挂', async () => {
    const onApplyOp = vi.fn()
    renderVideo(
      harness(
        [
          videoNode('v_1', {
            ...READY,
            // Veo 3.1 只有 image-content-array 那一档，没有参考端点。
            model: {
              optionId: 'opt_v',
              modelId: 'veo-3.1',
              adapterType: 'fal',
            },
            slots: {
              [NODE_SLOT_IDS.firstFrame]: {
                versions: [
                  {
                    id: 'sv_e1',
                    edgeId: 'e1',
                    sourceNodeId: 'i_ref',
                    blocked: false,
                    addedAt: NOW,
                  },
                ],
                cur: 'sv_e1',
              },
            },
          }),
          imageNode('i_ref', 'https://cdn.test/ref.png'),
          imageNode('i_fresh', 'https://cdn.test/fresh.png'),
          videoNode('v_source', { url: 'https://cdn.test/ref.mp4' }),
          audioNode('a_source', 'https://cdn.test/ref.mp3'),
        ],
        {
          onApplyOp,
          edges: [
            {
              id: 'e1',
              source: 'i_ref',
              sourceHandle: 'out',
              target: 'v_1',
              slot: NODE_SLOT_IDS.firstFrame,
            },
          ],
        },
      ),
      'v_1',
      true,
    )
    fireEvent.pointerDown(document.querySelector('[data-prompt-bar-add]')!, {
      button: 0,
      pointerType: 'mouse',
    })
    const video = await waitFor(
      () => document.querySelector('[data-video-slot-candidate="v_source"]')!,
    )
    const voice = document.querySelector(
      '[data-video-slot-candidate="a_source"]',
    )!
    const image = document.querySelector(
      '[data-video-slot-candidate="i_fresh"]',
    )!
    expect(video).toHaveAttribute('aria-disabled', 'true')
    expect(voice).toHaveAttribute('aria-disabled', 'true')
    expect(video).toHaveAttribute('title', 'rail.referenceUnavailable')
    expect(image).not.toHaveAttribute('aria-disabled', 'true')
    expect(
      document.querySelector('[data-video-slot-candidate="i_ref"]'),
    ).toHaveAttribute('data-attached', 'true')
    fireEvent.click(video)
    expect(onApplyOp).not.toHaveBeenCalled()
    expect(document.querySelector('[data-prompt-bar-add-menu]')).toBeTruthy()
    fireEvent.click(image)
    expect(onApplyOp).toHaveBeenCalledWith({
      op: NODE_ASSISTANT_OP_V4_IDS.connect,
      source: 'i_fresh',
      target: 'v_1',
      slot: NODE_SLOT_IDS.reference,
    })
  })
})

describe('参数 chip 永不为空（spec §5）', () => {
  const option = (optionId: string, extra: Record<string, unknown> = {}) => ({
    optionId,
    modelId: MODEL_ID,
    adapterType: 'volcengine',
    providerConfig: {
      label: 'VolcEngine',
      baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    },
    sourceType: 'workspace',
    requestCount: 0,
    ...extra,
  })

  it('新卡即带默认模型（与图片卡同一条 `resolveModelChannel`：自己的 key 优先）', async () => {
    renderVideo(
      harness([videoNode('v_1', { prompt: '雨夜' })], {
        modelOptionsByKind: {
          video: [
            option('opt_keyless'),
            option('opt_mine', { sourceType: 'saved', apiKeyId: 'k_1' }),
          ],
        },
      } as never),
      'v_1',
      true,
    )
    // 自己的 key 那条赢 —— 发出去用的就是它那把 key（⛔ 不是清单第一条）。
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'promptLabel' }), {
      key: 'Enter',
    })
    await waitFor(() =>
      expect(api.submitVideoAPI).toHaveBeenCalledWith(
        expect.objectContaining({ modelId: MODEL_ID, apiKeyId: 'k_1' }),
      ),
    )
  })

  // ⭐ 第 12 项：chip 上写的是**全量规格摘要**（比例 · 清晰度 · 时长），
  // 推出来的模式改写在弹层的「更多」里 —— chip 只答「下一版长什么样」。
  it('有模型时参数 chip 写全量摘要，⛔ 不是空的「画面」', () => {
    renderVideo(
      harness([videoNode('v_1')], {
        modelOptionsByKind: { video: [option('opt_a')] },
      } as never),
      'v_1',
      true,
    )
    const chip = document.querySelector('[data-testid="video-frame-chip"]')
    expect(chip?.textContent).toContain('16:9')
  })

  it('一个模型都没有时 chip 写「选模型」', () => {
    renderVideo(harness([videoNode('v_1')]), 'v_1', true)
    expect(
      document.querySelector('[data-testid="video-frame-chip"]')?.textContent,
    ).toBe('frame.pickModel')
  })
})

describe('生成中（spec §1.9）', () => {
  it('裱框显影盖在卡上，提示词栏变灰可取消', () => {
    renderVideo(
      harness([videoNode('v_1', { ...READY, mediaJobId: 'job_1' })]),
      'v_1',
      true,
    )
    expect(
      document
        .querySelector('[data-node-kind="video"]')
        ?.getAttribute('data-generating'),
    ).toBe('true')
    // `variant="frame"` 走 `StudioGeneratingProgress`（描边环 + 大百分比），
    // 它对外的把手是 `role="progressbar"`。
    expect(screen.getByRole('progressbar')).toBeInTheDocument()
    expect(
      document
        .querySelector('[data-node-chrome="prompt-bar"]')
        ?.getAttribute('data-generating'),
    ).toBe('true')
  })
})

describe('画中框（spec §5 / §1.11）', () => {
  it('未发送的草稿在展开和收起间保持一致，展开生成也读取最新编辑', async () => {
    const context = harness([
      videoNode('v_1', { ...READY, prompt: '原始内容' }),
    ])
    const view = renderVideo(context, 'v_1', true)
    fireEvent.change(document.querySelector('[data-prompt-bar-input]')!, {
      target: { value: '收起时输入的新内容' },
    })
    const renderState = (expandedNodeId: string | null) => (
      <NodeV4CanvasProvider value={{ ...context, expandedNodeId }}>
        {/* @ts-expect-error NodeProps 的其余字段本组测试用不到 */}
        <VideoNodeV4 id="v_1" data={context.nodes[0]!.data} selected />
      </NodeV4CanvasProvider>
    )
    view.rerender(renderState('v_1'))
    // 框里不再有第二个输入框（2026-11-21 定稿）：继续用底部停靠的那一条。
    expect(document.querySelector('[data-video-frame-body]')).toBeNull()
    const editor = document.querySelector(
      '[data-canvas-prompt-dock] [data-prompt-bar-input]',
    ) as HTMLTextAreaElement
    expect(editor).toHaveValue('收起时输入的新内容')
    fireEvent.change(editor, { target: { value: '展开后继续输入' } })
    // 页脚已没有生成键（与停靠栏重复，owner 11-21）：焦点在停靠栏里 ⌘↵ 走栏自己的
    // 发送（只发一枪）。
    expect(document.querySelector('[data-video-regenerate]')).toBeNull()
    fireEvent.keyDown(editor, { key: 'Enter', metaKey: true })
    // 有片的卡重生成 = 长一张同镜号的新卡（§1 第 18 条），新卡带着刚编辑的正文
    await waitFor(() => expect(context.onApplyBatch).toHaveBeenCalledTimes(1))
    const ops = vi.mocked(context.onApplyBatch).mock.calls[0]![0]
    expect(ops[0]).toMatchObject({
      op: NODE_ASSISTANT_OP_V4_IDS.addNode,
      kind: 'video',
    })
    expect(ops.at(-1)).toMatchObject({
      op: NODE_ASSISTANT_OP_V4_IDS.setPrompt,
      prompt: '展开后继续输入',
    })
    expect(api.submitVideoAPI).not.toHaveBeenCalled()
    expect(context.onSetPrompt).not.toHaveBeenCalled()
    // 旧卡原样：草稿退回它自己那份正文
    view.rerender(renderState(null))
    expect(document.querySelector('[data-prompt-bar-input]')).toHaveValue(
      '原始内容',
    )
  })

  it('重生成长出来的新视频卡一挂上就自己发，用旧卡那一枪的模型', async () => {
    // 载荷是完整的模型选择（含线路）；READY 那份夹具只带了卡上读得到的三格。
    const model = {
      ...READY.model,
      providerConfig: { label: 'fal', baseUrl: 'https://fal.run' },
    } as NodeWorkflowModelSelection
    markRetakeAutostart('v_2', { model })
    const context = harness([
      videoNode('v_2', { params: READY.params, prompt: '两人对视' }),
    ])
    renderVideo(context, 'v_2', true)
    await waitFor(() =>
      expect(api.submitVideoAPI).toHaveBeenLastCalledWith(
        expect.objectContaining({
          prompt: expect.stringContaining('两人对视'),
        }),
      ),
    )
    expect(context.onSetModel).toHaveBeenCalledWith('v_2', model)
    expect(context.onFocusNode).toHaveBeenCalledWith('v_2')
    expect(context.onApplyBatch).not.toHaveBeenCalled()
  })
  it('上半播放器 · 一条页脚 · 正文在底部停靠栏；写作助手点了「让助手写」才出来（方向 A）', () => {
    renderVideo(
      harness([videoNode('v_1', { ...READY, prompt: '镜头缓慢推近' })], {
        expandedNodeId: 'v_1',
      }),
      'v_1',
      true,
    )
    expect(document.querySelector('[data-video-player="ready"]')).not.toBeNull()
    expect(document.querySelector('[data-video-frame-body]')).toBeNull()
    expect(
      document.querySelector(
        '[data-canvas-prompt-dock] [data-prompt-bar-input]',
      ),
    ).toHaveValue('镜头缓慢推近')
    // 页脚只剩「让助手写」+ 读数；有片 = 停靠栏发送键说「重新生成」。
    expect(document.querySelector('[data-video-regenerate]')).toBeNull()
    const footer = document.querySelector('[data-node-frame-footer]')!
    expect(footer.querySelector('[data-video-frame-readout]')).not.toBeNull()
    expect(footer.querySelectorAll('button')).toHaveLength(1)
    expect(
      document.querySelector(
        '[data-canvas-prompt-dock] [data-prompt-bar-send]',
      ),
    ).toHaveAttribute('aria-label', 'frame.regenerate')
    const frame = document.querySelector('[data-node-chrome="frame"]')!
    expect(frame.querySelector('[data-video-player="ready"]')).toHaveClass(
      'rounded-node-bar',
    )
    expect(frame.querySelector('[data-video-transport="paper"]')).not.toBeNull()
    expect(frame.querySelector('[data-video-paper-track]')).toHaveClass(
      'bg-card/35',
    )
    expect(frame.querySelector('[data-video-progress]')).toHaveClass(
      'opacity-0',
    )
    expect(frame.querySelector('[data-video-clock]')).toHaveClass(
      'font-mono',
      'text-card',
    )
    expect(frame.querySelector('[data-video-clock]')).not.toHaveClass(
      'surface-glass',
    )
    expect(frame.querySelector('[data-video-frame-rail]')).toHaveClass('h-11')
    expect(frame.querySelector('[data-video-frame-ref-add]')).toHaveClass(
      'size-11',
      'rounded-lg',
    )
    expect(frame.querySelector('[data-node-chrome="version-dots"]')).toBeNull()
    expect(frame.querySelector('[data-video-frame-assist-bar]')).toBeNull()
    // ⛔ 常驻最底再占一条：写作助手（LLM）点了页脚那颗才出来，再点收起。
    expect(document.querySelector('[data-assist-action]')).toBeNull()
    fireEvent.click(document.querySelector('[data-video-frame-assist]')!)
    expect(document.querySelector('[data-assist-action]')).not.toBeNull()
  })

  it('画中框顶栏读有效参数，打开态隐藏卡上工具条，提示词栏留在底部停靠区', () => {
    const data = { ...READY, durationSec: 5 }
    renderVideo(
      harness([videoNode('v_1', data)], { expandedNodeId: 'v_1' }),
      'v_1',
      true,
    )
    const effective = videoEffectiveParams(data.params, MODEL_ID)
    expect(
      document.querySelector('[data-video-frame-headline]'),
    ).toHaveTextContent(
      [effective.aspectRatio, effective.resolution, `${effective.duration}s`]
        .filter(Boolean)
        .join(' · '),
    )
    expect(
      document
        .querySelector('[data-node-chrome="prompt-bar"]')
        ?.closest('[data-canvas-prompt-dock]'),
    ).not.toBeNull()
    expect(document.querySelector('[data-testid^="flow-toolbar-"]')).toBeNull()
  })

  it('没片：空态只有上传 / 素材库两颗，生成走停靠栏（发送键不写「重新生成」）', () => {
    renderVideo(
      harness([videoNode('v_1', { prompt: '镜头缓慢推近' })], {
        expandedNodeId: 'v_1',
      }),
      'v_1',
      true,
    )
    expect(document.querySelector('[data-video-player="empty"]')).not.toBeNull()
    expect(document.querySelector('[data-video-frame-upload]')).not.toBeNull()
    expect(document.querySelector('[data-video-frame-library]')).not.toBeNull()
    expect(document.querySelector('[data-video-regenerate]')).toBeNull()
    expect(
      document.querySelector(
        '[data-canvas-prompt-dock] [data-prompt-bar-send]',
      ),
    ).not.toHaveAttribute('aria-label', 'frame.regenerate')
  })
})

describe('双击 = 展开 · 快速看走空格（画板 `VideoRefs.dc.html` 底注）', () => {
  it('空视频卡双击保持空态，不打开画中框', () => {
    const context = harness([videoNode('v_1')])
    renderVideo(context)
    fireEvent.doubleClick(document.querySelector('[data-node-kind="video"]')!)
    expect(context.onToggleExpanded).not.toHaveBeenCalled()
  })

  it('双击卡片 = 展开画中框，⛔ 不再弹快速看', () => {
    const context = harness([videoNode('v_1', READY)])
    renderVideo(context, 'v_1')
    fireEvent.doubleClick(
      document.querySelector('[data-node-chrome="card"]') as HTMLElement,
    )
    expect(context.onToggleExpanded).toHaveBeenCalledWith('v_1')
    expect(document.querySelector('[data-node-chrome="quick-look"]')).toBeNull()
  })

  it('选中态按空格 = 快速看；空卡按了不弹', () => {
    renderVideo(harness([videoNode('v_1')]), 'v_1', true)
    fireEvent.keyDown(
      document.querySelector('[data-node-kind="video"]') as HTMLElement,
      { key: ' ' },
    )
    expect(document.querySelector('[data-node-chrome="quick-look"]')).toBeNull()

    renderVideo(harness([videoNode('v_2', READY)]), 'v_2', true)
    fireEvent.keyDown(
      document.querySelectorAll('[data-node-kind="video"]')[1] as HTMLElement,
      { key: ' ' },
    )
    expect(
      document.querySelector('[data-node-chrome="quick-look"]'),
    ).not.toBeNull()
    expect(
      document.querySelector(
        '[data-node-chrome="quick-look"] [data-video-transport="default"]',
      ),
    ).not.toBeNull()
  })

  it('栏内 / 轨上双击不冒泡到卡片（⛔ 选个词不该把框顶出来）', () => {
    const context = harness(
      [
        videoNode('v_1', {
          ...READY,
          slots: {
            [NODE_SLOT_IDS.reference]: {
              versions: [
                {
                  id: 'sv_e1',
                  edgeId: 'e1',
                  sourceNodeId: 'i_ref',
                  blocked: false,
                  addedAt: NOW,
                },
              ],
              cur: 'sv_e1',
            },
          },
        }),
        imageNode('i_ref', 'https://cdn.test/ref.png'),
      ],
      {
        edges: [
          {
            id: 'e1',
            source: 'i_ref',
            sourceHandle: 'out',
            target: 'v_1',
            slot: NODE_SLOT_IDS.reference,
          },
        ],
      },
    )
    renderVideo(context, 'v_1', true)
    fireEvent.doubleClick(
      document.querySelector('[data-prompt-bar-input]') as HTMLElement,
    )
    fireEvent.doubleClick(
      document.querySelector('[data-video-ref-rail]') as HTMLElement,
    )
    expect(context.onToggleExpanded).not.toHaveBeenCalled()
  })

  it('⋯ 菜单里有「快速看」这一项（有片才给）', async () => {
    renderVideo(harness([videoNode('v_1', READY)]), 'v_1', true)
    const more = document.querySelector(
      '[data-toolbar-action="more"]',
    ) as HTMLElement
    fireEvent.pointerDown(more, { button: 0, ctrlKey: false })
    fireEvent.click(more)
    await screen.findByText('more.quickLook')
    expect(
      document.querySelector('[data-video-more="quick-look"]'),
    ).not.toBeNull()
  })

  it('⋯ 菜单里有「下载」（从工具条挪进来，有片才给）', async () => {
    renderVideo(harness([videoNode('v_1', READY)]), 'v_1', true)
    const more = document.querySelector(
      '[data-toolbar-action="more"]',
    ) as HTMLElement
    fireEvent.pointerDown(more, { button: 0, ctrlKey: false })
    fireEvent.click(more)
    await screen.findByText('toolbar.download')
    expect(
      document.querySelector('[data-video-more="download"]'),
    ).not.toBeNull()
  })

  it('⋯「加入剪辑台」：有片时开台并带上这张卡', async () => {
    renderVideo(harness([videoNode('v_1', READY)]), 'v_1', true)
    const openMore = () => {
      const more = document.querySelector(
        '[data-toolbar-action="more"]',
      ) as HTMLElement
      fireEvent.pointerDown(more, { button: 0, ctrlKey: false })
      fireEvent.click(more)
    }
    openMore()
    const item = await screen.findByText('more.addToEditDesk')
    fireEvent.click(item)
    expect(CANVAS_ACTIONS.openEditDesk).toHaveBeenCalledWith(['v_1'])
  })
})

describe('取消服务端任务', () => {
  it('调用取消 API，确认取消后才清理任务 ID', async () => {
    api.cancelGenerationsAPI.mockResolvedValueOnce({
      success: true,
      data: { cancelled: ['job_1'], alreadyFinished: [], notFound: [] },
    })
    const context = harness([
      videoNode('v_1', { ...READY, mediaJobId: 'job_1' }),
    ])
    renderVideo(context, 'v_1', true)
    fireEvent.click(screen.getByRole('button', { name: 'cancel' }))
    await waitFor(() =>
      expect(context.onSetMedia).toHaveBeenCalledWith('v_1', {
        mediaJobId: undefined,
        generationFailure: undefined,
      }),
    )
    expect(api.cancelGenerationsAPI).toHaveBeenLastCalledWith(['job_1'])
  })

  it('服务端取消失败时保留任务 ID 和生成态', async () => {
    api.cancelGenerationsAPI.mockResolvedValueOnce({ success: false })
    const context = harness([
      videoNode('v_1', { ...READY, mediaJobId: 'job_1' }),
    ])
    renderVideo(context, 'v_1', true)
    fireEvent.click(screen.getByRole('button', { name: 'cancel' }))
    await waitFor(() =>
      expect(api.cancelGenerationsAPI).toHaveBeenLastCalledWith(['job_1']),
    )
    expect(context.onSetMedia).not.toHaveBeenCalled()
    expect(screen.getByRole('progressbar')).toBeInTheDocument()
  })

  it('已完成的任务保留成功产物并退出残留生成态', async () => {
    api.cancelGenerationsAPI.mockResolvedValueOnce({
      success: true,
      data: { cancelled: [], alreadyFinished: ['job_1'], notFound: [] },
    })
    api.checkVideoStatusAPI.mockResolvedValueOnce({
      success: true,
      data: {
        status: 'COMPLETED',
        generation: { id: 'g', url: 'https://cdn/done.mp4' },
      },
    })
    const context = harness([
      videoNode('v_1', { ...READY, mediaJobId: 'job_1' }),
    ])
    renderVideo(context, 'v_1', true)
    fireEvent.click(screen.getByRole('button', { name: 'cancel' }))
    await waitFor(() =>
      expect(context.onSetMedia).toHaveBeenCalledWith('v_1', {
        mediaJobId: undefined,
        generationFailure: undefined,
      }),
    )
    expect(context.onSetMedia).toHaveBeenCalledWith('v_1', {
      url: 'https://cdn/done.mp4',
      generationId: 'g',
    })
  })
})

it.each([false, true])(
  '失败回包 pending=%s 时正确保留或清除任务 ID',
  async (pending) => {
    api.submitVideoAPI.mockResolvedValue({
      success: true,
      data: { jobId: 'job-failure' },
    })
    // pending：服务端一直在跑，轮询窗口过完还没结果；否则回一句失败。
    api.checkVideoStatusAPI.mockResolvedValue({
      success: true,
      data: pending
        ? { jobId: 'job-failure', status: 'IN_PROGRESS' }
        : { jobId: 'job-failure', status: 'FAILED', error: 'failed' },
    })
    if (pending) vi.useFakeTimers()
    const context = harness([
      videoNode('v_1', { ...READY_EMPTY, prompt: 'a shot' }),
    ])
    renderVideo(context, 'v_1', true)
    fireEvent.click(screen.getByRole('button', { name: 'send' }))
    if (pending) {
      const windowMs =
        VIDEO_GENERATION.POLL_INTERVAL_MS * VIDEO_GENERATION.MAX_POLL_ATTEMPTS
      await act(() => vi.advanceTimersByTimeAsync(windowMs))
      const asked = api.checkVideoStatusAPI.mock.calls.length
      await act(() => vi.advanceTimersByTimeAsync(windowMs))
      expect(api.checkVideoStatusAPI).toHaveBeenCalledTimes(asked)
      expect(context.onSetMedia).toHaveBeenCalledWith('v_1', {
        mediaJobId: 'job-failure',
      })
      expect(context.onSetMedia).not.toHaveBeenCalledWith('v_1', {
        mediaJobId: undefined,
        generationFailure: undefined,
      })
    } else {
      await waitFor(() =>
        expect(context.onSetMedia).toHaveBeenCalledWith('v_1', {
          mediaJobId: undefined,
          generationFailure: { error: 'failed' },
        }),
      )
      expect(context.onSetMedia).toHaveBeenCalledWith('v_1', {
        mediaJobId: 'job-failure',
      })
    }
  },
)

it('提交尚未取得任务 ID 时点击取消，在 ID 到达后取消服务端任务', async () => {
  let deliver!: (value: unknown) => void
  api.submitVideoAPI.mockReturnValue(
    new Promise((resolve) => {
      deliver = resolve
    }),
  )
  api.checkVideoStatusAPI.mockReturnValue(new Promise(() => {}))
  api.cancelGenerationsAPI.mockResolvedValueOnce({
    success: true,
    data: { cancelled: ['late-job'], alreadyFinished: [], notFound: [] },
  })
  const context = harness([
    videoNode('v_1', { ...READY_EMPTY, prompt: 'a shot' }),
  ])
  renderVideo(context, 'v_1', true)
  fireEvent.click(screen.getByRole('button', { name: 'send' }))
  await waitFor(() => expect(api.submitVideoAPI).toHaveBeenCalled())
  fireEvent.click(screen.getByRole('button', { name: 'cancel' }))
  await act(async () => deliver({ success: true, data: { jobId: 'late-job' } }))
  await waitFor(() =>
    expect(api.cancelGenerationsAPI).toHaveBeenLastCalledWith(['late-job']),
  )
  await waitFor(() =>
    expect(context.onSetMedia).toHaveBeenCalledWith('v_1', {
      mediaJobId: undefined,
      generationFailure: undefined,
    }),
  )
})

it('失败原因在卡片与展开态持续显示，编辑提示词不会清除', () => {
  const data = {
    ...READY,
    prompt: 'a shot',
    status: 'failed',
    generationFailure: {
      error: 'Output rejected due to copyright restrictions',
    },
  }
  const context = harness([videoNode('v_1', data)])
  const view = renderVideo(context, 'v_1', true)
  expect(screen.getByRole('alert')).toHaveTextContent('generation.unknown')
  expect(screen.queryByText(/copyright restrictions/)).not.toBeInTheDocument()
  expect(screen.queryByRole('progressbar')).not.toBeInTheDocument()
  fireEvent.change(screen.getByRole('textbox', { name: 'promptLabel' }), {
    target: { value: 'edited shot' },
  })
  expect(screen.getByRole('alert')).toHaveTextContent('generation.unknown')
  view.unmount()
  renderVideo(harness([videoNode('v_1', data)], { expandedNodeId: 'v_1' }))
  expect(
    screen
      .getAllByRole('alert')
      .some((el) => el.textContent?.includes('generation.unknown')),
  ).toBe(true)
})

it('历史失败节点没有详情时也显示错误，而不是空上传卡', () => {
  renderVideo(
    harness([videoNode('v_1', { status: 'failed', prompt: 'shot' })]),
    'v_1',
    true,
  )
  expect(screen.getByRole('alert')).toHaveTextContent('generateDesk.failed')
  // 失败就地说（加载态 A）：卡中间「重试」，与画板同一个字。
  expect(screen.getByRole('button', { name: 'rail.retry' })).toBeEnabled()
  expect(screen.queryByText('chrome.emptyHint')).not.toBeInTheDocument()
})

/* ─────────────────────────────────────────────────────────────────────────
 * 剧本投影在镜头卡上的两格（进度表 24，画板 `DesignD7Script.dc.html` ③）
 * ───────────────────────────────────────────────────────────────────────── */

describe('剧本投影角标与角色空槽（进度表 24）', () => {
  function scriptShot(state: string) {
    return {
      scriptShot: {
        scriptNodeId: 'sc_1',
        shotKey: 's2',
        projectedText: '递伞',
        state,
        ...(state === 'changed' ? { pendingText: '递伞 · 近景' } : {}),
      },
    }
  }

  it('⭐ 剧本里那一段改了 = 琥珀描边 + 「已变」角标（⛔ 不只靠颜色）', () => {
    renderVideo(
      harness([videoNode('v_1', { ...READY, ...scriptShot('changed') })]),
    )
    const badge = document.querySelector('[data-script-shot-badge="changed"]')
    expect(badge?.textContent).toContain('changed')
    expect(
      document.querySelector('[data-node-card-surface]')?.className,
    ).toContain('ring-status-warning')
  })

  it('⭐ 剧本里删掉的镜标灰不删 —— 卡还在，只是压暗', () => {
    renderVideo(
      harness([videoNode('v_1', { ...READY, ...scriptShot('dropped') })]),
    )
    expect(document.querySelector('[data-node-chrome="card"]')).not.toBeNull()
    expect(
      document.querySelector('[data-script-shot-badge="dropped"]'),
    ).not.toBeNull()
    expect(
      document.querySelector('[data-node-chrome="card"]')?.className,
    ).toContain('opacity-50')
  })

  it('与剧本一致时没有角标', () => {
    renderVideo(
      harness([videoNode('v_1', { ...READY, ...scriptShot('synced') })]),
    )
    expect(document.querySelector('[data-script-shot-badge]')).toBeNull()
  })
})

// owner 2026-10-16：「抽帧完全用不了」+「播放暂停的功能都没有」。
describe('卡上选帧与播放暂停', () => {
  const openPick = () => {
    fireEvent.load(document.querySelector('img') as HTMLImageElement)
    fireEvent.click(
      screen
        .getByTestId('flow-toolbar-top')
        .querySelector('[data-toolbar-action="extract"]') as HTMLElement,
    )
  }

  it('Esc 退出选帧，提示词栏回来，不落图', () => {
    const onApplyBatch = vi.fn()
    renderVideo(
      harness([videoNode('v_1', READY)], { onApplyBatch }),
      'v_1',
      true,
    )
    openPick()
    const panel = document.querySelector(
      '[data-video-frame-pick-panel]',
    ) as HTMLElement
    expect(panel).not.toBeNull()
    fireEvent.keyDown(panel, { key: 'Escape' })
    expect(document.querySelector('[data-video-frame-pick-panel]')).toBeNull()
    expect(document.querySelector('[data-video-frame-pick]')).toBeNull()
    expect(onApplyBatch).not.toHaveBeenCalled()
  })

  it('方向键一帧一帧挪，Enter 抽挪到的那一帧', async () => {
    const onApplyBatch = vi.fn(
      async (ops: readonly unknown[]) => (
        void ops,
        { createdNodeIds: ['img_new'] }
      ),
    )
    renderVideo(
      harness([videoNode('v_1', READY)], { onApplyBatch }),
      'v_1',
      true,
    )
    openPick()
    const panel = document.querySelector(
      '[data-video-frame-pick-panel]',
    ) as HTMLElement
    fireEvent.keyDown(panel, { key: 'ArrowRight' })
    fireEvent.keyDown(panel, { key: 'ArrowRight' })
    fireEvent.keyDown(panel, { key: 'Enter' })
    await waitFor(() => expect(onApplyBatch).toHaveBeenCalled())
    expect(decoding.seeks.some((at) => Math.abs(at - 2 / 30) < 1e-5)).toBe(true)
    await waitFor(() =>
      expect(
        document.querySelector('[data-video-frame-pick-panel]'),
      ).toBeNull(),
    )
  })

  it('悬停时按暂停，手移开画面仍停在那一帧', () => {
    renderVideo(harness([videoNode('v_1', READY)]), 'v_1', true)
    fireEvent.load(document.querySelector('img') as HTMLImageElement)
    const surface = document.querySelector(
      '[data-video-surface="ready"]',
    ) as HTMLElement
    fireEvent.mouseEnter(surface)
    const preview = document.querySelector(
      '[data-video-hover-preview]',
    ) as HTMLVideoElement
    Object.defineProperty(preview, 'paused', { value: false })
    fireEvent.click(
      document.querySelector('[data-video-play-toggle]') as HTMLElement,
    )
    fireEvent.mouseLeave(surface)
    expect(document.querySelector('[data-video-hover-preview]')).toBe(preview)
  })
})

describe('卡上声音键', () => {
  it('默认静音，点一下出声，再点回静音', () => {
    renderVideo(harness([videoNode('v_1', READY)]), 'v_1', true)
    fireEvent.load(document.querySelector('img') as HTMLImageElement)
    fireEvent.mouseEnter(
      document.querySelector('[data-video-surface="ready"]') as HTMLElement,
    )
    const preview = document.querySelector(
      '[data-video-hover-preview]',
    ) as HTMLVideoElement
    const toggle = document.querySelector(
      '[data-video-sound-toggle]',
    ) as HTMLElement
    expect(preview.muted).toBe(true)
    fireEvent.click(toggle)
    expect(preview.muted).toBe(false)
    expect(toggle.getAttribute('data-sound')).toBe('on')
    fireEvent.click(toggle)
    expect(preview.muted).toBe(true)
  })
})

describe('卡上裁剪（§4 shot，owner 2026-11-03 / 11-05「服务器落卡」）', () => {
  const openTrim = () =>
    fireEvent.click(
      screen
        .getByTestId('flow-toolbar-top')
        .querySelector('[data-toolbar-action="trim"]') as HTMLElement,
    )

  it('点「裁剪」= 提示词栏换成胶片裁剪条，卡上换成只放选区的 <video>；再点退出', () => {
    renderVideo(
      harness([videoNode('v_1', READY)], { videoTrim: TRIM_HOST() }),
      'v_1',
      true,
    )
    openTrim()
    expect(document.querySelector('[data-audio-trim-panel]')).not.toBeNull()
    expect(document.querySelector('[data-prompt-bar-input]')).toBeNull()
    // 轨道画胶片（整条淡 + 选区窗里原色），⛔ 不是波形。
    expect(
      document.querySelector('[data-video-trim-filmstrip="faint"]'),
    ).not.toBeNull()
    expect(
      document.querySelector('[data-video-trim-filmstrip="selected"]'),
    ).not.toBeNull()
    expect(document.querySelector('[data-audio-trim-bars]')).toBeNull()
    expect(document.querySelector('[data-video-trim-preview]')).not.toBeNull()
    // 裁剪时时长角标让位（画面就是选区）。
    expect(document.querySelector('[data-video-duration]')).toBeNull()

    openTrim()
    expect(document.querySelector('[data-audio-trim-panel]')).toBeNull()
    expect(document.querySelector('[data-prompt-bar-input]')).not.toBeNull()
  })

  it('确认 = 一段的计划交给渲染层（落卡带名字与 placeBeside 落点），完成后拉一次最新', async () => {
    api.submitRenderAPI.mockResolvedValueOnce({
      success: true,
      data: { jobId: 'r_1', status: 'queued', name: 'v_1 · 裁剪' },
    })
    api.getRenderJobAPI.mockResolvedValue({
      success: true,
      data: {
        jobId: 'r_1',
        status: 'completed',
        name: 'v_1 · 裁剪',
        generationId: 'gen_1',
      },
    })
    const host = TRIM_HOST()
    const onPlaceBeside = vi.fn(() => [{ x: 900, y: 0 }])
    const context = harness([videoNode('v_1', READY)], {
      videoTrim: host,
      onPlaceBeside,
    })
    renderVideo(context, 'v_1', true)
    openTrim()
    fireEvent.click(
      document.querySelector('[data-audio-trim-confirm]') as HTMLElement,
    )

    await waitFor(() => expect(api.submitRenderAPI).toHaveBeenCalledTimes(1))
    const body = api.submitRenderAPI.mock.calls[0]?.[0]
    expect(body).toMatchObject({
      toCanvas: true,
      locale: 'zh',
      trim: { sourceName: 'v_1', position: { x: 900, y: 0 } },
    })
    expect(body.plan.projectId).toBe('proj_1')
    expect(body.plan.name).toBe('audio.trim.derivedName:v_1')
    expect(body.plan.video).toHaveLength(1)
    expect(body.plan.video[0]).toMatchObject({
      in: 0,
      out: 7,
      sourceNodeId: 'v_1',
    })
    // 新卡落在旁边，算法只有一套（§7 摆放 A）：问的是 `video.clip`。
    expect(onPlaceBeside).toHaveBeenCalledWith('v_1', [
      { kind: 'video', subtype: 'clip' },
    ])
    // ⛔ 浏览器不建卡：落卡是服务端的事。原卡也一帧不动。
    expect(context.onApplyBatch).not.toHaveBeenCalled()
    // 提交成功就收起裁剪条，进度走卡边。
    await waitFor(() =>
      expect(document.querySelector('[data-audio-trim-panel]')).toBeNull(),
    )
    await waitFor(() => expect(host.refresh).toHaveBeenCalledTimes(1), {
      timeout: 6_000,
    })
  }, 10_000)

  it('入队失败：条留着、入出点不丢，也不拉最新', async () => {
    api.submitRenderAPI.mockResolvedValueOnce({
      success: false,
      error: 'too many renders',
    })
    const host = TRIM_HOST()
    const context = harness([videoNode('v_1', READY)], { videoTrim: host })
    renderVideo(context, 'v_1', true)
    openTrim()
    fireEvent.click(
      document.querySelector('[data-audio-trim-confirm]') as HTMLElement,
    )
    await waitFor(() => expect(api.submitRenderAPI).toHaveBeenCalledTimes(1))
    await act(async () => {})
    expect(document.querySelector('[data-audio-trim-panel]')).not.toBeNull()
    expect(host.refresh).not.toHaveBeenCalled()
    expect(context.onApplyBatch).not.toHaveBeenCalled()
  })
})
