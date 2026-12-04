import type { AspectRatio } from '@/constants/config'
import { AI_MODELS, getModelById } from '@/constants/models'
import {
  DEFAULT_VIDEO_DURATIONS,
  DEFAULT_VIDEO_RESOLUTIONS,
  VIDEO_ASPECT_RATIOS,
  VIDEO_RESOLUTIONS,
  type VideoResolution,
} from '@/constants/video-options'

/**
 * 'auto': model auto-generates audio; the user cannot choose a voice.
 * 'reference': model accepts audio_urls[] for voice cloning.
 */
export type VideoAudioMode = 'auto' | 'reference'

export interface VideoAudioCapability {
  mode: VideoAudioMode
  maxReferences?: number
}

/**
 * seed 支持矩阵（spike 2026-06-20，fal 一手 OpenAPI + volcengine 镜像）：
 * Seedance 全族（fal + 火山）+ Veo base(text-to-video) 接受 `seed`；
 * Veo reference-to-video（hasReferenceInputs）/ Kling V3 Pro / LTX 2.3 不接受。
 * 驱动 VideoComposer seed 控件的显隐；worker builder 另有同口径的安全网。
 */
const SEED_CAPABLE_SEEDANCE: ReadonlySet<string> = new Set([
  AI_MODELS.SEEDANCE_20,
  AI_MODELS.SEEDANCE_20_FAST,
  AI_MODELS.SEEDANCE_20_REFERENCE,
  AI_MODELS.SEEDANCE_20_FAST_REFERENCE,
  AI_MODELS.SEEDANCE_20_VOLCENGINE,
  AI_MODELS.SEEDANCE_20_FAST_VOLCENGINE,
  AI_MODELS.SEEDANCE_20_REFERENCE_VOLCENGINE,
  AI_MODELS.SEEDANCE_20_FAST_REFERENCE_VOLCENGINE,
  AI_MODELS.SEEDANCE_20_BYTEPLUS,
  AI_MODELS.SEEDANCE_20_FAST_BYTEPLUS,
  AI_MODELS.SEEDANCE_20_REFERENCE_BYTEPLUS,
  AI_MODELS.SEEDANCE_20_FAST_REFERENCE_BYTEPLUS,
  AI_MODELS.SEEDANCE_25_VOLCENGINE,
  AI_MODELS.SEEDANCE_25_REFERENCE_VOLCENGINE,
  AI_MODELS.SEEDANCE_25_BYTEPLUS,
  AI_MODELS.SEEDANCE_25_REFERENCE_BYTEPLUS,
])

export function videoModelSupportsSeed(
  modelId: string,
  hasReferenceInputs: boolean,
): boolean {
  if (modelId === AI_MODELS.VEO_31) return !hasReferenceInputs
  if (modelId === AI_MODELS.HAPPYHORSE_10) return true
  if (modelId === AI_MODELS.MINIMAX_H3_MAX_TURBO) return true
  if (modelId === AI_MODELS.MAGI_2 || modelId === AI_MODELS.MAGI_2_REFERENCE) {
    return true
  }
  // Wan 3.0 declares `seed` on all three endpoints (t2v / i2v / r2v) in fal's
  // OpenAPI — reference inputs don't disable it the way Veo's do.
  if (modelId === AI_MODELS.WAN_30 || modelId === AI_MODELS.WAN_30_REFERENCE) {
    return true
  }
  return SEED_CAPABLE_SEEDANCE.has(modelId)
}

export interface VideoModelCapabilities {
  supportedDurations?: readonly number[]
  supportedResolutions?: readonly VideoResolution[]
  supportedAspectRatios?: readonly AspectRatio[]
  resolutionDurationMatrix?: Partial<Record<VideoResolution, readonly number[]>>
  requiresReferenceImage?: boolean
  audio?: VideoAudioCapability
}

