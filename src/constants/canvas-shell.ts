/**
 * 画布外壳（S7）的**尺寸与词表常量**。
 *
 * 画板 `Chrome{Overview,Project,Panels,Panels2,Add,Assistant}.dc.html` 里的精确值
 * 集中在这里，⛔ 组件里不再散落任意值（Hard Rule 5 / §7 对稿）。
 */

import {
  CANVAS_ADD_INTENT_IDS,
  type CanvasAddIntentId,
} from '@/constants/canvas-add-catalog'
import {
  NODE_MEDIA_KIND_IDS,
  type NodeWorkflowMediaKind,
} from '@/constants/node-types'

/** 外壳浮起物的几何（画板：面板 264，浮在画布上）。 */
export const CANVAS_SHELL_LAYOUT = {
  panelWidthPx: 264,
  /** 浮起物与锚点之间的空隙（项目胶囊弹层的 sideOffset）。 */
  panelGapPx: 8,
  /** 玻璃浮起物到视口边的留白（画板四角统一 16）。 */
  edgeInsetPx: 16,
  /** 玻璃容器圆角（画板 .glass 容器 14 / 胶囊 999）。 */
  glassRadiusPx: 14,
  /**
   * 图标按钮：32 见方、10 圆角（底栏每一颗都是它，含「添加节点」＋）。ui-spec §5 控件
   * 默认高 32；底栏 = 32 + 上下 p-1 = 40，正是规范里底部条的 40。
   */
  iconButtonPx: 32,
  iconButtonRadiusPx: 10,
  /**
   * 左侧面板液态开合第一拍那条「标题条」的高（owner 2026-09-26 定 B · 方向稿
   * `GFfqsraLtaRRBBKigkmCuT`：比图标上下各多出一丝，居中在被点那一格上）。
   */
  panelTitleStripPx: 40,
  /** 项目胶囊高（画板 .pill）。 */
  pillHeightPx: 36,
  /**
   * 助手面板顶边与顶栏底之间的空隙（D7b ④ · 画板 `DesignD7bToggle`：顶栏底 + 6）。
   *
   * ⚠ 它存在的理由是 owner 09-20 那条「⛔ 不再压顶栏」：此前面板贴 `top: 24`，
   * 正好盖住「剪辑台」那排胶囊的下半截。
   */
  assistantPanelGapPx: 6,
  /** 项目切换弹层宽（画板 .pop width:320）。 */
  projectPopoverWidthPx: 320,
  /** ⌘K 面板宽（画板 .pop width:520）。 */
  palettePopoverWidthPx: 520,
  /** 列表行高：项目 48（菜单里「名字 + 一行说明」的行高）/ 节点 40（画板 .nrow）。 */
  projectRowHeightPx: 48,
  nodeRowHeightPx: 40,
  /** 行内缩略：项目 44×30 / 节点 36×26（画板 .pth / .nth）。 */
  projectThumbWidthPx: 44,
  projectThumbHeightPx: 30,
  nodeThumbWidthPx: 36,
  nodeThumbHeightPx: 26,
} as const

/** 面板开着时安全区左界离面板右缘多少。 */
const SAFE_GAP_PANEL_PX = 14

/**
 * 选中浮层 / 定位 / 弹层避让共用的**安全区左界**（node-canvas-v2 §1 第 4 条「推回安全区」）。
 *
 * ⭐ owner 2026-10-08 换皮：画布自己的图标栏并进了全站侧栏（≥768 桌面壳都在），画布里
 *   **没有栏**，左界只剩边距（面板开着再加面板）。⛔ 别再在调用点手写 `16` / `294`。
 */
export function canvasShellSafeLeftPx(options: {
  readonly panelOpen: boolean
}): number {
  const L = CANVAS_SHELL_LAYOUT
  return options.panelOpen
    ? L.edgeInsetPx + L.panelWidthPx + SAFE_GAP_PANEL_PX
    : L.edgeInsetPx
}

