import { AI_PROVIDER_ENDPOINTS, LLM_TEXT_MODEL_IDS } from '@/constants/config'

export enum AI_ADAPTER_TYPES {
  HUGGINGFACE = 'huggingface',
  GEMINI = 'gemini',
  OPENAI = 'openai',
  DEEPSEEK = 'deepseek',
  FAL = 'fal',
  RUNWAY = 'runway',
  REPLICATE = 'replicate',
  NOVELAI = 'novelai',
  /**
   * PixAI —— 动漫向 A 类原生 adapter，BYOK，**只有文生图**。队列型：
   * `POST /v2/image/create` 拿 task id，`GET /v1/task/{id}` 轮询。⚠ 生成的图
   * **不永久保留**，拿到结果要立刻落 R2（见 `constants/pixai.ts`）。
   * https://platform.pixai.art/en/docs
   */
  PIXAI = 'pixai',
  IDEOGRAM = 'ideogram',
  VOLCENGINE = 'volcengine',
  /** BytePlus ModelArk international station; accounts and keys are separate from VolcEngine China. */
  BYTEPLUS = 'byteplus',
  FISH_AUDIO = 'fish_audio',
  HYPER3D_RODIN = 'hyper3d_rodin',
  ELEVENLABS = 'elevenlabs',
  /**
   * MiniMax (Hailuo) — 国际站 api.minimax.io. Video-only route today
   * (MiniMax-H3). Native direct is **half the price of the same model on
   * fal** ($0.13 vs $0.26 per 2K second) — see docs/references/model-pricing.md.
   */
  MINIMAX = 'minimax',
  /**
   * MiniMax 国内站 api.minimaxi.com（域名多一个 `i`）. A separate adapter type
   * rather than a config flag because the two stations are **fully separate**:
   * accounts are registered independently and **API keys are not
   * interchangeable** — a CN key rejected against the global host and vice
   * versa. Key storage is keyed by adapterType, so one type per station.
   */
  MINIMAX_CN = 'minimax_cn',
  /** Global Kling API with a single Bearer key. */
  KLING = 'kling',
  /**
   * Sand AI (MAGI-2) — official direct BYOK video endpoint via Ark-compatible
   * API (`https://api.sand.ai/compatible/ark/api/v3`). Dedicated adapter rather
   * than reusing VolcEngine: different host/keys, rejects `watermark`, and
   * enforces a 20 req / 60s GET polling ceiling.
   */
  SAND_AI = 'sand_ai',
  /** Claude Messages API — BYOK assistant: Opus 5.5 and Fable 5.2. */
  ANTHROPIC = 'anthropic',
  /** Grok 4.7 — BYOK text/image input through Chat Completions. */
  XAI = 'xai',
  /**
   * Self-hosted ComfyUI runner on Modal — faithful Civitai recipe
   * clones (checkpoint + LoRA stack) that hosted providers can't run. Not a
   * BYOK adapter: intentionally absent from `AI_ADAPTER_TYPE_OPTIONS` so it
   * never appears in the "Add API Key" picker. See
   * docs/references/domains/runner.md.
   */
  RUNNER = 'runner',
}

export interface ProviderConfig {
  label: string
  baseUrl: string
  /** Required by Anthropic identity-linked keys that are not scoped to one workspace. */
  anthropicWorkspaceId?: string
}

/**
 * 模型选择器**渠道面板**里的短名 —— 面板标题已经写着型号（「MiniMax H3」），行上只需
 * 说是哪个站（owner 09-24「直接 Global 和 China 就好了」）。⚠ 只用在渠道面板：设置页等
 * 别处单写「China」看不出是哪家，那里照旧用 `ProviderConfig.label`。
 */
export const PROVIDER_CHANNEL_SHORT_LABELS: Partial<
  Record<AI_ADAPTER_TYPES, string>
