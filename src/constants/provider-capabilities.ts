import { AI_ADAPTER_TYPES } from '@/constants/providers'
import { AI_MODELS } from '@/constants/models'
import {
  NOVELAI_IMG2IMG_STRENGTH_RANGE,
  NOVELAI_SAMPLER_OPTIONS,
} from '@/constants/novelai'
import { PIXAI_SIZES, PIXAI_TSUBAKI_MODES } from '@/constants/pixai'

/**
 * Provider capability flags.
 * Each flag indicates a parameter that can be user-configured for a given adapter.
 * UI components use these to show/hide controls dynamically.
 */
export type ProviderCapability =
  | 'negativePrompt'
  | 'guidanceScale'
  | 'steps'
  | 'seed'
  | 'referenceStrength'
  /** NovelAI 图生图「重绘强度」= 官方 `strength` 原值（越大改得越多）。 */
  | 'img2imgStrength'
  | 'cfgRescale'
  | 'img2imgNoise'
  | 'quality'
  | 'complexity'
  | 'outputFormat'
  | 'gifFrameCount'
  | 'gifFrameDuration'
  | 'preview'
  | 'resolution'
  | 'background'
  | 'layerDecomposition'
  | 'style'
  | 'inpaint'
  | 'qualityToggle'
  | 'ucPreset'
  | 'sampler'
  | 'pixaiMode'
  | 'pixaiSize'
  | 'imageAnalysis'
  | 'lora'
  | 'voiceSelection'
  | 'speed'
  | 'sampleRate'

/**
 * How the adapter handles reference images:
 * - 'native': Model natively understands "keep this character, change the scene" (OpenAI, Gemini)
 * - 'img2img': Model treats reference as base image to modify / style transfer (fal.ai Flux, Recraft, SD, NovelAI)
 * - 'director': Unused. NovelAI Precise Reference lives on its own orthogonal track
 *   (`advancedParams.novelAi.preciseReferences[]`, governed by `NOVELAI_GENERATION_CONTRACT`),
 *   completely decoupled from the img2img/infill base canvas (`referenceImages[0]`).
 */
export type ReferenceImageMode = 'native' | 'img2img' | 'director'

/**
 * OpenAI's `POST /v1/images/edits` accepts up to 16 input images for the
 * gpt-image family (each png/webp/jpg under 50MB).
 * https://developers.openai.com/api/reference/resources/images/methods/edit
 */
export const OPENAI_GPT_IMAGE_MAX_REFERENCE_IMAGES = 16

/**
 * GPT Image 2.6 `complexity` —— 出图前「构思多少」，与 `quality`（渲染精细度）
 * 是两条独立的轴，不另收费。官方：不填 = `high`，所以 `high` 必须排第一（chip
 * 的缺省值 = options[0]，停在缺省上就是不发这个字段，逐字等于官方默认）。
 * 官方建议编辑类任务用 `low`（更快、更少意外改动），密集文字/复杂版式用高档。
 * https://developers.openai.com/api/docs/guides/image-generation#set-image-complexity
 */
export const OPENAI_GPT_IMAGE_COMPLEXITY_OPTIONS = [
  'high',
  'medium',
  'low',
] as const

/**
 * GPT Image 2.5 / 2.6 输出格式。官方：SVG / GIF 只在 `/images/generations` 上
 * 可用、不支持 `partial_images` 流式预览；SVG 每次 1 张（我们本来就一请求一张）。
 * `png` 排第一 = chip 缺省 = 不发，逐字等于此前硬编的 png。
 */
export const OPENAI_GPT_IMAGE_OUTPUT_FORMATS = ['png', 'svg', 'gif'] as const

/**
 * GIF 帧数档位（官方 `frame_count` 2–64，缺省 9）。`9` 排第一 = 缺省 = 不发。
 * 值是字符串：chip 引擎的 select 只认字符串，Worker 发送时转数字。
 */
export const OPENAI_GPT_IMAGE_GIF_FRAME_COUNTS = [
  '9',
  '16',
  '24',
  '32',
  '48',
  '64',
] as const

/**
 * GIF 每帧时长档位，毫秒（官方 `frame_duration_ms` 20–2000，缺省 200）。
 * `200` 排第一 = 缺省 = 不发；其余按慢 → 快排。
 */
export const OPENAI_GPT_IMAGE_GIF_FRAME_DURATIONS = [
  '200',
  '400',
  '100',
  '50',
] as const

/**
 * 改图（`/images/edits`）不填 complexity 时代发的档位——owner 2026-11-05 拍：
 * 改图默认 low（官方建议，改动更克制）。生成仍走 options[0] = high 不发。
 * 用户在改图面板显式选了别的档位则照发用户的。
 */
export const OPENAI_GPT_IMAGE_EDIT_COMPLEXITY_DEFAULT =
  'low' satisfies (typeof OPENAI_GPT_IMAGE_COMPLEXITY_OPTIONS)[number]

/**
 * 火山 Ark `background` —— Seedream 5.0 Pro 专属的透明通道开关。文档只给这两
 * 个值，默认 `opaque`，所以 `opaque` 必须排第一（chip 的缺省值 = options[0]，
 * 停在缺省上就是不发这个字段）。
 *
 * 前置条件全部来自文档，⛔ 不要放宽：仅图生图，且只收 **1 张**带透明通道的
 * 输入图；透明模式下输出默认 png，同时把 `output_format` 配成 jpeg 会报错。
 * https://www.volcengine.com/docs/82379/1541523
 */
/**
 * 火山 Ark `layer_decomposition` —— 同样是 Seedream 5.0 Pro 专属。开了之后一次
 * 调用返回 1 张底图 + 最多 16 个带 alpha 的 PNG 图层。
 *
 * 前置：`image` 变成必选且**只收单张**（传多张报错）。⚠ 与 `background` 的关系
 * 文档**没有**写：两者都只在 5.0 Pro、都要求单张输入图，但没有任何一句说它们
 * 互斥。所以两边各自独立判前置，⛔ 不要自己发明一条互斥规则去挡住用户；真互斥
 * 的话 provider 会报错，那时再按它的原文收口。
 * https://www.volcengine.com/docs/82379/1541523
 */
export const VOLCENGINE_SEEDREAM_MAX_LAYERS = 16

export const VOLCENGINE_TRANSPARENT_BACKGROUND = 'transparent'
export const VOLCENGINE_SEEDREAM_BACKGROUND_OPTIONS = [
  'opaque',
  VOLCENGINE_TRANSPARENT_BACKGROUND,
] as const

