/**
 * Application-wide configuration constants
 */

/**
 * 站点名。`og:site_name` 与画廊详情页标题后缀共用同一个字面量，所以它是常量
 * 而不是各写各的 —— 改名时只有一处要改。
 */
export const SITE_NAME = 'ANTEI'

export const DEFAULT_APP_ORIGIN = 'http://localhost:3000'

export const LOCAL_APP_ORIGINS = [DEFAULT_APP_ORIGIN] as const

function toHttpOrigin(value: string | undefined) {
  if (!value) {
    return null
  }

  try {
    const url = new URL(value)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return null
    }

    return url.origin
  } catch {
    return null
  }
}

function uniqueOrigins(origins: Array<string | null>) {
  return Array.from(
    new Set(origins.filter((origin): origin is string => Boolean(origin))),
  )
}

export function getAppOrigin() {
  const configuredOrigin = toHttpOrigin(process.env.NEXT_PUBLIC_APP_URL?.trim())

  if (process.env.NEXT_PUBLIC_APP_URL && !configuredOrigin) {
    throw new Error('NEXT_PUBLIC_APP_URL must be an absolute http(s) URL')
  }

  return configuredOrigin ?? DEFAULT_APP_ORIGIN
}

/**
 * Vercel preview 部署自身的域名（Vercel 注入的系统变量，不带协议）。
 * 不放行的话，preview 上签发的 session 的 azp 是 preview 域名，
 * 会被只认 NEXT_PUBLIC_APP_URL 的 authorizedParties 拒掉 → 永远弹回 sign-in。
 * 只在 VERCEL_ENV=preview 时生效，生产不受影响。
 */
function getVercelPreviewOrigins() {
  if (process.env.VERCEL_ENV !== 'preview') return []
  return [process.env.VERCEL_URL, process.env.VERCEL_BRANCH_URL].map((host) =>
    host ? toHttpOrigin(`https://${host}`) : null,
  )
}

export function getClerkAllowedOrigins(extraOrigins: readonly string[] = []) {
  const localOrigins =
    process.env.NODE_ENV === 'development' ? LOCAL_APP_ORIGINS : []

  return uniqueOrigins([
    getAppOrigin(),
    ...getVercelPreviewOrigins(),
    ...localOrigins.map((origin) => toHttpOrigin(origin)),
    ...extraOrigins.map((origin) => toHttpOrigin(origin)),
  ])
}

/** API usage tracking defaults */
export const API_USAGE = {
  DEFAULT_REQUESTS_PER_GENERATION: 1,
} as const

/** Database pool defaults for Prisma v7 driver adapters */
export const DATABASE_POOL = {
  MAX_CONNECTIONS: 3,
  CONNECTION_TIMEOUT_MS: 15_000,
  IDLE_TIMEOUT_MS: 300_000,
} as const

/** Supported image size configurations */
export const IMAGE_SIZES = {
  '1:1': { width: 1024, height: 1024, label: '1:1 (Square)' },
  '16:9': { width: 1792, height: 1024, label: '16:9 (Landscape)' },
  '9:16': { width: 1024, height: 1792, label: '9:16 (Portrait)' },
  '4:3': { width: 1024, height: 768, label: '4:3 (Standard)' },
  '3:4': { width: 768, height: 1024, label: '3:4 (Tall)' },
} as const

/** Type for supported aspect ratios */
export type AspectRatio = keyof typeof IMAGE_SIZES

/**
 * 收窄一个来路不明的字符串到受支持的比例。
 *
 * ⚠ **守卫长在枚举旁边是有意的**：它从 `IMAGE_SIZES` 直接取键，所以往
 * `IMAGE_SIZES` 里加一个比例，所有调用点自动跟上。原来 `use-studio-replay-from-url`
 * 里那份私藏实现把五个比例又硬编码列了一遍 —— 加比例时它会静默不跟。
 *
 * 调用方：replay URL 参数、助手 `[[prompt]]` 块的 `aspectRatio`。两者的共同点是
 * **字符串来自应用外部**（用户手改的 URL / 模型自由生成的文本），不能假定合法。
 */
export function isAspectRatio(value: string): value is AspectRatio {
  return Object.hasOwn(IMAGE_SIZES, value)
}

/** Default aspect ratio */
export const DEFAULT_ASPECT_RATIO: AspectRatio = '1:1'