> = {
  [AI_ADAPTER_TYPES.MINIMAX]: 'Global',
  [AI_ADAPTER_TYPES.MINIMAX_CN]: 'China',
  // 字节两站合一：目录里一个型号只剩一站（`foldBytedanceStations`），行上不分站。
  [AI_ADAPTER_TYPES.VOLCENGINE]: 'ByteDance',
  [AI_ADAPTER_TYPES.BYTEPLUS]: 'ByteDance',
}

export const AI_ADAPTER_TYPE_OPTIONS = [
  AI_ADAPTER_TYPES.HUGGINGFACE,
  AI_ADAPTER_TYPES.GEMINI,
  AI_ADAPTER_TYPES.OPENAI,
  AI_ADAPTER_TYPES.DEEPSEEK,
  AI_ADAPTER_TYPES.FAL,
  AI_ADAPTER_TYPES.RUNWAY,
  AI_ADAPTER_TYPES.REPLICATE,
  AI_ADAPTER_TYPES.NOVELAI,
  AI_ADAPTER_TYPES.PIXAI,
  AI_ADAPTER_TYPES.IDEOGRAM,
  AI_ADAPTER_TYPES.VOLCENGINE,
  AI_ADAPTER_TYPES.BYTEPLUS,
  AI_ADAPTER_TYPES.FISH_AUDIO,
  AI_ADAPTER_TYPES.HYPER3D_RODIN,
  AI_ADAPTER_TYPES.ELEVENLABS,
  AI_ADAPTER_TYPES.MINIMAX,
  AI_ADAPTER_TYPES.MINIMAX_CN,
  AI_ADAPTER_TYPES.KLING,
  AI_ADAPTER_TYPES.SAND_AI,
  AI_ADAPTER_TYPES.ANTHROPIC,
  AI_ADAPTER_TYPES.XAI,
] as const

export const DEFAULT_PROVIDER_CONFIGS: Record<
  AI_ADAPTER_TYPES,
  ProviderConfig
