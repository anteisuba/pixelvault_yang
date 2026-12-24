/**
 * @vitest-environment jsdom
 *
 * S7 外壳的**行为快照**：项目胶囊与切换弹层、左侧面板（六格：原型四格 + 角色 / 素材库）、加节点菜单的各个入口、
 * ⌘K、底栏、助手 dock 收放与宽度、快捷键。
 *
 * ⚠ 只证「点了会调什么」，不证画板像素：对稿在真机验收里逐项比。
 *
 * 真节点定位器（`CastDock`）、真角色库（`useCharacterLibrary`）、真项目夹（`useProjects`）、
 * 真 ⌘K 面板（cmdk）；只假网络（api-client）、React Flow 的画布 store、next-intl 与跳转。
 */
import {
  act,
  cleanup,
  fireEvent,
  render as rtlRender,
  renderHook,
  screen,
  within,
} from '@testing-library/react'
import { useState, type ReactElement, type ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// cmdk 挂 ResizeObserver；jsdom 没有，补一个空壳（⛔ 不为此把面板换成手写列表）。
class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
globalThis.ResizeObserver ??=
  ResizeObserverStub as unknown as typeof ResizeObserver
// cmdk 首绘会对选中项调 `scrollIntoView`；jsdom 的元素没有它（浏览器排版那一层）。
Element.prototype.scrollIntoView ??= function scrollIntoView() {}

vi.mock('next-intl', () => ({
  useLocale: () => 'zh',
  useTranslations: () => (key: string) => key,
  useFormatter: () => ({ relativeTime: () => 'relative' }),
}))

vi.mock('@xyflow/react', () => ({
  useReactFlow: () => ({
    zoomIn: vi.fn(),
    zoomOut: vi.fn(),
    fitView: vi.fn(),
  }),
  useStore: (selector: (state: { transform: number[] }) => unknown) =>
    selector({ transform: [0, 0, 0.8] }),
  // 节点定位器读画布上的卡与线：本组的画布是空的。
  useNodes: () => [],
  useEdges: () => [],
}))

vi.mock('@/i18n/navigation', () => ({
  Link: ({ children, href, ...props }: React.ComponentProps<'a'>) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}))

/** 角色库这一回回哪几位（画布左栏「角色」读它）。 */
const library = vi.hoisted(() => ({ cards: [] as unknown[] }))
/** 素材库面板的文件夹：一层「角色」下面套「时夜」。 */
const FOLDERS = vi.hoisted(() =>
  [
    { id: 'folder-parent', name: '角色', parentId: null },
    { id: 'folder-child', name: '时夜', parentId: 'folder-parent' },
  ].map((folder, index) => ({
    ...folder,
    description: null,
    sortOrder: index,
    pinnedOrder: null,
    coverUrl: null,
    createdAt: new Date('2026-09-01T00:00:00.000Z'),
    updatedAt: new Date('2026-09-01T00:00:00.000Z'),
  })),
)
vi.mock('@/lib/api-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api-client')>()),
  fetchGalleryImages: vi.fn().mockResolvedValue({ success: true, data: null }),
  listCharacterCardsAPI: vi.fn(async () => ({
    success: true,
    data: library.cards,
  })),
  listProjectsAPI: vi.fn(async () => ({ success: true, data: FOLDERS })),
  getProjectHistoryAPI: vi.fn(async () => ({
    success: true,
    data: { generations: [], hasMore: false },
  })),
}))

/** 「减少动态效果」由用例自己拨；默认 `false`，与 jsdom 里没有 matchMedia 时一致。 */
const motionPreference = vi.hoisted(() => ({ reduced: false }))
vi.mock('motion/react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('motion/react')>()),
  useReducedMotion: () => motionPreference.reduced,
}))

import {
  CANVAS_ADD_CATALOG,
  CANVAS_ADD_INTENT_IDS,
} from '@/constants/canvas-add-catalog'
import {
  CANVAS_FOCUS_ROOT_ATTR,
  CANVAS_SHELL_PANEL_IDS,
  type CanvasShellPanelId,
} from '@/constants/canvas-shell'
import { SHELL_CANVAS_DESK_BOTTOM_ENTRIES } from '@/constants/navigation'
import { LIQUID_TIMING } from '@/constants/motion'
import { NODE_STUDIO_TOOL_MODE_IDS } from '@/constants/node-studio'
import { fetchGalleryImages } from '@/lib/api-client'
import {
  notifyGalleryChanged,
  resetGalleryRevision,
} from '@/lib/gallery-revision'
import type { NodeGraphV4 } from '@/features/canvas/hooks/use-node-graph-v4'
import type { GenerationRecord } from '@/types'
import type { NodeWorkflowProjectSummary } from '@/types/node-workflow'

import {
  NodeCanvasActionsProvider,
  type NodeCanvasActions,
} from '../../nodes/v4/NodeV4ActionsBridge'
import { useWorkbenchShortcutsV4 } from '../WorkbenchShortcutsV4'
import { ShellBottomBar } from './ShellBottomBar'
import { ShellPaneMenu, ShellPointerAddMenu } from './ShellCanvasMenus'
import { ShellCommandPalette } from './ShellCommandPalette'
import { ShellSidePanels } from './ShellSidePanels'
import { ShellProjectPill } from './ShellProjectPill'

/** 画布动作出口由宿主（工作台）注入；节点定位器点一行会用到 `focusNode`。 */
const CANVAS_ACTIONS = new Proxy(
  {},
  { get: () => vi.fn() },
) as NodeCanvasActions