/** API endpoint paths */
export const API_ENDPOINTS = {
  DANBOORU_CATALOG: '/api/danbooru/catalog',
  DANBOORU_TAG_SUGGESTIONS: '/api/danbooru/tag-suggestions',
  DANBOORU_TAG_META: '/api/danbooru/tag-meta',
  DANBOORU_COOCCURRENCE: '/api/danbooru/cooccurrence',
  SEARCH_EXPAND: '/api/search/expand',
  DANBOORU_FAVORITES: '/api/danbooru/favorites',
  DANBOORU_IMAGE: '/api/danbooru/image',
  PROMPT_TAG_STACK: '/api/prompt-tags/stack',
  NOVELAI_TAG_SUGGESTIONS: '/api/novelai/tag-suggestions',
  /** Image generation */
  GENERATE: '/api/generate',

  /** Auth-gated asset download proxy */
  DOWNLOAD: '/api/download',

  /** Image listing (public gallery) */
  IMAGES: '/api/images',

  /** Sidebar counts for the /assets browser */
  ASSET_SECTION_COUNTS: '/api/assets/section-counts',

  /** 本月按模型的请求次数（`/settings/usage`）。 */
  USAGE_BY_MODEL: '/api/usage/by-model',

  /** Clerk webhook */
  CLERK_WEBHOOK: '/api/webhooks/clerk',

  /** User API keys management */
  API_KEYS: '/api/api-keys',

  /** Generation management */
  GENERATIONS: '/api/generations',

  /** Cancel one or more in-flight GenerationJob rows (image/video/audio/3D) */
  GENERATIONS_CANCEL: '/api/generations/cancel',

  /** Prompt enhancement */
  ENHANCE_PROMPT: '/api/prompt/enhance',
  /** 自然语言带到标签台时翻成 Danbooru 标签（照原意直译，不润色）。 */
  PROMPT_TO_TAGS: '/api/prompt/to-tags',

  /** Prompt feedback (AI coaching) */
  PROMPT_FEEDBACK: '/api/prompt/feedback',
  /** Prompt assistant (chat-based prompt generation) */
  PROMPT_ASSISTANT: '/api/prompt/assistant',
  /** 对话轮（mode:'general'）走这条 —— 逐字文本流，不是 JSON。 */
  PROMPT_ASSISTANT_STREAM: '/api/prompt/assistant/stream',
  /**
   * 一次检索的回看（`/api/research-run/{id}`）。
   * 当轮回执走响应头，不走这条 —— 这条只服务历史消息的懒加载。
   */
  RESEARCH_RUN: '/api/research-run',
  /** Read-only assistant conversation shares */
  ASSISTANT_SHARE: '/api/assistant/share',
  /** Node Studio Seedance prompt planning */
  SEEDANCE_PROMPT_PLAN: '/api/studio/seedance-prompt-plan',
  /** Persisted assistant chat transcripts (Node canvas + Studio) */
  ASSISTANT_CONVERSATION: '/api/assistant/conversation',
  /** Assistant persona — one per user, shared by all four workbench domains */
  ASSISTANT_PERSONA: '/api/assistant/persona',
  ASSISTANT_SPEAK: '/api/assistant/speak',
  /** 配音台（③）：她这副嗓子念过的台词（素材库里的音频）。 */
  VOICE_BENCH: '/api/voice-bench',
  VOICE_BENCH_REWRITE: '/api/voice-bench/rewrite',
  /** Custom AI avatar upload / removal (separate R2 leg from the account avatar) */
  ASSISTANT_PERSONA_AVATAR: '/api/assistant/persona/avatar',
  /** Standing project rules the assistant reads and records */
  ASSISTANT_RULES: '/api/assistant/rules',
  /** 撤销一条素材库写操作（v2 §10 四条工具共用的撤销入口）。 */
  ASSISTANT_ASSET_WRITE_REVERT: '/api/assistant/asset-writes/revert',
  /**
   * Context cards — account-level character / style / brand context the creator
   * can @-mention or pin to a workbench. Images live under `<id>/images`.
   */
  CONTEXT_CARDS: '/api/context-cards',
  /**
   * 助手记忆（56a）—— 一条 = 一行字。总览列表在 `/settings/assistant`；
   * 「全部清空」走 `<base>/clear`（⚠ 集合上的 DELETE 在路由工厂里是**按 id** 的
   * 那一支，没有 id 可给），单条的改 / 删走 `<base>/<id>`。
   */
  ASSISTANT_MEMORIES: '/api/assistant-memories',
  ASSISTANT_SKILLS: '/api/assistant-skills',
  /** Generation feedback (iterative refinement) */
  GENERATION_FEEDBACK: '/api/generation/feedback',

  /** Image editing (upscale, remove background) */
  IMAGE_EDIT: '/api/image/edit',
  /** 多框注释一次全改 */
  IMAGE_OBJECT_REPLACE: '/api/image/object-replace',
  IMAGE_EDIT_STREAM: '/api/image/edit-stream',
  /** Image inpainting */
  IMAGE_INPAINT: '/api/image/inpaint',

  /** Element extraction (text-guided cutout via lang-SAM) */
  IMAGE_EXTRACT: '/api/image/extract',

  /** Extracted-element asset library (saved cutouts users can reuse) */
  EXTRACTED_ELEMENTS: '/api/extracted-elements',

  /** Image transform (style / pose / background — Phase 1: style only) */

  /** Video generation */
  GENERATE_VIDEO: '/api/generate-video',

  /** Video generation status polling */
  GENERATE_VIDEO_STATUS: '/api/generate-video/status',

  /** 3D generation (image-to-3D) */
  GENERATE_3D: '/api/generate-3d',
  GENERATE_3D_STATUS: '/api/generate-3d/status',
  GENERATE_3D_CANCEL: '/api/generate-3d/cancel',

  /** Multi-view generation (reference-edit chain for 3D inputs) */
  GENERATE_MULTIVIEW: '/api/generate-multiview',
  GENERATE_MULTIVIEW_STATUS: '/api/generate-multiview/status',

  /** Import a remote/base64 image as a Generation row (JSON body) */
  UPLOAD_IMAGE: '/api/upload-image',

  /** Upload a local image file as a Generation row (multipart/form-data) */
  UPLOAD_IMAGE_FILE: '/api/upload-image/file',

  /** Prepare a browser-direct R2 image upload */
  UPLOAD_IMAGE_DIRECT: '/api/upload-image/direct',

  /** Complete a browser-direct R2 image upload and create its Generation row */
  UPLOAD_IMAGE_DIRECT_COMPLETE: '/api/upload-image/direct/complete',

  /** 「从图读串」：先拿一个临时直传地址，再读那张图的配方（读完即删，不进素材库） */
  IMAGE_RECIPE_PREPARE: '/api/studio/image-recipe/prepare',
  IMAGE_RECIPE_READ: '/api/studio/image-recipe',

  /** Prepare a browser-direct R2 video upload from the asset library */
  UPLOAD_VIDEO_DIRECT: '/api/upload-video/direct',

  /** Complete a browser-direct R2 video upload and create its Generation row */
  UPLOAD_VIDEO_DIRECT_COMPLETE: '/api/upload-video/direct/complete',

  /** Prepare a browser-direct R2 audio upload from the asset library */
  UPLOAD_AUDIO_DIRECT: '/api/upload-audio/direct',

  /** Complete a browser-direct R2 audio upload and create its Generation row */
  UPLOAD_AUDIO_DIRECT_COMPLETE: '/api/upload-audio/direct/complete',

  /** Upload a poster PNG for a MODEL_3D generation (client-rendered thumbnail) */
  GENERATION_POSTER: '/api/generations',

  /** Projects */
  PROJECTS: '/api/projects',

  /** Recipes */
  RECIPES: '/api/recipes',

  /** Public prompt-tag search over model-keyword LoRA trigger words */
  PROMPT_TAGS_MODEL_KEYWORD: '/api/prompt-tags/model-keyword',

  /** Voice Cards */
  VOICE_CARDS: '/api/voice-cards',
  VOICE_SAMPLE: '/api/voices/sample',

  /** Node Studio workflow projects */
  NODE_WORKFLOW_PROJECTS: '/api/node-workflow/projects',
  /** v3→v4 惰性升级的备份端点前缀（`/<projectId>/backup`）。 */
  STUDIO_NODE_WORKFLOW: '/api/studio/node-workflow',

  /** 外部 Claude 连本站的个人令牌（docs/references/mcp.md §3.1）。 */
  MCP: '/api/mcp',
  MCP_TOKENS: '/api/mcp/tokens',
  MCP_GENERATION_REQUESTS: '/api/mcp/generation-requests',

  /** Character Cards */
  CHARACTER_CARDS: '/api/character-cards',
  /** 角色总览「最近」：每位最近一件事（日记 / 改了自己 / 出门看到的），最多三位。 */
  CHARACTER_CARDS_RECENT: '/api/character-cards/recent',
  /** 角色的一套造型（角色④）：PUT 改 · DELETE 删；新建走 `CHARACTER_CARDS/<id>/looks`。 */
  CHARACTER_LOOKS: '/api/character-looks',
  /** 每个角色收的 LoRA（角色③）。 */
  CHARACTER_LORAS: '/api/character-loras',
  /** 导入酒馆卡（PNG / JSON，附录J ⑥） */
  CHARACTER_CARDS_IMPORT: '/api/character-cards/import',
  /** 她出门看到的一条（角色页右栏删见闻） */
  CHARACTER_FINDINGS: '/api/character-findings',
  CHARACTER_JOURNALS: '/api/character-journals',
  /** 她的一张表情包（拉黑 / 删） */
  CHARACTER_STICKERS: '/api/character-stickers',
  /** 导入酒馆卡第一步：签直传 R2 的地址 */
  CHARACTER_CARDS_IMPORT_UPLOADS: '/api/character-cards/import/uploads',
  /** 卡库：浏览器从 chub.ai 取来的一张卡建成角色卡（搜索由浏览器直接问 chub） */
  CHARACTER_CARDS_CHUB_IMPORT: '/api/character-cards/chub/import',

  /** Public model list (merged DB + hardcoded) */
  MODELS: '/api/models',

  /** Model health check */
  MODEL_HEALTH: '/api/models/health',

  /** System health (public pong + token-based provider refresh) */
  HEALTH: '/api/health',
  HEALTH_PROVIDERS: '/api/health/providers',

  /** Admin model management */
  ADMIN_MODELS: '/api/admin/models',

  /** 账号：注销（DELETE）与导出我的数据 */
  ACCOUNT: '/api/account',
  ACCOUNT_EXPORT: '/api/account/export',

  /** Creator Profile */
  USERS: '/api/users',
  USER_PROFILE: '/api/users/me/profile',
  AVATAR_SYNC: '/api/users/me/avatar-sync',
  UPLOAD_AVATAR: '/api/users/me/avatar',
  UPLOAD_BANNER: '/api/users/me/banner',

  /** Likes */
  LIKES: '/api/likes',

  /** Follows */
  FOLLOWS: '/api/follows',

  /** Composable Card System */

  /** Audio generation */
  GENERATE_AUDIO: '/api/generate-audio',

  /** Audio generation status polling */
  GENERATE_AUDIO_STATUS: '/api/generate-audio/status',

  /** Studio V2 */
  STUDIO_GENERATE: '/api/studio/generate',
  STUDIO_GENERATE_STATUS: '/api/studio/generate/status',
  STUDIO_SELECT_WINNER: '/api/studio/select-winner',
  /**
   * 工作台助手的**工具环**（操作员化 P1/P2）。出的是结构化事件流，不是文本流 ——
   * 与 `PROMPT_ASSISTANT_STREAM` 并存而不是替代它：那条流的载荷是文本增量。
   */
  STUDIO_ASSISTANT_OPERATOR: '/api/studio/assistant-operator',
  /** 停下一轮（回合托管：浏览器断开不再停，⏹ / 插话走这里落停止标记）。 */
  STUDIO_ASSISTANT_OPERATOR_STOP: '/api/studio/assistant-operator/stop',
  /** 这段会话有没有在跑的轮（回合托管：刷新回来先问一句）。 */
  STUDIO_ASSISTANT_OPERATOR_ACTIVE: '/api/studio/assistant-operator/active',
  /** 接回一轮：后面接 `/<turnId>?after=N`，补放日志并接着推。 */
  STUDIO_ASSISTANT_OPERATOR_TURNS: '/api/studio/assistant-operator/turns',
  /** 左边列表那几段对话的封面 / 进度圈 / 小点（第 9f 步 9f-3）。 */
  STUDIO_CONVERSATION_ACTIVITY: '/api/studio/conversation-activity',
  /** 助手输入框 `@` 的素材库检索（多字段 + 文件夹下钻，只读）。 */
  ASSISTANT_MENTIONS: '/api/assistant/mentions',
  /** 按地址查参考位在库里叫什么（参考位带真名）。 */
  ASSISTANT_MENTIONS_LOOKUP: '/api/assistant/mentions/lookup',
  /**
   * 联网搜图的**确认转存**（P3-B 腿 B）。搜索只出预览候选，用户点选一张才走这条
   * 路由把它转进 R2 —— ⛔ 助手的工具环里没有任何一条工具能调到它。
   */
  STUDIO_WEB_IMAGE_IMPORT: '/api/studio/web-image-import',
  GENERATION_PLAN: '/api/generation/plan',
  GENERATION_COMPILE: '/api/generation/compile',
  GENERATION_EVALUATE: '/api/generation/evaluate',
  CIVITAI_TOKEN: '/api/civitai-token',

  /** LoRA Training */
  LORA_TRAINING: '/api/lora-training',
  /** Presign one browser-direct R2 PUT for a LoRA training image */
  LORA_TRAINING_UPLOADS: '/api/lora-training/uploads',
  /** Verify a training image the browser PUT straight to R2 */
  LORA_TRAINING_UPLOADS_COMPLETE: '/api/lora-training/uploads/complete',

  /** LoRA Asset library (curated + user-trained) */
  LORA_ASSETS: '/api/lora-assets',
  /** Public Civitai LoRA browser */
  LORA_ASSETS_CIVITAI: '/api/lora-assets/civitai',
  /** Public Hugging Face LoRA browser/import source */
  LORA_ASSETS_HUGGINGFACE: '/api/lora-assets/huggingface',
  /** README showcase images for one HF repo — library cover progressive
   *  enhancement (2026-07-18 方案 B), lazily fetched client-side */
  LORA_ASSETS_HUGGINGFACE_SHOWCASE: '/api/lora-assets/huggingface/showcase',
  /** Redirect a Civitai model version download id to its concrete model page */
  LORA_ASSETS_CIVITAI_SOURCE: '/api/lora-assets/civitai/source',
  /** Mine real activation prompts from /api/v1/images for a Civitai LoRA */
  LORA_ASSETS_CIVITAI_MINED_PROMPTS: '/api/lora-assets/civitai/mined-prompts',
  LORA_ASSETS_CIVITAI_DESCRIPTION: '/api/lora-assets/civitai/description',
  /** Civitai Creator Controls：这把 LoRA 的权重能不能被下走（挂载前的闸） */
  LORA_ASSETS_CIVITAI_DOWNLOAD_POLICY:
    '/api/lora-assets/civitai/download-policy',
  RUNNER_USAGE: '/api/runner/usage',
  /** Resolve a recipe's extra-LoRA reference (hash / versionId) to a mountable item */
  LORA_ASSETS_CIVITAI_RESOLVE: '/api/lora-assets/civitai/resolve',
  /** Resolve a style-code share-link → LoraAsset */
  LORA_ASSET_BY_CODE: '/api/lora-assets/by-code',
  /** Import an external (Civitai/Hugging Face) LoRA into the viewer's favorites */
  LORA_ASSETS_FAVORITE: '/api/lora-assets/favorite',
  /** Presign one browser-direct R2 PUT for a local .safetensors LoRA weight */
  LORA_ASSETS_UPLOAD: '/api/lora-assets/upload',
  /** Verify an uploaded .safetensors header in R2 and register it as a LoraAsset */
  LORA_ASSETS_UPLOAD_COMPLETE: '/api/lora-assets/upload/complete',

  /** "Use this image" payload — style codes (and later prompt/seed/model) */
  GENERATIONS_BASE: '/api/generations',
} as const

