// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  NODE_MEDIA_KIND_IDS,
  NODE_V4_TEXT_SUBTYPE_IDS,
} from '@/constants/node-types'
import type {
  NodeWorkflowProjectRecord,
  NodeWorkflowProjectSummary,
  NodeWorkflowProjectV4,
  NodeWorkflowStateV4,
} from '@/types/node-workflow'

vi.mock('next-intl', () => ({
  useTranslations: () => (key: string) => key,
}))

const toastMock = vi.hoisted(() => ({
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
  success: vi.fn(),
  dismiss: vi.fn(),
}))
vi.mock('sonner', () => ({ toast: toastMock }))

vi.mock('@/lib/logger', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

const api = vi.hoisted(() => ({
  list: vi.fn(),
  update: vi.fn(),
  get: vi.fn(),
  create: vi.fn(),
  activate: vi.fn(),
  remove: vi.fn(),
  backup: vi.fn(),
  version: vi.fn(),
}))
vi.mock('@/lib/api-client', () => ({
  listNodeWorkflowProjectsAPI: (...args: unknown[]) => api.list(...args),
  updateNodeWorkflowProjectAPI: (...args: unknown[]) => api.update(...args),
  getNodeWorkflowProjectAPI: (...args: unknown[]) => api.get(...args),
  createNodeWorkflowProjectAPI: (...args: unknown[]) => api.create(...args),
  activateNodeWorkflowProjectAPI: (...args: unknown[]) => api.activate(...args),
  deleteNodeWorkflowProjectAPI: (...args: unknown[]) => api.remove(...args),
  backupNodeWorkflowV3StateAPI: (...args: unknown[]) => api.backup(...args),
  getNodeWorkflowProjectVersionAPI: (...args: unknown[]) =>
    api.version(...args),
}))

import { MCP_FOLLOW_POLL_ACTIVE_MS } from '@/constants/mcp'
import {
  getNodeStudioWorkflowStorageKey,
  NODE_STUDIO_WORKFLOW_STORAGE,
} from '@/constants/node-studio'

import {
  isNewerVersion,
  NODE_WORKFLOW_READ_ONLY_REASONS,
  SERVER_WRITE_DEBOUNCE_MS,
  useNodeWorkflowStore,
  type NodeWorkflowRemoteChange,
} from './use-node-workflow-store'

const V1 = '2026-09-28T00:00:00.000Z'
const V2 = '2026-09-28T00:01:00.000Z'
const V3 = '2026-09-28T00:02:00.000Z'

function stateWith(body: string): NodeWorkflowStateV4 {
  return {
    version: 4,
    nodes: [
      {
        id: 'n_script',
        position: { x: 0, y: 0 },
        data: {
          kind: NODE_MEDIA_KIND_IDS.text,
          subtype: NODE_V4_TEXT_SUBTYPE_IDS.script,
          name: 'S01·剧本',
          body,
          status: 'idle',
          createdAt: V1,
        },
      },
    ],
    edges: [],
  } as NodeWorkflowStateV4
}

function record(
  updatedAt: string,
  state: NodeWorkflowStateV4 = stateWith('开场'),
): NodeWorkflowProjectRecord {
  return {
    id: 'p1',
    userId: 'db_user',
    name: '走廊',
    state,
    lastActiveAt: V1,
    createdAt: V1,
    updatedAt,
  }
}

/** 服务端名单上的一行：⚠ 没有 state，内容按 id 另取。 */
function listed(
  id = 'p1',
  updatedAt = V1,
  name = '走廊',
): NodeWorkflowProjectSummary {
  return { id, name, createdAt: V1, updatedAt, nodeCount: 1 }
}

/** 让挂起的 promise 与定时器都跑完一轮（假定时器下不能用 waitFor）。 */
async function flush(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

async function renderHydratedStore(
  options: {
    readonly onRemoteChange?: (change: NodeWorkflowRemoteChange) => void
  } = {},
) {
  const view = renderHook(() =>
    useNodeWorkflowStore({
      defaultProjectName: '未命名',
      clerkId: 'user_1',
      ...options,
    }),
  )
  await flush()
  await flush()
  expect(view.result.current.currentProject.id).toBe('p1')
  return view
}

function edit(
  view: Awaited<ReturnType<typeof renderHydratedStore>>,
  body: string,
) {
  act(() => {
    view.result.current.commitCurrentProjectState(() => stateWith(body))
  })
}

beforeEach(() => {
  vi.useFakeTimers()
  window.localStorage.clear()
  vi.clearAllMocks()
  api.list.mockResolvedValue({ success: true, data: [listed()] })
  api.get.mockResolvedValue({ success: true, data: record(V1) })
  api.update.mockImplementation(
    (_id: string, body: { state?: NodeWorkflowStateV4 }) =>
      Promise.resolve({ success: true, data: record(V2, body.state) }),
  )
  api.activate.mockResolvedValue({ success: true, data: null })
  // 实时跟随默认问不到版本号 = 什么都不拉（下面那组测试自己给）。
  api.version.mockResolvedValue({ success: false })
})

afterEach(() => {
  vi.useRealTimers()
})

describe('useNodeWorkflowStore · 保存冲突保护（owner 2026-09-28）', () => {
  it('水化之后什么都没改：不写回（⛔ 不把手上这份整份推上去）', async () => {
    await renderHydratedStore()
    await flush(SERVER_WRITE_DEBOUNCE_MS * 2)
    expect(api.update).not.toHaveBeenCalled()
  })

  it('改了才写，并带上这边看到的服务端版本；下一次带新版本', async () => {
    const view = await renderHydratedStore()

    edit(view, '改一句')
    await flush(SERVER_WRITE_DEBOUNCE_MS)
    expect(api.update).toHaveBeenCalledTimes(1)
    expect(api.update).toHaveBeenLastCalledWith(
      'p1',
      expect.objectContaining({
        baseUpdatedAt: V1,
        state: stateWith('改一句'),
      }),
    )

    edit(view, '再改一句')
    await flush(SERVER_WRITE_DEBOUNCE_MS)
    expect(api.update).toHaveBeenCalledTimes(2)
    expect(api.update).toHaveBeenLastCalledWith(
      'p1',
      expect.objectContaining({ baseUpdatedAt: V2 }),
    )
  })

  it('409：停写 + 常驻提示（载入最新 / 另存为副本），之后再改也不写', async () => {
    api.update.mockResolvedValue({
      success: false,
      status: 409,
      error: 'changed elsewhere',
    })
    const view = await renderHydratedStore()

    edit(view, '这边的改动')
    await flush(SERVER_WRITE_DEBOUNCE_MS)

    expect(view.result.current.readOnlyReason).toBe(
      NODE_WORKFLOW_READ_ONLY_REASONS.conflict,
    )
    expect(toastMock.warning).toHaveBeenCalledWith(
      'conflict',
      expect.objectContaining({
        duration: Number.POSITIVE_INFINITY,
        action: expect.objectContaining({ label: 'conflictLoadLatest' }),
        cancel: expect.objectContaining({ label: 'conflictSaveAsCopy' }),
      }),
    )
    // ⛔ 不说成「备份失败所以只读」。
    expect(toastMock.error).not.toHaveBeenCalledWith('v3UpgradeReadOnly')

    edit(view, '接着改')
    await flush(SERVER_WRITE_DEBOUNCE_MS * 2)
    expect(api.update).toHaveBeenCalledTimes(1)
  })

  it('「载入最新」：换成服务端那一份、解除只读、换一段撤销历史', async () => {
    api.update.mockResolvedValue({ success: false, status: 409 })
    const view = await renderHydratedStore()
    api.get.mockResolvedValue({
      success: true,
      data: record(V3, stateWith('别处存的')),
    })
    edit(view, '这边的改动')
    await flush(SERVER_WRITE_DEBOUNCE_MS)
    const epochBefore = view.result.current.stateEpoch

    const options = toastMock.warning.mock.calls.at(-1)?.[1] as {
      action: { onClick: () => void }
    }
    act(() => {
      options.action.onClick()
    })
    await flush()

    expect(api.get).toHaveBeenCalledWith('p1')
    expect(view.result.current.state).toEqual(stateWith('别处存的'))
    expect(view.result.current.readOnlyReason).toBeNull()
    expect(view.result.current.stateEpoch).toBe(epochBefore + 1)

    // 载入的就是服务端那份：不改不写；再改则带上它的版本。
    await flush(SERVER_WRITE_DEBOUNCE_MS)
    expect(api.update).toHaveBeenCalledTimes(1)
    api.update.mockResolvedValue({ success: true, data: record(V3) })
    edit(view, '在最新版上接着改')
    await flush(SERVER_WRITE_DEBOUNCE_MS)
    expect(api.update).toHaveBeenLastCalledWith(
      'p1',
      expect.objectContaining({ baseUpdatedAt: V3 }),
    )
  })

  it('同一个项目的写入排队：慢请求没回来之前，下一枪不带旧版本出发', async () => {
    let release: (() => void) | undefined
    api.update.mockImplementationOnce(
      (_id: string, body: { state?: NodeWorkflowStateV4 }) =>
        new Promise((resolve) => {
          release = () =>
            resolve({ success: true, data: record(V2, body.state) })
        }),
    )
    const view = await renderHydratedStore()

    edit(view, '第一次')
    await flush(SERVER_WRITE_DEBOUNCE_MS)
    edit(view, '第二次')
    await flush(SERVER_WRITE_DEBOUNCE_MS)
    // 第一枪还在路上：第二枪排着，⛔ 不先发。
    expect(api.update).toHaveBeenCalledTimes(1)

    release?.()
    await flush()
    expect(api.update).toHaveBeenCalledTimes(2)
    expect(api.update).toHaveBeenLastCalledWith(
      'p1',
      expect.objectContaining({ baseUpdatedAt: V2 }),
    )
  })

  it('保存点读的是真实的在飞写入', async () => {
    let release: (() => void) | undefined
    api.update.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve({ success: true, data: record(V2) })
        }),
    )
    const view = await renderHydratedStore()
    expect(view.result.current.isSaving).toBe(false)

    edit(view, '改一句')
    await flush(SERVER_WRITE_DEBOUNCE_MS)
    expect(view.result.current.isSaving).toBe(true)

    release?.()
    await flush()
    expect(view.result.current.isSaving).toBe(false)
  })
})