export const DEFAULT_VIDEO_MODEL_CAPABILITIES = {
  supportedDurations: DEFAULT_VIDEO_DURATIONS,
  // DEFAULT_VIDEO_RESOLUTIONS, not VIDEO_RESOLUTIONS — a model must opt into
  // '2k' explicitly (see video-options.ts).
  supportedResolutions: DEFAULT_VIDEO_RESOLUTIONS,
  supportedAspectRatios: VIDEO_ASPECT_RATIOS,
  requiresReferenceImage: false,
  audio: { mode: 'auto' } as VideoAudioCapability,
} as const satisfies VideoModelCapabilities

/**
 * Seedance 2.5 的整秒时长档 [4,30]（官方「视频生成教程」→ 视频时长段）。
 * 2.0 系列停在 [4,15]，两代**不能共用一份数组** —— 给 2.0 放宽会 400，给 2.5
 * 收窄则用户选不到 30 秒这个卖点。
 *
 * 上游还支持 `duration: -1`（模型自选时长），我们的 picker 是离散秒数列表、
 * 没有「自动」这一档，故不在此暴露；要加得先在 UI 上给 -1 一个语义。
 */
/**
 * Kling O3 video-to-video/edit 的时长档 —— 这是**输入视频**的合法长度
 * （fal `video_url`: 3–15.05s），不是一个可选参数：端点不收 duration，输出
 * 跟随输入。给全 3–15 是为了不对一个发不出去的字段报错。
 */
const KLING_O3_V2V_EDIT_DURATIONS = [
  3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15,
] as const

const SEEDANCE_25_DURATIONS = [
  4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24,
  25, 26, 27, 28, 29, 30,
] as const

export const VIDEO_MODEL_CAPABILITIES: Partial<
  Record<AI_MODELS, VideoModelCapabilities>