/**
 * Temporary provider asset CDN hosts that the auth-gated download proxy may
 * fetch before an edited result is persisted into R2. Keep this list narrow:
 * arbitrary public URLs must not become downloadable through our proxy.
 */
export const DOWNLOAD_PROXY_ALLOWED_PROVIDER_HOST_SUFFIXES = [
  'fal.media',
  'replicate.delivery',
] as const

/**
 * Lifetime of the presigned R2 GET URL `/api/download` hands back for our own
 * objects. The browser follows it immediately, so keep the window tight —
 * long enough to survive a slow click-to-navigate, short enough that a URL
 * leaking out of history/logs is worthless.
 */
export const DOWNLOAD_URL_TTL_SECONDS = 300

/** Client-side API request guardrails */
export const CLIENT_API = {
  ACTION_TIMEOUT_MS: 15_000,
} as const

/** LoRA Training configuration */
export const LORA_TRAINING = {
  MIN_IMAGES: 5,
  MAX_IMAGES: 50,
  MAX_PER_USER: 10,
  POLL_INTERVAL_MS: 5000,
  TIMEOUT_MS: 600_000,
  RECOMMENDED_MIN: 15,
  RECOMMENDED_MAX: 30,
  ESTIMATED_COST_USD: '$1.20',
  ESTIMATED_TIME_MIN: 18,
  MOBILE_SNAP_POINTS: [0.4, 0.95] as readonly number[],
  NAME_MAX_LENGTH: 100,
  TRIGGER_MAX_LENGTH: 50,
} as const

/** Project configuration */
export const PROJECT = {
  NAME_MAX_LENGTH: 60,
  DESCRIPTION_MAX_LENGTH: 500,
  /** Default project name for new users */
  DEFAULT_PROJECT_NAME: 'Default',
  /** Max projects per user */
  MAX_PROJECTS_PER_USER: 50,
  /** History panel page size */
  HISTORY_PAGE_SIZE: 20,
} as const

/** Creator profile configuration */
export const PROFILE = {
  USERNAME_MIN_LENGTH: 3,
  USERNAME_MAX_LENGTH: 30,
  USERNAME_PATTERN: /^[a-zA-Z][a-zA-Z0-9-]*$/ as RegExp,
  BIO_MAX_LENGTH: 200,
  DISPLAY_NAME_MAX_LENGTH: 50,
  /** Images per page on public profile Polaroid grid */
  POLAROID_PAGE_SIZE: 15,
  /** Max rotation degrees for Polaroid scatter */
  POLAROID_MAX_ROTATION: 15,
  /** Max random offset in px for Polaroid scatter */
  POLAROID_MAX_OFFSET: 8,
  /** Reduced rotation range for 1-3 images */
  POLAROID_FEW_ROTATION: 8,
  /** Polaroid card border color (design system) */
  POLAROID_BORDER_COLOR: '#e8e6dc',
  /** Avatar/banner upload limits */
  AVATAR_MAX_SIZE_BYTES: 5 * 1024 * 1024, // 5 MB
  BANNER_MAX_SIZE_BYTES: 10 * 1024 * 1024, // 10 MB
  SUPPORTED_IMAGE_TYPES: [
    'image/jpeg',
    'image/png',
    'image/webp',
  ] as readonly string[],
  /** Reserved usernames that cannot be claimed */
  RESERVED_USERNAMES: [
    'admin',
    'api',
    'settings',
    'profile',
    'u',
    // `/u/me` 是「我的主页」这条导航项的静态地址（app-shell.md §8）。静态段
    // 优先于同级的 `[username]`，所以这个名字必须占住：被人注册走的话，那个人
    // 就再也打不开自己的主页了。
    'me',
    'gallery',
    'studio',
    'feed',
    'explore',
    'search',
    'help',
    'about',
    'terms',
    'privacy',
    'login',
    'signup',
    'register',
  ] as readonly string[],
} as const

/**
 * 提示词类文本的**防滥用护栏**（字符），⚠ 不是产品上限。
 *
 * owner 2026-09-27：提示词不设我们自己定的字数上限。真实上限只有模型声明的
 * `maxPromptChars`（厂商硬上限，提前拦）；这个数只挡异常大的请求 —— 与最宽的
 * 厂商上限（H3 Max Turbo 50000）对齐。⛔ 别把它印到 UI 上当能力承诺。
 */
export const PROMPT_TEXT_GUARD_MAX_CHARS = 50_000

/** Prompt enhancement configuration */
export const PROMPT_ENHANCE = {
  STYLES: ['detailed', 'artistic', 'photorealistic', 'anime', 'lora'] as const,
} as const

export type PromptEnhanceStyle = (typeof PROMPT_ENHANCE.STYLES)[number]