function CanvasHost({ children }: { children: ReactNode }) {
  return (
    <NodeCanvasActionsProvider value={CANVAS_ACTIONS}>
      {children}
    </NodeCanvasActionsProvider>
  )
}

/** 外壳的几块都长在画布宿主里（同一棵树里有动作出口）；重渲也套着它。 */
function render(ui: ReactElement) {
  return rtlRender(ui, { wrapper: CanvasHost })
}

/** 「当前项目」/「历史对话」两格的内容由宿主给；这里只证面板把它们摆进来。 */
const PANEL_SLOT_PROPS = {
  onAddNode: vi.fn(),
  onAddShotTable: vi.fn(),
  projectPanel: <div data-testid="project-slot" />,
  historyPanel: <div data-testid="history-slot" />,
}

const PROJECTS: NodeWorkflowProjectSummary[] = [
  {
    id: 'p1',
    name: '拟人剧场',
    createdAt: '2026-09-01T00:00:00.000Z',
    updatedAt: '2026-09-10T00:00:00.000Z',
    nodeCount: 19,
  },
  {
    id: 'p2',
    name: '视频素材',
    createdAt: '2026-09-01T00:00:00.000Z',
    updatedAt: '2026-09-09T00:00:00.000Z',
    nodeCount: 13,
  },
]

describe('ShellProjectPill · 项目胶囊与切换弹层', () => {
  function renderPill(
    overrides: Partial<Parameters<typeof ShellProjectPill>[0]> = {},
  ) {
    const props = {
      projectName: '拟人剧场',
      projects: PROJECTS,
      currentProjectId: 'p1',
      isSaving: false,
      onSwitchProject: vi.fn(),
      onCreateProject: vi.fn(),
      onRenameProject: vi.fn(),
      onDuplicateProject: vi.fn(),
      onDeleteProject: vi.fn(),
      ...overrides,
    }
    render(<ShellProjectPill {...props} />)
    return props
  }

  it('点胶囊开弹层，列出全部项目', () => {
    renderPill()
    fireEvent.click(screen.getByTestId('shell-project-pill'))
    expect(screen.getAllByTestId('shell-project-row')).toHaveLength(2)
  })

  it('搜索只留匹配的那一行', () => {
    renderPill()
    fireEvent.click(screen.getByTestId('shell-project-pill'))
    fireEvent.change(screen.getByTestId('shell-project-search'), {
      target: { value: '视频' },
    })
    const rows = screen.getAllByTestId('shell-project-row')
    expect(rows).toHaveLength(1)
    expect(rows[0]?.textContent).toContain('视频素材')
  })

  it('点一行切项目、点新建走建项目', () => {
    const props = renderPill()
    fireEvent.click(screen.getByTestId('shell-project-pill'))
    fireEvent.click(
      screen.getAllByTestId('shell-project-row')[1] as HTMLElement,
    )
    expect(props.onSwitchProject).toHaveBeenCalledWith('p2')

    fireEvent.click(screen.getByTestId('shell-project-pill'))
    fireEvent.click(screen.getByTestId('shell-project-create'))
    expect(props.onCreateProject).toHaveBeenCalled()
  })
})

describe('ShellSidePanels · 六格（原型四格 + 角色 / 素材库）', () => {
  function renderPanels() {
    const props = {
      activePanel: null as null | CanvasShellPanelId,
      onActivePanelChange: vi.fn(),
      nodeQuery: '',
      onNodeQueryChange: vi.fn(),
      onUpload: vi.fn(),
      onPlaceMedia: vi.fn(),
      placedCharacterIds: new Set<string>(),
      onPlaceCharacter: vi.fn(),
      ...PANEL_SLOT_PROPS,
    }
    const view = render(<ShellSidePanels {...props} />)
    return { props, view }
  }

  it('画布里没有自己的图标栏：面板收着时什么都不画（入口全在全站侧栏）', () => {
    const { view } = renderPanels()
    expect(view.container.childElementCount).toBe(0)
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('四格各开各的内容：添加目录 / 节点定位器 / 宿主给的项目与历史', () => {
    const { props, view } = renderPanels()
    view.rerender(
      <ShellSidePanels
        {...props}
        activePanel={CANVAS_SHELL_PANEL_IDS.addNode}
      />,
    )
    const panel = screen.getByTestId('shell-add-panel')
    // 同一份加节点菜单的单列版：目录十项 + 上传 / 从素材库选 / 镜头表，项序 = 目录。
    const menu = within(panel).getByTestId('canvas-add-menu')
    expect(menu.getAttribute('data-layout')).toBe('list')
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map((row) => row.dataset.testid),
    ).toEqual([
      ...CANVAS_ADD_CATALOG.flatMap((group) =>
        group.items.map((item) => `canvas-add-${item.id}`),
      ),
      'canvas-add-upload',
      'canvas-add-library',
      'canvas-add-shot-table',
    ])
    fireEvent.click(
      screen.getByTestId(`canvas-add-${CANVAS_ADD_INTENT_IDS.videoShot}`),
    )
    expect(props.onAddNode).toHaveBeenCalledWith(
      CANVAS_ADD_INTENT_IDS.videoShot,
    )
    // 镜头表不在目录里（不是一类卡）：底部单独一行，交给宿主「建或转过去」。
    fireEvent.click(screen.getByTestId('canvas-add-shot-table'))
    expect(props.onAddShotTable).toHaveBeenCalledTimes(1)
    expect(props.onAddNode).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByTestId('canvas-add-upload'))
    expect(props.onUpload).toHaveBeenCalled()
    fireEvent.click(screen.getByTestId('canvas-add-library'))
    expect(props.onActivePanelChange).toHaveBeenLastCalledWith(
      CANVAS_SHELL_PANEL_IDS.library,
    )

    for (const [panel, testId] of [
      [CANVAS_SHELL_PANEL_IDS.project, 'project-slot'],
      [CANVAS_SHELL_PANEL_IDS.history, 'history-slot'],
    ] as const) {
      cleanup()
      render(<ShellSidePanels {...props} activePanel={panel} />)
      expect(screen.getByTestId('shell-side-panel').dataset.panel).toBe(panel)
      expect(screen.getByTestId(testId)).toBeTruthy()
    }
  })

  it('开着某一格：面板贴边距开在全站侧栏旁边；标题栏的收起交还 null', () => {
    const { props, view } = renderPanels()
    view.rerender(
      <ShellSidePanels {...props} activePanel={CANVAS_SHELL_PANEL_IDS.nodes} />,
    )
    const panel = screen.getByTestId('shell-side-panel')
    expect(panel.dataset.panel).toBe('nodes')
    expect(screen.getByTestId('canvas-node-locator')).toBeTruthy()
    expect(panel.parentElement?.style.left).toBe('16px')
    // 停在底栏上方：底栏顶 = 16 + 40，再留 8。
    expect(panel.parentElement?.style.bottom).toBe('64px')

    fireEvent.click(screen.getByRole('button', { name: 'close' }))
    expect(props.onActivePanelChange).toHaveBeenLastCalledWith(null)
  })
})

