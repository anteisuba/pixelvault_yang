/**
 * Comfy Runner request → ComfyUI workflow assembly. Combines the checkpoint
 * manifest lookup + LoRA allowlist resolution + workflow-builder into one
 * pure function the Worker calls right before POSTing to the Modal runner.
 */

import {
  DIT_WORKFLOW_PROFILES,
  buildDitWorkflow,
  type DitArchitecture,
  type DitWorkflowLora,
} from './dit-workflow-builder'
import {
  getRunnerCheckpointById,
  RUNNER_DEFAULT_CFG,
  RUNNER_DEFAULT_STEPS,
  type RunnerCheckpointDefinition,
} from './checkpoints'
import type { RunnerSampler, RunnerScheduler } from './sampling'
import {
  isRunnerFaceDetectorMode,
  RUNNER_FACE_DETECTOR_MANIFEST,
  type RunnerFaceDetectorMode,
} from './detectors'
import {
  buildComfyWorkflow,
  type ComfyWorkflow,
  type RunnerHiresMode,
  type RunnerPredictionType,
  type RunnerReferenceFit,
  type RunnerWorkflowFaceDetailer,
  type RunnerWorkflowHires,
  type RunnerWorkflowLora,
} from './workflow-builder'

/** Runner 工作流架构：SDXL 系（CheckpointLoaderSimple 一套图）vs DiT（Anima · Z-Image）。 */
export type RunnerArchitecture = 'sdxl' | DitArchitecture

export function isDitArchitecture(
  architecture: RunnerArchitecture,
): architecture is DitArchitecture {
  return architecture !== 'sdxl'
}

const DEFAULT_STEPS = RUNNER_DEFAULT_STEPS
const DEFAULT_CFG = RUNNER_DEFAULT_CFG
// v3 T1 底模覆盖档：任意下载来的 checkpoint 没有 manifest 推荐参数，用保守的
// SDXL-anime 默认（sampler/clipSkip 在当前配方 UX 里本就标「未应用」）。
const OVERRIDE_SAMPLER = 'euler_ancestral'
const OVERRIDE_SCHEDULER = 'normal'
const OVERRIDE_CLIP_SKIP = 2
// v-pred / RF 覆盖档：作者推荐 Euler、CFG 3–6、20–28 步（ChenkinNoob-XL RF、NoobAI
// V-Pred 系卡片）。通用默认的 CFG 7.5 在这两类上会烧色。配方自己写了就照配方。
const NON_EPS_OVERRIDE_SAMPLER = 'euler'
const NON_EPS_OVERRIDE_STEPS = 28
const NON_EPS_OVERRIDE_CFG = 5
// DiT 覆盖档（来源图精确底模，只有 Anima 有）默认（Anima HF 卡：30-50 步 CFG 4-5，
// er_sde 中性默认）。清单档用各自的 recommendedSteps / recommendedCfg。
const ANIMA_DEFAULT_STEPS = 30
const ANIMA_DEFAULT_CFG = 4
const ANIMA_OVERRIDE_SAMPLER = 'er_sde'
const ANIMA_OVERRIDE_SCHEDULER = 'simple'

// LoRA 下发（docs/references/domains/runner.md）：LoRA 文件名由 app 侧
// `prepareRunnerLoras` 预先派生（`civitai-<versionId>.safetensors`），并连同 R2
// 预签名下载链一起下发。Worker 不再按 allowlist 解析/拒绝——fork worker 会先把
// `filename` 从 R2 拉到 models/loras/ 再挂（下载规格另见 index.ts 的 loras_to_fetch）。
export interface RunnerLoraRequestInput {
  filename: string
  scale?: number | null
  /** SDXL-only CLIP encoder weight; defaults to `scale` when omitted. Ignored on DiT. */
  clipScale?: number | null
}

