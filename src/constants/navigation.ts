import {
  CANVAS_SHELL_PANEL_IDS,
  type CanvasShellPanelId,
} from '@/constants/canvas-shell'
import { ROUTES } from '@/constants/routes'
import {
  STUDIO_LIBRARY_CATEGORY_IDS,
  STUDIO_LIBRARY_TAB_IDS,
  STUDIO_SHELL_BENCH_IDS,
} from '@/constants/studio-shell'

import {
  Archive,
  AudioLines,
  BookOpen,
  Box,
  ChatCircle,
  FileText,
  FolderOpen,
  FolderTree,
  Hash,
  History,
  IdCard,
  ListTree,
  Mic,
  Image as ImageIcon,
  Images,
  Layers,
  Plus,
  SwatchBook,
  Tag,
  User,
  UserRound,
  Video,
  Waypoints,
  type Icon,
} from '@/components/icons'

/**
 * 全局导航的**唯一**条目清单（施工基准 `docs/references/pages/app-shell.md` §6）。
 *
 * ⛔ **不许再出现第二份清单。** 桌面侧栏和移动轨曾各自手抄一份，结果漂了：
 * 桌面多出一个「敬请期待」组，移动轨没有 —— 那些入口在小屏直接不可达。
 * 任何断点、任何形态，条目都从这里取。
 *
 * 图标是 2026-08-18 owner 确认的一套（§7）。换图标前先读那一节：选型依据是
 * ①拆散方块系（改版前 11 个里有 4 个由方块构成，16px 下轮廓互撞）
 * ②拉平笔画密度 ③语义直给 —— 不是「换个好看的」。
 */

/** 激活判定：`exact` 只认自己，`prefix` 连子路由一起认。 */
export type ShellNavMatch = 'exact' | 'prefix'

/** 「画布」那一项的 id —— 侧栏据它在下面长出画布面板的子图标。 */
export const SHELL_NAV_CANVAS_ITEM_ID = 'canvas'

export interface ShellNavItem {
  id: string
  href: string
  icon: Icon
  /** 完整 i18n 路径，消费方用 `useTranslations()`（不带命名空间）解析 */
  labelKey: string
  /** 除 href 外还算激活的路径 */
  activePaths?: readonly string[]
  match?: ShellNavMatch
}

export interface ShellNavSection {
  id: 'go' | 'tools'
  labelKey: string
  items: readonly ShellNavItem[]
}

/** 去处 —— 低频跳转。手机收起态把这一段收进抽屉，只留工具。 */
export const SHELL_NAV_GO: readonly ShellNavItem[] = [
  {
    id: 'gallery',
    href: ROUTES.GALLERY,
    icon: Images,
    labelKey: 'Navbar.links.gallery',
  },
  {
    id: 'prompts',
    href: ROUTES.PROMPTS,
    icon: FileText,
    labelKey: 'Navbar.links.prompts',
  },
  {
    id: 'assets',
    href: ROUTES.ASSETS,
    icon: Archive,
    labelKey: 'Navbar.links.assets',
  },
  {
    id: 'cards',
    href: ROUTES.CARDS,
    icon: IdCard,
    labelKey: 'Navbar.links.cards',
  },
  {
    id: 'voices',
    href: ROUTES.VOICES,
    icon: Mic,
    labelKey: 'Navbar.links.voices',
  },
  /**
   * 我的主页（D11 ④，2026-09-20 owner 确认）。头像不再是它的快捷方式 ——
   * 头像改开账号菜单，一件事只留一个家，所以它下沉成一条常规导航项。
   *
   * ⭐ 地址是**静态**的 `/u/me`，那条路由在服务端解析当前用户后**就地渲染**
   * （`app/[locale]/(main)/(shell)/u/me/my-profile-page.tsx`，⛔ 不跳转）。⛔ 不要再让壳在渲染时
   * 按 `useMyProfile()` 拼地址 —— 那一版真机在日语档看得见侧边栏回流一次。
   *
   * ⚠ 「就地渲染而不是 redirect」正是为了这一项的**激活态**：地址栏停在
   * `/u/me`，静态清单就认得出；跳到 `/u/<username>` 的话只能把刚删掉的运行时
   * 解析接回来。`match` 留默认的 `exact`：这条路由没有子路由。
   */
  {
    id: 'profile',
    href: ROUTES.MY_PROFILE,
    icon: User,
    labelKey: 'Navbar.links.profile',
  },
] as const