/**
 * 液态开合（owner 2026-09-26 定 B）：只证相位、叠放与卸载的时机。
 *
 * ⚠ jsdom 里没有真实的帧，形状的弹簧跑不完 —— 这正是「后台标签页 rAF 冻结」那条
 * 路：展开得靠兜底定时器落到 `open`，收回只认定时器卸载。两条都必须自己走完。
 */
describe('ShellSidePanels · 角色库（画布用角色 ④）', () => {
  const DENIA = {
    id: 'denia',
    name: 'Denia',
    looks: [
      {
        id: 'denia-main',
        label: null,
        isDefault: true,
        description: null,
        tags: ['denia_(wuthering_waves)'],
        referenceSlots: [
          { id: 's1', url: 'https://cdn.test/denia.png', isPrimary: true },
        ],
      },
    ],
  }

  async function renderCards(placed: string[] = []) {
    library.cards = [DENIA]
    const props = {
      activePanel: CANVAS_SHELL_PANEL_IDS.cards,
      onActivePanelChange: vi.fn(),
      nodeQuery: '',
      onNodeQueryChange: vi.fn(),
      onUpload: vi.fn(),
      onPlaceMedia: vi.fn(),
      placedCharacterIds: new Set<string>(placed),
      onPlaceCharacter: vi.fn(),
      ...PANEL_SLOT_PROPS,
    }
    render(<ShellSidePanels {...props} />)
    // 角色库挂上就拉。
    await screen.findByTestId('shell-card-row')
    return props
  }

  afterEach(() => {
    library.cards = []
  })

  it('列角色库；点一位 = 交给画布放上去（⛔ 不拖）', async () => {
    const props = await renderCards()
    const row = screen.getByTestId('shell-card-row')
    expect(row.textContent).toContain('Denia')
    expect(row.getAttribute('draggable')).toBeNull()
    fireEvent.click(row)
    expect(props.onPlaceCharacter).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'denia', name: 'Denia' }),
    )
  })

  it('已在画布上的那一行写「在画布上」', async () => {
    await renderCards(['denia'])
    expect(screen.getByTestId('shell-card-row').textContent).toContain(
      'cardsOnCanvas',
    )
  })
})

describe('ShellSidePanels · 液态开合', () => {
  const baseProps = {
    onActivePanelChange: vi.fn(),
    nodeQuery: '',
    onNodeQueryChange: vi.fn(),
    onUpload: vi.fn(),
    onPlaceMedia: vi.fn(),
    placedCharacterIds: new Set<string>(),
    onPlaceCharacter: vi.fn(),
    ...PANEL_SLOT_PROPS,
  }

  function advance(ms: number) {
    act(() => {
      vi.advanceTimersByTime(ms)
    })
  }

  beforeEach(() => {
    vi.useFakeTimers()
    motionPreference.reduced = false
  })

  afterEach(() => {
    vi.useRealTimers()
    motionPreference.reduced = false
  })

  it('开 → 切 → 关：切格不收不开、旧内容叠放一拍后摘掉；收起落定前不卸载', () => {
    const view = render(<ShellSidePanels {...baseProps} activePanel={null} />)
    view.rerender(
      <ShellSidePanels
        {...baseProps}
        activePanel={CANVAS_SHELL_PANEL_IDS.nodes}
      />,
    )

    const panel = screen.getByTestId('shell-side-panel')
    expect(panel.dataset.phase).toBe('opening')
    // 动着时不接点击；阴影挂在外层壳上（clip-path 会把 box-shadow 一起裁掉）。
    expect(panel.className).toContain('pointer-events-none')
    expect(panel.parentElement?.style.filter).toContain('drop-shadow')

    advance(2000)
    expect(panel.dataset.phase).toBe('open')
    expect(panel.className).toContain('pointer-events-auto')
    expect(panel.parentElement?.style.filter).toBe('')

    view.rerender(
      <ShellSidePanels
        {...baseProps}
        activePanel={CANVAS_SHELL_PANEL_IDS.project}
      />,
    )
    // 同一块面板、相位不动 —— 只换内容。
    expect(screen.getByTestId('shell-side-panel')).toBe(panel)
    expect(panel.dataset.phase).toBe('open')
    expect(panel.dataset.panel).toBe('project')
    // 旧内容还叠在下面退场，且不可交互；退场那一拍走完就摘掉。
    expect(
      screen.getByTestId('canvas-node-locator').closest('[inert]'),
    ).not.toBeNull()
    advance(LIQUID_TIMING.swapOutS * 1000)
    expect(screen.queryByTestId('canvas-node-locator')).toBeNull()

    view.rerender(<ShellSidePanels {...baseProps} activePanel={null} />)
    expect(panel.dataset.phase).toBe('closing')
    expect(panel.dataset.panel).toBe('project')
    expect(panel.className).toContain('pointer-events-none')
    // 形状还在收：落定前不卸载。
    advance(
      (LIQUID_TIMING.retractDelayS + LIQUID_TIMING.retractSecondBeatDelayS) *
        1000,
    )
    expect(screen.getByTestId('shell-side-panel')).toBe(panel)
    advance(2000)
    expect(screen.queryByTestId('shell-side-panel')).toBeNull()
  })

  it('减少动态效果：开 / 切 / 关都直切，没有中间档', () => {
    motionPreference.reduced = true
    const view = render(<ShellSidePanels {...baseProps} activePanel={null} />)

    view.rerender(
      <ShellSidePanels
        {...baseProps}
        activePanel={CANVAS_SHELL_PANEL_IDS.nodes}
      />,
    )
    const panel = screen.getByTestId('shell-side-panel')
    expect(panel.dataset.phase).toBe('open')
    expect(panel.className).toContain('pointer-events-auto')
    expect(panel.parentElement?.style.filter).toBe('')

    view.rerender(
      <ShellSidePanels
        {...baseProps}
        activePanel={CANVAS_SHELL_PANEL_IDS.cards}
      />,
    )
    expect(panel.dataset.panel).toBe('cards')
    expect(screen.queryByTestId('canvas-node-locator')).toBeNull()

    view.rerender(<ShellSidePanels {...baseProps} activePanel={null} />)
    expect(screen.queryByTestId('shell-side-panel')).toBeNull()
  })
})