/**
 * 火山 Ark / BytePlus Seedream 参考图默认上限。Ark 文档 2026-09-17 核实：
 * Seedream 4.0 / 4.5 / 5.0 Lite 最多 14 张参考图，**5.0 Pro 只收 10 张**。
 * Pro 的差异由 MODEL_CAPABILITY_OVERRIDES 逐模型下调，不动这个默认值。
 * https://www.volcengine.com/docs/82379/1541523
 */
export const VOLCENGINE_SEEDREAM_MAX_REFERENCE_IMAGES = 14
/**
 * fal Seedream 5.0 Pro/Lite `/edit`: "Up to 10 images are supported; if more
 * are sent, only the last 10 are used."
 * https://fal.ai/models/bytedance/seedream/v5/pro/edit
 */
export const FAL_SEEDREAM_MAX_REFERENCE_IMAGES = 10
/**
 * FLUX.2 [pro] official API cap is 8 reference images (BFL / Azure Foundry).
 * fal OpenAPI for `fal-ai/flux-2-pro/edit` has no maxItems.
 */
export const FAL_FLUX_2_PRO_MAX_REFERENCE_IMAGES = 8
/**
 * `fal-ai/flux-2/flash/edit`: "A maximum of 4 images are allowed, if more are
 * provided, only the first 4 will be used."
 */
export const FAL_FLUX_2_FLASH_MAX_REFERENCE_IMAGES = 4
export const FAL_KLING_V3_ELEMENT_REFERENCE_IMAGES_MAX = 3
export const FAL_KLING_V3_MAX_REFERENCE_IMAGES =
  1 + FAL_KLING_V3_ELEMENT_REFERENCE_IMAGES_MAX

/**
 * NovelAI 质量标签。⚠ 官方 2026-09-20 核实：这**不是 API 字段**，而是前端追加
 * 在提示词末尾的一串标签，V5 Full 与 Curated 用同一串：
 *   Light    → `, very aesthetic, amazing quality, no text`
 *   Standard → `, very aesthetic, masterpiece, no text`
 * 排第一的是缺省档（chip 的 `options[0]`），必须等于 `NOVELAI_DEFAULT_QUALITY_PRESET`：
 * 官方网页端「enabled by default」（2026-11-17 改，之前缺省 off）。worker 收到
 * 没写这一项的请求按同一缺省拼，界面画的与发出去的是一回事；关掉要显式选 `off`。
 * https://docs.novelai.net/en/image/qualitytags/
 */
export const NOVELAI_QUALITY_TOGGLE_OPTIONS = [
  'standard',
  'light',
  'off',
] as const

/**
 * NovelAI Undesired Content 预设，官方五档。排第一的是缺省档，必须等于
 * `NOVELAI_DEFAULT_UC_PRESET`（Heavy，网页端缺省；2026-11-17 改，之前缺省 none）。
 * https://docs.novelai.net/en/image/undesiredcontent/
 */
export const NOVELAI_UC_PRESET_OPTIONS = [
  'heavy',
  'light',
  'furry',
  'human',
  'none',
] as const

/** V4.5 Curated 官方只有 Heavy / Light / Human Focus，**没有 Furry Focus**。 */
export const NOVELAI_V45_CURATED_UC_PRESET_OPTIONS = [
  'heavy',
  'light',
  'human',
  'none',
] as const

/** Range constraints for numeric parameters */
export interface NumericRange {
  min: number
  max: number
  step: number
  default: number
}

/** Configuration for each capability, including default ranges */
export interface CapabilityConfig {
  capabilities: readonly ProviderCapability[]
  guidanceScale?: NumericRange
  steps?: NumericRange
  referenceStrength?: NumericRange
  img2imgStrength?: NumericRange
  cfgRescale?: NumericRange
  img2imgNoise?: NumericRange
  loraScale?: NumericRange
  qualityOptions?: readonly string[]
  /** GPT Image 2.6 构思复杂度档位（`complexityOptions[0]` = 官方缺省，不发）。 */
  complexityOptions?: readonly string[]
  /**
   * OpenAI Images API 收 `safety_identifier`（哈希过的用户标识，取代已废弃的
   * `user`）。官方指南只点名 2.5 / 2.6，所以只给这两代声明——gpt-image-2 未验证，
   * 别为它补，免得整条线路 400。
   */
  acceptsSafetyIdentifier?: true
  /**
   * OpenAI `/v1/images/edits` 收 `markup`（透明 PNG 标注层，与第一张图同宽高）。
   * 官方只点名 2.5 / 2.6；⛔ 与 `mask` 同发（官方禁止），所以只用在多框编号改图上。
   */
  acceptsMarkup?: true
  /**
   * GPT Image 2.5 / 2.6 输出格式（`[0]` = png = 不发）。⚠ svg 只在纯生成上成立：
   * 挂了参考图走 `/images/edits` 就没有这一档，所以 chip 在有参考图时不画、
   * 服务端拒「svg + 参考图」。
   */
  outputFormatOptions?: readonly string[]
  /** GIF 帧数档位（`[0]` = 官方缺省 = 不发）；只在 `outputFormat === 'gif'` 时有意义。 */
  gifFrameCountOptions?: readonly string[]
  /** GIF 每帧时长档位，毫秒（`[0]` = 官方缺省 = 不发）。 */
  gifFrameDurationOptions?: readonly string[]
  /** Resolution tiers the model accepts (e.g. 'auto' | '1K' | '2K' | '4K') */
  resolutionOptions?: readonly string[]
  aspectRatioOptions?: readonly string[]
  styleOptions?: readonly string[]
  backgroundOptions?: readonly string[]
  /** NovelAI 质量标签档位（`off` 为缺省 = 不追加标签）。 */
  qualityToggleOptions?: readonly string[]
  /** NovelAI Undesired Content 预设档位（`none` 为缺省）。 */
  ucPresetOptions?: readonly string[]
  /**
   * 扩散采样器档位（`samplerOptions[0]` 必须是 provider 的现行缺省 —— chip 停在
   * 缺省上就等于逐字保住此前硬编的那一档）。
   */
  samplerOptions?: readonly string[]
  /** PixAI `mode` 档位（**仅 Tsubaki 家族**，别的型号发了会 400）。 */
  pixaiModeOptions?: readonly string[]
  /**
   * PixAI `size` 档位。
   *
   * ⚠ 刻意**不复用** `resolution`：那一档在本仓是「1K / 2K / 4K 这把公共梯子」，
   * 规格 chip 的 `SPEC_IMAGE_RESOLUTION_TIERS` 就是照它画的。PixAI 的梯子是
   * `1k` / `1.5k`，两者没有交集 —— 挂到 `resolution` 上，规格 chip 会画出三格
   * 划掉的 1K/2K/4K 而 PixAI 真正的两档一格都出不来。一个键两把梯子，正是
   * 「同一个身份两种含义」那类 bug 的来源。
   */
  pixaiSizeOptions?: readonly string[]
  /** Maximum number of LoRAs that can be applied simultaneously */
  maxLoras?: number
  /** Maximum number of reference images supported (default: 1) */
  maxReferenceImages?: number
  /**
   * 其中最多几张可以是**人物**参考（角色卡图）。只在官方单独写了人物上限的型号上声明；
   * 不声明 = 不另设（只受 `maxReferenceImages` 管）。读者：卡片总线图片出口。
   */
  maxCharacterReferenceImages?: number
  /** How this adapter handles reference images (default: 'img2img') */
  referenceImageMode?: ReferenceImageMode
  /**
   * 只有挂了参考图才成立的能力，**逐模型**声明。⚠ 不能做成「这个能力键天生
   * 依赖参考图」：`background` 在 OpenAI 上文生图也能用，在火山 Seedream 5.0
   * Pro 上却写死「仅支持图生图场景」。同一个键两种前置，只能由配置说了算。
   */
  referenceDependentCapabilities?: readonly ProviderCapability[]
}

