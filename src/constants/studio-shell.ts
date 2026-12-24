import { ROUTES } from '@/constants/routes'

/**
 * `/studio` 外壳（第 9f 步，方向 E「分层」）：左 = 在哪儿（列表），中 = 想什么（对话），
 * 右 = 用什么做（台）。三层在 ≥768（`lg:`，平板与电脑同一套）摆开；手机照旧（台全屏 + 浮起的助手）。
 * 设计稿：`/mnt/project-files/assistant-reliability/step9f-e.md`。
 */

/** 左栏「工作台」那一组的七个台，从上到下就是这个顺序（两指滑换台也按它）；标签台紧跟图像台（owner 11-04）。 */
export const STUDIO_SHELL_BENCH_IDS = [
  'image',
  'tags',
  'lora',
  'audio',
  'video',
  'model3d',
  'canvas',
] as const

export type StudioShellBenchId = (typeof STUDIO_SHELL_BENCH_IDS)[number]

/**
 * 路由在外壳里算哪一种。
 * - `home`：只有对话（首页、`/studio/c/编号`）—— 中间一栏铺开，右边贴一条台条。
 * - `bench`：对话 + 台，中间那一根分隔线定宽窄。
 * - `page`：整页 —— ⛔ 不挂对话（现在只有库就地铺开时用，`StudioShell` 的 `libraryInPlace`）。
 * - `library`：库叠在中间（`/library/<类>`）—— 底下是进来之前那一页（台不卸载）。
 */
export type StudioShellRouteKind = 'home' | 'bench' | 'page' | 'library'

/** 宽窄那一根分隔线（对话栏的像素宽，台吃掉剩下的）。 */
export const STUDIO_SHELL_SPLIT = {
  /** localStorage：对话栏宽 + 收没收起。 */
  // v2（11-19）：换键让旧的「收起」记录作废，所有人回到展开。
  storageKey: 'pv:studio-shell:split:v2',
  defaultConversationPx: 400,
  /** 对话栏拖到比这还窄 = 收起对话（台顶出现「‹ 对话名」）。 */
  minConversationPx: 320,
  /** 台拖到比这还窄 = 收起台（回到只有对话）。 */
  minBenchPx: 560,
  /** 拖过最小值再多拖这么多才真的收起，免得手一抖就收。 */
  collapseSlackPx: 48,
  /** 方向键一下挪多少。 */
  keyStepPx: 24,
  /** 拖到离默认宽这么近就吸到默认宽（9f-4）。 */
  snapPx: 16,
} as const

/**
 * 台开着时对话栏实际多宽（白板宽 `boardPx`）：放不下两边最小宽时对话保住最小宽、台让 ——
 * 与 `StudioShell` 写在栏上的 `maxWidth` 同一条规矩。收台那一下要从这个宽长回去，那时栏已按首页排好、量不到了。
 */
export function studioShellConversationWidth(
  conversationPx: number,
  boardPx: number,
): number {
  const { minConversationPx, minBenchPx } = STUDIO_SHELL_SPLIT
  return Math.min(
    conversationPx,
    Math.max(minConversationPx, boardPx - minBenchPx),
  )
}

/**
 * 「拉」（对话收起 / 展开）那一段台那一列平移多少，按这台内容以什么为锚（owner 11-21「回收时闪一下」）：
 * 这一段里台那一列按整宽排版、整列平移，只有与锚同侧的内容首尾对得上。
 * - `center`（默认，图片 / 视频 / 音频 / 3D / 标签…居中排的台）：列走 `shift / 2`，居中内容全程单调、首尾零跳变。
 * - `start`（画布：ReactFlow 节点按左上角定位）：列走整个 `shift`，靠左内容原地不动。
 */
export type StudioShellPullAnchor = 'center' | 'start'

/**
 * 台里一块内容以什么为锚（owner 11-21「不同锚的元素不再跳」）：列只有一个平移量、只照顾得了列的锚，
 * 与列锚不同的常驻块自己声明锚，外壳在同一段「拉」里给它叠一条补偿平移（`studioShellPullCompensation`）。
 * 系数：靠左 0、居中 0.5、靠右 1。
 */
export const STUDIO_SHELL_PULL_ANCHORS = ['start', 'center', 'end'] as const

export type StudioShellPullElementAnchor =
  (typeof STUDIO_SHELL_PULL_ANCHORS)[number]

const STUDIO_SHELL_PULL_ANCHOR_FACTOR: Record<
  StudioShellPullElementAnchor,
  number
> = {
  start: 0,
  center: 0.5,
  end: 1,
}