> = {
  [AI_ADAPTER_TYPES.HUGGINGFACE]: {
    label: 'HuggingFace',
    baseUrl: AI_PROVIDER_ENDPOINTS.HUGGINGFACE,
  },
  [AI_ADAPTER_TYPES.GEMINI]: {
    label: 'Gemini',
    baseUrl: AI_PROVIDER_ENDPOINTS.GEMINI,
  },
  [AI_ADAPTER_TYPES.OPENAI]: {
    label: 'OpenAI',
    baseUrl: AI_PROVIDER_ENDPOINTS.OPENAI,
  },
  [AI_ADAPTER_TYPES.DEEPSEEK]: {
    label: 'DeepSeek',
    baseUrl: AI_PROVIDER_ENDPOINTS.DEEPSEEK,
  },
  [AI_ADAPTER_TYPES.FAL]: {
    label: 'fal.ai',
    baseUrl: AI_PROVIDER_ENDPOINTS.FAL,
  },
  [AI_ADAPTER_TYPES.RUNWAY]: {
    label: 'Runway',
    baseUrl: AI_PROVIDER_ENDPOINTS.RUNWAY,
  },
  [AI_ADAPTER_TYPES.REPLICATE]: {
    label: 'Replicate',
    baseUrl: AI_PROVIDER_ENDPOINTS.REPLICATE,
  },
  [AI_ADAPTER_TYPES.NOVELAI]: {
    label: 'NovelAI',
    baseUrl: AI_PROVIDER_ENDPOINTS.NOVELAI,
  },
  [AI_ADAPTER_TYPES.PIXAI]: {
    label: 'PixAI',
    baseUrl: AI_PROVIDER_ENDPOINTS.PIXAI,
  },
  [AI_ADAPTER_TYPES.IDEOGRAM]: {
    label: 'Ideogram',
    baseUrl: AI_PROVIDER_ENDPOINTS.IDEOGRAM,
  },
  [AI_ADAPTER_TYPES.VOLCENGINE]: {
    label: 'VolcEngine',
    baseUrl: AI_PROVIDER_ENDPOINTS.VOLCENGINE,
  },
  [AI_ADAPTER_TYPES.BYTEPLUS]: {
    label: 'BytePlus',
    baseUrl: AI_PROVIDER_ENDPOINTS.BYTEPLUS,
  },
  [AI_ADAPTER_TYPES.FISH_AUDIO]: {
    label: 'Fish Audio',
    baseUrl: AI_PROVIDER_ENDPOINTS.FISH_AUDIO,
  },
  [AI_ADAPTER_TYPES.HYPER3D_RODIN]: {
    label: 'Hyper3D Rodin',
    baseUrl: AI_PROVIDER_ENDPOINTS.HYPER3D,
  },
  [AI_ADAPTER_TYPES.ELEVENLABS]: {
    label: 'ElevenLabs',
    baseUrl: AI_PROVIDER_ENDPOINTS.ELEVENLABS,
  },
  // Two stations, two entries — see the MINIMAX_CN enum comment for why they
  // can't share one. Labels stay ASCII brand names (same convention as
  // 'VolcEngine' / 'Qwen') so the picker doesn't need i18n plumbing.
  // ⚠ Both carry the station (owner 09-24: "MiniMax" vs "MiniMax (CN)" side by
  // side in the route panel read as the same thing once "(CN)" was clipped).
  [AI_ADAPTER_TYPES.MINIMAX]: {
    label: 'MiniMax Global',
    baseUrl: AI_PROVIDER_ENDPOINTS.MINIMAX,
  },
  [AI_ADAPTER_TYPES.MINIMAX_CN]: {
    label: 'MiniMax China',
    baseUrl: AI_PROVIDER_ENDPOINTS.MINIMAX_CN,
  },
  [AI_ADAPTER_TYPES.KLING]: {
    label: 'Kling AI',
    baseUrl: AI_PROVIDER_ENDPOINTS.KLING,
  },
  [AI_ADAPTER_TYPES.SAND_AI]: {
    label: 'Sand AI',
    baseUrl: AI_PROVIDER_ENDPOINTS.SAND_AI,
  },
  // 'Claude' not 'Anthropic': the selector shows the model-family name to
  // users rather than the vendor name.
  [AI_ADAPTER_TYPES.ANTHROPIC]: {
    label: 'Claude',
    baseUrl: AI_PROVIDER_ENDPOINTS.ANTHROPIC,
  },
  // 'Grok' not 'xAI': same model-family-name convention as 'Claude' (not
  // 'Anthropic').
  [AI_ADAPTER_TYPES.XAI]: {
    label: 'Grok',
    baseUrl: AI_PROVIDER_ENDPOINTS.XAI,
  },
  [AI_ADAPTER_TYPES.RUNNER]: {
    label: 'ANTEI Runner',
    baseUrl: AI_PROVIDER_ENDPOINTS.RUNNER_MODAL,
  },
}