/** 工具 —— 最高频任务就是在这几个之间来回切，整套设计围绕它优化。顺序见下面的 `SHELL_NAV_TOOLS`。 */
const SHELL_NAV_TOOL_ITEMS: readonly ShellNavItem[] = [
  {
    id: 'image',
    href: ROUTES.STUDIO_IMAGE,
    icon: ImageIcon,
    labelKey: 'StudioTools.tools.image.label',
    // ⚠ `/studio` 本身是创作首页（第 9f 步），⛔ 再算进图片台。
  },
  /**
   * 标签台单列一格（owner 11-04，ui-spec §1 ⛔ 台顶切换条）：和图片台同一个工作区、换了写法。
   * ⚠ 地址是 `/studio/image/tags`，前缀落在图片台下面 —— `activeShellTool` 先认精确命中，
   * 才轮到前缀，⛔ 让它亮成图片台。图标 ⛔ 借库里「标签词库」那颗 `Tag`。
   */
  {
    id: 'tags',
    href: ROUTES.STUDIO_IMAGE_TAGS,
    icon: Hash,
    labelKey: 'StudioTools.tools.tags.label',
  },
  {
    id: 'video',
    href: ROUTES.STUDIO_VIDEO,
    icon: Video,
    labelKey: 'StudioTools.tools.video.label',
  },
  {
    id: 'audio',
    href: ROUTES.STUDIO_AUDIO,
    icon: AudioLines,
    labelKey: 'StudioTools.tools.audio.label',
  },
  {
    id: 'model3d',
    href: ROUTES.STUDIO_3D,
    icon: Box,
    labelKey: 'StudioTools.tools.model3d.label',
  },
  {
    id: 'lora',
    href: ROUTES.STUDIO_LORA,
    icon: SwatchBook,
    labelKey: 'StudioTools.tools.lora.label',
  },
  {
    id: SHELL_NAV_CANVAS_ITEM_ID,
    href: ROUTES.STUDIO_NODE,
    icon: Waypoints,
    labelKey: 'StudioTools.tools.node.label',
  },
] as const

/**
 * 七个台**唯一的顺序**：照桌面左栏 `STUDIO_SHELL_BENCH_IDS`（图·标·LoRA·音·视·3D·画布）。
 * 手机 ＋ 那张卡、台顶栏「工具 ▾」、长按 ＋ 的兜底、桌面左栏都读这一份（11-18 起，
 * 之前手机是图·标·视·音·3D·LoRA·画布，两端各一套）。⛔ 在上面那张表里靠书写顺序排。
 */
export const SHELL_NAV_TOOLS: readonly ShellNavItem[] =
  STUDIO_SHELL_BENCH_IDS.flatMap((id) =>
    SHELL_NAV_TOOL_ITEMS.filter((item) => item.id === id),
  )

export const SHELL_NAV_SECTIONS: readonly ShellNavSection[] = [
  { id: 'go', labelKey: 'Navbar.groupLabel', items: SHELL_NAV_GO },
  { id: 'tools', labelKey: 'StudioTools.groupLabel', items: SHELL_NAV_TOOLS },
] as const

/**
 * 只在库里的几类（没有旧页面、也不进全局导航）：标签（第 9f 步 9f-2c）、酒馆（chub.ai 公开卡，用户 10-25）。
 * 库里的 LoRA 也写在这里（owner 11-04）：叫「LoRA 模型」、换一个图标 —— 它和工作台那颗 LoRA 台
 * 同排在左栏里，⛔ 再借台那一项的名字和图标（两颗长得一样）。
 */