describe('useNodeWorkflowStore · 实时跟随（docs/references/mcp.md §6）', () => {
  it('远端出了更新的版本、这边没有未存的改动：换进来，撤销历史不断', async () => {
    api.version.mockResolvedValue({
      success: true,
      data: { updatedAt: V2, mcpActive: true },
    })
    const onRemoteChange = vi.fn()
    const view = await renderHydratedStore({ onRemoteChange })
    api.get.mockResolvedValue({
      success: true,
      data: record(V2, stateWith('Claude 改过')),
    })
    const epoch = view.result.current.stateEpoch

    await flush(MCP_FOLLOW_POLL_ACTIVE_MS)

    expect(view.result.current.state).toEqual(stateWith('Claude 改过'))
    // ⛔ 不 bump：这一步由图引擎记成一条撤销，不是换了一段历史。
    expect(view.result.current.stateEpoch).toBe(epoch)
    expect(onRemoteChange).toHaveBeenCalledWith({
      projectId: 'p1',
      before: stateWith('开场'),
      after: stateWith('Claude 改过'),
      byClaude: true,
    })

    // 换进来的就是服务端那一份：不再写回去。
    await flush(SERVER_WRITE_DEBOUNCE_MS * 2)
    expect(api.update).not.toHaveBeenCalled()
  })

  it('版本没变新：连整份都不拉', async () => {
    api.version.mockResolvedValue({
      success: true,
      data: { updatedAt: V1, mcpActive: true },
    })
    await renderHydratedStore()
    api.get.mockClear()

    await flush(MCP_FOLLOW_POLL_ACTIVE_MS * 3)

    expect(api.get).not.toHaveBeenCalled()
  })

  it('这边有没存的改动：不抢（交给保存那条去报冲突）', async () => {
    api.version.mockResolvedValue({
      success: true,
      data: { updatedAt: V3, mcpActive: true },
    })
    const onRemoteChange = vi.fn()
    const view = await renderHydratedStore({ onRemoteChange })
    api.get.mockResolvedValue({
      success: true,
      data: record(V3, stateWith('远端')),
    })
    edit(view, '这边还没存')

    await flush(MCP_FOLLOW_POLL_ACTIVE_MS)

    expect(view.result.current.state).toEqual(stateWith('这边还没存'))
    expect(onRemoteChange).not.toHaveBeenCalled()
  })
})