> = {
  [AI_MODELS.SEEDANCE_20]: {
    supportedDurations: [4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
    supportedResolutions: ['480p', '720p', '1080p', '4k'],
    supportedAspectRatios: ['16:9', '9:16', '1:1', '4:3', '3:4'],
  },
  [AI_MODELS.SEEDANCE_20_FAST]: {
    supportedDurations: [4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
    supportedResolutions: ['480p', '720p'],
    supportedAspectRatios: ['16:9', '9:16', '1:1', '4:3', '3:4'],
  },
  [AI_MODELS.SEEDANCE_20_REFERENCE]: {
    supportedDurations: [4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
    supportedResolutions: ['480p', '720p', '1080p', '4k'],
    supportedAspectRatios: ['16:9', '9:16', '1:1', '4:3', '3:4'],
    audio: { mode: 'reference', maxReferences: 3 },
  },
  [AI_MODELS.SEEDANCE_20_FAST_REFERENCE]: {
    supportedDurations: [4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
    supportedResolutions: ['480p', '720p'],
    supportedAspectRatios: ['16:9', '9:16', '1:1', '4:3', '3:4'],
    audio: { mode: 'reference', maxReferences: 3 },
  },
  // VolcEngine (火山方舟) variants mirror their fal counterparts' constraints.
  [AI_MODELS.SEEDANCE_20_VOLCENGINE]: {
    supportedDurations: [4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
    supportedResolutions: ['480p', '720p', '1080p'],
    supportedAspectRatios: ['16:9', '9:16', '1:1', '4:3', '3:4'],
  },
  [AI_MODELS.SEEDANCE_20_FAST_VOLCENGINE]: {
    supportedDurations: [4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
    supportedResolutions: ['480p', '720p'],
    supportedAspectRatios: ['16:9', '9:16', '1:1', '4:3', '3:4'],
  },
  [AI_MODELS.SEEDANCE_20_REFERENCE_VOLCENGINE]: {
    supportedDurations: [4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
    supportedResolutions: ['480p', '720p', '1080p'],
    supportedAspectRatios: ['16:9', '9:16', '1:1', '4:3', '3:4'],
    audio: { mode: 'reference', maxReferences: 3 },
  },
  [AI_MODELS.SEEDANCE_20_FAST_REFERENCE_VOLCENGINE]: {
    supportedDurations: [4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
    supportedResolutions: ['480p', '720p'],
    supportedAspectRatios: ['16:9', '9:16', '1:1', '4:3', '3:4'],
    audio: { mode: 'reference', maxReferences: 3 },
  },
  [AI_MODELS.SEEDANCE_20_BYTEPLUS]: {
    supportedDurations: [4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
    supportedResolutions: ['480p', '720p', '1080p'],
    supportedAspectRatios: ['16:9', '9:16', '1:1', '4:3', '3:4'],
  },
  [AI_MODELS.SEEDANCE_20_FAST_BYTEPLUS]: {
    supportedDurations: [4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
    supportedResolutions: ['480p', '720p'],
    supportedAspectRatios: ['16:9', '9:16', '1:1', '4:3', '3:4'],
  },
  [AI_MODELS.SEEDANCE_20_REFERENCE_BYTEPLUS]: {
    supportedDurations: [4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
    supportedResolutions: ['480p', '720p', '1080p'],
    supportedAspectRatios: ['16:9', '9:16', '1:1', '4:3', '3:4'],
    audio: { mode: 'reference', maxReferences: 3 },
  },
  [AI_MODELS.SEEDANCE_20_FAST_REFERENCE_BYTEPLUS]: {
    supportedDurations: [4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
    supportedResolutions: ['480p', '720p'],
    supportedAspectRatios: ['16:9', '9:16', '1:1', '4:3', '3:4'],
    audio: { mode: 'reference', maxReferences: 3 },
  },
  [AI_MODELS.HAPPYHORSE_10]: {
    supportedDurations: [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
    supportedResolutions: ['720p', '1080p'],
    supportedAspectRatios: ['16:9', '9:16', '1:1', '4:3', '3:4'],
  },
  // Wan 3.0 — fal's OpenAPI puts `duration` at [2, 30]. That is the widest
  // range in the catalog by 2×, and the duration control switches from chips
  // to a slider on its own past DURATION_SLIDER_THRESHOLD (4), so the long
  // list costs the UI nothing.
  // ⚠ Cost scales with the knobs: 2s/480p ≈ $0.10, 30s/1080p ≈ $6.00. The
  // credit `cost` on the catalog entry is flat, so the price preview in the
  // parameter bar is the only thing telling the user those differ.
  // `adaptive` is deliberately absent from the ratio list — it is not a member
  // of VIDEO_ASPECT_RATIOS. The builder omits `aspect_ratio` for image inputs
  // instead, which lets fal apply its own `adaptive` default.
  [AI_MODELS.WAN_30]: {
    supportedDurations: [
      2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21,
      22, 23, 24, 25, 26, 27, 28, 29, 30,
    ],
    supportedResolutions: ['480p', '720p', '1080p'],
    supportedAspectRatios: ['16:9', '9:16', '1:1', '4:3', '3:4'],
  },
  [AI_MODELS.WAN_30_REFERENCE]: {
    supportedDurations: [
      2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21,
      22, 23, 24, 25, 26, 27, 28, 29, 30,
    ],
    supportedResolutions: ['480p', '720p', '1080p'],
    supportedAspectRatios: ['16:9', '9:16', '1:1', '4:3', '3:4'],
    // `reference_audio_urls` takes up to 5 clips totalling ≤15s.
    audio: { mode: 'reference', maxReferences: 5 },
  },
  // Kling 按分辨率选择 pro / 4k 端点，请求 body 不带 resolution。
  [AI_MODELS.KLING_V3_PRO]: {
    supportedDurations: [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
    supportedResolutions: ['1080p', '4k'],
    supportedAspectRatios: ['16:9', '9:16', '1:1'],
  },
  [AI_MODELS.KLING_O3_PRO]: {
    supportedDurations: [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
    supportedResolutions: ['1080p', '4k'],
    supportedAspectRatios: ['16:9', '9:16', '1:1'],
  },
  // Kling O3 video-to-video/edit（standard 与 pro 同形）：fal 的输入 schema 里
  // **一个参数旋钮都没有** —— 没有 duration / resolution / aspect_ratio / seed，
  // 输出的时长、分辨率、画幅全部跟随输入视频。发送契约
  // （video-model-send-plan.ts）因此把这三项写成 `false`，参数栏整栏不渲染。
  //
  // ⚠ 这里给的是**全集**，不是收窄：既然三个值一个都发不出去，任何收窄都只会让
  // 校验层（video-generation-validation.service.ts 拿 `supported*` 卡请求里必填的
  // aspectRatio / 可选的 duration、resolution）对一个根本不影响结果的字段报 400。
  // 也不能给空数组 —— 空数组会在展开合并里盖掉默认值，读 `supported*` 的地方会
  // 拿到零选项（Kling V3/O3 Pro 那两行同款陷阱）。
  //
  // 真正的输入约束在 `video_url` 上（.mp4/.mov、3–15.05s、720–3840px、24–60fps、
  // ≤200MB），那是上传侧的事，不是这张参数表能表达的。
  [AI_MODELS.KLING_O3_STANDARD_V2V_EDIT]: {
    supportedDurations: KLING_O3_V2V_EDIT_DURATIONS,
    supportedResolutions: DEFAULT_VIDEO_RESOLUTIONS,
    supportedAspectRatios: VIDEO_ASPECT_RATIOS,
  },
  [AI_MODELS.KLING_O3_PRO_V2V_EDIT]: {
    supportedDurations: KLING_O3_V2V_EDIT_DURATIONS,
    supportedResolutions: DEFAULT_VIDEO_RESOLUTIONS,
    supportedAspectRatios: VIDEO_ASPECT_RATIOS,
  },
  [AI_MODELS.KLING_O3_4K_V2V_EDIT]: {
    supportedDurations: KLING_O3_V2V_EDIT_DURATIONS,
    supportedResolutions: [...DEFAULT_VIDEO_RESOLUTIONS, '4k'],
    supportedAspectRatios: VIDEO_ASPECT_RATIOS,
  },
  [AI_MODELS.LTX_23]: {
    supportedDurations: [6, 8, 10],
    supportedResolutions: ['1080p'],
    supportedAspectRatios: ['16:9', '9:16'],
  },
  [AI_MODELS.VEO_31]: {
    supportedDurations: [4, 6, 8],
    supportedResolutions: ['720p', '1080p'],
    supportedAspectRatios: ['16:9', '9:16'],
  },
  // The Interactions API exposes no duration knob — Omni Flash decides (docs
  // say 3–10s). A single nominal value keeps the UI honest instead of offering
  // a picker that silently does nothing.
  [AI_MODELS.GEMINI_OMNI_FLASH]: {
    supportedDurations: [8],
    supportedResolutions: ['720p'],
    supportedAspectRatios: ['16:9', '9:16'],
  },
  // Seedance 2.5 — GA 2026-08-07. 官方「视频生成教程」的时长段原文：
  // 「Seedance 2.0 系列: [4,15] 或设置为 -1 / **Seedance 2.5: [4,30] 或 -1**」。
  // 档位 480p/720p/1080p（fal 三个 2.5 端点的 resolution enum 同样是这三档）；
  // 4k 仍是 2.0 独有。
  // ⚠ 时长比 2.0 长一倍，别把这份数组和 2.0 那几行合并去重。
  [AI_MODELS.SEEDANCE_25]: {
    supportedDurations: SEEDANCE_25_DURATIONS,
    supportedResolutions: ['480p', '720p', '1080p'],
    supportedAspectRatios: ['16:9', '9:16', '1:1', '4:3', '3:4'],
  },
  [AI_MODELS.SEEDANCE_25_VOLCENGINE]: {
    supportedDurations: SEEDANCE_25_DURATIONS,
    supportedResolutions: ['480p', '720p', '1080p'],
    supportedAspectRatios: ['16:9', '9:16', '1:1', '4:3', '3:4'],
  },
  // maxReferences 10（不是 2.0 的 3）：官方「使用限制」段写明 2.5 最多传入 10
  // 段参考音频、总时长 ≤30s，而 2.0 系列是 3 段 / ≤15s。
  [AI_MODELS.SEEDANCE_25_REFERENCE_VOLCENGINE]: {
    supportedDurations: SEEDANCE_25_DURATIONS,
    supportedResolutions: ['480p', '720p', '1080p'],
    supportedAspectRatios: ['16:9', '9:16', '1:1', '4:3', '3:4'],
    audio: { mode: 'reference', maxReferences: 10 },
  },
  [AI_MODELS.SEEDANCE_25_REFERENCE]: {
    supportedDurations: SEEDANCE_25_DURATIONS,
    supportedResolutions: ['480p', '720p', '1080p'],
    supportedAspectRatios: ['16:9', '9:16', '1:1', '4:3', '3:4'],
    audio: { mode: 'reference', maxReferences: 10 },
  },
  [AI_MODELS.SEEDANCE_25_BYTEPLUS]: {
    supportedDurations: SEEDANCE_25_DURATIONS,
    supportedResolutions: ['480p', '720p', '1080p'],
    supportedAspectRatios: ['16:9', '9:16', '1:1', '4:3', '3:4'],
  },
  [AI_MODELS.SEEDANCE_25_REFERENCE_BYTEPLUS]: {
    supportedDurations: SEEDANCE_25_DURATIONS,
    supportedResolutions: ['480p', '720p', '1080p'],
    supportedAspectRatios: ['16:9', '9:16', '1:1', '4:3', '3:4'],
    audio: { mode: 'reference', maxReferences: 10 },
  },
  // MiniMax H3 — 2K is the ONLY output resolution the model offers, on both
  // stations. A single-entry list (not an empty array) keeps the picker honest
  // instead of collapsing to zero options, same treatment as Kling above.
  // Durations are integer seconds 4–15. H3 also accepts 21:9 and an
  // 'adaptive' ratio; neither is in VIDEO_ASPECT_RATIOS, so they're simply not
  // offered — the five below are the intersection.
  [AI_MODELS.MINIMAX_H3]: {
    supportedDurations: [4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
    supportedResolutions: ['2k'],
    supportedAspectRatios: ['16:9', '9:16', '1:1', '4:3', '3:4'],
  },
  [AI_MODELS.MINIMAX_H3_CN]: {
    supportedDurations: [4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
    supportedResolutions: ['2k'],
    supportedAspectRatios: ['16:9', '9:16', '1:1', '4:3', '3:4'],
  },
  // Reference face: up to 3 voice-donor clips, matching the provider cap.
  [AI_MODELS.MINIMAX_H3_REFERENCE]: {
    supportedDurations: [4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
    supportedResolutions: ['2k'],
    supportedAspectRatios: ['16:9', '9:16', '1:1', '4:3', '3:4'],
    audio: { mode: 'reference', maxReferences: 3 },
  },
  [AI_MODELS.MINIMAX_H3_REFERENCE_CN]: {
    supportedDurations: [4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
    supportedResolutions: ['2k'],
    supportedAspectRatios: ['16:9', '9:16', '1:1', '4:3', '3:4'],
    audio: { mode: 'reference', maxReferences: 3 },
  },
  [AI_MODELS.MINIMAX_H3_MAX_TURBO]: {
    supportedDurations: [5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
    supportedResolutions: ['480p', '768p', '1080p'],
    supportedAspectRatios: ['16:9', '9:16', '1:1', '4:3', '3:4'],
  },
  // Self-hosted MiniMax H3 (Modal H200 Runner): 480p = single-pass fast draft
  // (~10s), 1080p = two-pass 3D-upscaled refine (~53s). Frame count snaps to
  // 17k+5 on the runner (`catalog.py`), covering 3s / 5s / 7s / 10s cleanly.
  [AI_MODELS.MINIMAX_H3_PRISM_RUNNER]: {
    supportedDurations: [3, 5, 7, 10],
    supportedResolutions: ['480p', '1080p'],
    supportedAspectRatios: ['16:9', '9:16', '1:1', '4:3', '3:4'],
  },
  [AI_MODELS.MINIMAX_H3_PRISM_RUNNER_REFERENCE]: {
    supportedDurations: [3, 5, 7, 10],
    supportedResolutions: ['480p', '1080p'],
    supportedAspectRatios: ['16:9', '9:16', '1:1', '4:3', '3:4'],
  },
  [AI_MODELS.MINIMAX_H3_OFFICIAL_RUNNER]: {
    supportedDurations: [3, 5, 7, 10],
    supportedResolutions: ['480p', '1080p'],
    supportedAspectRatios: ['16:9', '9:16', '1:1', '4:3', '3:4'],
  },
  [AI_MODELS.MINIMAX_H3_OFFICIAL_RUNNER_REFERENCE]: {
    supportedDurations: [3, 5, 7, 10],
    supportedResolutions: ['480p', '1080p'],
    supportedAspectRatios: ['16:9', '9:16', '1:1', '4:3', '3:4'],
  },
  // Sand AI MAGI-2 — fixed 1080p, integer 4–30s (same range as Seedance 2.5).
  // Also accepts 21:9 upstream; the five ratios below are ANTEI's intersection.
  [AI_MODELS.MAGI_2]: {
    supportedDurations: SEEDANCE_25_DURATIONS,
    supportedResolutions: ['1080p'],
    supportedAspectRatios: ['16:9', '9:16', '1:1', '4:3', '3:4'],
  },
  [AI_MODELS.MAGI_2_REFERENCE]: {
    supportedDurations: SEEDANCE_25_DURATIONS,
    supportedResolutions: ['1080p'],
    supportedAspectRatios: ['16:9', '9:16', '1:1', '4:3', '3:4'],
    audio: { mode: 'reference', maxReferences: 5 },
  },
}

export function getVideoModelCapabilities(
  modelId: string,
): VideoModelCapabilities {
  const builtInModel = getModelById(modelId)

  return {
    ...DEFAULT_VIDEO_MODEL_CAPABILITIES,
    requiresReferenceImage: builtInModel?.requiresReferenceImage ?? false,
    ...(builtInModel ? VIDEO_MODEL_CAPABILITIES[builtInModel.id] : undefined),
  }
}

/**
 * Snap a requested duration onto the model's allowed integer-second list.
 * Used when a card still holds a leftover value (e.g. 3s from the generic
 * `[3, 5, 10]` default) after switching to Seedance 2.5 (`[4, 30]`).
 */
export function snapVideoDuration(modelId: string, seconds: number): number {
  const steps = getVideoModelCapabilities(modelId).supportedDurations
  if (!steps || steps.length === 0) return seconds
  let best = steps[0] as number
  for (const step of steps) {
    if (Math.abs(step - seconds) < Math.abs(best - seconds)) best = step
  }
  return best
}

/**
 * Snap a requested resolution onto the model's own ladder.
 * Supported → passed through untouched (Seedance 2.5 keeps its 1080p).
 * Unsupported → the nearest offered step along VIDEO_RESOLUTIONS' order
 * (480p < 540p < 720p < 1080p < 2k), ties resolving downwards — cheaper and
 * always renderable beats a step the endpoint would 400 on.
 */
export function snapVideoResolution(
  modelId: string,
  resolution: VideoResolution,
): VideoResolution {
  const allowed = getVideoModelCapabilities(modelId).supportedResolutions
  if (!allowed || allowed.length === 0) return resolution
  if (allowed.includes(resolution)) return resolution

  const target = VIDEO_RESOLUTIONS.indexOf(resolution)
  const ladder = [...allowed].sort(
    (a, b) => VIDEO_RESOLUTIONS.indexOf(a) - VIDEO_RESOLUTIONS.indexOf(b),
  )
  if (target < 0) return ladder[0] as VideoResolution

  let best = ladder[0] as VideoResolution
  let bestDistance = Number.POSITIVE_INFINITY
  for (const candidate of ladder) {
    const distance = Math.abs(VIDEO_RESOLUTIONS.indexOf(candidate) - target)
    // 严格小于：等距时留住先遍历到的低档（向下优先）。
    if (distance < bestDistance) {
      best = candidate
      bestDistance = distance
    }
  }
  return best
}

export function getVideoAudioCapability(
  modelId: string | undefined,
): VideoAudioCapability {
  if (!modelId) return DEFAULT_VIDEO_MODEL_CAPABILITIES.audio
  return (
    getVideoModelCapabilities(modelId).audio ??
    DEFAULT_VIDEO_MODEL_CAPABILITIES.audio
  )
}