export const ADAPTER_KEY_HINTS: Record<AI_ADAPTER_TYPES, string> = {
  [AI_ADAPTER_TYPES.HUGGINGFACE]: 'hf_...',
  [AI_ADAPTER_TYPES.GEMINI]: 'AIza...',
  [AI_ADAPTER_TYPES.OPENAI]: 'sk-proj-...',
  [AI_ADAPTER_TYPES.DEEPSEEK]: 'sk-...',
  [AI_ADAPTER_TYPES.FAL]: 'fal_...',
  [AI_ADAPTER_TYPES.RUNWAY]: 'key_...',
  [AI_ADAPTER_TYPES.REPLICATE]: 'r8_...',
  [AI_ADAPTER_TYPES.NOVELAI]: 'pst-...',
  // ⚠ PixAI 的文档从不写 key 前缀（只给 `<YOUR_API_KEY>` 占位），这里照
  // xAI 的先例只当显示提示，validate-api-key.ts 不给它前缀规则。
  [AI_ADAPTER_TYPES.PIXAI]: 'pixai-...',
  [AI_ADAPTER_TYPES.IDEOGRAM]: 'API key',
  [AI_ADAPTER_TYPES.VOLCENGINE]: 'ark-...',
  [AI_ADAPTER_TYPES.BYTEPLUS]: 'ark-...',
  [AI_ADAPTER_TYPES.FISH_AUDIO]: 'aaf42ad8...',
  [AI_ADAPTER_TYPES.HYPER3D_RODIN]: 'sk-...',
  [AI_ADAPTER_TYPES.ELEVENLABS]: 'sk_...',
  // MiniMax issues long JWT-shaped keys on both stations.
  [AI_ADAPTER_TYPES.MINIMAX]: 'eyJhbGci...',
  [AI_ADAPTER_TYPES.MINIMAX_CN]: 'eyJhbGci...',
  [AI_ADAPTER_TYPES.KLING]: 'API Key',
  // Sand AI docs do not specify a fixed prefix — display hint only; real check is verifyAdapterKey.
  [AI_ADAPTER_TYPES.SAND_AI]: 'API key',
  [AI_ADAPTER_TYPES.ANTHROPIC]: 'sk-ant-...',
  // ⚠ xAI's docs never state a key prefix (only `<YOUR_XAI_API_KEY_HERE>`
  // placeholders). This is the console's observed format, kept as a display
  // hint only — validate-api-key.ts deliberately has no xAI prefix rule, so a
  // key that doesn't match still saves. Real validation is verifyAdapterKey.
  [AI_ADAPTER_TYPES.XAI]: 'xai-...',
  // Platform-managed only — never entered by a user (no BYOK UI slot).
  [AI_ADAPTER_TYPES.RUNNER]: 'n/a (platform-managed)',
}

export const ADAPTER_DEFAULT_COSTS: Record<AI_ADAPTER_TYPES, number> = {
  [AI_ADAPTER_TYPES.HUGGINGFACE]: 1,
  [AI_ADAPTER_TYPES.GEMINI]: 2,
  [AI_ADAPTER_TYPES.OPENAI]: 3,
  [AI_ADAPTER_TYPES.DEEPSEEK]: 2,
  [AI_ADAPTER_TYPES.FAL]: 2,
  [AI_ADAPTER_TYPES.RUNWAY]: 5,
  [AI_ADAPTER_TYPES.REPLICATE]: 2,
  [AI_ADAPTER_TYPES.NOVELAI]: 2,
  // 与 NovelAI 同档：同为动漫向 BYOK 图片线路。⚠ API 专属价目未核实，
  // 这个数字是站内额度档而不是换算出来的成本。
  [AI_ADAPTER_TYPES.PIXAI]: 2,
  [AI_ADAPTER_TYPES.IDEOGRAM]: 3,
  [AI_ADAPTER_TYPES.VOLCENGINE]: 4,
  [AI_ADAPTER_TYPES.BYTEPLUS]: 4,
  [AI_ADAPTER_TYPES.FISH_AUDIO]: 2,
  [AI_ADAPTER_TYPES.HYPER3D_RODIN]: 3,
  [AI_ADAPTER_TYPES.ELEVENLABS]: 5,
  // 2K-only video at $0.13/s native — between the Seedance fast tier (4) and
  // the premium video tier (6).
  [AI_ADAPTER_TYPES.MINIMAX]: 5,
  [AI_ADAPTER_TYPES.MINIMAX_CN]: 5,
  // Internal tier aligned with Kling 3.0. The official API bills in units.
  [AI_ADAPTER_TYPES.KLING]: 6,
  // 1080p video at $0.08/s official direct — same internal tier as MiniMax H3.
  [AI_ADAPTER_TYPES.SAND_AI]: 5,
  // Same tier as OPENAI — both premium-priced text/reasoning routes.
  [AI_ADAPTER_TYPES.ANTHROPIC]: 3,
  [AI_ADAPTER_TYPES.XAI]: 2,
  // Faithful recipe clone — heavier than a plain hosted call (cold-start
  // aware), priced closer to the premium tier.
  [AI_ADAPTER_TYPES.RUNNER]: 3,
}