export const ADAPTER_CAPABILITIES: Record<AI_ADAPTER_TYPES, CapabilityConfig> =
  {
    [AI_ADAPTER_TYPES.NOVELAI]: {
      capabilities: [
        'negativePrompt',
        'guidanceScale',
        'steps',
        'seed',
        // ⚠ NAI 不用跨家共用的 `referenceStrength`（越高越像原图、发送时 1 − x）：
        // 官方的滑块叫 Strength、越大改得越多，这里原样发。
        'img2imgStrength',
        'cfgRescale',
        'img2imgNoise',
        // UC 预设适用于所有 NAI 档（V3 / V4.5 / V5）；质量标签逐模型 override 声明。
        'ucPreset',
        // 采样器适用于所有 NAI 档（官方 sampling 页没有分代）。D10 ⑤ 之前
        // worker 硬编 `k_euler_ancestral`，那一档现在是这张表的 options[0]。
        'sampler',
        // NovelAI does not support image analysis (reverse engineering)
      ],
      ucPresetOptions: NOVELAI_UC_PRESET_OPTIONS,
      samplerOptions: NOVELAI_SAMPLER_OPTIONS,
      guidanceScale: { min: 1, max: 20, step: 0.5, default: 5 },
      steps: { min: 1, max: 50, step: 1, default: 28 },
      img2imgStrength: NOVELAI_IMG2IMG_STRENGTH_RANGE,
      cfgRescale: { min: 0, max: 1, step: 0.05, default: 0 },
      img2imgNoise: { min: 0, max: 1, step: 0.01, default: 0 },
      maxReferenceImages: 1,
      // `referenceImages[0]` is always the img2img / inpaint base canvas.
      // Precise Reference lives on its own orthogonal track (`advancedParams.novelAi.preciseReferences[]`),
      // governed by `NOVELAI_GENERATION_CONTRACT`.
      referenceImageMode: 'img2img',
    },

    /**
     * PixAI（beta REST API，2026-09-20 核对 createImage 文档）。文生图**独此
     * 一条路**：不收 i2i / 参考图 / 编辑 / 视频，所以 `maxReferenceImages: 0`
     * 是如实声明，⛔ 不是保守值。
     *
     * 扩散旋钮住在请求体的 `sampling` 对象里且**只对 SDXL 档成立**
     * （Tsubaki 是 DiT，收的是 `mode` / `style`），所以 adapter 默认只留
     * provider 无条件都收的两项，其余逐模型声明。
     */
    [AI_ADAPTER_TYPES.IDEOGRAM]: {
      capabilities: ['quality', 'seed', 'inpaint', 'resolution'],
      qualityOptions: ['medium', 'low', 'high'],
      resolutionOptions: ['1K', '2K'],
      aspectRatioOptions: ['1:1'],
      maxReferenceImages: 5,
      referenceImageMode: 'native',
    },

    [AI_ADAPTER_TYPES.PIXAI]: {
      // `size` 两档对三个型号都成立（官方 body 字段没有按型号设限）；`mode` 是
      // Tsubaki 专属，逐模型 override 声明。
      capabilities: ['negativePrompt', 'seed', 'pixaiSize'],
      pixaiSizeOptions: PIXAI_SIZES,
      maxReferenceImages: 0,
    },

    [AI_ADAPTER_TYPES.FAL]: {
      capabilities: [
        'negativePrompt',
        'guidanceScale',
        'steps',
        'seed',
        'referenceStrength',
        'imageAnalysis',
        'lora',
      ],
      guidanceScale: { min: 1, max: 20, step: 0.5, default: 3.5 },
      steps: { min: 1, max: 50, step: 1, default: 28 },
      referenceStrength: { min: 0.01, max: 0.99, step: 0.01, default: 0.7 },
      loraScale: { min: 0.1, max: 2, step: 0.05, default: 1 },
      maxLoras: 5,
      maxReferenceImages: 1,
      referenceImageMode: 'img2img',
    },

    // Retired (gen4.5 adapter deleted, no reachable models) — kept as an
    // empty entry because the enum member stays. See DEEPSEEK/ANTHROPIC/XAI
    // below for the same "no image-generation controls" shape.
    [AI_ADAPTER_TYPES.RUNWAY]: {
      capabilities: [],
    },

    [AI_ADAPTER_TYPES.HUGGINGFACE]: {
      capabilities: [
        'negativePrompt',
        'guidanceScale',
        'steps',
        'seed',
        'imageAnalysis',
      ],
      guidanceScale: { min: 1, max: 20, step: 0.5, default: 7.5 },
      steps: { min: 1, max: 50, step: 1, default: 30 },
      maxReferenceImages: 1,
    },

    [AI_ADAPTER_TYPES.REPLICATE]: {
      capabilities: [
        'negativePrompt',
        'guidanceScale',
        'steps',
        'seed',
        'imageAnalysis',
        'lora',
      ],
      guidanceScale: { min: 1, max: 20, step: 0.5, default: 7.5 },
      steps: { min: 1, max: 50, step: 1, default: 28 },
      loraScale: { min: 0.1, max: 2, step: 0.05, default: 1 },
      // 2026-08-07 核实（Replicate 公开 schema 页）：唯一还在跑的 Replicate LoRA
      // 路线是 ILLUSTRIOUS_XL → `delta-lock/noobai-xl`，它的 `loras` 入参是一个
      // **不限长度**的列表（`"URL:Strength,URL:Strength,…"` 或 JSON list dumped
      // as string），schema 里没有任何数量上限。另一条 Replicate LoRA 路线
      // ANIMA_PENCIL_XL 已 available:false（`lucataco/animapencil-xl-v4` 端点 404）。
      // 旧值 2 是 2026-03 随首版 LoRA 支持写进来的、无注释无依据的保守数。
      //
      // ⚠ 这个数**不是 provider 的真实上限——真实上限是「没有」**。2026-09-18
      // 起它**一个读者都没有**：最后那个（`CapabilityForm` 的「加号还能不能按」
      // UI 闸）随能力驱动表单一起删了，专属 chip 行不派生 `lora`（LoRA 装配只在
      // LoRA 工作台）。字段留着是因为能力表是一张事实表，⛔ 但别再拿它做闸。
      // 已按 owner 2026-08-07「一把尺子也不要了」退役掉的：LoRA 装配台、卡片配方
      // 编译（H，eb295d23 / 6c3add69）、画布两条 generate 路径的
      // `.slice(0, maxLoras)`（J4，f9522e44）。
      // M（2026-08-07）退役了最后一个读它的画布件 `CharacterImageLoraControls`
      // 的加号闸——开工后查出该组件自 `04f8f6be`（08-05）起零渲染，owner 拍板
      // 「角色图不要 LoRA 能力」，组件整体删除，画布侧不再有任何 LoRA 入口。
      maxLoras: 3,
      maxReferenceImages: 1,
    },

    [AI_ADAPTER_TYPES.OPENAI]: {
      capabilities: [
        'quality',
        // `preview` = 生成中回传 partial image。曾经写成 UI 里的
        // `adapterType === OPENAI` 硬分支，2026-09-18 收进能力表 —— 逐字等价的
        // 一次搬迁（旧闸判的就是 adapter 而不是具体型号），⛔ 没有扩到别的 adapter。
        'preview',
        'resolution',
        'background',
        'style',
        'imageAnalysis',
      ],
      qualityOptions: ['auto', 'low', 'medium', 'high'],
      resolutionOptions: ['auto', '1K', '2K', '4K'],
      backgroundOptions: ['auto', 'transparent', 'opaque'],
      styleOptions: ['vivid', 'natural'],
      maxReferenceImages: 1,
      referenceImageMode: 'native',
    },

    [AI_ADAPTER_TYPES.DEEPSEEK]: {
      capabilities: [],
    },

    [AI_ADAPTER_TYPES.GEMINI]: {
      capabilities: ['resolution', 'imageAnalysis'],
      resolutionOptions: ['1K', '2K', '4K'],
      // Gemini 3 Pro Image accepts at most 14 images per prompt (of which ≤6
      // object and ≤5 human references).
      // https://ai.google.dev/gemini-api/docs/models/gemini-3-pro-image
      maxReferenceImages: 14,
      referenceImageMode: 'native',
    },

    // ⛔ No `guidanceScale`: the Ark image API lists no `guidance_scale` for any
    // 4.x / 5.x Seedream (it was a Seedream 3.0 knob), so the slider changed
    // nothing. Re-check the parameter table before bringing it back.
    // https://docs.byteplus.com/docs/en/modelark/image-generation-api.md
    [AI_ADAPTER_TYPES.VOLCENGINE]: {
      capabilities: ['seed', 'resolution', 'imageAnalysis'],
      resolutionOptions: ['2K', '4K'],
      maxReferenceImages: VOLCENGINE_SEEDREAM_MAX_REFERENCE_IMAGES,
      referenceImageMode: 'native',
    },

    // BytePlus ModelArk = 火山 Ark's international station serving the same
    // image API, so the image parameter surface must mirror VOLCENGINE above.
    // ⚠ Was `capabilities: []` while this route was video-only; leaving it
    // empty once Seedream landed here would silently strip seed / resolution
    // controls and drop maxReferenceImages to the conservative adapter floor
    // for every BytePlus image model.
    [AI_ADAPTER_TYPES.BYTEPLUS]: {
      capabilities: ['seed', 'resolution', 'imageAnalysis'],
      resolutionOptions: ['2K', '4K'],
      maxReferenceImages: VOLCENGINE_SEEDREAM_MAX_REFERENCE_IMAGES,
      referenceImageMode: 'native',
    },

    // Video-only route. This table drives the **image** parameter controls, and
    // H3 generates no images — hence empty, same as the LLM-only lines below.
    [AI_ADAPTER_TYPES.MINIMAX]: {
      capabilities: [],
    },
    [AI_ADAPTER_TYPES.MINIMAX_CN]: {
      capabilities: [],
    },
    [AI_ADAPTER_TYPES.KLING]: { capabilities: [] },
    // Video-only route (Sand AI MAGI-2) — no image parameter controls.
    [AI_ADAPTER_TYPES.SAND_AI]: {
      capabilities: [],
    },

    [AI_ADAPTER_TYPES.FISH_AUDIO]: {
      capabilities: ['voiceSelection', 'speed', 'sampleRate'],
    },

    [AI_ADAPTER_TYPES.ELEVENLABS]: {
      capabilities: ['voiceSelection', 'speed'],
    },

    [AI_ADAPTER_TYPES.ANTHROPIC]: {
      // Text-only LLM line (canvas assistant) — no image-generation
      // parameter controls.
      capabilities: [],
    },

    [AI_ADAPTER_TYPES.XAI]: {
      // Grok is a text/vision LLM line here — it reads images but never
      // generates them, so no image-generation parameter controls.
      capabilities: [],
    },

    [AI_ADAPTER_TYPES.HYPER3D_RODIN]: {
      capabilities: ['seed'] as const,
      maxReferenceImages: 5,
      referenceImageMode: 'native' as const,
    },

    [AI_ADAPTER_TYPES.RUNNER]: {
      capabilities: [
        'negativePrompt',
        'guidanceScale',
        'steps',
        'seed',
        'lora',
        'referenceStrength',
      ],
      guidanceScale: { min: 1, max: 15, step: 0.5, default: 7.5 },
      steps: { min: 1, max: 60, step: 1, default: 30 },
      loraScale: { min: 0.1, max: 2, step: 0.05, default: 1 },
      // v1 stock worker-comfyui can't download LoRAs at request time — only
      // pre-baked, allowlisted LoRAs are mountable (see runner-checkpoints.ts).
      maxLoras: 3,
      // img2img: one reference image, scaled to the target dimensions and
      // VAE-encoded into the KSampler latent (see workers/execution/src/providers/
      // runner/workflow-builder.ts). referenceStrength inverts to denoise.
      referenceStrength: { min: 0.01, max: 0.99, step: 0.01, default: 0.7 },
      referenceImageMode: 'img2img',
      maxReferenceImages: 1,
    },
  }

