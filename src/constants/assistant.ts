import { LLM_TEXT_MODEL_IDS } from '@/constants/config'
import { AI_ADAPTER_TYPES } from '@/constants/providers'

export const ASSISTANT_MEDIA_LIMITS = {
  /**
   * **送进模型的上限**。超出的部分由 `getAssistantMediaInputs` 截断，并把丢了
   * 几个如实告诉模型（模型被要求主动说出来），不是静默丢弃。
   */
  maxReferences: 8,
  /**
   * **请求体的绝对天花板**，只用于 Zod 校验，比 `maxReferences` 宽。
   *
   * ⚠ 两个数是两件事，别合并：schema 若也卡 8，第 9 个附件会让**整轮对话** 400
   * （用户连打好的字一起丢掉），而且吐的是 Zod 的英文裸串。放宽之后，9–32 走
   * 「截断 + 告知」那条体面路径；超过 32 才判为异常载荷拒掉，防滥用的作用仍在。
   */
  maxReferencesPayload: 32,
  maxUrlLength: 4000,
  maxLabelLength: 160,
  maxVideoBytes: 50 * 1024 * 1024,
  geminiInlineMaxBytes: 20 * 1024 * 1024,
  geminiFilePollIntervalMs: 1000,
  geminiFilePollTimeoutMs: 60_000,
} as const

export const ASSISTANT_IMAGE_LIMITS = {
  [AI_ADAPTER_TYPES.GEMINI]: {
    maxImageBytes: null,
    maxBase64ImageBytes: null,
    maxTotalImageBytes: null,
    maxRequestBytes: 100_000_000,
  },
  [AI_ADAPTER_TYPES.OPENAI]: {
    maxImageBytes: null,
    maxBase64ImageBytes: null,
    maxTotalImageBytes: null,
    maxRequestBytes: 512_000_000,
  },
  [AI_ADAPTER_TYPES.ANTHROPIC]: {
    maxImageBytes: null,
    maxBase64ImageBytes: 10_000_000,
    maxTotalImageBytes: null,
    maxRequestBytes: 32_000_000,
  },
  [AI_ADAPTER_TYPES.XAI]: {
    maxImageBytes: 20 * 1024 * 1024,
    maxBase64ImageBytes: null,
    maxTotalImageBytes: null,
    maxRequestBytes: null,
  },
  [AI_ADAPTER_TYPES.DEEPSEEK]: {
    maxImageBytes: 32 * 1024 * 1024,
    maxBase64ImageBytes: null,
    maxTotalImageBytes: 64 * 1024 * 1024,
    maxRequestBytes: 48 * 1024 * 1024,
  },
} as const

/**
 * 「能看视频」有两档，不是一个布尔（AI 导演内核 · 切片 2 · §4.3）。
 *
 * 布尔的问题是它把两件成本、覆盖面、可复现性都不同的事压成了同一个 true：
 *  - `native` = **视频本体**进模型（Gemini `fileData` / `inlineData`）。运镜、节奏、
 *    动作连贯性只有这一档看得见 —— 帧序列里两帧之间发生了什么，帧本身不说。
 *    代价是 🔬 实测 ≈5,450 token/分钟，随时长线性。
 *  - `frames` = 看不了视频本体，但能吃图。由抽帧管线把视频变成 N 张**确定性**
 *    关键帧再当图片送进去。一致性审片、画风、角色长相这类静态观察它够用，
 *    而且便宜、可复跑（同一个视频＋同一份参数 → 同一组帧）。
 *
 * ⚠ **`false` 是「连图都吃不了」**，不是「只是没接视频」：`frames` 档的前提就是
 * `image: true`，所以纯文本模型永远是 `false`。
 */
export const ASSISTANT_VIDEO_TIERS = {
  native: 'native',
  frames: 'frames',
} as const

export type AssistantVideoTier =
  (typeof ASSISTANT_VIDEO_TIERS)[keyof typeof ASSISTANT_VIDEO_TIERS]

export interface AssistantMediaCapability {
  image: boolean
  /** `false` = 一档都没有。两档的区别见 `ASSISTANT_VIDEO_TIERS`。 */
  video: AssistantVideoTier | false
}

/**
 * ⚠ **`video` 的档位跟着 `image` 走**：能吃图就至少是 `frames`（抽帧管线把视频
 * 降级成图，不需要 provider 那边有任何新能力），吃不了图就只能是 `false`。
 * 新开一个 provider 时先把 `image` 定对，`video` 只在**实测过视频直传**之后
 * 才允许写 `native`。
 */