/**
 * 图标键三件套（任务 10）：有 aria-label、有悬停标签（Radix `TooltipTrigger` 在键上
 * 留 `data-state`），且标签是 i18n key（本文件 `useTranslations` 桩成「原样回 key」，
 * key 在三语里存不存在由 `src/i18n/completeness.test.ts` 的静态扫描兜）。
 */
function expectEveryIconButtonLabelled(root: HTMLElement) {
  const buttons = Array.from(root.querySelectorAll('button'))
  expect(buttons.length).toBeGreaterThan(0)
  for (const button of buttons) {
    expect(button.getAttribute('aria-label'), button.outerHTML).toBeTruthy()
    expect(button.getAttribute('data-state'), button.outerHTML).not.toBeNull()
  }
}

/** 空白处按下去的那一下：三套坐标故意各不相同，好认出落点用的是哪一套。 */
const POINTER = {
  screen: { x: 120, y: 240 },
  client: { x: 400, y: 300 },
  flow: { x: -812, y: 1536 },
} as const

describe('加节点 · 双击 / 右键都是同一份菜单，卡落在按下去的那一点', () => {
  it('双击空白：光标处弹四列菜单（10 项 + 3 件底部动作），卡落在双击的画布坐标', () => {
    const onAddAt = vi.fn()
    const onUploadAt = vi.fn()
    const onClose = vi.fn()
    render(
      <ShellPointerAddMenu
        anchor={POINTER}
        onAddAt={onAddAt}
        onUploadAt={onUploadAt}
        onPickFromLibrary={vi.fn()}
        onShotTable={vi.fn()}
        onClose={onClose}
      />,
    )
    // 锚摆在相对画布容器的那一点。
    const anchor = screen.getByTestId('shell-pointer-anchor')
    expect(anchor.style.left).toBe('120px')
    expect(anchor.style.top).toBe('240px')
    const menu = within(screen.getByTestId('shell-pointer-add-menu'))
    expect(menu.getByTestId('canvas-add-menu').dataset.layout).toBe('grid')
    expect(menu.getAllByRole('menuitem')).toHaveLength(13)

    fireEvent.click(
      menu.getByTestId(`canvas-add-${CANVAS_ADD_INTENT_IDS.imageResult}`),
    )
    expect(onAddAt).toHaveBeenCalledWith(
      CANVAS_ADD_INTENT_IDS.imageResult,
      POINTER.flow,
    )
    // 选中先收菜单。
    expect(onClose).toHaveBeenCalled()
  })

  it('双击菜单的上传：文件落在双击的那一点（视口坐标）', () => {
    const onUploadAt = vi.fn()
    render(
      <ShellPointerAddMenu
        anchor={POINTER}
        onAddAt={vi.fn()}
        onUploadAt={onUploadAt}
        onPickFromLibrary={vi.fn()}
        onShotTable={vi.fn()}
        onClose={vi.fn()}
      />,
    )
    fireEvent.click(screen.getByTestId('canvas-add-upload'))
    expect(onUploadAt).toHaveBeenCalledWith(POINTER.client)
  })

  it('右键空白：添加节点 › · 上传… ⌘U ‖ 粘贴 / 整理 / 适配；子菜单建的卡落在右键的画布坐标', () => {
    const onAddAt = vi.fn()
    const onPaste = vi.fn()
    const onFitView = vi.fn()
    const onUploadAt = vi.fn()
    render(
      <ShellPaneMenu
        anchor={POINTER}
        onAddAt={onAddAt}
        onUploadAt={onUploadAt}
        onPickFromLibrary={vi.fn()}
        onShotTable={vi.fn()}
        onPaste={onPaste}
        onTidyLayout={vi.fn()}
        onFitView={onFitView}
        onClose={vi.fn()}
      />,
    )
    const root = screen.getByTestId('shell-pane-menu')
    expect(
      within(root)
        .getAllByRole('menuitem')
        .map((item) => item.dataset.testid),
    ).toEqual([
      'shell-pane-menu-add',
      'shell-pane-menu-upload',
      'shell-pane-menu-paste',
      'shell-pane-menu-tidy',
      'shell-pane-menu-fit',
    ])
    fireEvent.click(screen.getByTestId('shell-pane-menu-upload'))
    expect(onUploadAt).toHaveBeenCalledWith(POINTER.client)
    fireEvent.click(screen.getByTestId('shell-pane-menu-paste'))
    expect(onPaste).toHaveBeenCalled()
    fireEvent.click(screen.getByTestId('shell-pane-menu-fit'))
    expect(onFitView).toHaveBeenCalled()
  })

  it('右键子菜单：同一份数据与项序（单列分组），点一项落在右键那一点', () => {
    const onAddAt = vi.fn()
    render(
      <ShellPaneMenu
        anchor={POINTER}
        onAddAt={onAddAt}
        onUploadAt={vi.fn()}
        onPickFromLibrary={vi.fn()}
        onShotTable={vi.fn()}
        onPaste={vi.fn()}
        onTidyLayout={vi.fn()}
        onFitView={vi.fn()}
        onClose={vi.fn()}
      />,
    )
    fireEvent.click(screen.getByTestId('shell-pane-menu-add'))
    const list = screen.getByTestId('shell-pane-menu-add-list')
    expect(
      within(list)
        .getAllByRole('menuitem')
        .map((item) => item.dataset.testid),
    ).toEqual([
      ...CANVAS_ADD_CATALOG.flatMap((group) =>
        group.items.map((item) => `canvas-add-${item.id}`),
      ),
      'canvas-add-upload',
      'canvas-add-library',
      'canvas-add-shot-table',
    ])
    fireEvent.click(
      within(list).getByTestId(`canvas-add-${CANVAS_ADD_INTENT_IDS.textRule}`),
    )
    expect(onAddAt).toHaveBeenCalledWith(
      CANVAS_ADD_INTENT_IDS.textRule,
      POINTER.flow,
    )
  })

  /** 一张画布（stage + 容器）里挂双击 / 右键菜单；收起 = 宿主把锚清掉。 */
  function PointerMenuHost({ which }: { which: 'pointer' | 'pane' }) {
    const [anchor, setAnchor] = useState<typeof POINTER | null>(null)
    const shared = {
      anchor,
      onAddAt: vi.fn(),
      onUploadAt: vi.fn(),
      onPickFromLibrary: vi.fn(),
      onShotTable: vi.fn(),
      onClose: () => setAnchor(null),
    }
    return (
      <div data-canvas-stage>
        <div
          data-testid="canvas-root"
          {...{ [CANVAS_FOCUS_ROOT_ATTR]: '' }}
          tabIndex={-1}
        />
        {/* 开菜单前焦点停在一颗无关按钮上：⛔ 收起后被还到它那儿。 */}
        <button
          type="button"
          data-testid="unrelated"
          onClick={() => setAnchor(POINTER)}
        >
          open
        </button>
        {which === 'pointer' ? (
          <ShellPointerAddMenu {...shared} />
        ) : (
          <ShellPaneMenu
            {...shared}
            onPaste={vi.fn()}
            onTidyLayout={vi.fn()}
            onFitView={vi.fn()}
          />
        )}
      </div>
    )
  }

  it('双击 / 右键（锚只是一个点）：Esc 或选一项收起后，焦点回到画布容器', async () => {
    const flush = () =>
      act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0))
      })
    const open = async () => {
      const opener = screen.getByTestId('unrelated')
      act(() => opener.focus())
      fireEvent.click(opener)
      await flush()
    }

    render(<PointerMenuHost which="pointer" />)
    await open()
    const menu = screen.getByTestId('shell-pointer-add-menu')
    act(() => within(menu).getAllByRole('menuitem')[0]?.focus())
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'Escape' })
    await flush()
    expect(screen.queryByTestId('shell-pointer-add-menu')).toBeNull()
    expect(document.activeElement).toBe(screen.getByTestId('canvas-root'))

    await open()
    fireEvent.click(
      screen.getByTestId(`canvas-add-${CANVAS_ADD_INTENT_IDS.textRule}`),
    )
    await flush()
    expect(document.activeElement).toBe(screen.getByTestId('canvas-root'))
    cleanup()

    render(<PointerMenuHost which="pane" />)
    await open()
    fireEvent.click(screen.getByTestId('shell-pane-menu-fit'))
    await flush()
    expect(screen.queryByTestId('shell-pane-menu')).toBeNull()
    expect(document.activeElement).toBe(screen.getByTestId('canvas-root'))
  })

  it('⌘K：节点定位 · 新建（全目录）· 上传 · 问助手 · 剪辑台 · 镜头表 · 配置渠道 · 切项目', () => {
    const onFocusNode = vi.fn()
    const onShotTable = vi.fn()
    const onOpenEditDesk = vi.fn()
    const onUpload = vi.fn()
    const onManageChannels = vi.fn()
    render(
      <ShellCommandPalette
        open
        onOpenChange={vi.fn()}
        nodes={[
          {
            id: 'n1',
            position: { x: 0, y: 0 },
            data: {
              kind: 'image',
              subtype: 'result',
              name: '站台',
              status: 'idle',
              createdAt: '2026-09-10T00:00:00.000Z',
            },
          },
        ]}
        projects={PROJECTS}
        currentProjectId="p1"
        onFocusNode={onFocusNode}
        onAdd={vi.fn()}
        onUpload={onUpload}
        onAskAssistant={vi.fn()}
        onOpenEditDesk={onOpenEditDesk}
        hasShotTable={false}
        onShotTable={onShotTable}
        onSwitchProject={vi.fn()}
        onManageChannels={onManageChannels}
      />,
    )
    expect(screen.getAllByTestId('shell-command-node')).toHaveLength(1)
    expect(
      screen.getByTestId(
        `shell-command-create-${CANVAS_ADD_INTENT_IDS.videoShot}`,
      ),
    ).toBeTruthy()
    expect(screen.getByTestId('shell-command-ask')).toBeTruthy()
    expect(screen.getAllByTestId('shell-command-project')).toHaveLength(1)

    fireEvent.click(screen.getByTestId('shell-command-node'))
    expect(onFocusNode).toHaveBeenCalledWith('n1')

    fireEvent.click(screen.getByTestId('shell-command-upload'))
    expect(onUpload).toHaveBeenCalled()
    // 还没有表：那一条写「新建镜头表」。
    const shotTable = screen.getByTestId('shell-command-shot-table')
    expect(shotTable.textContent).toBe('newShotTable')
    fireEvent.click(shotTable)
    expect(onShotTable).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByTestId('shell-command-manage-channels'))
    expect(onManageChannels).toHaveBeenCalled()
  })
})