/** External AI provider endpoints */
export const AI_PROVIDER_ENDPOINTS = {
  HUGGINGFACE: 'https://router.huggingface.co/hf-inference/models',
  GEMINI: 'https://generativelanguage.googleapis.com/v1beta/models',
  /**
   * Interactions API — the surface Gemini Omni video models run on. It sits
   * beside `/models`, not under it, so it cannot be derived from GEMINI above.
   */
  GEMINI_INTERACTIONS:
    'https://generativelanguage.googleapis.com/v1beta/interactions',
  /** Files API — where `delivery: 'uri'` video output lands. */
  GEMINI_FILES: 'https://generativelanguage.googleapis.com/v1beta/files',
  /** Resumable upload entry used by Gemini video understanding. */
  GEMINI_FILES_UPLOAD:
    'https://generativelanguage.googleapis.com/upload/v1beta/files',
  OPENAI: 'https://api.openai.com/v1/images',
  OPENAI_CHAT: 'https://api.openai.com/v1',
  DEEPSEEK: 'https://api.deepseek.com',
  /**
   * xAI (Grok) — text-only route. Officially "full compatibility with the
   * OpenAI REST API", so this base URL feeds the same buildOpenAiChatRequest
   * path DeepSeek uses. `/v1` is part of the base URL in xAI's own SDK
   * examples (https://docs.x.ai/docs/guides/chat), not appended by us.
   */
  XAI: 'https://api.x.ai/v1',
  FAL: 'https://fal.run',
  FAL_QUEUE: 'https://queue.fal.run',
  RUNWAY: 'https://api.dev.runwayml.com/v1',
  REPLICATE: 'https://api.replicate.com/v1',
  NOVELAI: 'https://image.novelai.net',
  PIXAI: 'https://api.pixai.art',
  IDEOGRAM: 'https://api.ideogram.ai',
  VOLCENGINE: 'https://ark.cn-beijing.volces.com/api/v3',
  BYTEPLUS: 'https://ark.ap-southeast.bytepluses.com/api/v3',
  FISH_AUDIO: 'https://api.fish.audio',
  FISH_AUDIO_ASSETS: 'https://public-platform.r2.fish.audio',
  HYPER3D: 'https://api.hyper3d.com',
  ELEVENLABS: 'https://api.elevenlabs.io',
  // MiniMax (Hailuo) video — 国际站. Async video面: POST `/video_generation`
  // → task_id, GET `/query/video_generation/{id}` → task.content.url.
  // ⚠ 国内站与国际站是**完全分开的两套**：不同域名（minimaxi.com 多一个 i）、
  // 分别注册的账号、**key 不通用**（跨用被拒），服务区域按下单平台决定。
  // 因此两条线各占一个 adapterType，各存各的 key。
  MINIMAX: 'https://api.minimax.io/v2',
  MINIMAX_CN: 'https://api.minimaxi.com/v2',
  KLING: 'https://api-singapore.klingai.com',
  // Sand AI (MAGI-2) — official Volcengine Ark-compatible endpoints.
  // Global (`api.sand.ai`, $0.08/s) and China (`api.sandai.cn`, ¥0.5/s) use the
  // same protocol and model ID (`magi-2`), but accounts & keys are separate.
  // Dedicated adapter & builder: must omit `watermark` (400 if present) and
  // poll at >=10s (20 req / 60s org-wide GET limit).
  SAND_AI: 'https://api.sand.ai/compatible/ark/api/v3',
  SAND_AI_CN: 'https://api.sandai.cn/compatible/ark/api/v3',
  // Anthropic Messages API. `llmTextCompletion`'s anthropic branch appends
  // `/messages` — headers are `x-api-key` + `anthropic-version`, not Bearer.
  ANTHROPIC: 'https://api.anthropic.com/v1',
  // Comfy Runner on Modal — informational only: the execution worker reads the
  // real URL from its `RUNNER_MODAL_URL` var (`/run`, `/status/{id}`,
  // `/cancel/{id}`). See docs/references/domains/runner.md.
  RUNNER_MODAL: 'https://xiuruisu--pixelvault-runner-api.modal.run',
} as const

/**
 * Cloudflare AI Gateway 上每家 LLM 的路径段（owner 2026-10-07 接入，为了留得住每一次
 * 请求的日志、限流与重试——Vercel Hobby 的运行日志只留 1 小时）。
 *
 * `prefix` = 官方默认地址里被网关替换掉的那一段：`{prefix}/rest` → `{gateway}/{path}/rest`。
 * 用户 key 照常透传；⚠ 只改写官方默认地址，用户自配的 baseUrl 原样直连。
 * https://developers.cloudflare.com/ai-gateway/usage/providers/（2026-10-07 核）
 */
export const AI_GATEWAY_PROVIDER_ROUTES = [
  {
    prefix: 'https://generativelanguage.googleapis.com',
    path: 'google-ai-studio',
  },
  { prefix: 'https://api.openai.com/v1', path: 'openai' },
  { prefix: 'https://api.anthropic.com', path: 'anthropic' },
  { prefix: 'https://api.deepseek.com', path: 'deepseek' },
  // ⚠ 网关上 Grok 的路径要保留 /v1（`…/grok/v1/chat/completions`），OpenAI 则不带。
  { prefix: 'https://api.x.ai', path: 'grok' },
] as const

/** Anthropic direct API contract shared by generation and key verification. */
export const ANTHROPIC_API = {
  VERSION: '2023-06-01',
  MESSAGES_PATH: '/messages',
  /**
   * 服务端网搜工具版本，**全仓一个**：助手主循环（`features/assistant/models.ts` 的
   * `webSearch_20260209`）与单独联网调用（`llm-web-search.ts`）同版，有测试锁住。
   * 官方 web-search-tool 文档：Opus 5.6 / Sonnet 5.6 / Fable / Haiku 5.5 都支持；
   * `20260209` 起默认「写代码先筛结果」（dynamic filtering）。
   */
  WEB_SEARCH_TOOL_TYPE: 'web_search_20260209',
  /**
   * 单独联网调用关掉动态过滤、直接搜（文档：「To call web search directly, without dynamic
   * filtering, set `allowed_callers: ["direct"]`」）。理由：2026-10-10 一次性查事实的对比里，
   * 过滤代码报错、重试把次数用光，8 题只答对 3 题；直接搜同题 10–13 秒答对。
   * 主循环是多步搜、读网页的长任务，保留动态过滤（文档：「reduces token use on search-heavy requests」）。
   */
  WEB_SEARCH_DIRECT_CALLERS: ['direct'],
  MODELS_PATH: '/models',
  /**
   * Beta header that unlocks `fallbacks: 'default'` on `/messages`. Claude
   * Fable 5.2 runs safety classifiers that can decline a request (HTTP 200 +
   * `stop_reason: 'refusal'`); with this header the API re-runs a declined
   * request on an Opus-tier model server-side instead of stopping. The
   * `'default'` scalar form needs exactly this header value — the array form
   * uses a different (earlier-dated) one; do not "correct" the date.
   */
  SERVER_SIDE_FALLBACK_BETA: 'server-side-fallback-2026-07-01',
  /** `stop_reason` value the classifiers return when they decline a request. */
  REFUSAL_STOP_REASON: 'refusal',
  /**
   * 后台缓冲调用什么时候给系统提示打缓存断点（11-18）。官方 prompt-caching：5 分钟缓存写入按
   * 基础输入价的 1.25 倍计，命中 0.05–0.1 倍；「Shorter prompts cannot be cached, even if marked」
   * —— 一次性的调用打了断点只多付 25%，太短的打了也白打。所以只给**同一段系统提示几分钟内会
   * 重发**的用途打，且系统提示要够长。
   */
  PROMPT_CACHE: {
    /**
     * 同一段系统提示会在几分钟内重发的 `LlmTextInput.purpose`：
     * `assistant` = 助手的规划 / 出门 / 收尾，一轮里同一段系统提示发好几次；
     * `character-chat-mood` = 聊天里每一句都先想一步；`prompt-enhance` = 高频短调用（见 llm-capability）。
     */
    REPEATED_PURPOSES: ['assistant', 'character-chat-mood', 'prompt-enhance'],
    /**
     * 文档最低可缓存长度：Opus 5.6 / Sonnet 5.6 / Fable 5.x / Haiku 5.5 都是 512 tokens。按字符粗估
     * （英文约 4 字符 / token，中文约 1 字符 / token），2048 字符保证英文也够 512。
     */
    MIN_SYSTEM_CHARS: 2_048,
  },
} as const

/**
 * DeepSeek 的 **Anthropic 兼容入口**（2026-10-14）。chat 那条路没有联网；这个入口的
 * 字段表把 `server_tool_use` / `web_search_tool_result` 标为支持，自带联网走这里。
 * 拼在 DeepSeek 根地址后面（去掉 `/v1`）。https://api-docs.deepseek.com/guides/anthropic_api
 */
export const DEEPSEEK_ANTHROPIC_API = {
  MESSAGES_PATH: '/anthropic/v1/messages',
  /**
   * DeepSeek 自己的联网工具（11-18 照 https://api-docs.deepseek.com/guides/web_tools 改）：
   * `type` 与 `name` 都是 `deepseek_web_search`，⛔ 不是 Claude 的 `web_search_*`。
   * ⚠ 文档错误表：「other tools cannot be used together with `deepseek_web_search`…」——
   *   所以只用在单独的联网调用上，⛔ 不挂到带自家工具的助手主循环。
   * ⚠ 文档没写 `max_uses`，且 `allowed_domains` / `blocked_domains` / `user_location` 会被拒。
   */
  WEB_SEARCH_TOOL: 'deepseek_web_search',
} as const

