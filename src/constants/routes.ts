/**
 * Application route definitions
 *
 * All page paths should reference these constants instead of hardcoded strings.
 */

export const ROUTES = {
  /** Public pages */
  HOME: '/',
  GALLERY: '/gallery',

  /** Legal / display-surface pages */
  PRIVACY: '/privacy',
  TERMS: '/terms',
  GUIDELINES: '/guidelines',

  /** Auth pages */
  SIGN_IN: '/sign-in',
  SIGN_UP: '/sign-up',

  /** Protected pages */
  STUDIO: '/studio',
  /**
   * 一段对话自己的地址（第 9f 步方向 E）：`/studio/c/<编号>` = 只有对话、没开台；
   * 开着台时对话跟在台的地址后面（`?c=<编号>`，见 `STUDIO_CONVERSATION_QUERY`）。
   */
  STUDIO_CONVERSATION: '/studio/c',
  STUDIO_IMAGE: '/studio/image',
  /**
   * 标签台（D10 ⑤）。与 `/studio/image` **同壳**：结果区 / 参考轨 / 助手 /
   * 任务条全部复用，只有中间两列是它自己的。两台之间只有顶部那一对分段切换
   * 这一个门，⛔ 不做逐 provider 分页、⛔ 不做第三台。
   */
  STUDIO_IMAGE_TAGS: '/studio/image/tags',
  STUDIO_VIDEO: '/studio/video',
  STUDIO_AUDIO: '/studio/audio',
  STUDIO_3D: '/studio/3d',
  STUDIO_EDIT: '/studio/edit',
  STUDIO_LORA: '/studio/lora',
  STUDIO_NODE: '/studio/node',
  /**
   * 库里的四类（第 9f 步 9f-2e）：旧地址 `/assets` `/cards` `/prompts` `/voices` 已 308 跳到
   * 这里（`LEGACY_LIBRARY_REDIRECTS`），站内一律直接写新地址。
   */
  ASSETS: '/library/assets',
  CARDS: '/library/cards',
  /** 音色库（「声音」模块，owner 10-23）：我的收藏 · 我的克隆 · 找音色。 */
  VOICES: '/library/voices',
  PROMPTS: '/library/prompts',
  /** 单张素材详情整页 `/assets/<id>`（库里没有对应页，不跳）。 */
  ASSET_DETAIL: '/assets',
  /**
   * 库（第 9f 步方向 E）：`/library/<类>` 叠在 `/studio` 外壳中间那一栏上，⛔ 盖住台。
   * 从外壳里点开时台不卸载；直接打开（刷新）= 叠在首页上。
   */
  LIBRARY: '/library',

  /**
   * 账号设置整页（D3 ④）。`/settings` 本身没有内容：桌面直接重定向到
   * `/settings/keys`，手机停在一级列表。每个子路由都可直链、可回退。
   */
  SETTINGS: '/settings',
  SETTINGS_KEYS: '/settings/keys',
  SETTINGS_USAGE: '/settings/usage',
  SETTINGS_PREFERENCES: '/settings/preferences',
  SETTINGS_ASSISTANT: '/settings/assistant',
  SETTINGS_CONNECTIONS: '/settings/connections',
  SETTINGS_ACCOUNT: '/settings/account',

  /** Creator profile (public) */
  CREATOR_PROFILE: '/u',
  /**
   * 「我的主页」的静态地址（D11 ④）。服务端解析当前用户的 username 后
   * `redirect` 到 `/u/<username>` —— 导航条目因此不必等任何运行时事实。
   * ⚠ `me` 已在 `PROFILE.RESERVED_USERNAMES` 里占住，见那条注释。
   */
  MY_PROFILE: '/u/me',
} as const

/**
 * 搬进库之前的旧地址（第 9f 步 9f-2e）→ 现在的地址，`next.config.ts` 的 `redirects()` 用它发
 * 308。只有列表页这一层；`/assets/<id>` 详情与 `/gallery`（访客 / 搜索引擎要整页）不跳。
 */
export const LEGACY_LIBRARY_REDIRECTS = [
  { from: '/assets', to: ROUTES.ASSETS },
  { from: '/cards', to: ROUTES.CARDS },
  { from: '/prompts', to: ROUTES.PROMPTS },
  { from: '/voices', to: ROUTES.VOICES },
] as const

/** 开着台时，对话编号跟在台地址后面的那一格（`/studio/image?c=<编号>`）。 */
export const STUDIO_CONVERSATION_QUERY = 'c'