describe('ShellBottomBar', () => {
  function renderBar(activePanel: CanvasShellPanelId | null = null) {
    const props = {
      toolMode: NODE_STUDIO_TOOL_MODE_IDS.hand,
      onToolModeChange: vi.fn(),
      canUndo: true,
      canRedo: false,
      onUndo: vi.fn(),
      onRedo: vi.fn(),
      onTidyLayout: vi.fn(),
      onFitView: vi.fn(),
      activePanel,
      onTogglePanel: vi.fn(),
      addMenu: {
        onAdd: vi.fn(),
        onUpload: vi.fn(),
        onPickFromLibrary: vi.fn(),
        onShotTable: vi.fn(),
      },
    }
    render(<ShellBottomBar {...props} />)
    return props
  }

  it('＋ 在自己正上方弹加节点菜单（按下态），⛔ 不开左侧面板；选一项收起并落卡', () => {
    const props = renderBar()
    const add = screen.getByTestId('shell-bottom-add')
    expect(add.getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(add)
    expect(props.onTogglePanel).not.toHaveBeenCalled()
    expect(add.getAttribute('aria-pressed')).toBe('true')
    const menu = screen.getByTestId('shell-bottom-add-menu')
    expect(within(menu).getAllByRole('menuitem')).toHaveLength(13)
    fireEvent.click(
      within(menu).getByTestId(`canvas-add-${CANVAS_ADD_INTENT_IDS.videoShot}`),
    )
    expect(props.addMenu.onAdd).toHaveBeenCalledWith(
      CANVAS_ADD_INTENT_IDS.videoShot,
    )
    expect(props.onTogglePanel).not.toHaveBeenCalled()
    expect(screen.queryByTestId('shell-bottom-add-menu')).toBeNull()
    expect(add.getAttribute('aria-pressed')).toBe('false')
  })

  it('＋ 开的菜单：Esc / 选一项 / 点外面收起后，焦点都回到 ＋', async () => {
    const props = renderBar()
    const add = screen.getByTestId('shell-bottom-add')
    const flush = () =>
      act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0))
      })

    // Esc
    act(() => add.focus())
    fireEvent.click(add)
    await flush()
    const menu = screen.getByTestId('shell-bottom-add-menu')
    expect(menu.contains(document.activeElement)).toBe(true)
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'Escape' })
    await flush()
    expect(screen.queryByTestId('shell-bottom-add-menu')).toBeNull()
    expect(document.activeElement).toBe(add)

    // 选一项
    fireEvent.click(add)
    await flush()
    fireEvent.click(
      screen.getByTestId(`canvas-add-${CANVAS_ADD_INTENT_IDS.textRule}`),
    )
    await flush()
    expect(props.addMenu.onAdd).toHaveBeenCalledWith(
      CANVAS_ADD_INTENT_IDS.textRule,
    )
    expect(document.activeElement).toBe(add)

    // 点外面（落在不能聚焦的空白上）
    fireEvent.click(add)
    await flush()
    fireEvent.pointerDown(document.body)
    fireEvent.pointerUp(document.body)
    fireEvent.click(document.body)
    await flush()
    expect(screen.queryByTestId('shell-bottom-add-menu')).toBeNull()
    expect(document.activeElement).toBe(add)
  })

  it('缩放读 RF 的 transform，撤销/重做按可用性置灰', () => {
    const props = renderBar()
    expect(screen.getByTestId('shell-zoom-level').textContent).toBe('80%')
    const bar = screen.getByTestId('shell-bottom-bar')
    // 八颗相机 / 编辑键（缩放百分比不是按钮）；角色 / 素材库已进侧栏。
    // ≥768 的 `/studio` 外壳里侧栏不在，那几格 + 「添加节点」＋ 只在 `lg:` 露出来（第 9f 步），另算。
    const deskEntries = bar.querySelectorAll(
      '[data-testid^="shell-bottom-desk-"]',
    )
    expect(deskEntries).toHaveLength(SHELL_CANVAS_DESK_BOTTOM_ENTRIES.length)
    // 「添加节点」不再是一格面板入口（⛔ 不开左侧面板）。
    expect(
      screen.queryByTestId(
        `shell-bottom-desk-${CANVAS_SHELL_PANEL_IDS.addNode}`,
      ),
    ).toBeNull()
    expect(bar.querySelectorAll('button').length - deskEntries.length - 1).toBe(
      8,
    )
    expect(screen.queryByTestId('shell-bottom-cards')).toBeNull()
    expect(screen.queryByTestId('shell-bottom-desk-history')).toBeNull()
    expectEveryIconButtonLabelled(bar)
    fireEvent.click(screen.getByTestId('shell-tool-select'))
    // 「适应」走工作台传进来的同一个算式，⛔ 不再直接调 RF `fitView`。
    fireEvent.click(screen.getByTestId('shell-fit-view'))
    expect(props.onFitView).toHaveBeenCalledOnce()
    expect(props.onUndo).not.toHaveBeenCalled()
  })
})