export const ADAPTER_CUSTOM_MODEL_EXAMPLES: Record<AI_ADAPTER_TYPES, string> = {
  [AI_ADAPTER_TYPES.HUGGINGFACE]: 'black-forest-labs/FLUX.1-schnell',
  [AI_ADAPTER_TYPES.GEMINI]: 'gemini-nano-banana-2.1',
  [AI_ADAPTER_TYPES.OPENAI]: 'gpt-image-2',
  [AI_ADAPTER_TYPES.DEEPSEEK]: LLM_TEXT_MODEL_IDS.DEEPSEEK_FLASH,
  [AI_ADAPTER_TYPES.FAL]: 'fal-ai/flux-2-pro',
  [AI_ADAPTER_TYPES.RUNWAY]: 'gen4.5',
  [AI_ADAPTER_TYPES.REPLICATE]: 'ideogram-ai/ideogram-v2',
  [AI_ADAPTER_TYPES.NOVELAI]: 'nai-diffusion-5-full',
  // 自定义模型就是 pixai.art/model/<id>/<modelVersionId> 地址末段那个数字。
  [AI_ADAPTER_TYPES.PIXAI]: '1983308862240288769',
  [AI_ADAPTER_TYPES.IDEOGRAM]: 'ideogram-4.5',
  [AI_ADAPTER_TYPES.VOLCENGINE]: 'doubao-seedream-5-0-260128',
  [AI_ADAPTER_TYPES.BYTEPLUS]: 'dreamina-seedance-2-0-260128',
  [AI_ADAPTER_TYPES.FISH_AUDIO]: 's2-pro',
  [AI_ADAPTER_TYPES.HYPER3D_RODIN]: 'rodin-gen-2.5',
  [AI_ADAPTER_TYPES.ELEVENLABS]: 'eleven_v3',
  [AI_ADAPTER_TYPES.MINIMAX]: 'MiniMax-H3',
  [AI_ADAPTER_TYPES.MINIMAX_CN]: 'MiniMax-H3',
  [AI_ADAPTER_TYPES.KLING]: 'kling-4.5-preview',
  [AI_ADAPTER_TYPES.SAND_AI]: 'magi-2',
  [AI_ADAPTER_TYPES.ANTHROPIC]: 'claude-opus-5-5',
  [AI_ADAPTER_TYPES.XAI]: 'grok-4.7',
  [AI_ADAPTER_TYPES.RUNNER]: 'waiIllustriousSDXL_v150',
}

/**
 * 字节 Ark 两站：火山（cn）与 BytePlus（intl）同一套协议，key 不通用。owner
 * 2026-11-11 定设置里合成一种「字节 key」，保存时按数组顺序探测是哪一站
 * （`docs/design/bytedance-channel.md`）。内部仍按两种 adapter 存。
 */
export const BYTEDANCE_ARK_ADAPTERS = [
  AI_ADAPTER_TYPES.VOLCENGINE,
  AI_ADAPTER_TYPES.BYTEPLUS,
] as const

export function isBytedanceArkAdapter(adapterType: AI_ADAPTER_TYPES): boolean {
  return (BYTEDANCE_ARK_ADAPTERS as readonly AI_ADAPTER_TYPES[]).includes(
    adapterType,
  )
}

/** 「默认 key」在哪一组里唯一：字节两站算一组，其余每家自成一组。 */
export function defaultKeyGroupOf(
  adapterType: AI_ADAPTER_TYPES,
): readonly AI_ADAPTER_TYPES[] {
  return isBytedanceArkAdapter(adapterType)
    ? BYTEDANCE_ARK_ADAPTERS
    : [adapterType]
}

/**
 * Sand AI 两站端点：海外站（api.sand.ai）与国内站（api.sandai.cn）协议与模型 ID
 * 完全一致（均为 `magi-2`），但账号与 key 相互独立。保存/换 key 时并发探测两站，
 * 把命中的站点地址写进 key 的 `providerConfig.baseUrl`。
 */
export const SAND_AI_STATION_ENDPOINTS = [
  AI_PROVIDER_ENDPOINTS.SAND_AI,
  AI_PROVIDER_ENDPOINTS.SAND_AI_CN,
] as const