/** `/studio/c/<编号>`：只有对话、没开台的那段对话。 */
export function studioConversationPath(id: string): string {
  return `${ROUTES.STUDIO_CONVERSATION}/${encodeURIComponent(id)}`
}

/** Build a creator profile URL from username */
export function creatorProfilePath(username: string): string {
  return `${ROUTES.CREATOR_PROFILE}/${encodeURIComponent(username)}`
}

/** Build a gallery detail URL from a generation ID */
export function galleryGenerationPath(id: string): string {
  return `${ROUTES.GALLERY}/${encodeURIComponent(id)}`
}

/** Build the standalone asset detail URL for a generation */
export function assetDetailPath(id: string): string {
  return `${ROUTES.ASSET_DETAIL}/${encodeURIComponent(id)}`
}

export interface PromptCreatePathOptions {
  name?: string
  prompt?: string
  negativePrompt?: string | null
  modelId?: string
  provider?: string
  outputType?: string
  generationId?: string
}

export interface CardManagementPathOptions {
  /** 打开哪一位角色（画布「在角色页打开」）。 */
  character?: string
}

/** Build the character page URL, optionally opening one character. */
export function cardManagementPath(
  options: CardManagementPathOptions = {},
): string {
  const params = new URLSearchParams()
  if (options.character) params.set('character', options.character)
  const query = params.toString()
  return query ? `${ROUTES.CARDS}?${query}` : ROUTES.CARDS
}

/** Build a prompt library URL with the create panel prefilled */
export function promptCreatePath(
  options: PromptCreatePathOptions = {},
): string {
  const params = new URLSearchParams({ create: '1' })
  if (options.name) params.set('name', options.name)
  if (options.prompt) params.set('prompt', options.prompt)
  if (options.negativePrompt)
    params.set('negativePrompt', options.negativePrompt)
  if (options.modelId) params.set('model', options.modelId)
  if (options.provider) params.set('provider', options.provider)
  if (options.outputType) params.set('outputType', options.outputType)
  if (options.generationId) params.set('generationId', options.generationId)
  return `${ROUTES.PROMPTS}?${params.toString()}`
}

export interface StudioImageEditPathOptions {
  generationId?: string
  sourceUrl?: string
  width?: number | null
  height?: number | null
}

function appendStudioImageSourceParams(
  params: URLSearchParams,
  options: StudioImageEditPathOptions,
): void {
  if (options.generationId) params.set('generationId', options.generationId)
  if (options.sourceUrl) params.set('sourceUrl', options.sourceUrl)
  if (options.width) params.set('width', String(options.width))
  if (options.height) params.set('height', String(options.height))
}

/** Build a Canvas image-edit deep link with an optional source preloaded. */
export function studioCanvasEditPath(
  options: StudioImageEditPathOptions = {},
): string {
  const params = new URLSearchParams({ canvasTool: 'image-edit' })
  appendStudioImageSourceParams(params, options)
  return `${ROUTES.STUDIO_NODE}?${params.toString()}`
}

/**
 * Build a legacy Studio image-editor URL with an optional source preloaded.
 *
 * @deprecated Use `studioCanvasEditPath` for new integrations. Existing
 * callers stay on `/studio/edit` until Canvas can ingest every edit task.
 */
export function studioImageEditPath(
  options: StudioImageEditPathOptions = {},
): string {
  const params = new URLSearchParams()
  appendStudioImageSourceParams(params, options)
  const query = params.toString()
  return query ? `${ROUTES.STUDIO_EDIT}?${query}` : ROUTES.STUDIO_EDIT
}

/**
 * 设置页深链。`from` 是「点设置之前站在哪儿」，让设置页的返回键能把用户送回
 * 工作台而不是丢进历史栈。只收站内绝对路径——`//host` 会被浏览器当成协议相对
 * 的外链，所以那一类一并拒掉。
 */
export function settingsPath(
  route: string = ROUTES.SETTINGS,
  from?: string | null,
): string {
  if (!from || !from.startsWith('/') || from.startsWith('//')) return route
  return `${route}?from=${encodeURIComponent(from)}`
}

/** `/settings/keys?setup=<adapterType>`：到了就把这一家的配置弹窗直接打开（读完即从地址栏去掉）。 */
export const KEY_SETUP_QUERY = 'setup'

/**
 * 去配 key 的那条路：`/settings/keys`，可选带上**要配哪一家**（`setup`）。
 *
 * ⭐ 选了没配 key 的模型就直接落在那一家的配置弹窗上（owner 2026-10-06），而不是先
 * 落在一张 provider 列表里让他自己找。`from` 照旧是返回键的去处。
 */