export const ASSISTANT_MEDIA_CAPABILITIES: Record<
  AI_ADAPTER_TYPES,
  AssistantMediaCapability
> = {
  [AI_ADAPTER_TYPES.OPENAI]: {
    image: true,
    video: ASSISTANT_VIDEO_TIERS.frames,
  },
  [AI_ADAPTER_TYPES.GEMINI]: {
    image: true,
    video: ASSISTANT_VIDEO_TIERS.native,
  },
  [AI_ADAPTER_TYPES.DEEPSEEK]: {
    image: true,
    video: ASSISTANT_VIDEO_TIERS.frames,
  },
  /**
   * ⚠ Claude 与 Grok 从前写着 `video: false`，与上面那条「能吃图就至少是 frames」自相
   *   矛盾（2026-10-15 看图期第二段改正）。frames 档不要 provider 有任何视频能力：浏览器抽好的
   *   帧当图片送进去，走的就是这两家已经在用的看图那条路。⛔ 别因为「它们不收视频文件」改回
   *   `false` —— 那是 `native` 的事，这里写的是 `frames`。
   */
  [AI_ADAPTER_TYPES.ANTHROPIC]: {
    image: true,
    video: ASSISTANT_VIDEO_TIERS.frames,
  },
  // grok-4.7 takes `text, image → text` (20MiB, jpg/png), and
  // `xaiTextCompletion` sends images as OpenAI multimodal content parts — so
  // this `true` is backed by a real code path, not just a spec sheet.
  [AI_ADAPTER_TYPES.XAI]: { image: true, video: ASSISTANT_VIDEO_TIERS.frames },
  [AI_ADAPTER_TYPES.VOLCENGINE]: { image: false, video: false },
  [AI_ADAPTER_TYPES.BYTEPLUS]: { image: false, video: false },
  [AI_ADAPTER_TYPES.MINIMAX]: { image: false, video: false },
  [AI_ADAPTER_TYPES.MINIMAX_CN]: { image: false, video: false },
  [AI_ADAPTER_TYPES.KLING]: { image: false, video: false },
  [AI_ADAPTER_TYPES.SAND_AI]: { image: false, video: false },
  [AI_ADAPTER_TYPES.HUGGINGFACE]: { image: false, video: false },
  [AI_ADAPTER_TYPES.FAL]: { image: false, video: false },
  [AI_ADAPTER_TYPES.RUNWAY]: { image: false, video: false },
  [AI_ADAPTER_TYPES.REPLICATE]: { image: false, video: false },
  // NovelAI is an image generator (BYOK), not an assistant LLM. The
  // assistant can *recommend* NovelAI catalog ids via workbench state;
  // it cannot route chat/vision through this adapter.
  [AI_ADAPTER_TYPES.NOVELAI]: { image: false, video: false },
  // 出图，不读图 —— 与 NovelAI 同处境。
  [AI_ADAPTER_TYPES.PIXAI]: { image: false, video: false },
  [AI_ADAPTER_TYPES.IDEOGRAM]: { image: false, video: false },
  [AI_ADAPTER_TYPES.FISH_AUDIO]: { image: false, video: false },
  [AI_ADAPTER_TYPES.HYPER3D_RODIN]: { image: false, video: false },
  [AI_ADAPTER_TYPES.RUNNER]: { image: false, video: false },
  [AI_ADAPTER_TYPES.ELEVENLABS]: { image: false, video: false },
}

/**
 * Adapter defaults describe the first assistant model for that provider. A
 * provider may also expose a tier with a different modality contract; those
 * exceptions live here so selecting one tier never changes its siblings.
 */
const ASSISTANT_MODEL_MEDIA_CAPABILITIES: Readonly<
  Partial<Record<string, AssistantMediaCapability>>
> = {
  [LLM_TEXT_MODEL_IDS.DEEPSEEK_V4_PRO]: { image: false, video: false },
}

/**
 * ⭐ 能力只有**一个来源**：厂商默认（上表）+ 按型号的例外（`ASSISTANT_MODEL_MEDIA_CAPABILITIES`）。
 * 下面几个读法的 `modelId` **必填**（值可以是 `undefined` = 那一家的默认档）：只按厂商判会把
 * DeepSeek V4 Pro 当成能看图（2026-10-15 对齐第三片）—— 调用方得说出这一轮真正用的型号。
 */