export type SandAiStation = 'cn' | 'global'

export function isSandAiOfficialEndpoint(baseUrl?: string | null): boolean {
  if (!baseUrl) return false
  const normalized = baseUrl.replace(/\/$/, '')
  return (SAND_AI_STATION_ENDPOINTS as readonly string[]).includes(normalized)
}

export function getSandAiStation(baseUrl?: string | null): SandAiStation {
  if (baseUrl) {
    try {
      const host = new URL(baseUrl).hostname.toLowerCase()
      if (host === 'api.sandai.cn' || host.endsWith('.sandai.cn')) {
        return 'cn'
      }
    } catch {
      // Malformed URL falls through to global default.
    }
  }
  return 'global'
}

/** 字节两站合成一行时的名字（设置页 key 行；选择器渠道行见 `PROVIDER_CHANNEL_SHORT_LABELS`）。 */
export const BYTEDANCE_CHANNEL_LABEL = 'ByteDance'

export const getDefaultProviderConfig = (
  adapterType: AI_ADAPTER_TYPES,
): ProviderConfig => DEFAULT_PROVIDER_CONFIGS[adapterType]

export const getProviderLabel = (providerConfig: ProviderConfig): string =>
  providerConfig.label

export const getAdapterKeyHint = (adapterType: AI_ADAPTER_TYPES): string =>
  ADAPTER_KEY_HINTS[adapterType]

export const getAdapterDefaultCost = (adapterType: AI_ADAPTER_TYPES): number =>
  ADAPTER_DEFAULT_COSTS[adapterType]

export interface ProviderGuide {
  url: string
  steps: string
}

/** 字节 key 一种填法（owner 2026-11-11）：哪站的 key 都行，保存时认站。 */
const BYTEDANCE_KEY_STEPS =
  'Sign in to 火山方舟 (China) or BytePlus ModelArk (Global) → API Key 管理 / API Key management → Create API Key, then paste it here. Either station works — we detect which one it belongs to.'