/** xAI（Grok）请求上的固定约定（11-18 照 docs.x.ai）。 */
export const XAI_API = {
  /**
   * Chat Completions 的缓存路由头（prompt-caching「Maximizing cache hits」：「Set
   * `x-grok-conv-id` (Chat Completions API)」）。Responses 用 body 的 `prompt_cache_key`。
   */
  CONVERSATION_ID_HEADER: 'x-grok-conv-id',
  /** 看图只收这两种（image-understanding：「Supported image file types: jpg/jpeg or png」）。 */
  IMAGE_MEDIA_TYPES: ['image/jpeg', 'image/png'],
} as const

export const LLM_TEXT_MODEL_IDS = {
  // Gemini: 3.1-flash-lite retired 2026-08-23 — official shutdown 2027-05-07
  // (deprecations page), replaced by 3.5-flash-lite. 3.8-flash is the current
  // Flash flagship (promo pricing through 2026-12-31, doubles 2027-01-01).
  GEMINI_3_5_FLASH_LITE: 'gemini-3.5-flash-lite',
  GEMINI_3_8_FLASH: 'gemini-3.8-flash',
  // 均作可选档，⛔ 不改 Gemini 默认（默认仍是 3.8 Flash）：
  // Helium（2026-12-18，接替 Hydrogen；id 里没有 4）$1.50/$7.50，有免费档，思考 minimal–xhigh；
  // Neon $3/$15；Carbon $4/$20（Argon 2026-12-15 下线并入 Carbon）。
  GEMINI_HELIUM: 'gemini-helium',
  GEMINI_4_NEON: 'gemini-4-neon',
  GEMINI_4_CARBON: 'gemini-4-carbon',
  // GPT-6.3 Astra（2026-12-11，$8/$40）与 GPT-6.2 Sol（2026-11-17，$2/$10）：
  // 1.05M 上下文 / 128K 输出；带思考档调工具走 Responses API。
  OPENAI_GPT_6_3_ASTRA: 'gpt-6.3-astra',
  OPENAI_GPT_6_2_SOL: 'gpt-6.2-sol',
  // 2026-10-26 发布：快、省的看图 / 写作档，$1/$5 per MTok，1.05M 上下文，128K 输出。
  OPENAI_GPT_6_1_TERRA: 'gpt-6.1-terra',
  OPENAI_GPT_6_LUNA: 'gpt-6-luna',
  DEEPSEEK_V4_PRO: 'deepseek-v4-pro',
  // DeepSeek's vision tier. 2026-09-17: the official model list retired
  // `deepseek-v4-flash` / `deepseek-v4-flash-vision-exp` (the legacy names
  // still resolve, but to DeepSeek-V4.1-Flash) — `deepseek-flash` is the
  // current id: 1M context, 384K max output, vision ✓, $0.15/$0.6 per MTok
  // off-peak ($0.3/$1.2 peak), cache hits $0.003–0.006.
  DEEPSEEK_FLASH: 'deepseek-flash',
  // Opus 5.6 $4/$20、Sonnet 5.6 $2/$10。两者思考关不掉、默认档 medium；Opus 5.6 与 Fable 一样
  // 要求 key 所在组织开 30 天数据保留。
  CLAUDE_OPUS_5_6: 'claude-opus-5-6',
  CLAUDE_SONNET_5_6: 'claude-sonnet-5-6',
  CLAUDE_FABLE_5_2: 'claude-fable-5-2',
  // 2026-10-07 发布：$0.10/$0.50 per MTok（≤100K 提示），Sonnet 5.6 的二十分之一。
  CLAUDE_HAIKU_5_5: 'claude-haiku-5-5',
  XAI_GROK_4_7: 'grok-4.7',
} as const

export type LlmTextModelId =
  (typeof LLM_TEXT_MODEL_IDS)[keyof typeof LLM_TEXT_MODEL_IDS]

/**
 * 换下来的型号 → 接班的那一个。助手设置、出门记录里还存着旧 id，读到时按接班的算 ——
 * ⛔ 不让点名选过型号的人悄悄退回「自动」。
 */
export const LLM_TEXT_MODEL_SUCCESSORS: Readonly<
  Record<string, LlmTextModelId>
> = {
  'claude-opus-5-5': LLM_TEXT_MODEL_IDS.CLAUDE_OPUS_5_6,
  'claude-sonnet-5-5': LLM_TEXT_MODEL_IDS.CLAUDE_SONNET_5_6,
  'gpt-6.2-astra': LLM_TEXT_MODEL_IDS.OPENAI_GPT_6_3_ASTRA,
  'gemini-4-hydrogen': LLM_TEXT_MODEL_IDS.GEMINI_HELIUM,
  'gemini-4-argon': LLM_TEXT_MODEL_IDS.GEMINI_4_CARBON,
}

/**
 * 思考模型显式预算的**统一地板**（11-18）。各家文档都把思考算进输出上限：Gemini「maxOutputTokens
 * … including thought tokens」、DeepSeek 开思考时默认 64K、Claude adaptive 与回答共用 `max_tokens`。
 * 调用方给的小数（400 / 1024 / 2400）是「回答大概多长」，不是硬上限 —— 原样当上限，思考先把它吃光，
 * 回答被截断、JSON 静默解析失败。上限不是花费：短回答照样只按实际 token 计费。
 */
const LLM_THINKING_OUTPUT_FLOOR = 16_000

export const LLM_TEXT_DEFAULT_MAX_TOKENS = {
  DEFAULT: 1024,
  THINKING_FLOOR: LLM_THINKING_OUTPUT_FLOOR,
  // OpenAI 推理模型单独更高：reasoning 指南「OpenAI recommends reserving at least 25,000 tokens
  // for reasoning and outputs」（11-18；之前的 4096 不到建议值的六分之一）。
  OPENAI_REASONING: 25_000,
  // Anthropic's Messages API requires `max_tokens` on every request — there
  // is no "omit for provider-managed" option like OpenAI/DeepSeek/Qwen. This
  // is both the provider-managed ceiling and the *floor* for explicit
  // budgets: the supported Claude models use adaptive thinking by default,
  // and `max_tokens` caps thinking + answer together, so a caller budget
  // sized for a non-thinking adapter (the 1024 default) could be spent
  // entirely on reasoning and truncate the reply. It is a cap, not spend.
  ANTHROPIC: LLM_THINKING_OUTPUT_FLOOR,
  // Streaming Claude requests (today only the assistant kernel's AI SDK call,
  // via `ASSISTANT_V3_MAX_OUTPUT_TOKENS.anthropic`) get the wide ceiling: Sonnet 5.6 / Opus 5.6 /
  // Fable 5.2 output up to 128K and streaming has no HTTP-timeout reason to
  // stay low. 16K was cutting operator turns off mid-JSON once adaptive
  // thinking ran long (2026-10-07 production `ASSISTANT_OUTPUT_TRUNCATED`).
  ANTHROPIC_STREAM: 64_000,
  // grok-4.7 reasoning cannot be disabled and defaults to high. Official
  // Chat Completions uses `max_completion_tokens` for *visible* output
  // only (default 128k when omitted). Deprecated `max_tokens` must not be
  // sent — if still honored as a total cap, a 1024-sized budget is spent
  // on reasoning and the assistant never emits a reply. This floor is the
  // explicit-budget default; official "low" effort is the latency-sensitive
  // agentic / tool-calling tier.
  XAI: LLM_THINKING_OUTPUT_FLOOR,
} as const

/**
 * LLM 文本请求的超时。**在函数被平台杀掉之前自己失败**，是这两个数存在的
 * 全部理由 —— 没有它们时 provider 挂住只能等 Vercel 的
 * `Vercel Runtime Timeout Error`，那条路径回给客户端的是 504，不带任何
 * 可诊断的信息（2026-08-24 生产实证：Grok 助手轮跑满 60s 被杀）。
 */
export const LLM_TEXT_TIMEOUTS_MS = {
  /**
   * 缓冲补全一整次请求（含读完响应体）在**路由外**（脚本 / 测试 / 工作流）的上限。
   * 路由里不看它：按这次请求剩下的时间等（`lib/request-deadline.ts`），减去
   * `DEADLINE_MARGIN` 留给收尾与回错（owner 11-05：能避免的超时尽量避免）。
   */
  COMPLETION: 120_000,
  /** 赶在平台杀函数之前停下、写日志、把带原因的错误回给界面所需的余量。 */
  DEADLINE_MARGIN: 8_000,
  /** 剩下的时间不足这么多就不再发起 / 重发（发出去也必然被平台杀掉）。 */
  MIN_ATTEMPT: 5_000,
  // ⛔ 旧的 `STREAM_HEADERS`（流式「多久没分片」就掐）11-05 已随自写流式通道一起删：
  //    推理模型想的时候本来就可以很久一个字节都没有。助手对话走 AI SDK，不设静默时限。
} as const

