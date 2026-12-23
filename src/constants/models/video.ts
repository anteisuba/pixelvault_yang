import { FEATURE_FLAGS } from '@/constants/feature-flags'
import {
  AI_ADAPTER_TYPES,
  getDefaultProviderConfig,
} from '@/constants/providers'
import { AI_MODELS } from '@/constants/models/enum'
import type { ModelOption } from '@/constants/models/types'

/**
 * Modal H3 Runner cold-start + two-pass 1080p render budget (15 min).
 * Matches `EXECUTION_WORKER.RUNNER_VIDEO_TIMEOUT_MS` and `h3_app.py` timeout=900.
 */
const RUNNER_H3_VIDEO_TIMEOUT_MS = 900_000

/**
 * 视频条目的用途，与图片侧的 `imageKind` 同形（见 `models/image.ts`）。
 *
 * - `generate` 通用生成：Video 工作台、画布、助手目录只列这一类
 * - `edit` 必须带一段参考视频的编辑端点：只归编辑入口，不进生成选择器
 *
 * ⛔ 不从 `requiresReferenceImage` 之类的能力位推导用途——能力不等于用途。
 */
export const VIDEO_KIND = {
  GENERATE: 'generate',
  EDIT: 'edit',
} as const

export type VideoKind = (typeof VIDEO_KIND)[keyof typeof VIDEO_KIND]

export const DEFAULT_VIDEO_KIND: VideoKind = VIDEO_KIND.GENERATE

/** The role of a video entry — defaults to generate when unset. */
export function resolveVideoKind(model: ModelOption): VideoKind {
  return model.videoKind ?? DEFAULT_VIDEO_KIND
}

/**
 * Video generation models, ordered by recommendation. Keep only models with a
 * distinct role in short video, reference video, native audio, or budget use.
 */