// ─── Per-Model Capability Overrides ─────────────────────────────
// When a model needs different capabilities than its adapter default,
// add an entry keyed by model ID (AI_MODELS enum value).
// Only specified fields are overridden; unspecified fall through to adapter.

const SEEDREAM_55_CAPABILITIES: Partial<CapabilityConfig> = {
  maxReferenceImages: 10,
  capabilities: [
    'seed',
    'resolution',
    'imageAnalysis',
    'background',
    'layerDecomposition',
  ],
  resolutionOptions: ['2K'],
  backgroundOptions: VOLCENGINE_SEEDREAM_BACKGROUND_OPTIONS,
  referenceDependentCapabilities: ['layerDecomposition'],
}

export const MODEL_CAPABILITY_OVERRIDES: Partial<
  Record<string, Partial<CapabilityConfig>>
> = {
  /**
   * Nano Banana 系列：合计最多 14 张参考（adapter 默认），其中人物参考 Pro ≤5、
   * 3 / 2.1 / 3.1 Flash ≤4（官方 2026-12-24 核对）。Flash Lite 官方没写人物上限，不声明。
   * https://ai.google.dev/gemini-api/docs/image-generation
   */
  [AI_MODELS.GEMINI_PRO_IMAGE]: { maxCharacterReferenceImages: 5 },
  [AI_MODELS.GEMINI_FLASH_IMAGE]: { maxCharacterReferenceImages: 4 },
  [AI_MODELS.GEMINI_NANO_BANANA_21]: { maxCharacterReferenceImages: 4 },
  [AI_MODELS.GEMINI_NANO_BANANA_3]: { maxCharacterReferenceImages: 4 },
  // Turbo（owner 11-02）：固定 8 步日程、CFG 1 —— 步数 / CFG / 负面词都不起作用，不摆出来。
  [AI_MODELS.QWEN_IMAGE_21_RUNNER]: {
    capabilities: ['seed'],
    maxLoras: 0,
    maxReferenceImages: 10,
    referenceImageMode: 'native',
  },
  // 步数蒸馏档：缺省照检查点推荐值（`runner-checkpoints.ts`），不是 SDXL 那套 30 步 / 7.5。
  // CFG 1 下负面词不起作用，不摆出来。
  [AI_MODELS.Z_IMAGE_TURBO_RUNNER]: {
    capabilities: [
      'guidanceScale',
      'steps',
      'seed',
      'lora',
      'referenceStrength',
    ],
    guidanceScale: { min: 1, max: 15, step: 0.5, default: 1 },
    steps: { min: 1, max: 60, step: 1, default: 9 },
  },
  [AI_MODELS.NOVELAI_V45_FULL]: {
    capabilities: [
      ...ADAPTER_CAPABILITIES[AI_ADAPTER_TYPES.NOVELAI].capabilities,
      'qualityToggle',
      // 遮罩重绘：V4.5 Full / Curated 各有自己的 `-inpainting` 模型。
      'inpaint',
    ],
    qualityToggleOptions: ['standard', 'off'],
  },
  [AI_MODELS.NOVELAI_V45_CURATED]: {
    capabilities: [
      ...ADAPTER_CAPABILITIES[AI_ADAPTER_TYPES.NOVELAI].capabilities,
      'qualityToggle',
      // 遮罩重绘：V4.5 Full / Curated 各有自己的 `-inpainting` 模型。
      'inpaint',
    ],
    qualityToggleOptions: ['standard', 'off'],
    // 官方 undesiredcontent 页：V4.5 Curated 没有 Furry Focus。
    ucPresetOptions: NOVELAI_V45_CURATED_UC_PRESET_OPTIONS,
  },
  // Light 质量标签只在 V5 声明；V4.5 只有 standard 质量标签。画中文字（台词 / 画面文字）
  // 不是专属 chip，逐模型上限见 `NOVELAI_TEXT_LIMITS`。
  [AI_MODELS.NOVELAI_V5_FULL]: {
    // 网页端 V5 缺省：CFG 4、28 步（NAI Launcher 2026-10-23 核对）。
    guidanceScale: { min: 1, max: 20, step: 0.5, default: 4 },
    steps: { min: 1, max: 50, step: 1, default: 28 },
    capabilities: [
      'negativePrompt',
      'guidanceScale',
      'steps',
      'seed',
      'img2imgStrength',
      'cfgRescale',
      'img2imgNoise',
      'ucPreset',
      'sampler',
      'qualityToggle',
      // 遮罩重绘。⛔ 不是一颗 chip —— 它要的是一块画布，长在参考图那一栏
      // （`getCapabilityFieldType` 对它返回 null）。
      'inpaint',
    ] as const,
    ucPresetOptions: NOVELAI_UC_PRESET_OPTIONS,
    samplerOptions: NOVELAI_SAMPLER_OPTIONS,
    qualityToggleOptions: NOVELAI_QUALITY_TOGGLE_OPTIONS,
  },
  // V5 Full Medium Effort（蒸馏档）：官方锁死 14 步 / k_euler_ancestral / cfg_rescale 0 /
  // Heavy UC 预设，忽略自定义负向提示词；仅开放 CFG、seed、质量标签、图生图强度/噪声与局部重绘。
  // ⚠ 声明 `capabilities` 是整体替换，因此不列 negativePrompt / steps / sampler / cfgRescale / ucPreset。
  [AI_MODELS.NOVELAI_V5_FULL_MEDIUM]: {
    guidanceScale: { min: 1, max: 20, step: 0.5, default: 4 },
    capabilities: [
      'guidanceScale',
      'seed',
      'img2imgStrength',
      'img2imgNoise',
      'qualityToggle',
      'inpaint',
    ] as const,
    qualityToggleOptions: NOVELAI_QUALITY_TOGGLE_OPTIONS,
  },
  [AI_MODELS.NOVELAI_V5_CURATED]: {
    // 网页端 V5 缺省：CFG 4、28 步（NAI Launcher 2026-10-23 核对）。
    guidanceScale: { min: 1, max: 20, step: 0.5, default: 4 },
    steps: { min: 1, max: 50, step: 1, default: 28 },
    capabilities: [
      'negativePrompt',
      'guidanceScale',
      'steps',
      'seed',
      'img2imgStrength',
      'cfgRescale',
      'img2imgNoise',
      'ucPreset',
      'sampler',
      'qualityToggle',
      // 遮罩重绘。⛔ 不是一颗 chip —— 它要的是一块画布，长在参考图那一栏
      // （`getCapabilityFieldType` 对它返回 null）。
      'inpaint',
    ] as const,
    ucPresetOptions: NOVELAI_UC_PRESET_OPTIONS,
    samplerOptions: NOVELAI_SAMPLER_OPTIONS,
    qualityToggleOptions: NOVELAI_QUALITY_TOGGLE_OPTIONS,
  },
  // SDXL 两档才有 `sampling`（steps / cfg / sampler）与 `loras`；Tsubaki 是 DiT，
  // 收的是 `mode` / `style`，那两样一个都不收。⚠ 声明 `capabilities` 是整体替换，
  // 所以这里连同 adapter 默认那两项一起写出。
  /**
   * Tsubaki 是 DiT：收 `mode`，不收 `sampling`（扩散旋钮）。⚠ 声明 `capabilities`
   * 是整体替换，所以 adapter 默认那三项要一起写出。
   * 官方：「Only available for the Tsubaki.2 and Tsubaki.3 model families.
   * Rejected with 400 INVALID_ARGUMENT on other model types.」
   */
  [AI_MODELS.PIXAI_TSUBAKI_2]: {
    capabilities: ['negativePrompt', 'seed', 'pixaiSize', 'pixaiMode'] as const,
    pixaiSizeOptions: PIXAI_SIZES,
    pixaiModeOptions: PIXAI_TSUBAKI_MODES,
    maxReferenceImages: 0,
  },
  [AI_MODELS.PIXAI_HARUKA_V2]: {
    capabilities: [
      'negativePrompt',
      'seed',
      'guidanceScale',
      'steps',
      'pixaiSize',
    ] as const,
    guidanceScale: { min: 1, max: 20, step: 0.5, default: 7 },
    steps: { min: 1, max: 50, step: 1, default: 28 },
    pixaiSizeOptions: PIXAI_SIZES,
    maxReferenceImages: 0,
  },
  [AI_MODELS.PIXAI_HOSHINO_V2]: {
    capabilities: [
      'negativePrompt',
      'seed',
      'guidanceScale',
      'steps',
      'pixaiSize',
    ] as const,
    guidanceScale: { min: 1, max: 20, step: 0.5, default: 7 },
    steps: { min: 1, max: 50, step: 1, default: 28 },
    pixaiSizeOptions: PIXAI_SIZES,
    maxReferenceImages: 0,
  },
  [AI_MODELS.OPENAI_GPT_IMAGE_2]: {
    maxReferenceImages: OPENAI_GPT_IMAGE_MAX_REFERENCE_IMAGES,
  },
  // No `input_fidelity` on any gpt-image model: OpenAI rejects it on 2.5 Flare
  // ("does not support the 'input_fidelity' parameter", prod 2026-10-08) and the
  // image-generation guide no longer documents it for any model.
  // GPT Image 2.6：在 2.5 那一套之上多一个 `complexity`，其余契约（六档画质、
  // 16 张参考图、透明背景、流式预览）官方未变。
  [AI_MODELS.OPENAI_GPT_IMAGE_26_FLARE]: {
    capabilities: [
      'quality',
      'complexity',
      'outputFormat',
      'gifFrameCount',
      'gifFrameDuration',
      'preview',
      'resolution',
      'background',
      'imageAnalysis',
    ],
    qualityOptions: ['auto', 'low', 'medium', 'high', 'xhigh', 'max'],
    complexityOptions: OPENAI_GPT_IMAGE_COMPLEXITY_OPTIONS,
    acceptsSafetyIdentifier: true,
    acceptsMarkup: true,
    outputFormatOptions: OPENAI_GPT_IMAGE_OUTPUT_FORMATS,
    gifFrameCountOptions: OPENAI_GPT_IMAGE_GIF_FRAME_COUNTS,
    gifFrameDurationOptions: OPENAI_GPT_IMAGE_GIF_FRAME_DURATIONS,
    maxReferenceImages: OPENAI_GPT_IMAGE_MAX_REFERENCE_IMAGES,
  },
  [AI_MODELS.OPENAI_GPT_IMAGE_26_SUNBURST]: {
    capabilities: [
      'quality',
      'complexity',
      'outputFormat',
      'gifFrameCount',
      'gifFrameDuration',
      'preview',
      'resolution',
      'background',
      'imageAnalysis',
    ],
    qualityOptions: ['auto', 'low', 'medium', 'high', 'xhigh', 'max'],
    complexityOptions: OPENAI_GPT_IMAGE_COMPLEXITY_OPTIONS,
    acceptsSafetyIdentifier: true,
    acceptsMarkup: true,
    outputFormatOptions: OPENAI_GPT_IMAGE_OUTPUT_FORMATS,
    gifFrameCountOptions: OPENAI_GPT_IMAGE_GIF_FRAME_COUNTS,
    gifFrameDurationOptions: OPENAI_GPT_IMAGE_GIF_FRAME_DURATIONS,
    maxReferenceImages: OPENAI_GPT_IMAGE_MAX_REFERENCE_IMAGES,
  },
  [AI_MODELS.OPENAI_GPT_IMAGE_25_FLARE]: {
    capabilities: [
      'quality',
      'outputFormat',
      'gifFrameCount',
      'gifFrameDuration',
      'preview',
      'resolution',
      'background',
      'imageAnalysis',
    ],
    qualityOptions: ['auto', 'low', 'medium', 'high', 'xhigh', 'max'],
    acceptsSafetyIdentifier: true,
    acceptsMarkup: true,
    outputFormatOptions: OPENAI_GPT_IMAGE_OUTPUT_FORMATS,
    gifFrameCountOptions: OPENAI_GPT_IMAGE_GIF_FRAME_COUNTS,
    gifFrameDurationOptions: OPENAI_GPT_IMAGE_GIF_FRAME_DURATIONS,
    maxReferenceImages: OPENAI_GPT_IMAGE_MAX_REFERENCE_IMAGES,
  },
  [AI_MODELS.OPENAI_GPT_IMAGE_25_SUNBURST]: {
    capabilities: [
      'quality',
      'outputFormat',
      'gifFrameCount',
      'gifFrameDuration',
      'preview',
      'resolution',
      'background',
      'imageAnalysis',
    ],
    qualityOptions: ['auto', 'low', 'medium', 'high', 'xhigh', 'max'],
    acceptsSafetyIdentifier: true,
    acceptsMarkup: true,
    outputFormatOptions: OPENAI_GPT_IMAGE_OUTPUT_FORMATS,
    gifFrameCountOptions: OPENAI_GPT_IMAGE_GIF_FRAME_COUNTS,
    gifFrameDurationOptions: OPENAI_GPT_IMAGE_GIF_FRAME_DURATIONS,
    maxReferenceImages: OPENAI_GPT_IMAGE_MAX_REFERENCE_IMAGES,
  },
  [AI_MODELS.FLUX_2_PRO]: {
    // fal T2I endpoint ignores refs; worker swaps to `/edit` when any are
    // attached (same pattern as flux-lora → `/image-to-image`). `/edit` is
    // native multi-ref, not img2img denoising — drop referenceStrength.
    maxReferenceImages: FAL_FLUX_2_PRO_MAX_REFERENCE_IMAGES,
    referenceImageMode: 'native' as const,
    // fal OpenAPI (2026-09-17) for `fal-ai/flux-2-pro` and `/edit`: inputs are
    // prompt / image_size / (image_urls) / seed / output_format /
    // safety_tolerance / enable_safety_checker only. No negative_prompt, no
    // guidance_scale, no num_inference_steps and no `loras` — the worker used
    // to serialize those into a body fal simply drops, so the UI controls and
    // the LoRA badge were fake.
    capabilities: ['seed', 'imageAnalysis'] as const,
  },
  [AI_MODELS.FLUX_2_PRO_EDIT]: {
    maxReferenceImages: FAL_FLUX_2_PRO_MAX_REFERENCE_IMAGES,
    referenceImageMode: 'native' as const,
    capabilities: ['seed', 'imageAnalysis'] as const,
  },
  [AI_MODELS.SEEDREAM_45]: {
    maxReferenceImages: 0,
    // Seedream 4.5 (via fal) supports 2K/4K output on top of the generic FAL
    // capability set — kept as a full override (not a merge) since
    // resolveConfig() replaces `capabilities` wholesale rather than
    // concatenating with the adapter default.
    // fal OpenAPI (2026-09-17): `…/seedream/v4.5/text-to-image` takes only
    // prompt / image_size / num_images / max_images / seed / sync_mode /
    // enable_safety_checker — no negative_prompt, guidance_scale,
    // num_inference_steps or `loras`, so none of those are declared.
    capabilities: ['seed', 'imageAnalysis', 'resolution'] as const,
    resolutionOptions: ['2K', '4K'],
  },
  [AI_MODELS.SEEDREAM_50_PRO]: {
    maxReferenceImages: FAL_SEEDREAM_MAX_REFERENCE_IMAGES,
    referenceImageMode: 'native' as const,
    // Same shape as the 4.5 override — full replacement, not a merge, because
    // resolveConfig() swaps `capabilities` wholesale. 5.0 tops out at 2K
    // (pricing tiers are ≤1536² and ≤2048²), so no 4K option here.
    // fal OpenAPI (2026-09-17): `bytedance/seedream/v5/pro/*` takes only
    // prompt / image_size / (image_urls) / num_images / output_format /
    // sync_mode / enable_safety_checker — none of the diffusion knobs, no
    // `loras`, and not even `seed`.
    capabilities: ['imageAnalysis', 'resolution'] as const,
    resolutionOptions: ['2K'],
  },
  // Ark 文档 2026-09-17 核实：Seedream 5.0 Pro 的参考图上限是 10（Lite / 4.5 /
  // 4.0 才是 14）。只覆盖这一项，resolveConfig() 是浅合并，adapter 的
  // capabilities / resolutionOptions 原样保留。
  // https://www.volcengine.com/docs/82379/1541523
  //
  // `background` 是 5.0 Pro 专属（Ark 文档 2026-09-18：模型支持一栏只列
  // Seedream 5.0 pro），所以它只能挂在这两条 override 上，⛔ 不能上移到
  // VOLCENGINE / BYTEPLUS 的 adapter 默认——那样 4.5 / 4.0 / 5.0 Lite 会一起
  // 长出一颗 provider 根本不收的 chip。声明 `capabilities` 会**整体替换**
  // adapter 默认，所以这里把原有三项一并写出。
  [AI_MODELS.SEEDREAM_50_PRO_VOLCENGINE]: {
    maxReferenceImages: 10,
    capabilities: [
      'seed',
      'resolution',
      'imageAnalysis',
      'background',
      'layerDecomposition',
    ] as const,
    backgroundOptions: VOLCENGINE_SEEDREAM_BACKGROUND_OPTIONS,
    referenceDependentCapabilities: [
      'background',
      'layerDecomposition',
    ] as const,
  },
  [AI_MODELS.SEEDREAM_50_PRO_BYTEPLUS]: {
    maxReferenceImages: 10,
    capabilities: [
      'seed',
      'resolution',
      'imageAnalysis',
      'background',
      'layerDecomposition',
    ] as const,
    backgroundOptions: VOLCENGINE_SEEDREAM_BACKGROUND_OPTIONS,
    referenceDependentCapabilities: [
      'background',
      'layerDecomposition',
    ] as const,
  },
  // Seedream 5.5（BytePlus 教程 2026-11-13）：参考图同样上限 10；透明底文生图
  // 也成立、图生图收至多 10 张且不要求输入带 alpha，所以 `background` **不**
  // 进 referenceDependentCapabilities —— 服务端的「恰好 1 张」前置也按这张表判。
  // 图层拆分仍要一张待拆分图。最高 2K（≤ 2048²×1.05²），不给 4K。
  // https://docs.byteplus.com/en/docs/modelark/seedream-5-5
  [AI_MODELS.SEEDREAM_55_VOLCENGINE]: SEEDREAM_55_CAPABILITIES,
  [AI_MODELS.SEEDREAM_55_BYTEPLUS]: SEEDREAM_55_CAPABILITIES,
  [AI_MODELS.SEEDREAM_50_LITE]: {
    maxReferenceImages: FAL_SEEDREAM_MAX_REFERENCE_IMAGES,
    referenceImageMode: 'native' as const,
    // Same fal input surface as 5.0 Pro (checked 2026-09-17) — the generic FAL
    // adapter default would otherwise expose negativePrompt / guidanceScale /
    // steps / referenceStrength / lora that this endpoint does not accept.
    // `bytedance/seedream/v5/lite/{text-to-image,edit}` has no `seed` either.
    capabilities: ['imageAnalysis'] as const,
  },
  [AI_MODELS.IDEOGRAM_3]: {
    maxReferenceImages: 0,
  },
  [AI_MODELS.FLUX_2_FLASH]: {
    maxReferenceImages: FAL_FLUX_2_FLASH_MAX_REFERENCE_IMAGES,
    referenceImageMode: 'native' as const,
    // fal OpenAPI (2026-09-17) for `fal-ai/flux-2/flash` and `/edit`: unlike
    // FLUX.2 [pro] this endpoint really does accept `guidance_scale`
    // (0–20, default 2.5), but still no negative_prompt / num_inference_steps.
    capabilities: ['guidanceScale', 'seed', 'imageAnalysis', 'lora'] as const,
    guidanceScale: { min: 0, max: 20, step: 0.5, default: 2.5 },
  },
  [AI_MODELS.FLUX_LORA]: {
    // B9 (D6): reference-image img2img enabled. The FAL adapter default
    // already carries `referenceStrength` + `referenceImageMode: 'img2img'`;
    // flipping this to 1 lets the LoRA workbench surface the reference-image
    // chip. The fal adapter swaps `fal-ai/flux-lora` → the `/image-to-image`
    // endpoint when a reference image is present.
    maxReferenceImages: 1,
    // fal OpenAPI (2026-09-17) for `fal-ai/flux-lora` and `/image-to-image`:
    // guidance_scale / num_inference_steps / loras / seed / (strength) but no
    // negative_prompt, so the inherited FAL default's negativePrompt control
    // was fake. Everything else on that default is kept.
    capabilities: [
      'guidanceScale',
      'steps',
      'seed',
      'referenceStrength',
      'imageAnalysis',
      'lora',
    ] as const,
  },
  [AI_MODELS.RECRAFT_V4_PRO]: {
    maxReferenceImages: 0,
  },
  [AI_MODELS.FLUX_KONTEXT_MAX]: {
    // fal `kontext/max/multi` has no `loras` input (OpenAPI checked 2026-09-11).
    capabilities: ['seed'] as const,
    maxReferenceImages: 4,
    referenceImageMode: 'native' as const,
  },
  [AI_MODELS.ANIMA_PENCIL_XL]: {
    maxReferenceImages: 0,
  },
  [AI_MODELS.ILLUSTRIOUS_XL]: {
    maxReferenceImages: 0,
  },
  // 3D models: image-to-3D — only `seed` from the generic capability set
  // applies. Per-model 3D-specific params (textured_mesh, octree_resolution,
  // remove_background) live on the 3D Studio page directly.
  [AI_MODELS.HUNYUAN3D_2_1]: {
    capabilities: ['seed'] as const,
    maxReferenceImages: 1,
    referenceImageMode: 'native' as const,
  },
  [AI_MODELS.HUNYUAN3D_V3]: {
    capabilities: ['seed'] as const,
    maxReferenceImages: 4,
    referenceImageMode: 'native' as const,
  },
  [AI_MODELS.HUNYUAN3D_V31_PRO]: {
    capabilities: ['seed'] as const,
    maxReferenceImages: 8,
    referenceImageMode: 'native' as const,
  },
  [AI_MODELS.TRELLIS_2]: {
    capabilities: ['seed'] as const,
    maxReferenceImages: 1,
    referenceImageMode: 'native' as const,
  },
  [AI_MODELS.TRIPOSR]: {
    capabilities: ['seed'] as const,
    maxReferenceImages: 1,
    referenceImageMode: 'native' as const,
  },
  [AI_MODELS.RODIN_GEN_2_5]: {
    capabilities: ['seed'] as const,
    maxReferenceImages: 5,
    referenceImageMode: 'native' as const,
  },
  // Seedance 2.0 reference-to-video endpoints accept image_urls up to 9 per
  // fal docs (https://fal.ai/models/bytedance/seedance-2.0/reference-to-video).
  // Inheriting the FAL adapter default of 1 silently truncated multi-ref runs.
  [AI_MODELS.SEEDANCE_20_REFERENCE]: {
    maxReferenceImages: 9,
    referenceImageMode: 'native' as const,
  },
  [AI_MODELS.SEEDANCE_20_FAST_REFERENCE]: {
    maxReferenceImages: 9,
    referenceImageMode: 'native' as const,
  },
}