/**
 * LLM 文本层的统一重发（o-llm，docs/design/llm.md §4）：入口 `llm-text.service`
 * 一处管全部 21 个调用方，⛔ 调用方不再各自包传输层重试。
 *
 * 只在**同一家、同一把 key、同一型号**上原样重发一次（owner 2026-10-15：不换一家）。
 */
export const LLM_TEXT_RETRY = {
  /** 含第一次。2 = 最多重发一次。 */
  MAX_ATTEMPTS: 2,
  /** 503 / 529 / 5xx：provider 自己说忙，稍等就常好。 */
  TRANSIENT_DELAY_MS: 1_500,
  /** 429：限流窗口一般按秒算，多等一会儿。 */
  RATE_LIMITED_DELAY_MS: 3_000,
  /** 连接被掐（ECONNRESET / fetch failed）：多半是一次性的，马上重发。 */
  NETWORK_DELAY_MS: 500,
  /**
   * **路由外**第一次失败来得比这慢就不重发。路由里改按这次请求剩下的时间判
   * （`llm-text.service.ts` 的 `retryDelayFor`）：还够再跑一次就重发，不够就不发——
   * 发出去也只会被平台杀成不带信息的 504。超时（`PROVIDER_TIMEOUT`）一律不重发。
   */
  MAX_FAILED_ATTEMPT_MS: 20_000,
} as const

export const RUNWAY_API = {
  VERSION: '2024-11-06',
  IMAGE_TO_VIDEO_PATH: '/image_to_video',
  TASKS_PATH: '/tasks',
  PROBE_TASK_ID: '00000000-0000-4000-8000-000000000000',
} as const

/** Video generation configuration */
export const VIDEO_GENERATION = {
  /**
   * 线级**上限**，不是「某个模型的档位」——真正的逐档校验在
   * `video-generation-validation.service.ts`（按 `supportedDurations` 精确比对，
   * 不合法直接 400），worker 的各家 builder 还会各自再夹一次。这里只负责挡住
   * 明显离谱的数字，所以取全目录里的最大值：可灵 4.5 Preview 的 45 秒。
   *
   * ⚠ 曾写死 15（Seedance 2.0 的上限）。2.5 GA 之后能力表给到 30、UI 滑条也能
   * 选到 30，但请求走到这条 Zod 就被 400 挡下 —— 卡在 15 等于让 2.5 的卖点发不
   * 出去。收窄它之前先确认目录里没有更长的模型。
   */
  MAX_DURATION: 45,
  DEFAULT_DURATION: 5,
  DURATION_OPTIONS: [3, 5, 10] as const,
  POLL_INTERVAL_MS: 3000,
  MAX_POLL_ATTEMPTS: 200,
  DEFAULT_ASPECT_RATIO: '16:9' as const,
} as const

/** Audio generation configuration */
export const AUDIO_GENERATION = {
  DEFAULT_FORMAT: 'mp3' as const,
  DEFAULT_SAMPLE_RATE: 44100,
  DEFAULT_SPEED: 1.0,
  MAX_TEXT_LENGTH: 5000,
  POLL_INTERVAL_MS: 2000,
  // The worker waits on audio providers for up to EXECUTION_WORKER.DEFAULT_TIMEOUT_MS
  // (600s; fal queue audio polls 200 × 3s) before it sends a terminal callback. The
  // poll window must out-wait that plus a margin, or the UI gives up while the worker
  // is still working. 330 × 2s = 660s (same window as IMAGE_GENERATION). Running out
  // anyway is NOT a provider timeout — the callers re-check the job status once and
  // show "still processing" if it is still running.
  MAX_POLL_ATTEMPTS: 330,
} as const

/** Image generation (async via execution worker) configuration */
export const IMAGE_GENERATION = {
  POLL_INTERVAL_MS: 2000,
  // The worker runs up to EXECUTION_WORKER.DEFAULT_TIMEOUT_MS (600s) before it
  // sends a terminal callback. The poll window must out-wait that plus a margin
  // for the callback + R2 finalize roundtrip, or the UI declares failure while
  // the worker is still working and the image silently lands in the gallery.
  // gpt-image-2 multi-reference edits routinely take 2-3 min. 330 × 2s = 660s.
  MAX_POLL_ATTEMPTS: 330,
} as const

/**
 * Shared resilience knobs for the async generation status pollers
 * (image / video / audio). A status-endpoint blip — a thrown fetch or a
 * non-success envelope — is transient, not terminal: the poller backs off and
 * retries instead of abandoning a still-running job on the first hiccup. Only
 * after TRANSIENT_TOLERANCE *consecutive* transient failures does it give up to
 * a `pending` outcome, which the caller persists by jobId for later
 * reconciliation rather than dropping the in-flight result.
 */
export const GENERATION_POLL = {
  /** Consecutive transient status failures tolerated before bailing to pending. */
  TRANSIENT_TOLERANCE: 4,
  /** First transient-retry backoff; doubles on each consecutive failure. */
  BACKOFF_BASE_MS: 1000,
  /** Upper bound for the exponential transient-retry backoff. */
  BACKOFF_MAX_MS: 15_000,
  /** 工作台没有画布那样的补查兜底：断网一分钟以内不改口，之后才说「还在后台生成」。 */
  BENCH_TRANSIENT_TOLERANCE: 8,
  /** 任务跑得越久问得越疏：头 20 秒按各模态自己的间隔，到 1 分钟每 4 秒，之后每 8 秒。 */
  FAST_UNTIL_MS: 20_000,
  MEDIUM_UNTIL_MS: 60_000,
  MEDIUM_INTERVAL_MS: 4_000,
  SLOW_INTERVAL_MS: 8_000,
  /** 问得太勤被限流（429）：等这么久再问，不算失败。 */
  RATE_LIMITED_WAIT_MS: 15_000,
  /** 前台那一圈已经不盯了还要跟着的：画布补查、超过等待窗口的、页面在后台但要发完成通知的。 */
  UNATTENDED_INTERVAL_MS: 15_000,
  /** 超过等待窗口后最多再跟这么久：服务端对没有回音的任务 1 小时就会判定，⛔ 卡片不会永远转。 */
  UNATTENDED_WINDOW_MS: 2 * 60 * 60 * 1000,
} as const

/** Health check configuration */
export const HEALTH_CHECK = {
  CACHE_TTL_MS: 300_000,
  TIMEOUT_MS: 10_000,
} as const

/**
 * Public-beta resource guardrails for platform-funded generation.
 *
 * `MAX_ACTIVE_JOBS_PER_USER` only gates requests where the platform is
 * actually paying (its own API key) — see the `isPlatformFunded` field on
 * `CreateGenerationJobInput` in
 * `usage.service.ts`. A user generating with their own bound API key costs
 * the platform nothing and is intentionally not limited by this constant
 * (still subject to whatever rate limit the provider itself enforces).
 * 2026-07-28 owner call: "平台限制到 4 把。自己的 api 不做限制" — raised the
 * platform cap 2 → 4 and scoped it off the BYOK path.
 *
 * `PLATFORM_GENERATION_ENABLED` is intentionally runtime configuration rather
 * than a build-time feature flag. Production fails closed when it is missing;
 * local/test environments remain enabled unless explicitly set to `false`.
 */
export const PLATFORM_GENERATION_GUARD = {
  MAX_ACTIVE_JOBS_PER_USER: 4,
  ACTIVE_JOB_STATUSES: ['QUEUED', 'RUNNING'] as const,
  /**
   * 并发闸只数这个时长以内创建的活跃 job。
   *
   * 派发出去的任务全靠回调/轮询才会落到终态；回调丢了（Worker 未部署、dev
   * 重启、provider 静默丢弃）那条 job 就永远停在 RUNNING，永久占掉一个并发位。
   * 2026-07-26 就是这么被顶死的：某账号挂着 15 条 3–5 月的僵尸 job，闸上限是
   * 2，所有出图请求一律 429，而且自己不会恢复。
   *
   * 加年龄上限让闸自愈：超过这个时长还没落终态的 job 不再挡新任务。这不是
   * 「把它判成失败」——行还是 RUNNING，等真回调来了照样能正常收尾；只是不再
   * 让一条僵尸永久扣住配额。90 分钟高于最慢的正常任务（出图排队 25 分钟 + 限流
   * 重排 + 出图 10 分钟），也高于 `EXECUTION_SWEEPER.STALE_JOB_THRESHOLD_MS` 的判死线。
   */
  ACTIVE_JOB_MAX_AGE_MS: 90 * 60 * 1000,
} as const