describe('useNodeWorkflowStore · 名单不带内容，打开哪块取哪块', () => {
  const TWO = [listed(), listed('p2', V1, '天台')]

  /** 按 id 回那一块的内容；没给的 = 取不到。 */
  function serve(records: Record<string, NodeWorkflowProjectRecord>) {
    api.get.mockImplementation((id: string) =>
      Promise.resolve(
        records[id]
          ? { success: true, data: records[id] }
          : { success: false, error: 'offline' },
      ),
    )
  }

  function saveLocalSnapshot(
    projects: NodeWorkflowProjectV4[],
    currentProjectId = 'p1',
  ) {
    window.localStorage.setItem(
      getNodeStudioWorkflowStorageKey('user_1'),
      JSON.stringify({
        version: NODE_STUDIO_WORKFLOW_STORAGE.version,
        ownerClerkId: 'user_1',
        currentProjectId,
        projects,
      }),
    )
  }

  const p1 = record(V1)
  const p2 = { ...record(V1, stateWith('天台那场')), id: 'p2', name: '天台' }
  const local = (
    item: NodeWorkflowProjectRecord,
    updatedAt: string,
    body: string,
  ): NodeWorkflowProjectV4 => ({
    id: item.id,
    name: item.name,
    createdAt: V1,
    updatedAt,
    state: stateWith(body),
  })

  beforeEach(() => {
    api.list.mockResolvedValue({ success: true, data: TWO })
    serve({ p1, p2 })
  })

  it('进画布只取正要看的那一块；没打开过的照样在列表里，⛔ 不写回去', async () => {
    const view = await renderHydratedStore()

    expect(api.get.mock.calls).toEqual([['p1']])
    expect(view.result.current.projects.map((item) => item.name)).toEqual([
      '走廊',
      '天台',
    ])
    await flush(SERVER_WRITE_DEBOUNCE_MS * 2)
    expect(api.update).not.toHaveBeenCalled()
  })

  it('切过去：内容到了才换，之前先说正在打开哪块；再切回来不重取', async () => {
    const view = await renderHydratedStore()
    let release: () => void = () => {}
    api.get.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve({ success: true, data: p2 })
        }),
    )

    act(() => view.result.current.switchProject('p2'))
    await flush()
    expect(view.result.current.openingProject?.name).toBe('天台')
    expect(view.result.current.currentProject.id).toBe('p1')

    release()
    await flush()
    expect(view.result.current.openingProject).toBeNull()
    expect(view.result.current.currentProject.id).toBe('p2')
    expect(view.result.current.state).toEqual(stateWith('天台那场'))
    expect(api.activate).toHaveBeenCalledWith('p2')

    api.get.mockClear()
    act(() => view.result.current.switchProject('p1'))
    expect(view.result.current.currentProject.id).toBe('p1')
    act(() => view.result.current.switchProject('p2'))
    expect(view.result.current.currentProject.id).toBe('p2')
    expect(api.get).not.toHaveBeenCalled()

    // 打开之后就是正常的一块：改了才写，带它自己的版本。
    edit(view, '天台改过')
    await flush(SERVER_WRITE_DEBOUNCE_MS)
    expect(api.update).toHaveBeenCalledTimes(1)
    expect(api.update).toHaveBeenCalledWith(
      'p2',
      expect.objectContaining({ baseUpdatedAt: V1 }),
    )
  })

  it('没取到：留在原处并说是哪一块，再点一次能打开', async () => {
    serve({ p1 })
    const view = await renderHydratedStore()

    act(() => view.result.current.switchProject('p2'))
    await flush()
    expect(view.result.current.currentProject.id).toBe('p1')
    expect(toastMock.error).toHaveBeenCalledWith('projectOpenFailed')
    expect(api.activate).not.toHaveBeenCalled()

    serve({ p1, p2 })
    act(() => view.result.current.switchProject('p2'))
    await flush()
    expect(view.result.current.currentProject.id).toBe('p2')
  })

  it('取内容期间新建了一块：停在新建的那块上，⛔ 不被晚到的抢走', async () => {
    api.create.mockResolvedValue({ success: false, error: 'offline' })
    const view = await renderHydratedStore()

    act(() => view.result.current.switchProject('p2'))
    act(() => {
      view.result.current.createProject('新画布')
    })
    await flush()

    expect(view.result.current.currentProject.name).toBe('新画布')
    expect(view.result.current.openingProject).toBeNull()
  })

  it('进画布时那一块没取到：其余的照样能打开，手上这份不写回', async () => {
    serve({ p2 })
    saveLocalSnapshot([local(p1, V1, '本地旧的')])
    const view = await renderHydratedStore()
    expect(view.result.current.isHydrated).toBe(true)
    expect(toastMock.error).toHaveBeenCalledWith('projectOpenFailed')
    expect(view.result.current.projects.map((item) => item.id)).toEqual([
      'p1',
      'p2',
    ])

    edit(view, '改一句')
    await flush(SERVER_WRITE_DEBOUNCE_MS)
    expect(api.update).not.toHaveBeenCalled()

    act(() => view.result.current.switchProject('p2'))
    await flush()
    expect(view.result.current.currentProject.id).toBe('p2')
  })

  it('上次没存上去的改动：不在眼前也留着，打开那块时接着存', async () => {
    saveLocalSnapshot([local(p1, V1, '开场'), local(p2, V2, '没存上去的')])
    const view = await renderHydratedStore()
    expect(api.get.mock.calls).toEqual([['p1']])

    // 名单回来之后别处又存过：版本带名单上那一版，让服务端判冲突，⛔ 不静默盖掉。
    serve({ p1, p2: { ...p2, updatedAt: V3 } })
    act(() => view.result.current.switchProject('p2'))
    await flush()
    expect(view.result.current.state).toEqual(stateWith('没存上去的'))

    await flush(SERVER_WRITE_DEBOUNCE_MS)
    expect(api.update).toHaveBeenCalledWith(
      'p2',
      expect.objectContaining({
        baseUpdatedAt: V1,
        state: stateWith('没存上去的'),
      }),
    )
  })

  it('首屏窗口里只是切了一下、没改：⛔ 本地旧副本不顶掉服务端的', async () => {
    let resolveList: (value: unknown) => void = () => {}
    api.list.mockReturnValue(
      new Promise((resolve) => {
        resolveList = resolve
      }),
    )
    saveLocalSnapshot([local(p1, V1, '开场'), local(p2, V1, '本地旧的')])
    const view = renderHook(() =>
      useNodeWorkflowStore({ defaultProjectName: '未命名', clerkId: 'user_1' }),
    )
    await flush()
    act(() => view.result.current.switchProject('p2'))
    await flush()

    resolveList({ success: true, data: TWO })
    await flush()

    expect(view.result.current.currentProject.id).toBe('p2')
    expect(view.result.current.state).toEqual(stateWith('天台那场'))
  })

  it('删掉眼前这块、剩下的都没打开过：先取回一块再删', async () => {
    const view = await renderHydratedStore()
    api.remove.mockResolvedValue({ success: true, data: null })

    await act(() => view.result.current.deleteProject('p1'))

    expect(view.result.current.currentProject.id).toBe('p2')
    expect(view.result.current.projects.map((item) => item.id)).toEqual(['p2'])
    expect(api.remove).toHaveBeenCalledWith('p1')
    expect(api.create).not.toHaveBeenCalled()
  })

  it('要接上的那块没取到：⛔ 不删，也不拿空画布顶上', async () => {
    serve({ p1 })
    const view = await renderHydratedStore()

    await act(() => view.result.current.deleteProject('p1'))

    expect(view.result.current.currentProject.id).toBe('p1')
    expect(api.remove).not.toHaveBeenCalled()
    expect(api.create).not.toHaveBeenCalled()
  })

  it('v3 的那块：打开它的时候才备份，备份成了才换上来', async () => {
    api.backup.mockResolvedValue({ success: true, data: { key: 'backup/p2' } })
    serve({
      p1,
      p2: {
        ...p2,
        state: { nodes: [], edges: [] },
      } as NodeWorkflowProjectRecord,
    })
    const view = await renderHydratedStore()
    expect(api.backup).not.toHaveBeenCalled()

    act(() => view.result.current.switchProject('p2'))
    await flush()

    expect(api.backup).toHaveBeenCalledTimes(1)
    expect(view.result.current.currentProject.id).toBe('p2')
    expect(view.result.current.readOnlyReason).toBeNull()
  })
})