export function keySettingsPath(
  from?: string | null,
  adapterType?: string | null,
): string {
  const base = settingsPath(ROUTES.SETTINGS_KEYS, from)
  if (!adapterType) return base
  return `${base}${base.includes('?') ? '&' : '?'}${KEY_SETUP_QUERY}=${encodeURIComponent(adapterType)}`
}

/** `?from=` 读回来的那一跳——同一条判据，⛔ 别在组件里各写一遍。 */
export function safeReturnPath(from: string | null | undefined): string | null {
  if (!from || !from.startsWith('/') || from.startsWith('//')) return null
  return from
}

/** Type for all route values */
export type Route = (typeof ROUTES)[keyof typeof ROUTES]

/** 图片工作台带上一个角色进来（角色页「用她 ▾ → 在图片工作台用她」）的查询参数名。 */
export const STUDIO_CHARACTER_QUERY = 'character'

/**
 * 图片工作台深链：到了就选中这个角色（工作台读完即从地址栏去掉这个参数）。
 */
export function studioImageWithCharacterPath(characterCardId: string): string {
  const params = new URLSearchParams({
    [STUDIO_CHARACTER_QUERY]: characterCardId,
  })
  return `${ROUTES.STUDIO_IMAGE}?${params.toString()}`
}

/**
 * 「做同款 / 使用模板」到达工作台的两个查询参数（`?remix=<作品 id>` · `?template=<模板 id>`）。
 * 素材、画廊、提示词库三处入口都走这两个；工作台读完即从地址栏去掉
 * （`features/studio/hooks/use-studio-arrival.ts` · 配音台 `VoiceBench`）。
 */
export const STUDIO_REMIX_QUERY = 'remix'
export const STUDIO_TEMPLATE_QUERY = 'template'

/** `bench` = 落到哪一台（`ROUTES.STUDIO_*`，按型号选台见 `lib/studio-arrival.ts`）。 */
export function studioRemixPath(bench: string, generationId: string): string {
  const params = new URLSearchParams({ [STUDIO_REMIX_QUERY]: generationId })
  return `${bench}?${params.toString()}`
}

export function studioTemplatePath(bench: string, recipeId: string): string {
  const params = new URLSearchParams({ [STUDIO_TEMPLATE_QUERY]: recipeId })
  return `${bench}?${params.toString()}`
}

/**
 * 声音库「用这副嗓子配音」→ 配音台（`?voice=<音色卡 id>`）。配音台把它当**本次会话的
 * 临时音色**，读完即从地址栏去掉；⛔ 不改角色卡绑定（`VoiceBench` · `use-voice-bench-temp-voice.ts`）。
 */
export const STUDIO_VOICE_QUERY = 'voice'

export function studioVoicePath(voiceCardId: string): string {
  const params = new URLSearchParams({ [STUDIO_VOICE_QUERY]: voiceCardId })
  return `${ROUTES.STUDIO_AUDIO}?${params.toString()}`
}

/** 回放深链里「到了就出图」的查询参数名（只跟 `prompt` 一起才生效）。 */
export const STUDIO_AUTOGENERATE_QUERY = 'generate'

/**
 * 图片工作台深链：带着一句话进来直接出图（手机 ＋ 面板顶上那一行，owner 2026-10-09
 * v10「点生成直接进图片台开始出图」）。走 `useStudioReplayFromUrl` 那条 `?prompt=`
 * 回放，再补一次 `REQUEST_GENERATE` —— 缺 key、没选模型等闸门照常拦。
 */
export function studioImageGeneratePath(prompt: string): string {
  const params = new URLSearchParams({
    prompt,
    [STUDIO_AUTOGENERATE_QUERY]: '1',
  })
  return `${ROUTES.STUDIO_IMAGE}?${params.toString()}`
}

/** 画布深链里「新建一块画布」的项目值。 */
export const CANVAS_NEW_PROJECT_QUERY_VALUE = 'new'

/**
 * 角色页「用她 ▾ → 放进画布」：打开这块画布（或新建一块），她落在视口中间并选中。
 */
export function canvasWithCharacterPath(
  characterCardId: string,
  projectId: string,
): string {
  const params = new URLSearchParams({
    project: projectId,
    [STUDIO_CHARACTER_QUERY]: characterCardId,
  })
  return `${ROUTES.STUDIO_NODE}?${params.toString()}`
}