/**
 * 左侧面板（全部六格，开着哪一格是一份 `use-canvas-shell-panel` store）。
 *
 * ⭐ owner 2026-10-08 拍板（原型四格）：全站侧栏「画布」下面
 *   只放 添加节点 / 节点 / 当前项目 / 历史对话 四格；角色与素材库搬到底栏，点开的仍是
 *   侧栏旁边同一块面板。哪一格的入口落在哪里**只由** `navigation.ts` 的
 *   `SHELL_NAV_CANVAS_ENTRIES` 那一张 id 列表决定（不在列表里的 = 底栏），⛔ 别在这里
 *   另存一份顺序。
 */
export const CANVAS_SHELL_PANEL_IDS = {
  addNode: 'addNode',
  nodes: 'nodes',
  project: 'project',
  history: 'history',
  cards: 'cards',
  library: 'library',
} as const
export type CanvasShellPanelId =
  (typeof CANVAS_SHELL_PANEL_IDS)[keyof typeof CANVAS_SHELL_PANEL_IDS]

/**
 * T·I·A·V 快捷键的四类**空卡意图**（每类一个字母）。
 *
 * 加节点菜单（`CanvasAddMenu`，双击 / 右键 / 底栏 ＋ / 空画布引导 / 侧栏面板）与 ⌘K
 * 都渲染全目录 `CANVAS_ADD_CATALOG`，只拿这张表反查哪四项行尾标字母
 * （`canvasQuickAddLetter`）。目录里每组的第一项就是这一组带字母的那项（目录测试锁住）。
 *
 * ⚠ 身份读 `CANVAS_ADD_CATALOG`（`intent.v4` 那颗钉子），⛔ 不在这里另推一遍
 * `{kind, subtype}`。
 */
export const CANVAS_SHELL_QUICK_ADD: readonly {
  readonly kind: NodeWorkflowMediaKind
  readonly intentId: CanvasAddIntentId
  /** 键盘直落的字母（S7 §6：T / I / A / V）。 */
  readonly letter: string
}[] = [
  {
    kind: NODE_MEDIA_KIND_IDS.text,
    intentId: CANVAS_ADD_INTENT_IDS.textScript,
    letter: 't',
  },
  {
    kind: NODE_MEDIA_KIND_IDS.image,
    intentId: CANVAS_ADD_INTENT_IDS.imageResult,
    letter: 'i',
  },
  {
    kind: NODE_MEDIA_KIND_IDS.audio,
    intentId: CANVAS_ADD_INTENT_IDS.audioVoice,
    letter: 'a',
  },
  {
    kind: NODE_MEDIA_KIND_IDS.video,
    intentId: CANVAS_ADD_INTENT_IDS.videoShot,
    letter: 'v',
  },
]

const QUICK_ADD_LETTER_BY_INTENT = new Map<CanvasAddIntentId, string>(
  CANVAS_SHELL_QUICK_ADD.map((entry) => [entry.intentId, entry.letter]),
)

/** 目录项 → 键盘直落字母（小写）；只有四类快捷表里那四项有，其余 `undefined`。 */
export function canvasQuickAddLetter(
  intentId: CanvasAddIntentId,
): string | undefined {
  return QUICK_ADD_LETTER_BY_INTENT.get(intentId)
}

/** 素材库面板的类型筛（画板 Panels2：全部 / 图 / 视频 / 音频）。 */
export const CANVAS_SHELL_LIBRARY_FILTER_IDS = {
  all: 'all',
  image: 'image',
  video: 'video',
  audio: 'audio',
} as const
export type CanvasShellLibraryFilter =
  (typeof CANVAS_SHELL_LIBRARY_FILTER_IDS)[keyof typeof CANVAS_SHELL_LIBRARY_FILTER_IDS]

/** 素材库列表一次取多少条。 */
export const CANVAS_SHELL_LIST_PAGE_SIZE = 24

/** ⌘K 每组最多列几条 —— 面板不滚过一屏。 */
export const CANVAS_SHELL_PALETTE_MAX_ROWS = 6