export const ADAPTER_API_GUIDES: Record<AI_ADAPTER_TYPES, ProviderGuide> = {
  [AI_ADAPTER_TYPES.HUGGINGFACE]: {
    url: 'https://huggingface.co/settings/tokens',
    steps: 'Sign in → Settings → Access Tokens → New token (Read)',
  },
  [AI_ADAPTER_TYPES.GEMINI]: {
    url: 'https://aistudio.google.com/apikey',
    steps: 'Sign in → Get API key → Create API key',
  },
  [AI_ADAPTER_TYPES.OPENAI]: {
    url: 'https://platform.openai.com/api-keys',
    steps: 'Sign in → API keys → Create new secret key',
  },
  [AI_ADAPTER_TYPES.DEEPSEEK]: {
    url: 'https://platform.deepseek.com/api_keys',
    steps: 'Sign in → API Keys → Create API key',
  },
  [AI_ADAPTER_TYPES.FAL]: {
    url: 'https://fal.ai/dashboard/keys',
    steps: 'Sign in → Dashboard → Keys → Create key',
  },
  [AI_ADAPTER_TYPES.RUNWAY]: {
    url: 'https://dev.runwayml.com',
    steps: 'Sign in → Dev Portal → API Keys → Create key',
  },
  [AI_ADAPTER_TYPES.REPLICATE]: {
    url: 'https://replicate.com/account/api-tokens',
    steps: 'Sign in → Account → API tokens → Create token',
  },
  [AI_ADAPTER_TYPES.NOVELAI]: {
    url: 'https://novelai.net/',
    steps: 'Sign in → User Settings → Account → Get Persistent API Token',
  },
  [AI_ADAPTER_TYPES.PIXAI]: {
    url: 'https://platform.pixai.art/en/docs',
    steps:
      'Sign in to pixai.art → Profile → API key (members generate one instantly; otherwise request one by email). The REST API is beta — no SLA, and model version ids change with releases.',
  },
  [AI_ADAPTER_TYPES.IDEOGRAM]: {
    url: 'https://ideogram.ai/platform',
    steps: 'Sign in to Ideogram → API Keys → Create key.',
  },
  [AI_ADAPTER_TYPES.VOLCENGINE]: {
    url: 'https://console.volcengine.com/ark/region:ark+cn-beijing/apiKey',
    steps: BYTEDANCE_KEY_STEPS,
  },
  [AI_ADAPTER_TYPES.BYTEPLUS]: {
    url: 'https://docs.byteplus.com/en/docs/ModelArk/1520757',
    steps: BYTEDANCE_KEY_STEPS,
  },
  [AI_ADAPTER_TYPES.FISH_AUDIO]: {
    url: 'https://fish.audio/zh-CN/app/api-keys/',
    steps: 'Sign in → 开发者 → API 密钥 → 创建新的密钥',
  },
  [AI_ADAPTER_TYPES.HYPER3D_RODIN]: {
    url: 'https://hyper3d.ai/dashboard',
    steps:
      'Sign in → Dashboard → API Keys → Create key. Business subscription ($120/mo) required for Rodin Gen-2.5.',
  },
  [AI_ADAPTER_TYPES.ELEVENLABS]: {
    url: 'https://elevenlabs.io/app/settings/api-keys',
    steps: 'Sign in → Settings → API Keys → Create API Key (sk_...).',
  },
  [AI_ADAPTER_TYPES.MINIMAX]: {
    url: 'https://platform.minimax.io/user-center/basic-information/interface-key',
    steps:
      'Sign in (global station) → 用户中心 → 接口密钥 → 创建密钥. ⚠ 国际站与国内站账号独立、密钥不通用——本条目只接受 api.minimax.io 的密钥。',
  },
  [AI_ADAPTER_TYPES.MINIMAX_CN]: {
    url: 'https://platform.minimaxi.com/user-center/basic-information/interface-key',
    steps:
      'Sign in (国内站 minimaxi.com，域名多一个 i) → 用户中心 → 接口密钥 → 创建密钥. ⚠ 国内站密钥打国际站地址会被拒，反之亦然。',
  },
  [AI_ADAPTER_TYPES.KLING]: {
    url: 'https://kling.ai/dev/api-key',
    steps:
      'Kling AI Developer Platform → API Keys → Create a new API Key. Use the API Key for all models.',
  },
  [AI_ADAPTER_TYPES.SAND_AI]: {
    url: 'https://platform.sandai.cn/app/keys/',
    steps:
      'Sign in to Sand AI Open Platform (platform.sandai.cn for China · ¥0.5/s, or platform.sand.ai for Global · $0.08/s) → API Keys → Create API Key. Either station works — we detect which one it belongs to.',
  },
  [AI_ADAPTER_TYPES.ANTHROPIC]: {
    url: 'https://console.anthropic.com/settings/keys',
    steps: 'Sign in → Settings → API Keys → Create Key (sk-ant-...).',
  },
  [AI_ADAPTER_TYPES.XAI]: {
    url: 'https://console.x.ai/team/default/api-keys',
    steps: 'Sign in → Console → API Keys → Create API key.',
  },
  [AI_ADAPTER_TYPES.RUNNER]: {
    url: 'https://modal.com/docs/guide',
    steps:
      'Platform-managed ComfyUI runner on Modal — owner-only, configured via Worker secrets. Not user-configurable.',
  },
}

export const getAdapterApiGuide = (
  adapterType: AI_ADAPTER_TYPES,
): ProviderGuide => ADAPTER_API_GUIDES[adapterType]

export const getAdapterCustomModelExample = (
  adapterType: AI_ADAPTER_TYPES,
): string => ADAPTER_CUSTOM_MODEL_EXAMPLES[adapterType]

export const isAiAdapterType = (value: string): value is AI_ADAPTER_TYPES =>
  Object.values(AI_ADAPTER_TYPES).includes(value as AI_ADAPTER_TYPES)