export interface RunnerGenerationRequestInput {
  /** Checkpoint manifest id — matches `providerInput.externalModelId`. */
  externalModelId: string
  prompt: string
  negativePrompt?: string
  width: number
  height: number
  /** Omit to let the caller supply a random seed (not generated here — see `buildRunnerWorkflowFromRequest`'s `randomSeed` param). */
  seed?: number | string
  steps?: number
  cfg?: number
  sampler?: RunnerSampler
  scheduler?: RunnerScheduler
  /**
   * 来源图配方写的 clip skip（A1111 口径：1 = 不跳，2 = 停在 -2）。缺省用底模自己的。
   * SDXL 图才用（DiT 没有 CLIPSetLastLayer）。
   */
  clipSkip?: number
  loras: readonly RunnerLoraRequestInput[]
  /**
   * img2img: filename of the reference image uploaded alongside the workflow
   * (runner `input.images[].name`). Omit for txt2img.
   */
  referenceImageName?: string
  /**
   * How img2img fits the reference image: 'preserve' (default, zero crop) or 'crop' (center crop).
   */
  referenceFit?: RunnerReferenceFit
  /**
   * KSampler denoise for img2img (0.01–1.0). Only applied when
   * `referenceImageName` is set; the Worker computes it from the request's
   * referenceStrength via the same inversion used by the fal/replicate paths.
   */
  denoise?: number
  /**
   * v3 T1：源图配方的精确底模被解析 + fork 已下载（advancedParams.runnerCheckpoint）
   * 时，其文件名覆盖预烤 manifest 底模。任意 Civitai checkpoint 无 manifest 条目 →
   * 用保守 SDXL 默认 sampler/scheduler/clipSkip。缺省则按 externalModelId 走预烤档。
   */
  checkpointOverrideFilename?: string
  /**
   * 覆盖档借哪一档清单底模的出图默认（来源图底模是 Anima turbo 时 = 'animaTurbo_v11'）。
   * 缺省用覆盖档通用默认。
   */
  checkpointOverrideDefaultsId?: string
  /** 覆盖档底模不是 eps 训练的（v-pred / Rectified-Flow），只用于 SDXL 图。 */
  checkpointOverridePredictionType?: RunnerPredictionType
  /**
   * v4：底模架构。'anima' / 'zimage' / 'krea2' / 'moss' → DiT 工作流（UNETLoader + 独立文本编码器 / VAE）。
   * 缺省 'sdxl' 走原 CheckpointLoaderSimple 图（向后兼容）。
   */
  architecture?: RunnerArchitecture
  /** Second-pass hires refinement (latent or pixel-space; DiT always uses pixel-space). */
  hires?: RunnerWorkflowHires
  /** Optional post-decode MIT ONNX face detailer pass (SDXL & all DiT architectures). */
  faceDetailer?: RunnerWorkflowFaceDetailer
  /** Exact post-decode model filename in models/upscale_models/. */
  upscalerModelFilename?: string
}

const RUNNER_HIRES_MAX_EDGE = 2048

export function resolveRunnerHires(
  value: unknown,
  width: number,
  height: number,
  architecture: RunnerArchitecture,
): RunnerWorkflowHires | undefined {
  if (value === undefined) return undefined
  if (!value || typeof value !== 'object')
    throw new Error('Invalid hires parameters.')
  const v = value as Record<string, unknown>
  const valid = (n: unknown, min: number, max: number): n is number =>
    typeof n === 'number' && Number.isFinite(n) && n >= min && n <= max
  const rawMode = v.mode
  if (rawMode !== undefined && rawMode !== 'latent' && rawMode !== 'pixel') {
    throw new Error('Invalid hires mode.')
  }
  // DiT（16ch Flow-Matching latent）不支持 latent 双线性插值放大：显式指定 latent 时拒收，
  // 缺省或 pixel 统一走像素空间二采（VAEDecode → ImageScale → VAEEncode → KSampler）。
  if (architecture !== 'sdxl' && rawMode === 'latent') {
    throw new Error('Latent hires requires an SDXL Runner recipe.')
  }
  const mode: RunnerHiresMode =
    architecture === 'sdxl' ? (rawMode ?? 'latent') : 'pixel'
  if (
    !valid(v.scale, 1, 4) ||
    v.scale <= 1 ||
    !valid(v.denoise, 0, 1) ||
    v.denoise <= 0 ||
    (v.steps !== undefined &&
      (!valid(v.steps, 1, 100) || !Number.isInteger(v.steps))) ||
    (v.cfg !== undefined && !valid(v.cfg, 0, 30))
  )
    throw new Error('Invalid Latent hires parameters.')
  // 来源配方常是在本地显卡上放大到 2048 以上的（例：672×984 ×2.5 = 1680×2460），
  // 而 Runner 上限 2048。按长边收到上限内照跑，⛔ 不整单失败（2026-10-07 生产）；
  // 底图已经顶到上限时第二遍没有意义，直接不放大。
  const align = architecture === 'moss' ? 16 : 8
  const scale = Math.min(
    v.scale,
    RUNNER_HIRES_MAX_EDGE / Math.max(width, height),
  )
  const targetWidth = Math.floor((width * scale + 1e-6) / align) * align
  const targetHeight = Math.floor((height * scale + 1e-6) / align) * align
  if (targetWidth <= width && targetHeight <= height) return undefined
  return {
    width: targetWidth,
    height: targetHeight,
    denoise: v.denoise,
    mode,
    ...(v.steps !== undefined ? { steps: v.steps as number } : {}),
    ...(v.cfg !== undefined ? { cfg: v.cfg as number } : {}),
  }
}