/**
 * 画布多选运行同时最多跑几张卡（`lib/node-selection-run.ts`）。
 *
 * 取服务端平台掏钱时的并发闸同一个数：一次框十张、一把全发，超出的那几张在服务端
 * 只会变成一排 429。⚠ 这是**卡数**：一张卡出 N 张图时是 N 个请求（见
 * `planV4Generation` 的 `count`），服务端那道闸仍是最终判据。
 */
export const CANVAS_SELECTION_RUN_MAX_CONCURRENT_NODES =
  PLATFORM_GENERATION_GUARD.MAX_ACTIVE_JOBS_PER_USER

/**
 * 失控速率闸：拦「反复自动发起生成」的死循环/bug（2026-07-28 owner：「死循环还是
 * 要做一个闸门」）。和上面 PLATFORM_GENERATION_GUARD 不是一回事，两道闸形状不同，
 * 不能互相替代：
 *
 *   - PLATFORM_GENERATION_GUARD.MAX_ACTIVE_JOBS_PER_USER 管「同时有多少个在跑」
 *     （并发/成本），且只在平台掏钱时生效。
 *   - 这里管「单位时间发起了多少次」（频率/失控），对所有生成路径生效——不分平台
 *     掏钱还是 BYOK、不分 adapter。
 *
 * 死循环的特征是「持续高频」不是「同时很多」：一个「发一条→等它完→再发一条」的
 * 循环永远只有 1 个活跃 job，撞不上并发闸，但能整夜把用户自己的 key 刷爆——这正是
 * BYOK 不再受并发闸限制之后，唯一还能兜底「有东西在反复自动发起生成」的机制。
 *
 * ⚠ 这是对 `RATE_LIMIT_CONFIGS`（下方，per-route 分钟级请求闸，Upstash 滑动窗口）
 * 的补充，不是替代，两者别混淆职责：
 *   - 分钟级已经由 `RATE_LIMIT_CONFIGS.generate` / `studioGenerate` / `generateVideo`
 *     / `generateAudio` 等档位管了（10/60s 或更紧，`generate-3d` 复用
 *     `generateVideo` 的 5/60s）——本闸**不设分钟档**，加一个比它们都松的分钟档
 *     只是重复造轮子。
 *   - 但分钟级滑动窗口对「稳定低速的死循环」完全无感：10 次/分钟持续跑 = 600
 *     次/小时，通宵下来几千次——每一分钟单看都合规，没有任何小时/天级的兜底。
 *     本闸只填这一个空白：**小时档 + 日档，不设分钟档**。
 *
 * 按账户（userId）计数，不是全站汇总：死循环是某一个账号的 bug，不该让全站陪葬。
 * 全平台限速的话，一个坏掉的客户端就能把所有人锁在门外——那是把「防失控」变成了
 * 「失控本身」。写法对齐 PLATFORM_GENERATION_GUARD 的活跃任务闸（同一张
 * GenerationJob 表 + per-user advisory lock + count）。
 *
 * ## 两档的分工（owner 2026-07-28 定值）
 *
 * 先看这个数被夹在什么中间：
 *
 *   - **硬天花板 600/小时** —— 路由层 `studioGenerate` 的 10/分钟已经封死了，
 *     任何闸值高于 600 都等于不存在。
 *   - **重度人工使用估 60–150/小时** —— 出一张图 10–30 秒且人要看结果，就算一直
 *     用 ×4 批量也就这个量级。
 *
 * 所以：
 *
 *   - `HOUR_LIMIT: 500` —— **快速失控**档。贴着 600 的天花板，基本不可能误伤真人，
 *     但绊线还在。⚠ 别指望它省多少：天花板本来就是 600，从 600 压到 500 只挡掉
 *     六分之一。它的价值是「存在」，不是「省量」。
 *   - `DAY_LIMIT: 1500` —— **慢速长跑**档，**这才是真正有效的那一道**。死循环的伤害
 *     是按「一整夜」算的：无日档时 600/小时 × 8 小时 ≈ 4800 次；有日档则 ≈2.5 小时
 *     就被拦下。而 1500/天没有任何真人碰得到——手动出 1500 张图等于全天不吃不喝
 *     每 60 秒一张。
 *
 * ⚠ 最初只设了小时档（300），漏掉的正是「通宵慢速刷爆 key」这个 owner 最担心的
 * 场景——小时档管不住它，因为它每一小时单看都合规。日档是后补的，别当成冗余删掉。
 *
 * ⚠ 这两个数都是**按上述上下界推的，不是从真实流量里量出来的**。误伤了正常的高频
 * 场景（比如批量变体探索连跑一整个下午）时，**先看日志分布再调**，不要凭感觉改。
 *
 * ⚠ BYOK 时平台一分钱不出，这道闸保护的是**用户自己的钱包**——所以宽松是合理的：
 * 真正的止损目标是「几小时内停下」，不是「几分钟内停下」。
 */
export const RUNAWAY_GENERATION_GUARD = {
  HOUR_LIMIT: 500,
  HOUR_WINDOW_MS: 60 * 60 * 1000,
  DAY_LIMIT: 1500,
  DAY_WINDOW_MS: 24 * 60 * 60 * 1000,
} as const

/**
 * Comfy Runner (Modal ComfyUI) budget guardrail — monthly only, no daily cap
 * (owner 2026-10-07).
 *
 * Modal can't cap "N generations per month", so it lives
 * here. Modal bills ~$0.03–0.05 per image on average (L40S $0.000542/s, plus
 * cold start and the 60s scaledown tail — an isolated image is ~$0.09), so the
 * site cap of 600 stays near the Starter plan's $30/month free credit.
 * The per-user cap keeps one account from draining it. ADMIN_USER_IDS are
 * never blocked by either cap, but their jobs still count toward the site
 * total. See docs/references/domains/runner.md.
 */
export const RUNNER_MONTHLY_LIMIT = {
  /** Site-wide image RUNNER generation attempts per calendar month (UTC). */
  SITE_LIMIT: 600,
  /** Image RUNNER generation attempts per user per calendar month (UTC). */
  PER_USER_LIMIT: 100,
  /** Whether the runner is enabled at all — see FEATURE_FLAGS.comfyRunner. */
  ENABLED: true,
} as const

function parsePositiveIntEnv(name: string, fallback: number): number {
  const raw = process.env[name]?.trim()
  if (!raw) return fallback
  const parsed = Number.parseInt(raw, 10)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback
}

/**
 * Self-hosted MiniMax H3 video Runner (Modal H200) budget & concurrency guardrails
 * (owner 2026-12-03, Plan B).
 *
 * Isolated from `RUNNER_MONTHLY_LIMIT` (image Runner) so H200 video jobs can
 * never drain or starve LoRA image generation. Charged in compute units (CU):
 * 480p Pass 1 = 1, Pass 2 refine = 2, 1080p two-pass = 3; 7–10s doubled.
 *
 * All thresholds can be hot-tuned via Vercel env vars without code deploys.
 * Non-admin site pools exclude `ADMIN_USER_IDS` + `H3_EXEMPT_USER_IDS` so owner
 * testing never locks out ordinary users.
 */
export const H3_VIDEO_QUOTA_DEFAULTS = {
  /** Per-user monthly compute-unit allowance (UTC calendar month). */
  PER_USER_MONTHLY_UNITS: 15,
  /** Non-admin site-wide monthly compute-unit hard cap (~$12–$18 incl. cold starts). */
  SITE_MONTHLY_UNITS: 200,
  /** Non-admin site-wide daily leaky bucket (prevents Day-1 Sybil pool drain). */
  SITE_DAILY_UNITS: 25,
  /** Max concurrent active H3 jobs per non-admin user. */
  PER_USER_MAX_ACTIVE_JOBS: 1,
  /** Max concurrent active/queued non-admin H3 jobs site-wide (`max_containers=1`). */
  SITE_MAX_ACTIVE_JOBS: 3,
} as const

export interface H3VideoQuotaConfig {
  readonly enabled: boolean
  readonly publicEnabled: boolean
  readonly perUserMonthlyUnits: number
  readonly siteMonthlyUnits: number
  readonly siteDailyUnits: number
  readonly perUserMaxActiveJobs: number
  readonly siteMaxActiveJobs: number
}

/** Emergency kill switch: set `H3_PUBLIC_ENABLED=false` to instantly lock H3 back to admins/exempt users. */
export function isH3PublicEnabled(): boolean {
  return process.env.H3_PUBLIC_ENABLED !== 'false'
}