/**
 * 元素声明自己锚的 data 属性；外壳「拉」起步时在台那一列里 `querySelectorAll` 收集。
 * ⚠ 打了标的元素**不要互相嵌套**：补偿是逐个叠上去的，内层会被算两次。
 * ⚠ 补偿走 `composite: 'add'`，叠在元素自己的 transform 上（motion 的 `x`、居中用的 `translate` 不受影响）。
 */
export const STUDIO_SHELL_PULL_ANCHOR_ATTR = 'data-shell-pull-anchor'

export const STUDIO_SHELL_PULL_ANCHOR_SELECTOR = `[${STUDIO_SHELL_PULL_ANCHOR_ATTR}]`

/** 给元素打锚：`<div {...studioShellPullAnchorProps('center')} />`。 */
export function studioShellPullAnchorProps(
  anchor: StudioShellPullElementAnchor,
): { readonly [STUDIO_SHELL_PULL_ANCHOR_ATTR]: StudioShellPullElementAnchor } {
  return { [STUDIO_SHELL_PULL_ANCHOR_ATTR]: anchor }
}

/** 读属性值；不认得的值当没标。 */
export function readStudioShellPullAnchor(
  value: string | null | undefined,
): StudioShellPullElementAnchor | null {
  return STUDIO_SHELL_PULL_ANCHORS.find((anchor) => anchor === value) ?? null
}

/** 靠左锚的台（其余一律居中锚）。 */
const STUDIO_SHELL_START_ANCHORED_BENCHES: readonly StudioShellBenchId[] = [
  'canvas',
]

export function studioShellPullAnchor(
  benchId: string | undefined,
): StudioShellPullAnchor {
  return STUDIO_SHELL_START_ANCHORED_BENCHES.some((id) => id === benchId)
    ? 'start'
    : 'center'
}

/** 一块从 a 平移到 b（px）。 */
export type StudioShellPullSlide = readonly [from: number, to: number]

/**
 * 「拉」的两条平移（`shift` = 对话栏宽 + 分隔线）。对话栏与锚无关；台那一列 = `shift × 份额`。
 * · 收起：栏 0 → −shift，列 +offset → 0（起步那一帧列已按收完的整宽排好）。
 * · 展开：栏 −shift → 0，列 0 → +offset（落定那一帧列才按并排的宽重排）。
 */
export function studioShellPullSlides(
  direction: 'collapse' | 'expand',
  shift: number,
  anchor: StudioShellPullAnchor,
): { conversation: StudioShellPullSlide; column: StudioShellPullSlide } {
  // 台那一列走 `shift × (1 − 列锚系数)`：居中 shift/2，靠左整个 shift。
  const offset = shift * (1 - STUDIO_SHELL_PULL_ANCHOR_FACTOR[anchor])
  return direction === 'collapse'
    ? { conversation: [0, -shift], column: [offset, 0] }
    : { conversation: [-shift, 0], column: [0, offset] }
}

/**
 * 与列锚不同的那块在同一段「拉」里叠的补偿平移（列锚系数 A、元素锚系数 a）：
 * · 收起：`shift × (A − a)` → 0（起步那一帧列已按整宽排好，元素多偏 / 少偏的那截先抵掉）。
 * · 展开：0 → `shift × (A − a)`（落定那一帧列才按并排的宽重排，同一帧撤掉）。
 * 锚相同返回 null（不用补）。例：画布（A=0）居中块收起从 −shift/2 起、靠右块从 −shift 起；
 * 一般台（A=0.5）靠左块从 +shift/2 起。
 */
export function studioShellPullCompensation(
  direction: 'collapse' | 'expand',
  shift: number,
  columnAnchor: StudioShellPullAnchor,
  elementAnchor: StudioShellPullElementAnchor,
): StudioShellPullSlide | null {
  const delta =
    shift *
    (STUDIO_SHELL_PULL_ANCHOR_FACTOR[columnAnchor] -
      STUDIO_SHELL_PULL_ANCHOR_FACTOR[elementAnchor])
  if (delta === 0) return null
  return direction === 'collapse' ? [delta, 0] : [0, delta]
}

/**
 * 两指横滑换台（桌面触控板，9f-4）：一次手势横向累计过 `thresholdPx` 换一格；停手
 * `idleMs` 算这次手势结束，才能再换。横向要明显大过纵向（`dominance` 倍）才算横滑。
 * ⛔ 画布台不响应（画布里两指滑是平移，owner 10-24）。
 */
export const STUDIO_SHELL_SWIPE = {
  thresholdPx: 80,
  idleMs: 260,
  dominance: 1.5,
} as const