export function resolveRunnerFaceDetailer(
  value: unknown,
  architecture: RunnerArchitecture,
): RunnerWorkflowFaceDetailer | undefined {
  if (value === undefined || value === false || value === null) return undefined
  if (typeof value !== 'object') {
    throw new Error('Invalid FaceDetailer parameters.')
  }
  const v = value as Record<string, unknown>
  if (v.enabled === false) return undefined
  const valid = (n: unknown, min: number, max: number): n is number =>
    typeof n === 'number' && Number.isFinite(n) && n >= min && n <= max
  const denoise = v.denoise === undefined ? 0.4 : v.denoise
  if (!valid(denoise, 0.05, 0.9)) {
    throw new Error('Invalid FaceDetailer denoise parameter.')
  }
  if (
    v.steps !== undefined &&
    (!valid(v.steps, 1, 100) || !Number.isInteger(v.steps))
  ) {
    throw new Error('Invalid FaceDetailer steps parameter.')
  }
  if (v.cfg !== undefined && !valid(v.cfg, 0, 30)) {
    throw new Error('Invalid FaceDetailer cfg parameter.')
  }
  if (
    v.guideSize !== undefined &&
    (!valid(v.guideSize, 256, 1024) || !Number.isInteger(v.guideSize))
  ) {
    throw new Error('Invalid FaceDetailer guideSize parameter.')
  }
  if (
    v.maxFaces !== undefined &&
    (!valid(v.maxFaces, 1, 8) || !Number.isInteger(v.maxFaces))
  ) {
    throw new Error('Invalid FaceDetailer maxFaces parameter.')
  }
  let mode: RunnerFaceDetectorMode = 'auto'
  if (v.mode !== undefined) {
    if (typeof v.mode !== 'string' || !isRunnerFaceDetectorMode(v.mode)) {
      throw new Error('Invalid FaceDetailer detector mode.')
    }
    mode = v.mode
  }
  return {
    denoise,
    ...(v.steps !== undefined ? { steps: v.steps as number } : {}),
    ...(v.cfg !== undefined ? { cfg: v.cfg as number } : {}),
    guideSize:
      (v.guideSize as number | undefined) ??
      (architecture === 'sdxl' ? 512 : 768),
    maxFaces: (v.maxFaces as number | undefined) ?? 4,
    mode,
    animeModel: RUNNER_FACE_DETECTOR_MANIFEST.anime.filename,
    photoModel: RUNNER_FACE_DETECTOR_MANIFEST.photo.filename,
  }
}

export class RunnerUnknownCheckpointError extends Error {
  constructor(readonly externalModelId: string) {
    super(`Unknown runner checkpoint: ${externalModelId}`)
    this.name = 'RunnerUnknownCheckpointError'
  }
}

/**
 * Builds the ComfyUI workflow JSON for a runner generation request.
 * `randomSeed` is injected (rather than called internally) so this stays a
 * pure, deterministic function to test — the Worker passes a real RNG,
 * tests pass a fixed one.
 */