export const VIDEO_MODEL_OPTIONS: ModelOption[] = [
  {
    id: AI_MODELS.SEEDANCE_20_FAST,
    cost: 4,
    adapterType: AI_ADAPTER_TYPES.FAL,
    providerConfig: getDefaultProviderConfig(AI_ADAPTER_TYPES.FAL),
    externalModelId: 'bytedance/seedance-2.0/fast/text-to-video',
    outputType: 'VIDEO',
    // Retired 2026-11-11（owner：字节模型只走官方火山 / BytePlus，fal 转售下架）—
    // entry kept so archived generations still resolve a label. See RETIRED_MODEL_IDS.
    available: false,
    officialUrl:
      'https://fal.ai/models/bytedance/seedance-2.0/fast/text-to-video',
    timeoutMs: 300_000,
    qualityTier: 'standard',
    i2vModelId: 'bytedance/seedance-2.0/fast/image-to-video',
    videoDefaults: {
      generateAudio: true,
      resolution: '720p',
    },
  },
  {
    id: AI_MODELS.SEEDANCE_20,
    cost: 6,
    adapterType: AI_ADAPTER_TYPES.FAL,
    providerConfig: getDefaultProviderConfig(AI_ADAPTER_TYPES.FAL),
    externalModelId: 'bytedance/seedance-2.0/text-to-video',
    outputType: 'VIDEO',
    // Retired 2026-11-11（owner：字节模型只走官方火山 / BytePlus，fal 转售下架）—
    // entry kept so archived generations still resolve a label. See RETIRED_MODEL_IDS.
    available: false,
    officialUrl: 'https://fal.ai/models/bytedance/seedance-2.0/text-to-video',
    timeoutMs: 300_000,
    qualityTier: 'premium',
    i2vModelId: 'bytedance/seedance-2.0/image-to-video',
    videoDefaults: {
      generateAudio: true,
      resolution: '720p',
    },
  },
  {
    id: AI_MODELS.HAPPYHORSE_10,
    cost: 5,
    adapterType: AI_ADAPTER_TYPES.FAL,
    providerConfig: getDefaultProviderConfig(AI_ADAPTER_TYPES.FAL),
    // v1.1 (2026) — adds synchronized native audio, multilingual lip-sync and
    // 1080p. Both v1.1 and v1.0 sit in the top 5 of the Artificial Analysis
    // video arena; v1.1 is the direct successor so the enum id stays.
    externalModelId: 'alibaba/happy-horse/v1.1/text-to-video',
    outputType: 'VIDEO',
    available: true,
    officialUrl: 'https://fal.ai/models/alibaba/happy-horse/v1.1/text-to-video',
    timeoutMs: 300_000,
    qualityTier: 'premium',
    i2vModelId: 'alibaba/happy-horse/v1.1/image-to-video',
    videoDefaults: {
      generateAudio: true,
      resolution: '720p',
    },
  },
  {
    id: AI_MODELS.WAN_30,
    // $0.10/s at the 720p base tier — the cheapest premium video in the
    // catalog per second (HappyHorse $0.14, Kling $0.112, Seedance 2.0
    // $0.3034). Priced at 5 to sit level with HappyHorse: cheaper per second,
    // but the 30s ceiling makes a typical run land higher.
    cost: 5,
    adapterType: AI_ADAPTER_TYPES.FAL,
    providerConfig: getDefaultProviderConfig(AI_ADAPTER_TYPES.FAL),
    externalModelId: 'alibaba/wan-3.0/text-to-video',
    outputType: 'VIDEO',
    available: true,
    officialUrl: 'https://fal.ai/models/alibaba/wan-3.0/text-to-video',
    // ⚠ `timeoutMs` bounds the **submit** step only — the worker passes it to
    // `step.do('submit-provider', { timeout })`. The wait budget for the
    // generation itself is `maxAttempts × pollIntervalMs`
    // (EXECUTION_WORKER: 200 × 3s = 600s), which is global, not per-model.
    // Raising this number does nothing for long renders; don't "fix" a 30s
    // timeout here.
    timeoutMs: 300_000,
    qualityTier: 'premium',
    // Same endpoint family: t2v takes `prompt`, i2v takes `start_image_url`
    // (+ optional `end_image_url` — the first fal video model in the catalog
    // that can actually do first+last frame).
    i2vModelId: 'alibaba/wan-3.0/image-to-video',
    videoDefaults: {
      generateAudio: true,
      // fal defaults to 1080p; the catalog pins 720p so the price the user
      // sees (unit-prices is a 720p-based figure) matches what we send.
      resolution: '720p',
    },
  },
  {
    id: AI_MODELS.WAN_30_REFERENCE,
    cost: 5,
    adapterType: AI_ADAPTER_TYPES.FAL,
    providerConfig: getDefaultProviderConfig(AI_ADAPTER_TYPES.FAL),
    externalModelId: 'alibaba/wan-3.0/reference-to-video',
    outputType: 'VIDEO',
    available: true,
    officialUrl: 'https://fal.ai/models/alibaba/wan-3.0/reference-to-video',
    timeoutMs: 300_000,
    qualityTier: 'premium',
    requiresReferenceImage: true,
    videoDefaults: {
      generateAudio: true,
      resolution: '720p',
    },
  },
  {
    id: AI_MODELS.VEO_31,
    cost: 8,
    adapterType: AI_ADAPTER_TYPES.FAL,
    providerConfig: getDefaultProviderConfig(AI_ADAPTER_TYPES.FAL),
    externalModelId: 'fal-ai/veo3.1',
    outputType: 'VIDEO',
    // Retired 2026-07-26 — dropped out of the top 5 on all three Artificial
    // Analysis video arenas and was the priciest entry (8 credits).
    available: false,
    officialUrl: 'https://fal.ai/models/fal-ai/veo3.1',
    timeoutMs: 300_000,
    qualityTier: 'premium',
    i2vModelId: 'fal-ai/veo3.1/reference-to-video',
    videoDefaults: {
      resolution: '1080p',
      generateAudio: true,
    },
  },
  {
    id: AI_MODELS.GEMINI_OMNI_FLASH,
    cost: 6,
    adapterType: AI_ADAPTER_TYPES.GEMINI,
    providerConfig: getDefaultProviderConfig(AI_ADAPTER_TYPES.GEMINI),
    externalModelId: 'gemini-omni-1.1-flash',
    outputType: 'VIDEO',
    available: true,
    officialUrl: 'https://ai.google.dev/gemini-api/docs/omni',
    timeoutMs: 300_000,
    qualityTier: 'premium',
    videoDefaults: {
      generateAudio: true,
      resolution: '720p',
    },
  },
  {
    id: AI_MODELS.KLING_45_PREVIEW,
    cost: 6,
    adapterType: AI_ADAPTER_TYPES.KLING,
    providerConfig: getDefaultProviderConfig(AI_ADAPTER_TYPES.KLING),
    externalModelId: 'kling-4.5-preview',
    outputType: 'VIDEO',
    available: true,
    officialUrl:
      'https://kling.ai/document-api/api/video/4-5-preview/text-to-video',
    timeoutMs: 600_000,
    qualityTier: 'premium',
    maxPromptChars: 52000,
    videoDefaults: { resolution: '1080p' },
  },
  {
    id: AI_MODELS.KLING_V3_PRO,
    cost: 6,
    adapterType: AI_ADAPTER_TYPES.FAL,
    providerConfig: getDefaultProviderConfig(AI_ADAPTER_TYPES.FAL),
    externalModelId: 'fal-ai/kling-video/v3/pro/text-to-video',
    outputType: 'VIDEO',
    available: true,
    officialUrl:
      'https://fal.ai/models/fal-ai/kling-video/v3/pro/text-to-video',
    timeoutMs: 300_000,
    qualityTier: 'premium',
    i2vModelId: 'fal-ai/kling-video/v3/pro/image-to-video',
    videoDefaults: {
      negativePrompt: 'blur, distort, and low quality',
      cfgScale: 0.5,
      generateAudio: true,
      resolution: '1080p',
    },
  },
  {
    // Kling VIDEO 3.0 Omni (O3) Pro. fal kling-video/o3/pro/*: prompt, duration
    // (3–15s), generate_audio, aspect_ratio (t2v), image_url + end_image_url
    // (i2v). No negative_prompt / cfg_scale, unlike V3 Pro.
    id: AI_MODELS.KLING_O3_PRO,
    cost: 7,
    adapterType: AI_ADAPTER_TYPES.FAL,
    providerConfig: getDefaultProviderConfig(AI_ADAPTER_TYPES.FAL),
    externalModelId: 'fal-ai/kling-video/o3/pro/text-to-video',
    outputType: 'VIDEO',
    available: true,
    officialUrl:
      'https://fal.ai/models/fal-ai/kling-video/o3/pro/text-to-video',
    timeoutMs: 300_000,
    qualityTier: 'premium',
    i2vModelId: 'fal-ai/kling-video/o3/pro/image-to-video',
    videoDefaults: {
      generateAudio: true,
      resolution: '1080p',
    },
  },
  {
    id: AI_MODELS.SEEDANCE_20_FAST_REFERENCE,
    cost: 4,
    adapterType: AI_ADAPTER_TYPES.FAL,
    providerConfig: getDefaultProviderConfig(AI_ADAPTER_TYPES.FAL),
    externalModelId: 'bytedance/seedance-2.0/fast/reference-to-video',
    outputType: 'VIDEO',
    // Retired 2026-11-11（owner：字节模型只走官方火山 / BytePlus，fal 转售下架）—
    // entry kept so archived generations still resolve a label. See RETIRED_MODEL_IDS.
    available: false,
    officialUrl:
      'https://fal.ai/models/bytedance/seedance-2.0/fast/reference-to-video',
    timeoutMs: 300_000,
    qualityTier: 'standard',
    requiresReferenceImage: true,
    videoDefaults: {
      generateAudio: true,
      resolution: '720p',
    },
  },
  {
    id: AI_MODELS.SEEDANCE_20_REFERENCE,
    cost: 6,
    adapterType: AI_ADAPTER_TYPES.FAL,
    providerConfig: getDefaultProviderConfig(AI_ADAPTER_TYPES.FAL),
    externalModelId: 'bytedance/seedance-2.0/reference-to-video',
    outputType: 'VIDEO',
    // Retired 2026-11-11（owner：字节模型只走官方火山 / BytePlus，fal 转售下架）—
    // entry kept so archived generations still resolve a label. See RETIRED_MODEL_IDS.
    available: false,
    officialUrl:
      'https://fal.ai/models/bytedance/seedance-2.0/reference-to-video',
    timeoutMs: 300_000,
    qualityTier: 'premium',
    requiresReferenceImage: true,
    videoDefaults: {
      generateAudio: true,
      resolution: '720p',
    },
  },
  // ─── VolcEngine (火山方舟) direct-API Seedance variants — cn region ───────
  // Additive alongside the fal.ai entries above. The adapter transparently
  // passes externalModelId as the Ark `model` field; reference variants reuse
  // the base/fast model id and signal reference mode via requiresReferenceImage
  // (火山 i2v/reference 靠 content 传图, 不需要独立 endpoint/model id).
  {
    id: AI_MODELS.SEEDANCE_20_FAST_VOLCENGINE,
    cost: 4,
    adapterType: AI_ADAPTER_TYPES.VOLCENGINE,
    providerConfig: getDefaultProviderConfig(AI_ADAPTER_TYPES.VOLCENGINE),
    externalModelId: 'doubao-seedance-2-0-fast-260128',
    outputType: 'VIDEO',
    available: true,
    officialUrl:
      'https://console.volcengine.com/ark/region:ark+cn-beijing/model',
    timeoutMs: 300_000,
    qualityTier: 'standard',
    videoDefaults: {
      generateAudio: true,
      resolution: '720p',
    },
  },
  {
    id: AI_MODELS.SEEDANCE_20_VOLCENGINE,
    cost: 6,
    adapterType: AI_ADAPTER_TYPES.VOLCENGINE,
    providerConfig: getDefaultProviderConfig(AI_ADAPTER_TYPES.VOLCENGINE),
    externalModelId: 'doubao-seedance-2-0-260128',
    outputType: 'VIDEO',
    available: true,
    officialUrl:
      'https://console.volcengine.com/ark/region:ark+cn-beijing/model',
    timeoutMs: 300_000,
    qualityTier: 'premium',
    videoDefaults: {
      generateAudio: true,
      resolution: '720p',
    },
  },
  {
    id: AI_MODELS.SEEDANCE_20_FAST_REFERENCE_VOLCENGINE,
    cost: 4,
    adapterType: AI_ADAPTER_TYPES.VOLCENGINE,
    providerConfig: getDefaultProviderConfig(AI_ADAPTER_TYPES.VOLCENGINE),
    externalModelId: 'doubao-seedance-2-0-fast-260128',
    outputType: 'VIDEO',
    available: true,
    officialUrl:
      'https://console.volcengine.com/ark/region:ark+cn-beijing/model',
    timeoutMs: 300_000,
    qualityTier: 'standard',
    requiresReferenceImage: true,
    videoDefaults: {
      generateAudio: true,
      resolution: '720p',
    },
  },
  {
    id: AI_MODELS.SEEDANCE_20_REFERENCE_VOLCENGINE,
    cost: 6,
    adapterType: AI_ADAPTER_TYPES.VOLCENGINE,
    providerConfig: getDefaultProviderConfig(AI_ADAPTER_TYPES.VOLCENGINE),
    externalModelId: 'doubao-seedance-2-0-260128',
    outputType: 'VIDEO',
    available: true,
    officialUrl:
      'https://console.volcengine.com/ark/region:ark+cn-beijing/model',
    timeoutMs: 300_000,
    qualityTier: 'premium',
    requiresReferenceImage: true,
    videoDefaults: {
      generateAudio: true,
      resolution: '720p',
    },
  },
  // BytePlus ModelArk is the international Seedance station. It shares the
  // Ark request shape with VolcEngine, but owns a separate host and key slot.
  {
    id: AI_MODELS.SEEDANCE_20_FAST_BYTEPLUS,
    cost: 4,
    adapterType: AI_ADAPTER_TYPES.BYTEPLUS,
    providerConfig: getDefaultProviderConfig(AI_ADAPTER_TYPES.BYTEPLUS),
    externalModelId: 'dreamina-seedance-2-0-fast-260128',
    outputType: 'VIDEO',
    available: true,
    officialUrl: 'https://docs.byteplus.com/en/docs/ModelArk/1520757',
    timeoutMs: 300_000,
    qualityTier: 'standard',
    videoDefaults: { generateAudio: true, resolution: '720p' },
  },
  {
    id: AI_MODELS.SEEDANCE_20_BYTEPLUS,
    cost: 6,
    adapterType: AI_ADAPTER_TYPES.BYTEPLUS,
    providerConfig: getDefaultProviderConfig(AI_ADAPTER_TYPES.BYTEPLUS),
    externalModelId: 'dreamina-seedance-2-0-260128',
    outputType: 'VIDEO',
    available: true,
    officialUrl: 'https://docs.byteplus.com/en/docs/ModelArk/1520757',
    timeoutMs: 300_000,
    qualityTier: 'premium',
    videoDefaults: { generateAudio: true, resolution: '720p' },
  },
  {
    id: AI_MODELS.SEEDANCE_20_FAST_REFERENCE_BYTEPLUS,
    cost: 4,
    adapterType: AI_ADAPTER_TYPES.BYTEPLUS,
    providerConfig: getDefaultProviderConfig(AI_ADAPTER_TYPES.BYTEPLUS),
    externalModelId: 'dreamina-seedance-2-0-fast-260128',
    outputType: 'VIDEO',
    available: true,
    officialUrl: 'https://docs.byteplus.com/en/docs/ModelArk/1520757',
    timeoutMs: 300_000,
    qualityTier: 'standard',
    requiresReferenceImage: true,
    videoDefaults: { generateAudio: true, resolution: '720p' },
  },
  {
    id: AI_MODELS.SEEDANCE_20_REFERENCE_BYTEPLUS,
    cost: 6,
    adapterType: AI_ADAPTER_TYPES.BYTEPLUS,
    providerConfig: getDefaultProviderConfig(AI_ADAPTER_TYPES.BYTEPLUS),
    externalModelId: 'dreamina-seedance-2-0-260128',
    outputType: 'VIDEO',
    available: true,
    officialUrl: 'https://docs.byteplus.com/en/docs/ModelArk/1520757',
    timeoutMs: 300_000,
    qualityTier: 'premium',
    requiresReferenceImage: true,
    videoDefaults: { generateAudio: true, resolution: '720p' },
  },
  // ─── Seedance 2.5 — fal + VolcEngine China + BytePlus international ─────
  // fal's public model index and OpenAPI expose separate text/image/reference
  // endpoints. Ark uses one execution id and distinguishes modes in `content`.
  {
    id: AI_MODELS.SEEDANCE_25,
    cost: 8,
    adapterType: AI_ADAPTER_TYPES.FAL,
    providerConfig: getDefaultProviderConfig(AI_ADAPTER_TYPES.FAL),
    externalModelId: 'bytedance/seedance-2.5/text-to-video',
    i2vModelId: 'bytedance/seedance-2.5/image-to-video',
    outputType: 'VIDEO',
    // Retired 2026-11-11（owner：字节模型只走官方火山 / BytePlus，fal 转售下架）—
    // entry kept so archived generations still resolve a label. See RETIRED_MODEL_IDS.
    available: false,
    officialUrl: 'https://fal.ai/models/bytedance/seedance-2.5/text-to-video',
    timeoutMs: 300_000,
    qualityTier: 'premium',
    videoDefaults: { generateAudio: true, resolution: '720p' },
  },
  {
    id: AI_MODELS.SEEDANCE_25_REFERENCE,
    cost: 8,
    adapterType: AI_ADAPTER_TYPES.FAL,
    providerConfig: getDefaultProviderConfig(AI_ADAPTER_TYPES.FAL),
    externalModelId: 'bytedance/seedance-2.5/reference-to-video',
    outputType: 'VIDEO',
    // Retired 2026-11-11（owner：字节模型只走官方火山 / BytePlus，fal 转售下架）—
    // entry kept so archived generations still resolve a label. See RETIRED_MODEL_IDS.
    available: false,
    officialUrl:
      'https://fal.ai/models/bytedance/seedance-2.5/reference-to-video',
    timeoutMs: 300_000,
    qualityTier: 'premium',
    requiresReferenceImage: true,
    videoDefaults: { generateAudio: true, resolution: '720p' },
  },
  {
    id: AI_MODELS.SEEDANCE_25_BYTEPLUS,
    cost: 8,
    adapterType: AI_ADAPTER_TYPES.BYTEPLUS,
    providerConfig: getDefaultProviderConfig(AI_ADAPTER_TYPES.BYTEPLUS),
    externalModelId: 'dreamina-seedance-2-5-260628',
    outputType: 'VIDEO',
    available: true,
    officialUrl: 'https://docs.byteplus.com/en/docs/ModelArk/1330310',
    timeoutMs: 300_000,
    qualityTier: 'premium',
    videoDefaults: { generateAudio: true, resolution: '720p' },
  },
  {
    id: AI_MODELS.SEEDANCE_25_REFERENCE_BYTEPLUS,
    cost: 8,
    adapterType: AI_ADAPTER_TYPES.BYTEPLUS,
    providerConfig: getDefaultProviderConfig(AI_ADAPTER_TYPES.BYTEPLUS),
    externalModelId: 'dreamina-seedance-2-5-260628',
    outputType: 'VIDEO',
    available: true,
    officialUrl: 'https://docs.byteplus.com/en/docs/ModelArk/1330310',
    timeoutMs: 300_000,
    qualityTier: 'premium',
    requiresReferenceImage: true,
    videoDefaults: { generateAudio: true, resolution: '720p' },
  },
  // VolcEngine China GA'd on 2026-08-07.
  // 火山方舟 2026-08-07 上线 API。带日期 model id 取自官方「视频生成教程」的
  // 模型能力表（docs.volcengine.com/docs/82379/2298881，页脚更新 08-07 13:46）。
  // ⚠ 该文档站是 SPA，curl 只抓得到侧边栏，正文必须真浏览器打开。
  //
  // 与 2.0 的差异已按代分叉，改任何一处前先读另外两处：
  //   - supportedDurations：2.5 是 [4,30]，2.0 是 [4,15]（video-model-capabilities.ts）
  //   - 多模态素材上限：2.5 是 30/10/10 且纯音频可独存，2.0 是 9/3/3 且不可独存
  //     （video-model-send-plan.ts 的 SEEDANCE_25_REFERENCE_SLOTS）
  //
  // ⚠ 尚未实现的上游约束：2.5 在首帧/首尾帧/视频编辑/视频延长场景下 `ratio`
  // 仅接受 `adaptive`，传具体宽高比会 400。我们目前没有 adaptive 这个选项，
  // 首帧场景撞得上 —— 见 docs/references/model-catalog.md §⑬。
  //
  {
    id: AI_MODELS.SEEDANCE_25_VOLCENGINE,
    cost: 8,
    adapterType: AI_ADAPTER_TYPES.VOLCENGINE,
    providerConfig: getDefaultProviderConfig(AI_ADAPTER_TYPES.VOLCENGINE),
    externalModelId: 'doubao-seedance-2-5-260628',
    outputType: 'VIDEO',
    available: true,
    officialUrl:
      'https://console.volcengine.com/ark/region:cn-beijing/model/detail?Id=doubao-seedance-2-5',
    timeoutMs: 300_000,
    qualityTier: 'premium',
    videoDefaults: {
      generateAudio: true,
      resolution: '720p',
    },
  },
  {
    id: AI_MODELS.SEEDANCE_25_REFERENCE_VOLCENGINE,
    cost: 8,
    adapterType: AI_ADAPTER_TYPES.VOLCENGINE,
    providerConfig: getDefaultProviderConfig(AI_ADAPTER_TYPES.VOLCENGINE),
    externalModelId: 'doubao-seedance-2-5-260628',
    outputType: 'VIDEO',
    available: true,
    officialUrl:
      'https://console.volcengine.com/ark/region:cn-beijing/model/detail?Id=doubao-seedance-2-5',
    timeoutMs: 300_000,
    qualityTier: 'premium',
    requiresReferenceImage: true,
    videoDefaults: {
      generateAudio: true,
      resolution: '720p',
    },
  },
  // ─── MiniMax H3 — native direct, two stations ───────────────────────────
  // Not on fal on purpose: fal resells the same model at exactly 2× native
  // ($0.26 vs $0.13 per 2K second — docs/references/model-pricing.md).
  // Global and CN are separate accounts with non-interchangeable keys, so each
  // station gets its own adapterType and its own catalog entries.
  // ⚠ 2K is the only resolution WE ship for H3 — hence the '2k' addition to
  // VIDEO_RESOLUTIONS. Never leave supportedResolutions empty for these.
  // ⛔ This is a product choice, NOT a model limit. The earlier wording ("2K is
  // the only output resolution H3 offers") was wrong: MiniMax's own Output
  // Specs list 768P / 2K, and the pricing page bills 768P separately (2026-08-23:
  // $0.08/s global, ¥0.50/s CN, vs $0.13 / ¥0.80 for 2K). Corrected so nobody
  // refuses a 768P tier on the grounds that the model can't do it.
  {
    id: AI_MODELS.MINIMAX_H3,
    cost: 5,
    adapterType: AI_ADAPTER_TYPES.MINIMAX,
    providerConfig: getDefaultProviderConfig(AI_ADAPTER_TYPES.MINIMAX),
    externalModelId: 'MiniMax-H3',
    outputType: 'VIDEO',
    available: true,
    officialUrl: 'https://platform.minimax.io/docs/guides/video-generation',
    timeoutMs: 300_000,
    qualityTier: 'premium',
    // i2v runs through the same execution id — the adapter promotes the
    // reference images to `first_frame` / `last_frame` content entries.
    videoDefaults: {
      generateAudio: true,
      resolution: '2k',
    },
  },
  {
    id: AI_MODELS.MINIMAX_H3_REFERENCE,
    cost: 5,
    adapterType: AI_ADAPTER_TYPES.MINIMAX,
    providerConfig: getDefaultProviderConfig(AI_ADAPTER_TYPES.MINIMAX),
    externalModelId: 'MiniMax-H3',
    outputType: 'VIDEO',
    available: true,
    officialUrl: 'https://platform.minimax.io/docs/guides/video-generation',
    timeoutMs: 300_000,
    qualityTier: 'premium',
    requiresReferenceImage: true,
    videoDefaults: {
      generateAudio: true,
      resolution: '2k',
    },
  },
  {
    id: AI_MODELS.MINIMAX_H3_CN,
    cost: 5,
    adapterType: AI_ADAPTER_TYPES.MINIMAX_CN,
    providerConfig: getDefaultProviderConfig(AI_ADAPTER_TYPES.MINIMAX_CN),
    externalModelId: 'MiniMax-H3',
    outputType: 'VIDEO',
    available: true,
    officialUrl: 'https://platform.minimaxi.com/document/video_generation',
    timeoutMs: 300_000,
    qualityTier: 'premium',
    videoDefaults: {
      generateAudio: true,
      resolution: '2k',
    },
  },
  {
    id: AI_MODELS.MINIMAX_H3_REFERENCE_CN,
    cost: 5,
    adapterType: AI_ADAPTER_TYPES.MINIMAX_CN,
    providerConfig: getDefaultProviderConfig(AI_ADAPTER_TYPES.MINIMAX_CN),
    externalModelId: 'MiniMax-H3',
    outputType: 'VIDEO',
    available: true,
    officialUrl: 'https://platform.minimaxi.com/document/video_generation',
    timeoutMs: 300_000,
    qualityTier: 'premium',
    requiresReferenceImage: true,
    videoDefaults: {
      generateAudio: true,
      resolution: '2k',
    },
  },
  {
    id: AI_MODELS.MINIMAX_H3_MAX_TURBO,
    cost: 5,
    adapterType: AI_ADAPTER_TYPES.FAL,
    providerConfig: getDefaultProviderConfig(AI_ADAPTER_TYPES.FAL),
    externalModelId: 'minimax/h3-max-turbo/text-to-video',
    i2vModelId: 'minimax/h3-max-turbo/image-to-video',
    outputType: 'VIDEO',
    available: true,
    officialUrl: 'https://fal.ai/models/minimax/h3-max-turbo/text-to-video',
    timeoutMs: 300_000,
    qualityTier: 'standard',
    maxPromptChars: 50_000,
    videoDefaults: { resolution: '768p' },
  },
  // ─── Self-hosted MiniMax H3 (Modal H200 Runner · weighted quota) ────
  // Two checkpoints × two faces (keyframe/T2V vs 1–9 Ref2VA). Resolution maps
  // cleanly onto the two-pass workflow: 480p = Pass 1 fast draft (~10s, 1 CU),
  // 1080p = Two-pass 3D-upscaled refine (~53s, 3 CU). Gated for non-admins by
  // `H3_PUBLIC_ENABLED` + H3 compute-unit & concurrency caps (Plan B). See
  // docs/design/minimax-h3-modal-runner.md.
  {
    id: AI_MODELS.MINIMAX_H3_PRISM_RUNNER,
    cost: 4,
    adapterType: AI_ADAPTER_TYPES.RUNNER,
    providerConfig: getDefaultProviderConfig(AI_ADAPTER_TYPES.RUNNER),
    externalModelId: 'prism_uncensored',
    outputType: 'VIDEO',
    available: FEATURE_FLAGS.comfyRunner,
    supportsLora: true,
    timeoutMs: RUNNER_H3_VIDEO_TIMEOUT_MS,
    qualityTier: 'premium',
    videoDefaults: {
      generateAudio: true,
      resolution: '1080p',
    },
  },
  {
    id: AI_MODELS.MINIMAX_H3_PRISM_RUNNER_REFERENCE,
    cost: 4,
    adapterType: AI_ADAPTER_TYPES.RUNNER,
    providerConfig: getDefaultProviderConfig(AI_ADAPTER_TYPES.RUNNER),
    externalModelId: 'prism_uncensored',
    outputType: 'VIDEO',
    available: FEATURE_FLAGS.comfyRunner,
    supportsLora: true,
    timeoutMs: RUNNER_H3_VIDEO_TIMEOUT_MS,
    qualityTier: 'premium',
    videoDefaults: {
      generateAudio: true,
      resolution: '1080p',
    },
  },
  {
    id: AI_MODELS.MINIMAX_H3_OFFICIAL_RUNNER,
    cost: 4,
    adapterType: AI_ADAPTER_TYPES.RUNNER,
    providerConfig: getDefaultProviderConfig(AI_ADAPTER_TYPES.RUNNER),
    externalModelId: 'official_ref2va',
    outputType: 'VIDEO',
    available: FEATURE_FLAGS.comfyRunner,
    supportsLora: true,
    timeoutMs: RUNNER_H3_VIDEO_TIMEOUT_MS,
    qualityTier: 'premium',
    videoDefaults: {
      generateAudio: true,
      resolution: '1080p',
    },
  },
  {
    id: AI_MODELS.MINIMAX_H3_OFFICIAL_RUNNER_REFERENCE,
    cost: 4,
    adapterType: AI_ADAPTER_TYPES.RUNNER,
    providerConfig: getDefaultProviderConfig(AI_ADAPTER_TYPES.RUNNER),
    externalModelId: 'official_ref2va',
    outputType: 'VIDEO',
    available: FEATURE_FLAGS.comfyRunner,
    supportsLora: true,
    timeoutMs: RUNNER_H3_VIDEO_TIMEOUT_MS,
    qualityTier: 'premium',
    videoDefaults: {
      generateAudio: true,
      resolution: '1080p',
    },
  },
  // Sand AI MAGI-2 — official direct BYOK via Ark-compatible endpoint
  // (`https://api.sand.ai/compatible/ark/api/v3`). Fixed 1080p, 4-30s,
  // toggleable native audio (same $0.08/s), max prompt 15,000 chars.
  {
    id: AI_MODELS.MAGI_2,
    cost: 5,
    adapterType: AI_ADAPTER_TYPES.SAND_AI,
    providerConfig: getDefaultProviderConfig(AI_ADAPTER_TYPES.SAND_AI),
    externalModelId: 'magi-2',
    outputType: 'VIDEO',
    available: true,
    officialUrl: 'https://sand.ai',
    timeoutMs: 300_000,
    qualityTier: 'premium',
    maxPromptChars: 15_000,
    videoDefaults: {
      generateAudio: true,
      resolution: '1080p',
    },
  },
  {
    id: AI_MODELS.MAGI_2_REFERENCE,
    cost: 5,
    adapterType: AI_ADAPTER_TYPES.SAND_AI,
    providerConfig: getDefaultProviderConfig(AI_ADAPTER_TYPES.SAND_AI),
    externalModelId: 'magi-2',
    outputType: 'VIDEO',
    available: true,
    officialUrl: 'https://sand.ai',
    timeoutMs: 300_000,
    qualityTier: 'premium',
    requiresReferenceImage: true,
    maxPromptChars: 15_000,
    videoDefaults: {
      generateAudio: true,
      resolution: '1080p',
    },
  },
  {
    id: AI_MODELS.LTX_23,
    cost: 2,
    adapterType: AI_ADAPTER_TYPES.FAL,
    providerConfig: getDefaultProviderConfig(AI_ADAPTER_TYPES.FAL),
    externalModelId: 'fal-ai/ltx-2.3/text-to-video',
    outputType: 'VIDEO',
    // Retired 2026-07-26 — absent from the arena top ranks; the budget slot is
    // better served by SEEDANCE_20_FAST.
    available: false,
    officialUrl: 'https://fal.ai/models/fal-ai/ltx-2.3/text-to-video',
    timeoutMs: 300_000,
    qualityTier: 'budget',
    i2vModelId: 'fal-ai/ltx-2.3/image-to-video',
    videoDefaults: {
      generateAudio: true,
      resolution: '1080p',
    },
  },
  // ─── Kling O3 video-to-video / edit ────────────────────────────────
  // fal `kling-video/o3/{standard,pro}/video-to-video/edit`。两条端点的输入
  // schema 逐字同形（2026-09-17 核 fal OpenAPI）：
  //   required: prompt(≤2500) + video_url
  //   optional: image_urls[] / elements[] / keep_audio(默认 true) /
  //             shot_type(const 'customize'，没有第二个取值，不发)
  // **没有** duration / resolution / aspect_ratio / seed / negative_prompt /
  // cfg_scale —— 时长、分辨率、宽高比全部跟随输入视频。
  // video_url 限制：.mp4/.mov、3–15.05s、720–3840px、24–60fps、≤200MB。
  // image_urls + elements 合计最多 4 项（带视频时）。
  // `videoKind: 'edit'` → 只归编辑入口，不进生成选择器（动作按钮在设计 D4 后接）。
  {
    id: AI_MODELS.KLING_O3_STANDARD_V2V_EDIT,
    cost: 6,
    adapterType: AI_ADAPTER_TYPES.FAL,
    providerConfig: getDefaultProviderConfig(AI_ADAPTER_TYPES.FAL),
    externalModelId: 'fal-ai/kling-video/o3/standard/video-to-video/edit',
    outputType: 'VIDEO',
    videoKind: VIDEO_KIND.EDIT,
    available: true,
    officialUrl:
      'https://fal.ai/models/fal-ai/kling-video/o3/standard/video-to-video/edit',
    timeoutMs: 300_000,
    qualityTier: 'standard',
    maxPromptChars: 2500,
  },
  {
    id: AI_MODELS.KLING_O3_PRO_V2V_EDIT,
    cost: 8,
    adapterType: AI_ADAPTER_TYPES.FAL,
    providerConfig: getDefaultProviderConfig(AI_ADAPTER_TYPES.FAL),
    externalModelId: 'fal-ai/kling-video/o3/pro/video-to-video/edit',
    outputType: 'VIDEO',
    videoKind: VIDEO_KIND.EDIT,
    available: true,
    officialUrl:
      'https://fal.ai/models/fal-ai/kling-video/o3/pro/video-to-video/edit',
    timeoutMs: 300_000,
    qualityTier: 'premium',
    maxPromptChars: 2500,
  },
  {
    id: AI_MODELS.KLING_O3_4K_V2V_EDIT,
    cost: 8,
    adapterType: AI_ADAPTER_TYPES.FAL,
    providerConfig: getDefaultProviderConfig(AI_ADAPTER_TYPES.FAL),
    externalModelId: 'fal-ai/kling-video/o3/4k/video-to-video/edit',
    outputType: 'VIDEO',
    videoKind: VIDEO_KIND.EDIT,
    available: true,
    officialUrl:
      'https://fal.ai/models/fal-ai/kling-video/o3/4k/video-to-video/edit',
    timeoutMs: 300_000,
    qualityTier: 'premium',
    maxPromptChars: 2500,
    videoDefaults: { resolution: '4k' },
  },
]