describe('快捷键 · T/I/A/V · ⇧1 · ⌘K · ⌘N', () => {
  const graph = {
    selectedNodeIds: [],
    rfNodes: [],
    clearSelection: vi.fn(),
    moveNodes: vi.fn(),
    copySelection: () => false,
    pasteClipboard: () => false,
    duplicate: vi.fn(),
    undo: vi.fn(),
    redo: vi.fn(),
  } as unknown as NodeGraphV4

  function press(init: KeyboardEventInit) {
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', init))
    })
  }

  it('光秃秃的 I 落一张图片空卡；⇧1 适配；⌘K / ⌘N / ⌘U 各走各的', () => {
    const onQuickAdd = vi.fn()
    const onFitView = vi.fn()
    const onOpenCommandPalette = vi.fn()
    const onCreateProject = vi.fn()
    const onOpenUpload = vi.fn()
    renderHook(() =>
      useWorkbenchShortcutsV4({
        graph,
        onGenerateSelected: vi.fn(),
        onTidyLayout: vi.fn(),
        onQuickAdd,
        onFitView,
        onOpenCommandPalette,
        onCreateProject,
        onOpenUpload,
      }),
    )

    press({ key: 'i', code: 'KeyI' })
    expect(onQuickAdd).toHaveBeenCalledWith(CANVAS_ADD_INTENT_IDS.imageResult)

    press({ key: '!', code: 'Digit1', shiftKey: true })
    expect(onFitView).toHaveBeenCalled()

    press({ key: 'k', code: 'KeyK', metaKey: true })
    expect(onOpenCommandPalette).toHaveBeenCalled()

    press({ key: 'n', code: 'KeyN', metaKey: true })
    expect(onCreateProject).toHaveBeenCalled()

    press({ key: 'u', code: 'KeyU', metaKey: true })
    expect(onOpenUpload).toHaveBeenCalled()
  })
})