function getAssistantMediaCapability(
  adapterType: AI_ADAPTER_TYPES,
  modelId: string | undefined,
): AssistantMediaCapability {
  return (
    (modelId ? ASSISTANT_MODEL_MEDIA_CAPABILITIES[modelId] : undefined) ??
    ASSISTANT_MEDIA_CAPABILITIES[adapterType]
  )
}

/**
 * ⭐ **「助手那一家」的唯一顺序**（owner 2026-10-15「全跟助手」）。
 *
 * 助手模型选「自动」时，按这个顺序取创作者**第一家配了 key 的**，用那一家的默认型号
 * （路由表里它的第一条），chip 上写出来（「自动 · DeepSeek V4.1 Flash」）。助手的每一次
 * 调用、以及助手以外那几样小功能（标签台翻译、「满意」评估、卡片编译、3D 预检、试读、
 * 旧助手的查证）都用同一个选择 —— 服务端 `resolveAssistantRoute`，chip 读同一份
 * `pickAutoAssistantRouteModel`。
 *
 * ⚠ 此前同一件事有五份顺序（自动对话、看图借路、出错换家、自带联网借路、规划器），
 *   「自动」下对话与看图可以落在两家。现在只剩这一份；看图、规划器按能力从它里面筛，
 *   ⛔ 不另排一份。出错换家与借路都已删掉（owner 2026-10-15：⛔ 不在创作者不知情时花别家的 key）。
 * ⚠ 排法沿用原「自动」对话那一份（`LLM_TEXT_ADAPTERS`）：选「自动」的人主模型落在哪家
 *   不变；Gemini 打头也与面板缺 key 时引导去配的那一家（AI Studio 免费档）一致。
 */
export const ASSISTANT_PROVIDER_ORDER = [
  AI_ADAPTER_TYPES.GEMINI,
  AI_ADAPTER_TYPES.DEEPSEEK,
  AI_ADAPTER_TYPES.OPENAI,
  AI_ADAPTER_TYPES.ANTHROPIC,
  AI_ADAPTER_TYPES.XAI,
] as const

export type AssistantProvider = (typeof ASSISTANT_PROVIDER_ORDER)[number]

/**
 * 「自动」下**纯问答轮**（`isAssistantQuestionTurn`）换的同家快档：只省 token，⛔ 不换家、
 * 不换 key。没列的那家问答轮照用默认档（Gemini / DeepSeek 的默认档本来就是快档）。
 * 点名了具体模型的不换 —— 点名的就是这一轮跑的。
 */
export const ASSISTANT_AUTO_QUESTION_MODEL_IDS: Partial<
  Record<AssistantProvider, string>
> = {
  [AI_ADAPTER_TYPES.OPENAI]: LLM_TEXT_MODEL_IDS.OPENAI_GPT_6_LUNA,
}

/**
 * 同一厂商内的快档模型（owner 2026-12-01 授权，方案 B）：供认知前哨 / 心情规划、历史摘要、
 * 后台反思、学口头禅、轮末记记忆、口味提炼等轻量辅助调用使用。
 * ⛔ 绝不跨厂商、不碰别家 key；自定义代理的非目录型号原样保留。
 */
export const ASSISTANT_FAST_TIER_MODEL_IDS: Record<AssistantProvider, string> =
  {
    [AI_ADAPTER_TYPES.OPENAI]: LLM_TEXT_MODEL_IDS.OPENAI_GPT_6_LUNA,
    [AI_ADAPTER_TYPES.GEMINI]: LLM_TEXT_MODEL_IDS.GEMINI_3_8_FLASH,
    [AI_ADAPTER_TYPES.DEEPSEEK]: LLM_TEXT_MODEL_IDS.DEEPSEEK_FLASH,
    [AI_ADAPTER_TYPES.ANTHROPIC]: LLM_TEXT_MODEL_IDS.CLAUDE_HAIKU_5_5,
    [AI_ADAPTER_TYPES.XAI]: LLM_TEXT_MODEL_IDS.XAI_GROK_4_7,
  }

const KNOWN_LLM_TEXT_MODEL_IDS: ReadonlySet<string> = new Set(
  Object.values(LLM_TEXT_MODEL_IDS),
)

/**
 * 在用户所选同一厂商内挑快档：目录内型号换成该厂商快档，自定义型号或未列出的厂商原样返回。
 */
export function resolveAssistantFastModelId(
  adapterType: AI_ADAPTER_TYPES,
  modelId: string,
): string {
  if (!isAssistantProvider(adapterType)) return modelId
  if (!KNOWN_LLM_TEXT_MODEL_IDS.has(modelId)) return modelId
  return ASSISTANT_FAST_TIER_MODEL_IDS[adapterType]
}