const STUDIO_LIBRARY_ONLY_ITEMS: readonly ShellNavItem[] = [
  {
    id: 'tutorials',
    href: `${ROUTES.LIBRARY}/tutorials`,
    icon: SwatchBook,
    labelKey: 'Navbar.links.tutorials',
  },
  {
    id: 'lora',
    href: `${ROUTES.LIBRARY}/lora`,
    icon: Layers,
    labelKey: 'Navbar.links.loraModels',
  },
  {
    id: 'tags',
    href: `${ROUTES.LIBRARY}/tags`,
    icon: Tag,
    labelKey: 'Navbar.links.tags',
  },
  {
    id: 'tavern',
    href: `${ROUTES.LIBRARY}/tavern`,
    icon: BookOpen,
    labelKey: 'Navbar.links.tavern',
  },
]

/**
 * 库的几类（第 9f 步，`/library/<id>`）：外壳左栏与库叠层顶上那一排共用这一份。名字与图标
 * 先认只在库里的那几项（LoRA 模型 · 标签 · 酒馆），其余跟「去处」同一份。
 */
export const STUDIO_LIBRARY_ITEMS = STUDIO_LIBRARY_CATEGORY_IDS.flatMap((id) =>
  [...STUDIO_LIBRARY_ONLY_ITEMS, ...SHELL_NAV_GO]
    .filter((item) => item.id === id)
    .slice(0, 1)
    .map((item) => ({ ...item, id })),
)

/**
 * 手机底栏（<768）：浮起的胶囊 `素材 · 画廊 · 角色 · 我的` + 旁边一颗黑圆 ＋
 * （iOS 稿，owner 2026-10-16 选 B），默认进素材。＋ 是 `SHELL_NAV_TOOLS` 那一组。
 * 条目从「去处」那份清单里按 id 取，⛔ 不另抄一份；提示词收进「我的」，不上底栏。
 */
export const MOBILE_TAB_IDS = ['assets', 'gallery', 'cards', 'profile'] as const

function pickGoItems(ids: readonly string[]): readonly ShellNavItem[] {
  return ids.flatMap((id) => SHELL_NAV_GO.filter((item) => item.id === id))
}

/** 手机底栏的本地记忆（`hooks/use-mobile-nav-memory.ts`）。 */
export const MOBILE_NAV_LAST_TOOL_STORAGE_KEY = 'pv:mobile-nav:last-tool'
export const MOBILE_NAV_RETURN_STORAGE_KEY = 'pv:mobile-nav:return'
export const MOBILE_NAV_LAST_CHAT_STORAGE_KEY = 'pv:mobile-nav:last-chat'

/** 长按 ＋ 多久算长按（直接进上次的工具）。 */
export const MOBILE_CREATE_LONG_PRESS_MS = 450

/**
 * 台上从屏幕左缘往右划 = 返回（只在装到主屏、没有浏览器自带返回手势时接）：
 * 起手离左缘不超过 `edgePx`，往右划够 `triggerPx`，上下偏不超过 `slopPx`。
 */
export const MOBILE_EDGE_SWIPE = {
  edgePx: 24,
  triggerPx: 72,
  slopPx: 48,
} as const

/** 看大图（`ImagePreviewDialog`）里左右划翻张：横向划够这么多、且横向多于纵向才算。 */
export const PREVIEW_SWIPE_MIN_PX = 48

/**
 * 手机「我的」那一格进的是 `/settings` 一级列表（iOS 稿 owner 2026-10-16：设置页取消，
 * 内容全部摊在「我的」上），主页、提示词与「库」那几页都从那张列表点进去，所以连它们一起算激活。
 * 桌面侧栏那一项照旧去 `/u/me`。
 */
const MOBILE_ME_TAB_PATHS = [
  ROUTES.SETTINGS,
  ROUTES.MY_PROFILE,
  ROUTES.PROMPTS,
  // 「我的」里那组「库」（2026-11-12）：进去以后底栏照旧亮着「我的」。
  ...STUDIO_LIBRARY_TAB_IDS.map((id) => `${ROUTES.LIBRARY}/${id}`),
] as const

/**
 * 手机底栏第一格「对话」（2026-11-12 手机端重排）：助手是这个产品的主角，手机上却只能从台右上角
 * 的头像叫出来。对话页（`/studio`、`/studio/c/<编号>`）是一页，带底栏；进台才换顶栏。
 */