describe('isNewerVersion', () => {
  it('只认更新的版本号，⛔ 不是「不相等」', () => {
    expect(isNewerVersion(V2, V1)).toBe(true)
    expect(isNewerVersion(V1, V2)).toBe(false)
    expect(isNewerVersion(V1, V1)).toBe(false)
  })
})

describe('useNodeWorkflowStore · 本地新建、服务端还没有行的项目（owner 2026-11-18）', () => {
  function created(id: string, name: string) {
    return {
      success: true,
      data: { ...record(V1, { version: 4, nodes: [], edges: [] }), id, name },
    }
  }

  it('水化前建的项目：列表一回来就补建一次，⛔ 不再永远只在本地', async () => {
    let resolveList: (value: unknown) => void = () => {}
    api.list.mockReturnValue(
      new Promise((resolve) => {
        resolveList = resolve
      }),
    )
    api.create.mockResolvedValue(created('p_new', '新画布'))
    const view = renderHook(() =>
      useNodeWorkflowStore({ defaultProjectName: '未命名', clerkId: 'user_1' }),
    )
    await flush()
    act(() => {
      view.result.current.createProject('新画布')
    })
    expect(api.create).not.toHaveBeenCalled()

    resolveList({ success: true, data: [listed()] })
    await flush()
    await flush()

    expect(api.create).toHaveBeenCalledTimes(1)
    expect(api.create.mock.calls[0]?.[0]).toMatchObject({ name: '新画布' })
    expect(
      view.result.current.projects.some((project) => project.id === 'p_new'),
    ).toBe(true)
    // 已有项目一个字都没写（⛔ 不碰存量项目的写入闸）。
    expect(api.update).not.toHaveBeenCalled()
  })

  it('服务端一块都没有：本地那块建行一次，窗口里的改动跟着上去', async () => {
    api.list.mockResolvedValue({ success: true, data: [] })
    api.create.mockResolvedValue(created('p_new', '未命名'))
    const view = renderHook(() =>
      useNodeWorkflowStore({ defaultProjectName: '未命名', clerkId: 'user_1' }),
    )
    await flush()
    act(() => {
      view.result.current.commitCurrentProjectState(() => stateWith('第一张卡'))
    })
    await flush()
    await flush()

    expect(api.create).toHaveBeenCalledTimes(1)
    expect(view.result.current.currentProject.id).toBe('p_new')
    expect(view.result.current.state).toEqual(stateWith('第一张卡'))
    expect(view.result.current.projects).toHaveLength(1)
  })

  it('新浏览器首屏窗口里动过的空画布：水化后也建行，⛔ 不只留在本地', async () => {
    let resolveList: (value: unknown) => void = () => {}
    api.list.mockReturnValue(
      new Promise((resolve) => {
        resolveList = resolve
      }),
    )
    api.create.mockResolvedValue(created('p_new', '未命名'))
    const view = renderHook(() =>
      useNodeWorkflowStore({ defaultProjectName: '未命名', clerkId: 'user_1' }),
    )
    await flush()
    act(() => {
      view.result.current.commitCurrentProjectState(() => stateWith('刚写的'))
    })
    await flush()
    resolveList({ success: true, data: [listed()] })
    await flush()
    await flush()

    expect(api.create).toHaveBeenCalledTimes(1)
    expect(api.create.mock.calls[0]?.[0]).toMatchObject({
      state: stateWith('刚写的'),
    })
    expect(view.result.current.currentProject.id).toBe('p_new')
  })

  it('新浏览器进画布时那一块没取到：在空画布上接着做的建成自己的一行，没动就不建', async () => {
    api.get.mockResolvedValue({ success: false, error: 'offline' })
    api.create.mockResolvedValue(created('p_new', '未命名'))
    const view = renderHook(() =>
      useNodeWorkflowStore({ defaultProjectName: '未命名', clerkId: 'user_1' }),
    )
    await flush()
    await flush()
    expect(toastMock.error).toHaveBeenCalledWith('projectOpenFailed')
    expect(api.create).not.toHaveBeenCalled()

    act(() => {
      view.result.current.commitCurrentProjectState(() => stateWith('接着做的'))
    })
    await flush()
    await flush()

    expect(api.create).toHaveBeenCalledTimes(1)
    expect(api.create.mock.calls[0]?.[0]).toMatchObject({
      state: stateWith('接着做的'),
    })
    expect(view.result.current.currentProject.id).toBe('p_new')
    // 名单上那一块一个字都没写。
    expect(api.update).not.toHaveBeenCalled()
  })

  it('建行失败：常驻提示带「重试」，点了再建一次；成功后撤掉提示', async () => {
    const view = await renderHydratedStore()
    api.create.mockResolvedValueOnce({ success: false, error: 'boom' })
    act(() => {
      view.result.current.createProject('新画布')
    })
    await flush()

    const call = toastMock.error.mock.calls.find(
      ([message]) => message === 'cloudCreateFailed',
    )
    expect(call).toBeDefined()
    const options = call?.[1] as {
      id: string
      action: { label: string; onClick: () => void }
    }
    expect(options.action.label).toBe('cloudCreateRetry')

    api.create.mockResolvedValueOnce(created('p_new', '新画布'))
    act(() => {
      options.action.onClick()
    })
    await flush()

    expect(api.create).toHaveBeenCalledTimes(2)
    expect(toastMock.dismiss).toHaveBeenCalledWith(options.id)
    expect(
      view.result.current.projects.some((project) => project.id === 'p_new'),
    ).toBe(true)
  })
})