/** Resolve effective capability config: model override → adapter fallback */
function resolveConfig(
  adapterType: AI_ADAPTER_TYPES,
  modelId?: string,
): CapabilityConfig {
  const base = ADAPTER_CAPABILITIES[adapterType]
  if (!modelId) return base
  const override = MODEL_CAPABILITY_OVERRIDES[modelId]
  if (!override) return base
  return { ...base, ...override }
}

// ─── Capability → UI Field Type Mapping ──────────────────────────

/** Check whether a given adapter (optionally a specific model) supports a capability */
export function hasCapability(
  adapterType: AI_ADAPTER_TYPES,
  capability: ProviderCapability,
  modelId?: string,
): boolean {
  return resolveConfig(adapterType, modelId).capabilities.includes(capability)
}

/** Get the full capability config for an adapter, with optional model-level override */
export function getCapabilityConfig(
  adapterType: AI_ADAPTER_TYPES,
  modelId?: string,
): CapabilityConfig {
  return resolveConfig(adapterType, modelId)
}

/** Get the maximum number of reference images (default: 1), with optional model override */
export function getMaxReferenceImages(
  adapterType: AI_ADAPTER_TYPES,
  modelId?: string,
): number {
  return resolveConfig(adapterType, modelId).maxReferenceImages ?? 1
}