const MOBILE_CHAT_TAB: ShellNavItem = {
  id: 'chat',
  href: ROUTES.STUDIO,
  icon: ChatCircle,
  labelKey: 'MobileNav.tabs.chat',
  // 前缀连台一起认没关系：台上没有底栏。
  match: 'prefix',
}

export const MOBILE_TABS: readonly ShellNavItem[] = [
  MOBILE_CHAT_TAB,
  ...pickGoItems(MOBILE_TAB_IDS).map((item) =>
    item.id === 'profile'
      ? {
          ...item,
          href: ROUTES.SETTINGS,
          activePaths: MOBILE_ME_TAB_PATHS,
          match: 'prefix' as const,
        }
      : item,
  ),
]

/** `/studio/**`：桌面上整片归外壳（第 9f 步）。 */
export function isStudioPath(pathname: string): boolean {
  return pathname === ROUTES.STUDIO || pathname.startsWith(`${ROUTES.STUDIO}/`)
}

/** 对话页：`/studio` 与 `/studio/c/<编号>`（手机上是带底栏的一页，不是台）。 */
export function isStudioChatPath(pathname: string): boolean {
  return (
    pathname === ROUTES.STUDIO ||
    pathname === ROUTES.STUDIO_CONVERSATION ||
    pathname.startsWith(`${ROUTES.STUDIO_CONVERSATION}/`)
  )
}

/** 台（`/studio/**` 里除了对话页）：手机上底栏收起，换成顶上一条「← · 图片 ▾」。 */
export function isStudioBenchPath(pathname: string): boolean {
  return isStudioPath(pathname) && !isStudioChatPath(pathname)
}

/**
 * 当前路径落在哪个工具上（`SHELL_NAV_TOOLS` 那一项，子路由也算，如 LoRA 库）；
 * 不在任何工具上 = undefined。
 */
export function activeShellTool(pathname: string): ShellNavItem | undefined {
  return (
    SHELL_NAV_TOOLS.find((item) => isShellNavItemActive(item, pathname)) ??
    SHELL_NAV_TOOLS.find((item) => pathname.startsWith(`${item.href}/`))
  )
}

/** 一个条目在当前路径下是否激活。桌面与移动必须用同一个判定，别各写各的。 */
export function isShellNavItemActive(
  item: ShellNavItem,
  pathname: string,
): boolean {
  const paths = item.activePaths ?? [item.href]
  return paths.some((path) =>
    item.match === 'prefix'
      ? pathname === path || pathname.startsWith(`${path}/`)
      : pathname === path,
  )
}

/**
 * 画布左侧面板六格的入口（图标 + 文案）。哪几格长在全站侧栏「画布」下面、哪几格留在
 * 画布底栏，**只看下面 `SHELL_NAV_CANVAS_SIDEBAR_IDS` 那一张列表**。
 */
export interface ShellNavCanvasEntry {
  readonly id: CanvasShellPanelId
  readonly icon: Icon
  /** 完整 i18n 路径（与面板标题同一条：`StudioNode.shell.panels.<id>`）。 */
  readonly labelKey: string
}

const SHELL_NAV_CANVAS_ENTRY_BY_ID: Readonly<
  Record<CanvasShellPanelId, ShellNavCanvasEntry>
> = {
  [CANVAS_SHELL_PANEL_IDS.addNode]: {
    id: CANVAS_SHELL_PANEL_IDS.addNode,
    icon: Plus,
    labelKey: 'StudioNode.shell.panels.addNode',
  },
  [CANVAS_SHELL_PANEL_IDS.nodes]: {
    id: CANVAS_SHELL_PANEL_IDS.nodes,
    icon: ListTree,
    labelKey: 'StudioNode.shell.panels.nodes',
  },
  [CANVAS_SHELL_PANEL_IDS.project]: {
    id: CANVAS_SHELL_PANEL_IDS.project,
    icon: FolderTree,
    labelKey: 'StudioNode.shell.panels.project',
  },
  [CANVAS_SHELL_PANEL_IDS.history]: {
    id: CANVAS_SHELL_PANEL_IDS.history,
    icon: History,
    labelKey: 'StudioNode.shell.panels.history',
  },
  [CANVAS_SHELL_PANEL_IDS.cards]: {
    id: CANVAS_SHELL_PANEL_IDS.cards,
    icon: UserRound,
    labelKey: 'StudioNode.shell.panels.cards',
  },
  [CANVAS_SHELL_PANEL_IDS.library]: {
    id: CANVAS_SHELL_PANEL_IDS.library,
    icon: FolderOpen,
    labelKey: 'StudioNode.shell.panels.library',
  },
}