/**
 * owner 2026-09-12 真机报的三条：翻不到更多、素材放不进画布、传完库里不变。
 *
 * ⚠ 这里只证**行为**：拉了第几页、点了调什么、库变了会不会重拉。HTML5 拖投不在
 * jsdom 里验（`dragstart` 的原生接管正是那条路不可靠的原因，也是加「点一下」的
 * 理由）—— 拖投由真机目检。
 */
describe('素材库面板 · 翻页 / 点一下落卡 / 传完就变', () => {
  function libraryRecord(id: string): GenerationRecord {
    return {
      id,
      createdAt: new Date('2026-09-10T00:00:00.000Z'),
      outputType: 'IMAGE',
      status: 'COMPLETED',
      url: `https://cdn.example.com/${id}.png`,
      storageKey: `k/${id}`,
      mimeType: 'image/png',
      width: 1024,
      height: 1024,
      prompt: '一段提示词',
      model: 'gpt-image-2',
      provider: 'user-upload',
      requestCount: 1,
      isPublic: false,
      isPromptPublic: false,
    }
  }

  function galleryPage(ids: readonly string[], hasMore: boolean) {
    return {
      success: true,
      data: {
        generations: ids.map(libraryRecord),
        page: 1,
        limit: 24,
        total: null,
        hasMore,
        nextCursor: null,
      },
    }
  }

  function renderLibrary() {
    const props = {
      activePanel: CANVAS_SHELL_PANEL_IDS.library,
      onActivePanelChange: vi.fn(),
      nodeQuery: '',
      onNodeQueryChange: vi.fn(),
      onUpload: vi.fn(),
      onPlaceMedia: vi.fn(),
      placedCharacterIds: new Set<string>(),
      onPlaceCharacter: vi.fn(),
      ...PANEL_SLOT_PROPS,
    }
    render(<ShellSidePanels {...props} />)
    return props
  }

  /** 面板的拉取走 `deferEffectTask`（setTimeout 0）＋ 一个 Promise。 */
  async function settle() {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
  }

  beforeEach(() => {
    resetGalleryRevision()
    vi.mocked(fetchGalleryImages).mockClear()
  })

  it('合并后的素材库请求全部个人产物，不再只筛上传', async () => {
    vi.mocked(fetchGalleryImages).mockResolvedValue(
      galleryPage(['generated', 'uploaded'], false),
    )
    renderLibrary()
    await settle()
    expect(fetchGalleryImages).toHaveBeenCalledWith(1, 24, { mine: true })
    expect(screen.getAllByTestId('shell-library-tile')).toHaveLength(2)
  })

  it('支持嵌套文件夹筛选，切换后清空旧页并保留类型筛选', async () => {
    vi.mocked(fetchGalleryImages).mockResolvedValue(galleryPage(['old'], true))
    renderLibrary()
    await settle()
    fireEvent.click(screen.getByRole('radio', { name: 'libraryVideo' }))
    await settle()
    fireEvent.click(screen.getByTestId('shell-library-folders'))
    fireEvent.click(
      screen.getByRole('button', { name: '角色', expanded: false }),
    )
    vi.mocked(fetchGalleryImages).mockResolvedValue(
      galleryPage(['child'], false),
    )
    fireEvent.click(screen.getByRole('button', { name: '时夜' }))
    await settle()
    expect(fetchGalleryImages).toHaveBeenLastCalledWith(1, 24, {
      mine: true,
      type: ['video'],
      projectId: 'folder-child',
    })
    expect(screen.getByTestId('shell-library-folders').textContent).toBe(
      '角色 / 时夜',
    )
    expect(screen.getAllByTestId('shell-library-tile')).toHaveLength(1)
    expect(
      screen.getByTestId('shell-library-tile').getAttribute('title'),
    ).toBeTruthy()
  })

  it('未分类范围使用素材库现有 none 契约', async () => {
    vi.mocked(fetchGalleryImages).mockResolvedValue(galleryPage([], false))
    renderLibrary()
    await settle()
    fireEvent.click(screen.getByTestId('shell-library-folders'))
    fireEvent.click(screen.getByRole('button', { name: 'sidebarUnassigned' }))
    await settle()
    expect(fetchGalleryImages).toHaveBeenLastCalledWith(1, 24, {
      mine: true,
      projectId: 'none',
    })
  })

  it('失败显示重试，重试仍读取原页', async () => {
    vi.mocked(fetchGalleryImages)
      .mockResolvedValueOnce({ success: false, error: 'unavailable' })
      .mockResolvedValue(galleryPage(['recovered'], false))
    renderLibrary()
    await settle()
    fireEvent.click(screen.getByRole('button', { name: 'libraryLoadFailed' }))
    await settle()
    expect(screen.getAllByTestId('shell-library-tile')).toHaveLength(1)
    expect(fetchGalleryImages).toHaveBeenLastCalledWith(1, 24, { mine: true })
  })

  it('点一格素材 = 落到画布（⛔ 不只有拖投那一条路）', async () => {
    vi.mocked(fetchGalleryImages).mockResolvedValue(
      galleryPage(['a', 'b', 'c'], false),
    )
    const props = renderLibrary()
    await settle()

    const tiles = screen.getAllByTestId('shell-library-tile')
    expect(tiles).toHaveLength(3)
    fireEvent.click(tiles[0] as HTMLElement)
    expect(props.onPlaceMedia).toHaveBeenCalledWith(
      expect.objectContaining({ url: 'https://cdn.example.com/a.png' }),
    )
  })

  it('落卡带上真实像素（⛔ 不让竖图退回 16:9 被裁）', async () => {
    vi.mocked(fetchGalleryImages).mockResolvedValue(galleryPage(['a'], false))
    const props = renderLibrary()
    await settle()

    fireEvent.click(screen.getByTestId('shell-library-tile'))
    expect(props.onPlaceMedia).toHaveBeenCalledWith(
      expect.objectContaining({ width: 1024, height: 1024 }),
    )
  })

  /**
   * owner 2026-09-12：「图片移动的时候出现的这个小图删掉」—— 那是浏览器给拖拽画的
   * 默认拖影（源元素的截图）。载荷照旧上车，只是不再画那张小图。
   */
  it('拖起来不画默认拖影，载荷照旧带全', async () => {
    vi.mocked(fetchGalleryImages).mockResolvedValue(galleryPage(['a'], false))
    renderLibrary()
    await settle()

    const setData = vi.fn()
    const setDragImage = vi.fn()
    fireEvent.dragStart(screen.getByTestId('shell-library-tile'), {
      dataTransfer: { setData, setDragImage, effectAllowed: 'none' },
    })

    expect(setDragImage).toHaveBeenCalled()
    const payload: unknown = JSON.parse(String(setData.mock.calls[0]?.[1]))
    expect(payload).toMatchObject({
      url: 'https://cdn.example.com/a.png',
      width: 1024,
      height: 1024,
    })
  })

  it('还有下一页就出「加载更多」，点了往后接（⛔ 不重头替换）', async () => {
    vi.mocked(fetchGalleryImages)
      .mockResolvedValueOnce(galleryPage(['a', 'b'], true))
      .mockResolvedValueOnce(galleryPage(['c'], false))
    renderLibrary()
    await settle()
    expect(screen.getAllByTestId('shell-library-tile')).toHaveLength(2)

    fireEvent.click(screen.getByTestId('shell-library-more'))
    await settle()

    expect(screen.getAllByTestId('shell-library-tile')).toHaveLength(3)
    expect(vi.mocked(fetchGalleryImages).mock.calls[1]?.[0]).toBe(2)
    // 拉到底了就不再摆那颗键。
    expect(screen.queryByTestId('shell-library-more')).toBeNull()
  })

  it('传完东西库里跟着变（`notifyGalleryChanged` 回到第一页重拉）', async () => {
    vi.mocked(fetchGalleryImages).mockResolvedValue(galleryPage(['a'], false))
    renderLibrary()
    await settle()
    expect(screen.getAllByTestId('shell-library-tile')).toHaveLength(1)

    vi.mocked(fetchGalleryImages).mockResolvedValue(
      galleryPage(['a', 'b'], false),
    )
    await act(async () => {
      notifyGalleryChanged()
    })
    await settle()

    expect(screen.getAllByTestId('shell-library-tile')).toHaveLength(2)
    expect(vi.mocked(fetchGalleryImages)).toHaveBeenCalledTimes(2)
  })
})