export function buildRunnerWorkflowFromRequest(
  input: RunnerGenerationRequestInput,
  randomSeed: () => number,
): ComfyWorkflow {
  // v4：DiT（Anima · Z-Image · Krea 2 · MOSS）走独立工作流（UNETLoader + 配件）。缺省 SDXL 走下方原图。
  const architecture = input.architecture ?? 'sdxl'
  if (isDitArchitecture(architecture)) {
    if (input.hires && input.hires.mode === 'latent')
      throw new Error('Latent hires is only supported by SDXL Runner.')
    return buildDitWorkflowFromRequest(input, architecture, randomSeed)
  }

  // v3 T1：app 解析出的精确底模（fork 已从 Civitai 下载）覆盖预烤底模；否则按
  // externalModelId 查预烤 manifest。覆盖档用保守 SDXL 默认（manifest 里没有它）。
  let checkpointFilename: string
  let samplerName: string
  let scheduler: string
  let clipSkip: number
  let steps = DEFAULT_STEPS
  let cfg = DEFAULT_CFG
  const overrideDefaults = input.checkpointOverrideDefaultsId
    ? getRunnerCheckpointById(input.checkpointOverrideDefaultsId)
    : undefined
  if (input.checkpointOverrideFilename && overrideDefaults) {
    // 覆盖档正好是清单里的某一档（不预装的 / 来源图用的就是它）：照它的默认出。
    checkpointFilename = input.checkpointOverrideFilename
    samplerName = overrideDefaults.recommendedSampler
    scheduler = overrideDefaults.recommendedScheduler
    clipSkip = overrideDefaults.clipSkip
    steps = overrideDefaults.recommendedSteps ?? steps
    cfg = overrideDefaults.recommendedCfg ?? cfg
  } else if (input.checkpointOverrideFilename) {
    checkpointFilename = input.checkpointOverrideFilename
    samplerName = OVERRIDE_SAMPLER
    scheduler = OVERRIDE_SCHEDULER
    clipSkip = OVERRIDE_CLIP_SKIP
    if (input.checkpointOverridePredictionType) {
      samplerName = NON_EPS_OVERRIDE_SAMPLER
      steps = NON_EPS_OVERRIDE_STEPS
      cfg = NON_EPS_OVERRIDE_CFG
    }
  } else {
    const checkpoint = getRunnerCheckpointById(input.externalModelId)
    if (!checkpoint) {
      throw new RunnerUnknownCheckpointError(input.externalModelId)
    }
    checkpointFilename = checkpoint.filename
    samplerName = checkpoint.recommendedSampler
    scheduler = checkpoint.recommendedScheduler
    clipSkip = checkpoint.clipSkip
    steps = checkpoint.recommendedSteps ?? steps
    cfg = checkpoint.recommendedCfg ?? cfg
  }
  samplerName = input.sampler ?? samplerName
  scheduler = input.scheduler ?? scheduler
  clipSkip = input.clipSkip ?? clipSkip

  const loras: RunnerWorkflowLora[] = input.loras.map((lora) => {
    const strength = lora.scale ?? 1
    return {
      filename: lora.filename,
      strengthModel: strength,
      strengthClip: lora.clipScale ?? strength,
    }
  })

  return buildComfyWorkflow({
    checkpointFilename,
    positivePrompt: input.prompt,
    negativePrompt: input.negativePrompt,
    width: input.width,
    height: input.height,
    seed: input.seed ?? randomSeed(),
    steps: input.steps ?? steps,
    cfg: input.cfg ?? cfg,
    samplerName,
    scheduler,
    clipSkip,
    loras,
    referenceImageName: input.referenceImageName,
    referenceFit: input.referenceFit,
    denoise: input.denoise,
    upscalerModelFilename: input.upscalerModelFilename,
    hires: input.hires,
    faceDetailer: input.faceDetailer,
    // 只跟覆盖档走：清单里的预装档都是 eps。
    predictionType: input.checkpointOverrideFilename
      ? input.checkpointOverridePredictionType
      : undefined,
  })
}

/**
 * DiT 组装：底模落在 diffusion_models（override = fork 已下的精确 Anima checkpoint；
 * 否则清单那一档），文本编码器 / VAE 是按架构入卷的共享配件（固定文件名），LoRA 走
 * model-only。
 */