export function getH3VideoQuotaConfig(): H3VideoQuotaConfig {
  return {
    enabled: RUNNER_MONTHLY_LIMIT.ENABLED,
    publicEnabled: isH3PublicEnabled(),
    perUserMonthlyUnits: parsePositiveIntEnv(
      'H3_USER_MONTHLY_UNITS',
      H3_VIDEO_QUOTA_DEFAULTS.PER_USER_MONTHLY_UNITS,
    ),
    siteMonthlyUnits: parsePositiveIntEnv(
      'H3_SITE_MONTHLY_UNITS',
      H3_VIDEO_QUOTA_DEFAULTS.SITE_MONTHLY_UNITS,
    ),
    siteDailyUnits: parsePositiveIntEnv(
      'H3_SITE_DAILY_UNITS',
      H3_VIDEO_QUOTA_DEFAULTS.SITE_DAILY_UNITS,
    ),
    perUserMaxActiveJobs: parsePositiveIntEnv(
      'H3_USER_MAX_ACTIVE_JOBS',
      H3_VIDEO_QUOTA_DEFAULTS.PER_USER_MAX_ACTIVE_JOBS,
    ),
    siteMaxActiveJobs: parsePositiveIntEnv(
      'H3_SITE_MAX_ACTIVE_JOBS',
      H3_VIDEO_QUOTA_DEFAULTS.SITE_MAX_ACTIVE_JOBS,
    ),
  }
}

/**
 * Platform-wide video generation anti-abuse caps (applies to ALL AI video
 * models including BYOK, protecting R2 storage & Worker dispatch).
 * Admins (`ADMIN_USER_IDS`) are exempt.
 */
export const VIDEO_GENERATION_LIMITS_DEFAULTS = {
  /** Max AI video jobs per non-admin user per UTC calendar day. */
  PER_USER_DAILY_JOBS: 20,
  /** Max AI video jobs per non-admin user per UTC calendar month. */
  PER_USER_MONTHLY_JOBS: 200,
} as const

export interface VideoGenerationLimitConfig {
  readonly perUserDailyJobs: number
  readonly perUserMonthlyJobs: number
}

export function getVideoGenerationLimitConfig(): VideoGenerationLimitConfig {
  return {
    perUserDailyJobs: parsePositiveIntEnv(
      'VIDEO_USER_DAILY_LIMIT',
      VIDEO_GENERATION_LIMITS_DEFAULTS.PER_USER_DAILY_JOBS,
    ),
    perUserMonthlyJobs: parsePositiveIntEnv(
      'VIDEO_USER_MONTHLY_LIMIT',
      VIDEO_GENERATION_LIMITS_DEFAULTS.PER_USER_MONTHLY_JOBS,
    ),
  }
}

/** Pagination defaults */
export const PAGINATION = {
  DEFAULT_PAGE: 1,
  DEFAULT_LIMIT: 20,
  /** 没有游标时最多往后跳这么多行，再往后当作到底：跳过的行也要库一行行数过去。 */
  MAX_OFFSET: 10_000,
} as const

/**
 * 公开作品里没有索引可走的读法（按提示词归组、一两个字的搜索）只翻最新的这么多件。
 * 按件数不按天数：作品少时一件不漏，作品多时一次读的量也封得住。
 */
export const PUBLIC_SCAN_MAX_WORKS = 20_000

/**
 * 无限滚动提前多少开始拿下一页（owner 2026-10-08 加载中：离底部还有**一屏**时就接一排
 * 灰块并开始拿）。`IntersectionObserver` 的 `rootMargin` 百分比按视口高度算。
 */
export const INFINITE_SCROLL_PREFETCH_MARGIN = '100% 0px'

/**
 * Rows pulled per query while `sitemap.ts` walks the public catalogue. It is a
 * database batch size, not a URL budget — every batch lands in the same
 * `/sitemap.xml`.
 */
export const SITEMAP_QUERY_BATCH_SIZE = 1000

/**
 * Hard ceiling on the URLs one sitemap file may carry (sitemaps.org / Google
 * both cap a single file at 50,000). Each entity contributes one URL per
 * locale, so the ceiling is applied to the flattened list. Splitting into a
 * sitemap index only becomes worth its complexity once this is actually hit —
 * the catalogue is three orders of magnitude away from it today.
 */
export const SITEMAP_MAX_URLS = 50000

// ─── Studio Refactoring Constants ────────────────────────────────

/** Centralized rate limit configs (previously scattered across route files) */
export const RATE_LIMIT_CONFIGS = {
  assetUpload: { limit: 120, windowSeconds: 60 },
  generate: { limit: 10, windowSeconds: 60 },
  studioGenerate: { limit: 10, windowSeconds: 60 },
  generateVideo: { limit: 5, windowSeconds: 60 },
  generateAudio: { limit: 5, windowSeconds: 60 },
  /** Cross-domain GenerationJob cancel — batch of up to GENERATION_CANCEL_MAX_BATCH per call */
  generationsCancel: { limit: 20, windowSeconds: 60 },
  /** 各类生成的状态轮询口。一张卡一条轮询，画布能同时跑十几张：⛔ 别按「一个人看一张」收紧。 */
  generationStatus: { limit: 600, windowSeconds: 60 },
  imageEdit: { limit: 10, windowSeconds: 60 },
  imageAnalyze: { limit: 10, windowSeconds: 60 },
  promptEnhance: { limit: 20, windowSeconds: 60 },
  promptAssistant: { limit: 30, windowSeconds: 60 },
  seedancePromptPlan: { limit: 12, windowSeconds: 60 },
  nodeAssistant: { limit: 30, windowSeconds: 60 },
  /** v3→v4 惰性升级前的 R2 备份。每个项目一生只该跑一次，限流只防重试风暴。 */
  nodeWorkflowV3Backup: { limit: 10, windowSeconds: 60 },
  // ─── Generic presets ─────────────────────────────────────────
  /** Authenticated list/read endpoints (cards, recipes, history) */
  authedRead: { limit: 120, windowSeconds: 60 },
  /** Authenticated CRUD mutations (likes, follows, project updates) */
  authedWrite: { limit: 30, windowSeconds: 60 },
  /** Sensitive credential/config writes (api-keys, civitai tokens, avatar) */
  sensitiveWrite: { limit: 10, windowSeconds: 60 },
  /** 导出我的数据：一次要把这个人的每张表读一遍。 */
  accountExport: { limit: 5, windowSeconds: 3600 },
  /** Outbound verification / proxy / download endpoints */
  outboundProbe: { limit: 6, windowSeconds: 60 },
  /**
   * 匿名可达、却花平台 key 的读口（公共声音库），按 IP 限。CDN 缓存挡住了同一
   * 查询的重复请求，这道闸挡的是换着参数绕缓存刷平台 key 的。
   */
  anonymousPlatformRead: { limit: 60, windowSeconds: 60 },
  /**
   * 其余没登录也能读的接口（公共画廊、公开主页、分享页、og 图），按 IP 限。手机运营商
   * 常让很多人共用一个 IP，所以放得宽；重复的请求 CDN 已经挡掉，每个实例自己数就够。
   */
  anonymousRead: { limit: 300, windowSeconds: 60, perInstance: true },
  /**
   * 路由没写 `rateLimit` 时，每人每条路由的默认上限。放得很宽：最密的轮询 2 秒一次，
   * 同时开十个标签页也碰不到。只拦失控的脚本，所以每个实例自己数就够，不问 Redis。
   */
  signedInDefault: { limit: 300, windowSeconds: 60, perInstance: true },
  /** 平台出钱的生成（Runner 出图、H3 视频），每人。Redis 不可用时拒绝。 */
  platformGeneration: { limit: 30, windowSeconds: 60, failClosed: true },
} as const

/**
 * 花平台 key 的联网，最近 24 小时最多几次（`web-search-quota.service`）。
 * `site` 是全站总量的预期，用到 `warnAt` 就写一条告警，按套餐额度改。
 */
export const PLATFORM_WEB_QUOTA = {
  /** Serper 搜索：网页 / 图片 / 视频，一条查询算一次。 */
  search: { perUser: 200, site: 2_000, warnAt: 0.8 },
  /** Jina 读页。用完改由服务器直接读，读得到的页面少一些。 */
  read: { perUser: 300, site: 5_000, warnAt: 0.8 },
} as const

/** Vercel 函数（Pro · Fluid compute）。 */
export const VERCEL_FUNCTION = {
  /** 路由没写 `export const maxDuration` 时平台给的上限（秒）。 */
  DEFAULT_MAX_DURATION_S: 300,
} as const

/** Centralized maxDuration configs for serverless functions */
export const MAX_DURATION_CONFIGS = {
  /** Image generation — 5 min (Qwen/Anima LoRA cold starts can run past 4 min) */
  generate: 300,
  /** Studio generation — same as generate */
  studioGenerate: 300,
  /** Video submission — 4 min (queue submission + initial processing) */
  generateVideo: 240,
  /** Image edit (upscale/remove-bg) — 2 min */
  imageEdit: 120,
  /** Audio generation — 2 min */
  generateAudio: 120,
} as const