/** 六格的固定次序 —— 侧栏与底栏各自按它排。 */
const SHELL_NAV_CANVAS_ORDER: readonly CanvasShellPanelId[] = [
  CANVAS_SHELL_PANEL_IDS.addNode,
  CANVAS_SHELL_PANEL_IDS.nodes,
  CANVAS_SHELL_PANEL_IDS.project,
  CANVAS_SHELL_PANEL_IDS.history,
  CANVAS_SHELL_PANEL_IDS.cards,
  CANVAS_SHELL_PANEL_IDS.library,
]

/**
 * ⭐ 「画布」那一项下面长出来的子图标（owner 2026-10-08 拍板六格：原型四格 添加节点 / 节点 /
 * 当前项目 / 历史对话，再加线上就有的 角色 / 素材库）。只在画布路由上、画布真的挂着时出现；点一颗 = 在侧栏旁边打开那一格
 * 面板（`ShellSidePanels`），再点收起。
 *
 * ⚠ **不在这张表里的格子自动落到画布底栏**（现在一格都没有）。要把它们也搬进侧栏
 *   ⇄ 底栏，只改这一张列表 —— 侧栏与底栏都跟着它走。
 */
const SHELL_NAV_CANVAS_SIDEBAR_IDS: readonly CanvasShellPanelId[] = [
  CANVAS_SHELL_PANEL_IDS.addNode,
  CANVAS_SHELL_PANEL_IDS.nodes,
  CANVAS_SHELL_PANEL_IDS.project,
  CANVAS_SHELL_PANEL_IDS.history,
  CANVAS_SHELL_PANEL_IDS.cards,
  CANVAS_SHELL_PANEL_IDS.library,
]

export const SHELL_NAV_CANVAS_ENTRIES: readonly ShellNavCanvasEntry[] =
  SHELL_NAV_CANVAS_ORDER.filter((id) =>
    SHELL_NAV_CANVAS_SIDEBAR_IDS.includes(id),
  ).map((id) => SHELL_NAV_CANVAS_ENTRY_BY_ID[id])

/** 画布底栏上的面板入口 = 侧栏没收走的那几格（现在一格都没有）。 */
export const SHELL_CANVAS_BOTTOM_ENTRIES: readonly ShellNavCanvasEntry[] =
  SHELL_NAV_CANVAS_ORDER.filter(
    (id) => !SHELL_NAV_CANVAS_SIDEBAR_IDS.includes(id),
  ).map((id) => SHELL_NAV_CANVAS_ENTRY_BY_ID[id])

/**
 * ≥768 的 `/studio` 外壳里全站侧栏让给了外壳左栏（第 9f 步），侧栏「画布」下面那几格
 * 改长在画布底栏上（只在 `lg:` 露出来）。「历史对话」不搬 —— 外壳左栏就是对话列表。
 * 「添加节点」也不在这里：底栏那颗 ＋ 是在自己正上方弹加节点菜单（`CanvasAddMenu`），
 * 不开左侧面板，由 `ShellBottomBar` 自己画在这一组最前面。
 */
export const SHELL_CANVAS_DESK_BOTTOM_ENTRIES: readonly ShellNavCanvasEntry[] =
  SHELL_NAV_CANVAS_ENTRIES.filter(
    (entry) =>
      entry.id !== CANVAS_SHELL_PANEL_IDS.history &&
      entry.id !== CANVAS_SHELL_PANEL_IDS.addNode,
  )