export function isAssistantProvider(
  adapterType: AI_ADAPTER_TYPES,
): adapterType is AssistantProvider {
  return (ASSISTANT_PROVIDER_ORDER as readonly AI_ADAPTER_TYPES[]).includes(
    adapterType,
  )
}

export function assistantAdapterSupportsImage(
  adapterType: AI_ADAPTER_TYPES,
  modelId: string | undefined,
): boolean {
  return getAssistantMediaCapability(adapterType, modelId).image
}

/** 这条路能把视频看到哪一档。`false` = 一档都不行。 */
export function assistantAdapterVideoTier(
  adapterType: AI_ADAPTER_TYPES,
  modelId: string | undefined,
): AssistantVideoTier | false {
  return getAssistantMediaCapability(adapterType, modelId).video
}

/**
 * 「这条路能不能满足我要的那一档」。
 *
 * ⚠ **调用方必须显式说出自己要哪一档** —— 老的 `assistantAdapterSupportsMedia(
 * adapter, 'video')` 之所以要删掉，就是因为它让「问运镜」和「逐帧比对」共用一个
 * 答案：前者只有 `native` 做得到，后者 `frames` 就够。合成一个布尔的表现是
 * 二选一的坏结果 —— 要么把能抽帧的模型也拒掉，要么让抽帧档去回答运镜问题。
 *
 * 档位是有序的：`native` 能满足 `frames`（视频本体都在了，逐帧比对当然做得到），
 * 反过来不成立。
 */
export function assistantAdapterSatisfiesVideoTier(
  adapterType: AI_ADAPTER_TYPES,
  requiredTier: AssistantVideoTier,
  modelId: string | undefined,
): boolean {
  const tier = assistantAdapterVideoTier(adapterType, modelId)
  if (tier === false) return false
  if (requiredTier === ASSISTANT_VIDEO_TIERS.native) {
    return tier === ASSISTANT_VIDEO_TIERS.native
  }
  return true
}

/**
 * 「这条路吃不了这种附件」的结构化错误 —— **三个抛出点共用一份**
 * （`prompt-assistant` / `node-assistant` / 视频分析路由）。
 *
 * ⚠ 原来三处各写各的字面量，`errorCode` 还是靠 `ASSISTANT_${kind.toUpperCase()}_UNSUPPORTED`
 * 拼出来的 —— 同一个错三份定义，改一处就是漂移。
 *
 * ⚠ `i18nKey` 一字未改：`normalizeI18nKey` 会剥掉 `errors.` 前缀，实际查的是
 * **`Errors.assistant.videoUnsupported`**（三语已在位，文案就是「请选择 Gemini，
 * 或移除视频参考」——§4.3 要求的「明说需 Gemini key」已经落在这句上）。
 * Hard Rule 8 由前端据 `errorCode` 路由到 `QuickSetupDialog`。
 */
export const ASSISTANT_MEDIA_UNSUPPORTED_ERRORS = {
  audio: {
    code: 'ASSISTANT_AUDIO_UNSUPPORTED',
    httpStatus: 400,
    i18nKey: 'errors.assistant.audioUnsupported',
    message:
      'The selected assistant model cannot analyze audio. Select Gemini.',
  },
  image: {
    code: 'ASSISTANT_IMAGE_UNSUPPORTED',
    httpStatus: 400,
    i18nKey: 'errors.assistant.imageUnsupported',
    message: 'The selected assistant model cannot analyze images.',
  },
  video: {
    code: 'ASSISTANT_VIDEO_UNSUPPORTED',
    httpStatus: 400,
    i18nKey: 'errors.assistant.videoUnsupported',
    message:
      'The selected assistant model cannot analyze video. A Gemini key analyzes video directly.',
  },
} as const

/**
 * 对话标题由助手按内容起（owner 2026-10-27「AI 自动起标题」：截第一句时一串同名，分不清）。
 * 第一次落库建行时在后台起一次；起好之前先挂截第一句的那一版。
 */
export const ASSISTANT_CONVERSATION_TITLE = {
  /** 自己的时限，⛔ 挂请求的 signal（`after` 里跑）。 */
  timeoutMs: 20_000,
  /** 喂给模型的原料（第一句 + 第一段回复）最多几个字。 */
  materialChars: 1_200,
  /** 起出来的标题最多几个字（中文约一行；超了截掉，⛔ 带「…」）。 */
  maxChars: 24,
} as const