function buildDitWorkflowFromRequest(
  input: RunnerGenerationRequestInput,
  architecture: DitArchitecture,
  randomSeed: () => number,
): ComfyWorkflow {
  let diffusionModelFilename: string
  // 出图默认从哪一档清单底模来：清单档 = 它自己；覆盖档（来源图精确底模，不在清单里）
  // = 借来的那一档，没借就用 Anima 通用默认。
  let defaults: RunnerCheckpointDefinition | undefined
  if (input.checkpointOverrideFilename) {
    diffusionModelFilename = input.checkpointOverrideFilename
    defaults = input.checkpointOverrideDefaultsId
      ? getRunnerCheckpointById(input.checkpointOverrideDefaultsId)
      : undefined
  } else {
    const checkpoint = getRunnerCheckpointById(input.externalModelId)
    if (!checkpoint) {
      throw new RunnerUnknownCheckpointError(input.externalModelId)
    }
    diffusionModelFilename = checkpoint.filename
    defaults = checkpoint
  }
  const samplerName =
    input.sampler ?? defaults?.recommendedSampler ?? ANIMA_OVERRIDE_SAMPLER
  const scheduler =
    input.scheduler ??
    defaults?.recommendedScheduler ??
    ANIMA_OVERRIDE_SCHEDULER

  const loras: DitWorkflowLora[] = input.loras.map((lora) => ({
    filename: lora.filename,
    strengthModel: lora.scale ?? 1,
  }))

  return buildDitWorkflow({
    profile: DIT_WORKFLOW_PROFILES[architecture],
    diffusionModelFilename,
    positivePrompt: input.prompt,
    negativePrompt: input.negativePrompt,
    width: input.width,
    height: input.height,
    seed: input.seed ?? randomSeed(),
    steps: input.steps ?? defaults?.recommendedSteps ?? ANIMA_DEFAULT_STEPS,
    cfg: input.cfg ?? defaults?.recommendedCfg ?? ANIMA_DEFAULT_CFG,
    samplerName,
    scheduler,
    loras,
    referenceImageName: input.referenceImageName,
    referenceFit: input.referenceFit,
    denoise: input.denoise,
    hires: input.hires,
    faceDetailer: input.faceDetailer,
    upscalerModelFilename: input.upscalerModelFilename,
  })
}

export interface RunnerModelEvidence {
  version: 1
  evidence: 'loader-output'
  imageSha256: string
  /**
   * First entry is the base: `checkpoint` (SDXL, CheckpointLoaderSimple) or
   * `diffusion_model` (DiT UNET-only). LoRAs follow in load order; DiT LoRAs
   * are model-only, so they carry `strengthModel` without `strengthClip`.
   */
  models: Array<{
    kind: 'checkpoint' | 'diffusion_model' | 'lora'
    filename: string
    sha256: string
    sizeBytes: number
    strengthModel?: number
    strengthClip?: number
  }>
}

export function parseRunnerModelEvidence(
  value: unknown,
): RunnerModelEvidence | undefined {
  if (value === undefined) return undefined
  const invalid = () => {
    throw new Error('Invalid Runner model load evidence')
  }
  if (!value || typeof value !== 'object' || Array.isArray(value))
    return invalid()
  const data = value as Record<string, unknown>
  const hash = (input: unknown): input is string =>
    typeof input === 'string' && /^[a-f0-9]{64}$/.test(input)
  if (
    data.version !== 1 ||
    data.evidence !== 'loader-output' ||
    !hash(data.imageSha256) ||
    !Array.isArray(data.models) ||
    data.models.length < 1 ||
    data.models.length > 32
  )
    return invalid()
  const baseKind = (data.models[0] as Record<string, unknown> | null)?.kind
  if (baseKind !== 'checkpoint' && baseKind !== 'diffusion_model')
    return invalid()
  const modelOnlyLoras = baseKind === 'diffusion_model'
  const models = data.models.map((item: unknown, index: number) => {
    if (!item || typeof item !== 'object' || Array.isArray(item))
      return invalid()
    const model = item as Record<string, unknown>
    if (
      model.kind !== (index === 0 ? baseKind : 'lora') ||
      typeof model.filename !== 'string' ||
      !model.filename ||
      model.filename.length > 512 ||
      !hash(model.sha256) ||
      typeof model.sizeBytes !== 'number' ||
      !Number.isSafeInteger(model.sizeBytes) ||
      model.sizeBytes <= 0
    )
      return invalid()
    const record: RunnerModelEvidence['models'][number] = {
      kind: index === 0 ? baseKind : 'lora',
      filename: model.filename,
      sha256: model.sha256,
      sizeBytes: model.sizeBytes,
    }
    if (index > 0) {
      if (
        typeof model.strengthModel !== 'number' ||
        !Number.isFinite(model.strengthModel)
      )
        return invalid()
      record.strengthModel = model.strengthModel
      if (modelOnlyLoras) {
        if (model.strengthClip !== undefined) return invalid()
      } else {
        if (
          typeof model.strengthClip !== 'number' ||
          !Number.isFinite(model.strengthClip)
        )
          return invalid()
        record.strengthClip = model.strengthClip
      }
    }
    return record
  })
  return {
    version: 1,
    evidence: 'loader-output',
    imageSha256: data.imageSha256,
    models,
  }
}