/** 左边列表的宽（固定，不参与拖）。 */
export const STUDIO_SHELL_LIST_WIDTH_CLASS = 'w-60'

/** 左边列表里「最近对话」摆几条（其余在列表里往下滚）。 */
export const STUDIO_SHELL_RECENT_LIMIT = 30

/**
 * 外壳整页的几类（第 9f 步）：id 就是地址里那一段（`/library/<id>`）；名字与图标见
 * `STUDIO_LIBRARY_ITEMS`（`constants/navigation.ts`）。标签（9f-2c）、酒馆只在库里，没有旧页面。
 * 用户 10-25：「库」只放公开来源那几样（`STUDIO_LIBRARY_TAB_IDS`）；素材 / 角色 / 提示词 / 画廊
 * 各在左栏有一颗，点开整页，顶上只写名字。
 */
export const STUDIO_LIBRARY_CATEGORY_IDS = [
  'tutorials',
  'lora',
  'tavern',
  'tags',
  'voices',
  'assets',
  'cards',
  'prompts',
  'gallery',
] as const

/** 左栏「我的」那一组（owner 11-04）：画廊 · 素材 · 提示词 · 角色，各一颗、点开整页。 */
export const STUDIO_RAIL_MINE_IDS = [
  'gallery',
  'assets',
  'prompts',
  'cards',
] as const satisfies readonly StudioLibraryCategoryId[]

/**
 * 左栏（owner 11-04）：带字那一档记在本机；对话记录下拉先列最近几段，「全部对话记录」再摊开手上那一份。
 * ⚠ 放不下那一档靠 `globals.css` 的 `rail-short` 变体（高度门槛写在那里，和这一栏一共几格对着算）。
 */
export const STUDIO_SHELL_RAIL = {
  expandedStorageKey: 'pixelvault:studio-rail-expanded',
  historyRecentLimit: 12,
} as const

/** 库顶栏、左栏与手机抽屉共用的顺序。 */
export const STUDIO_LIBRARY_TAB_IDS = [
  'tutorials',
  'lora',
  'tavern',
  'tags',
  'voices',
] as const

export type StudioLibraryCategoryId =
  (typeof STUDIO_LIBRARY_CATEGORY_IDS)[number]

/**
 * 叠在中间那一栏上的东西（第 9f 步）：库的各类，外加「我的主页」（9f-2e，从外壳里点开
 * `/u/me` 时叠上来；直接打开仍是整页）。
 */
export type StudioShellOverlayId = StudioLibraryCategoryId | 'profile'

export function studioLibraryPath(category: StudioLibraryCategoryId): string {
  return `${ROUTES.LIBRARY}/${category}`
}

/** LoRA 库左栏那一格记在网址里（`?view=favorites|trained|characters`，不写 = 全部）。 */
export const LORA_LIBRARY_VIEW_PARAM = 'view'

/**
 * 助手「翻给你看」换到那个库时去的地址（owner 10-28）：LoRA 库点名了哪一格就直接写进网址 ——
 * ⚠ 挂上之后再换格会被 Civitai 那一格挂载时按旧网址写回的筛选参数盖掉。
 */
export function studioLibraryShowPath(
  category: StudioLibraryCategoryId,
  loraSection?: string,
): string {
  const path = studioLibraryPath(category)
  return category === 'lora' && loraSection && loraSection !== 'library'
    ? `${path}?${LORA_LIBRARY_VIEW_PARAM}=${loraSection}`
    : path
}

/**
 * 标签库里直接打开一个 tag 的详情（台上 Ctrl+点一格标签，9f-2c）。`of` 不写 = 按 tag 自己的
 * 类别认。参数名与 `TagLibraryView` 那份一致。
 */
export function studioTagLibraryDetailPath(tag: string, of?: 'artist'): string {
  const params = new URLSearchParams({ tag })
  if (of) params.set('of', of)
  return `${studioLibraryPath('tags')}?${params}`
}

/**
 * 左边列表的封面 / 进度圈 / 小点（第 9f 步 9f-3）。
 * - `batchWindowMs`：进度「2/4」只数这么久以内出的那一批（最早那个还在跑的任务往后算）。
 * - `pollMs`：有任务在跑时每隔多久问一次；都跑完就不问了。
 * - `seenStorageKey`：每段对话「你最后看它的时间」只记在本机（owner 10-24 同意）。
 */
export const STUDIO_CONVERSATION_ACTIVITY = {
  batchWindowMs: 2 * 60 * 60 * 1000,
  pollMs: 4000,
  seenStorageKey: 'pv:studio-shell:seen',
} as const