/**
 * 面板 → 画布的拖投载荷（MIME 与形状）。
 *
 * ⚠ 与文件拖入**同一个** drop 出口（`useWorkbenchDndV4().onDrop`），差别只在
 * 「媒体已经在 R2 上、不用再传一遍」，⛔ 不另起一条落物路径。
 */
export const CANVAS_SHELL_MEDIA_DRAG_MIME = 'application/x-antei-canvas-media'

/**
 * 三条加节点路里那颗**上传**接受的文件（S7 §7 owner 追加）。
 *
 * ⚠ 与拖入 / 粘贴同一条落物路径（`useWorkbenchDndV4().dropFiles` 按 MIME 大类
 * 落成图片 / 声音 / 视频卡），⛔ 不另写一套上传。
 */
export const CANVAS_SHELL_UPLOAD_ACCEPT = 'image/*,video/*,audio/*'

/**
 * 停在底栏**上方**的东西离画布区底多少：底栏底距 16 + 底栏高（32 + 上下 p-1）40 +
 * 间隙 8。左侧面板与提示词栏共用这一个数。
 */
export const CANVAS_ABOVE_BOTTOM_BAR_PX =
  CANVAS_SHELL_LAYOUT.edgeInsetPx + CANVAS_SHELL_LAYOUT.iconButtonPx + 8 + 8

/**
 * 选中卡的**提示词栏停靠在画布区底部正中**（2026-11-21 定稿 `canvas-card.html`
 * 「改成」）：不再跟卡走，换选只换内容。⛔ 改 `NodePromptBar` 自己的默认摆放 ——
 * 剪辑台重拍栏也用它，摆放是画布节点这一侧的事。
 */
export const CANVAS_PROMPT_DOCK = {
  /** 栏宽；画布区窄于 `widthPx + 2 × edgeInsetPx` 时左右各留 16 撑满。 */
  widthPx: 540,
  bottomPx: CANVAS_ABOVE_BOTTOM_BAR_PX,
  /** 选中的卡被栏挡住时，自动平移让卡下沿露在栏上方这么多。 */
  revealGapPx: 24,
  /**
   * 画中框给底部这条栏让出的高（栏底距 64 + 两行栏约 100 + 16）。⚠ 栏带参考轨
   * 那一行时会再高一截，框底可能被压住一点 —— 估值，不是量出来的。
   */
  frameReservePx: 180,
} as const

/** 停靠区的左界：左侧面板开着时从面板右缘算起，⛔ 栏压在面板上。 */
export function canvasPromptDockRegionLeftPx(options: {
  readonly panelOpen: boolean
}): number {
  const L = CANVAS_SHELL_LAYOUT
  return options.panelOpen ? L.edgeInsetPx + L.panelWidthPx : 0
}

/** 没人告诉安全区左界时的默认值：面板收着。 */
export const CANVAS_SHELL_SAFE_LEFT_DEFAULT_PX = canvasShellSafeLeftPx({
  panelOpen: false,
})

/**
 * 面板入口（全站侧栏「画布」下面那四颗、底栏的角色 / 素材库两颗）身上的属性（值 = 面板
 * id）。面板的液态开合从被点的那一颗所在的那一行长出来，靠它在 DOM 里找到起点 ——
 * ⛔ 不在两边各猜一个坐标。
 */
export const CANVAS_SHELL_SIDEBAR_ENTRY_ATTR = 'data-canvas-shell-entry'

/**
 * 画布容器（`NodeWorkbenchV4` 的 flow 区，`tabIndex=-1`）身上的属性。锚只是一个点的菜单
 * （双击 / 右键）收起后焦点还给它，触发按钮已不在的（空画布引导落了卡）也退到它 ——
 * ⛔ 让焦点掉回 body 之外的随机控件上。
 */
export const CANVAS_FOCUS_ROOT_ATTR = 'data-canvas-focus-root'