/** 人物参考图上限（角色卡图）；官方没单独写的型号 = 不另设（`Infinity`）。 */
export function getMaxCharacterReferenceImages(
  adapterType: AI_ADAPTER_TYPES,
  modelId?: string,
): number {
  return (
    resolveConfig(adapterType, modelId).maxCharacterReferenceImages ?? Infinity
  )
}

/** Get how reference images are handled (default: 'img2img'), with optional model override */
export function getReferenceImageMode(
  adapterType: AI_ADAPTER_TYPES,
  modelId?: string,
): ReferenceImageMode {
  return resolveConfig(adapterType, modelId).referenceImageMode ?? 'img2img'
}

export type CapabilityFieldType =
  | 'slider'
  | 'select'
  | 'toggle'
  | 'text'
  | 'textarea'
  | 'seed'
  | 'lora'

/** Map a user-configurable capability to its field type for data-driven rendering */
export function getCapabilityFieldType(
  cap: ProviderCapability,
): CapabilityFieldType | null {
  const map: Partial<Record<ProviderCapability, CapabilityFieldType>> = {
    negativePrompt: 'textarea',
    guidanceScale: 'slider',
    steps: 'slider',
    referenceStrength: 'slider',
    img2imgStrength: 'slider',
    cfgRescale: 'slider',
    img2imgNoise: 'slider',
    seed: 'seed',
    quality: 'select',
    complexity: 'select',
    outputFormat: 'select',
    gifFrameCount: 'select',
    gifFrameDuration: 'select',
    background: 'select',
    qualityToggle: 'select',
    ucPreset: 'select',
    sampler: 'select',
    pixaiMode: 'select',
    pixaiSize: 'select',
    layerDecomposition: 'toggle',
    style: 'select',
    preview: 'toggle',
    lora: 'lora',
    // imageAnalysis is not user-configurable — no field type
  }
  return map[cap] ?? null
}
