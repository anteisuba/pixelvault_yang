import { EXECUTION_PROGRESS_STAGES } from '../../../../../src/constants/generation-progress'
import { getRunnerNativeDimensions } from '../../../../../src/constants/runner-dimensions'
import { RUNNER_CLIP_SKIP_MAX } from '../../../../../src/constants/runner-sampling'
import type { ExecutionEnv, WorkerImageRunContext } from '../../index'
import { reportExecutionStage, reportProviderJobId } from '../../lib/app-bridge'
import { base64ToBytes, randomUint32 } from '../../lib/bytes'
import {
  isRecord,
  readNumberField,
  readPositiveNumberField,
  readStringField,
} from '../../lib/fields'
import {
  buildR2PublicUrl,
  getImageReferenceInputs,
  invertReferenceStrength,
  R2_OBJECT_CACHE_CONTROL,
  readAdvancedRecord,
  uploadImageBytesToKey,
} from '../../lib/image-io'
import {
  createProviderResponseError,
  createRunnerTimeoutError,
  WorkerProviderError,
} from '../../lib/provider-error'
import { getRunnerCheckpointById } from './checkpoints'
import type { DitArchitecture } from './dit-workflow-builder'
import {
  buildQwenImage21Workflow,
  QWEN_IMAGE_21_MODEL,
  readQwenPngDimensions,
} from './qwen-workflow-builder'
import { getDetectorsForMode } from './detectors'
import {
  buildRunnerWorkflowFromRequest,
  isDitArchitecture,
  parseRunnerModelEvidence,
  resolveRunnerFaceDetailer,
  resolveRunnerHires,
  type RunnerArchitecture,
  type RunnerModelEvidence,
  RunnerUnknownCheckpointError,
} from './request-builder'
import {
  isRunnerSampler,
  isRunnerScheduler,
  type RunnerSampler,
  type RunnerScheduler,
} from './sampling'
import { isRunnerUpscaler, RUNNER_UPSCALER_MANIFEST } from './upscalers'
import type {
  RunnerPredictionType,
  RunnerReferenceFit,
} from './workflow-builder'
import { modalRunnerRequest } from './modal'
import { getWorkerImageOutputKey } from '../../lib/image-io'
import { RETRY_TWICE } from '../multi-step'
import { imageStepNames, type MultiStepImageDriver } from '../types'

export type RunnerLoraSource = 'r2' | 'civitai' | 'huggingface'

export interface RunnerLoraSpecInput {
  filename: string
  downloadUrl: string
  scale?: number
  clipScale?: number
  source?: RunnerLoraSource
  sha256?: string
  r2CachePutUrl?: string
}

// v2 runner：app 侧 `prepareRunnerLoras` 产出每把 LoRA 的规格（R2 预签名 GET 或公开源直拉 +
// 可选 sha256 / r2CachePutUrl），放在 advancedParams.runnerLoras。Worker 据此组 workflow
// （filename）+ loras_to_fetch 发给 Modal runner。
export function getRunnerLoraSpecs(
  context: WorkerImageRunContext,
): RunnerLoraSpecInput[] {
  const specs = readAdvancedRecord(context).runnerLoras
  if (!Array.isArray(specs)) return []

  return specs.flatMap((candidate): RunnerLoraSpecInput[] => {
    if (!isRecord(candidate)) return []
    const filename = readStringField(candidate, 'filename')
    const downloadUrl = readStringField(candidate, 'downloadUrl')
    if (!filename || !downloadUrl) return []
    const rawSource = readStringField(candidate, 'source')
    const source: RunnerLoraSource | undefined =
      rawSource === 'r2' ||
      rawSource === 'civitai' ||
      rawSource === 'huggingface'
        ? rawSource
        : undefined
    const sha256 = readStringField(candidate, 'sha256')
    const r2CachePutUrl = readStringField(candidate, 'r2CachePutUrl')
    const clipScale = readNumberField(candidate, 'clipScale') ?? undefined
    return [
      {
        filename,
        downloadUrl,
        scale: readNumberField(candidate, 'scale') ?? undefined,
        ...(clipScale !== undefined ? { clipScale } : {}),
        ...(source ? { source } : {}),
        ...(sha256 && /^[a-f0-9]{64}$/i.test(sha256)
          ? { sha256: sha256.toLowerCase() }
          : {}),
        ...(r2CachePutUrl ? { r2CachePutUrl } : {}),
      },
    ]
  })
}

export interface RunnerCheckpointSpecInput {
  filename: string
  downloadUrl: string
  /** fork 落盘子目录：SDXL→'checkpoints'（缺省）；Anima DiT→'diffusion_models'。 */
  targetDir?: 'checkpoints' | 'diffusion_models'
  /** Civitai 公布的 SHA-256；fork 落盘前核对，缺省 = 来源没公布，照下。 */
  sha256?: string
  /** 借哪一档清单底模的出图默认（来源图底模是 Anima turbo → 'animaTurbo_v11'）。 */
  defaultsCheckpointId?: string
  /** SDXL 底模不是 eps 训练的（v-pred / Rectified-Flow）；缺省 = eps。 */
  predictionType?: RunnerPredictionType
}

// Runner 底模下发（docs/references/domains/runner.md）：app 侧
// `prepareRunnerCheckpoint` 把源图配方的精确底模解析成 {filename,
// downloadUrl}，放在 advancedParams.runnerCheckpoint。Worker 据此覆盖 workflow 的
// ckpt_name + 发 checkpoint_to_fetch 给 fork（fork GPU 侧从 Civitai 直下到
// models/checkpoints/）。无则用预烤底模（externalModelId）。
export function getRunnerCheckpointSpec(
  context: WorkerImageRunContext,
): RunnerCheckpointSpecInput | null {
  const spec = readAdvancedRecord(context).runnerCheckpoint
  if (!isRecord(spec)) return null
  const filename = readStringField(spec, 'filename')
  const downloadUrl = readStringField(spec, 'downloadUrl')
  if (!filename || !downloadUrl) return null
  const targetDir =
    readStringField(spec, 'targetDir') === 'diffusion_models'
      ? 'diffusion_models'
      : undefined
  const sha256 = readStringField(spec, 'sha256')
  const defaultsCheckpointId = readStringField(spec, 'defaultsCheckpointId')
  const predictionType = readStringField(spec, 'predictionType')
  return {
    filename,
    downloadUrl,
    targetDir,
    ...(sha256 && /^[a-f0-9]{64}$/.test(sha256) ? { sha256 } : {}),
    ...(defaultsCheckpointId && getRunnerCheckpointById(defaultsCheckpointId)
      ? { defaultsCheckpointId }
      : {}),
    ...(predictionType === 'v_prediction' || predictionType === 'flow'
      ? { predictionType }
      : {}),
  }
}

// DiT 配件：fork 首次作业从 HF 拉到卷（缺则下、有则跳＝永久缓存）：文本编码器→models/clip、
// VAE→models/vae；没有来源图精确底模时再加清单里选中的那一档→models/unet。
// v9：钉 HF commit + 每个文件的 SHA-256（HF LFS oid，回读日期见注释），fork 落盘前核对——
// `main` 上换了文件也不会悄悄换掉我们出图用的权重。
export interface RunnerCompanion {
  filename: string
  url: string
  target_dir: 'unet' | 'clip' | 'vae'
  source: 'huggingface'
  sha256: string
}

// circlestone-labs/Anima（2026-09-28 回读）。
export const ANIMA_HF_REVISION = 'f973fc41ec7545364ac9776c2440285f43ff2a30'

export const ANIMA_HF_BASE = `https://huggingface.co/circlestone-labs/Anima/resolve/${ANIMA_HF_REVISION}/split_files`

// Comfy-Org/z_image_turbo（官方 ComfyUI 分包，2026-09-28 回读）。
export const ZIMAGE_HF_REVISION = '6fc90a3b1b653e935a0d175e260736de25b84df5'

export const ZIMAGE_HF_BASE = `https://huggingface.co/Comfy-Org/z_image_turbo/resolve/${ZIMAGE_HF_REVISION}/split_files`

// Comfy-Org/Krea-2（官方 ComfyUI 分包，2026-10-07 回读）。
export const KREA2_HF_REVISION = 'eb1eddd3983a54678545a9b2c178c5853b30f7be'

export const KREA2_HF_BASE = `https://huggingface.co/Comfy-Org/Krea-2/resolve/${KREA2_HF_REVISION}`

// Comfy-Org/MOSS-Image（官方 ComfyUI 分包，Apache-2.0，2026-11-29 回读）。
export const MOSS_HF_REVISION = '2929efe3cdd506c0a430bcfca70a9a8d805cc095'

export const MOSS_HF_BASE = `https://huggingface.co/Comfy-Org/MOSS-Image/resolve/${MOSS_HF_REVISION}`

export const RUNNER_DIT_COMPANIONS: Readonly<
  Record<
    DitArchitecture,
    {
      shared: readonly RunnerCompanion[]
      /** 键 = 清单 id（externalModelId）；文件名与 checkpoints.ts 那一条一致。 */
      checkpoints: Readonly<Record<string, RunnerCompanion>>
    }
  >
> = {
  anima: {
    shared: [
      {
        filename: 'qwen_3_06b_base.safetensors',
        url: `${ANIMA_HF_BASE}/text_encoders/qwen_3_06b_base.safetensors`,
        target_dir: 'clip',
        source: 'huggingface',
        sha256:
          'cd2a512003e2f9f3cd3c32a9c3573f820bb28c940f73c57b1ddaa983d9223eba',
      },
      {
        filename: 'qwen_image_vae.safetensors',
        url: `${ANIMA_HF_BASE}/vae/qwen_image_vae.safetensors`,
        target_dir: 'vae',
        source: 'huggingface',
        sha256:
          'a70580f0213e67967ee9c95f05bb400e8fb08307e017a924bf3441223e023d1f',
      },
    ],
    checkpoints: {
      animaBase_v10: {
        filename: 'anima-base-v1.0.safetensors',
        url: `${ANIMA_HF_BASE}/diffusion_models/anima-base-v1.0.safetensors`,
        target_dir: 'unet',
        source: 'huggingface',
        sha256:
          'bd43b7cffe1ed1153d9c41e7beb2f18cb1273eafbaa3af3edd6a173dc90a006e',
      },
      animaTurbo_v11: {
        filename: 'anima-turbo-v1.1.safetensors',
        url: `${ANIMA_HF_BASE}/diffusion_models/anima-turbo-v1.1.safetensors`,
        target_dir: 'unet',
        source: 'huggingface',
        sha256:
          'fba11953276b57edf59d1dc4f1857ac05aa079c56f982b4d7c20298d57d3f7eb',
      },
    },
  },
  zimage: {
    shared: [
      {
        filename: 'qwen_3_4b.safetensors',
        url: `${ZIMAGE_HF_BASE}/text_encoders/qwen_3_4b.safetensors`,
        target_dir: 'clip',
        source: 'huggingface',
        sha256:
          '6c671498573ac2f7a5501502ccce8d2b08ea6ca2f661c458e708f36b36edfc5a',
      },
      {
        filename: 'ae.safetensors',
        url: `${ZIMAGE_HF_BASE}/vae/ae.safetensors`,
        target_dir: 'vae',
        source: 'huggingface',
        sha256:
          'afc8e28272cd15db3919bacdb6918ce9c1ed22e96cb12c4d5ed0fba823529e38',
      },
    ],
    checkpoints: {
      zImageTurbo_bf16: {
        filename: 'z_image_turbo_bf16.safetensors',
        url: `${ZIMAGE_HF_BASE}/diffusion_models/z_image_turbo_bf16.safetensors`,
        target_dir: 'unet',
        source: 'huggingface',
        sha256:
          '2407613050b809ffdff18a4ac99af83ea6b95443ecebdf80e064a79c825574a6',
      },
    },
  },
  krea2: {
    shared: [
      {
        filename: 'qwen3vl_4b_fp8_scaled.safetensors',
        url: `${KREA2_HF_BASE}/text_encoders/qwen3vl_4b_fp8_scaled.safetensors`,
        target_dir: 'clip',
        source: 'huggingface',
        sha256:
          '54bd5144df0bbc25dd6ccadfcb826b521445a1b06ae5a42570bdd2974ca87094',
      },
      // 与 Anima 那份同一文件（SHA 相同），卷上已有就直接命中。
      {
        filename: 'qwen_image_vae.safetensors',
        url: `${KREA2_HF_BASE}/vae/qwen_image_vae.safetensors`,
        target_dir: 'vae',
        source: 'huggingface',
        sha256:
          'a70580f0213e67967ee9c95f05bb400e8fb08307e017a924bf3441223e023d1f',
      },
    ],
    checkpoints: {
      krea2Turbo_fp8: {
        filename: 'krea2_turbo_fp8_scaled.safetensors',
        url: `${KREA2_HF_BASE}/diffusion_models/krea2_turbo_fp8_scaled.safetensors`,
        target_dir: 'unet',
        source: 'huggingface',
        sha256:
          'eb4dd8c612cfd10f64f25b057e6e6bbcb5737c94a7372177e456dbf7579502f1',
      },
    },
  },
  moss: {
    shared: [
      {
        filename: 'qwen3.5_9b_int8_convrot.safetensors',
        url: `${MOSS_HF_BASE}/text_encoders/qwen3.5_9b_int8_convrot.safetensors`,
        target_dir: 'clip',
        source: 'huggingface',
        sha256:
          '32e3787472f708fa5f83624acbf5ef23f7fc89c439e05065ea57cfe5a97f025a',
      },
      {
        filename: 'flux2-vae_small.safetensors',
        url: `${MOSS_HF_BASE}/vae/flux2-vae_small.safetensors`,
        target_dir: 'vae',
        source: 'huggingface',
        sha256:
          'd8d52ba036475f5fb07c8b435e176d3d97ebfa82f0d1a1c317f9cc1e25bd013b',
      },
    ],
    checkpoints: {
      mossImageSft_bf16: {
        filename: 'moss_image_sft_bf16.safetensors',
        url: `${MOSS_HF_BASE}/diffusion_models/moss_image_sft_bf16.safetensors`,
        target_dir: 'unet',
        source: 'huggingface',
        sha256:
          'f96738d8116d78b7316b57c663d8c98591ddafab7488f48e3099b7655e34ab6f',
      },
    },
  },
}

export const RUNNER_UINT64_MAX = '18446744073709551615'

export function isRunnerUint64Seed(value: string): boolean {
  return (
    /^(0|[1-9]\d{0,19})$/.test(value) &&
    (value.length < RUNNER_UINT64_MAX.length ||
      (value.length === RUNNER_UINT64_MAX.length &&
        value.localeCompare(RUNNER_UINT64_MAX) <= 0))
  )
}

export function readRunnerSeed(
  advancedParams: Record<string, unknown>,
): number | string | undefined {
  const exact = readStringField(advancedParams, 'runnerSeed')
  if (exact) {
    if (!isRunnerUint64Seed(exact)) {
      throw new WorkerProviderError({
        message: 'Runner seed is outside the supported uint64 range.',
        provider: 'runner',
        phase: 'request_validation',
      })
    }
    return exact
  }
  const seed = readNumberField(advancedParams, 'seed')
  return seed != null && seed >= 0 ? Math.round(seed) : undefined
}

export function getRunnerDimensions(
  advancedParams: Record<string, unknown>,
  aspectRatio: string,
  architecture: RunnerArchitecture,
): { width: number; height: number } {
  const width = readNumberField(advancedParams, 'runnerWidth')
  const height = readNumberField(advancedParams, 'runnerHeight')
  if (width == null && height == null) {
    // SDXL 系与 DiT 系同一张 ~1MP 表，前端装配台预览读的也是它。
    return getRunnerNativeDimensions(aspectRatio)
  }
  // Anima 沿用 1536 的上限；Z-Image / Krea 2 / MOSS / SDXL 到 2048。
  // MOSS Image 使用 FLUX.2 16× 下采样 VAE，宽高必须是 16 的倍数；其余为 8 的倍数。
  const max = architecture === 'anima' ? 1536 : 2048
  const align = architecture === 'moss' ? 16 : 8
  if (
    width == null ||
    height == null ||
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width % align !== 0 ||
    height % align !== 0 ||
    width < 512 ||
    height < 512 ||
    width > max ||
    height > max
  ) {
    throw new WorkerProviderError({
      message: `Runner dimensions must be multiples of ${align} between 512 and ${max}.`,
      provider: 'runner',
      phase: 'request_validation',
    })
  }
  return { width, height }
}

export function readRunnerSampling(advancedParams: Record<string, unknown>): {
  sampler?: RunnerSampler
  scheduler?: RunnerScheduler
} {
  const sampler = readStringField(advancedParams, 'runnerSampler')
  const scheduler = readStringField(advancedParams, 'runnerScheduler')
  if (sampler && !isRunnerSampler(sampler)) {
    throw new WorkerProviderError({
      message: `Unsupported Runner sampler: ${sampler}`,
      provider: 'runner',
      phase: 'request_validation',
    })
  }
  if (scheduler && !isRunnerScheduler(scheduler)) {
    throw new WorkerProviderError({
      message: `Unsupported Runner scheduler: ${scheduler}`,
      provider: 'runner',
      phase: 'request_validation',
    })
  }
  return {
    sampler: sampler as RunnerSampler | undefined,
    scheduler: scheduler as RunnerScheduler | undefined,
  }
}

/** 来源图配方带来的 clip skip（`advancedParams.runnerClipSkip`）；没有 = 用底模自己的。 */
export function readRunnerClipSkip(
  advancedParams: Record<string, unknown>,
): number | undefined {
  const value = advancedParams.runnerClipSkip
  if (value === undefined) return undefined
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < 1 ||
    value > RUNNER_CLIP_SKIP_MAX
  ) {
    throw new WorkerProviderError({
      message: `Unsupported Runner clip skip: ${String(value)}`,
      provider: 'runner',
      phase: 'request_validation',
    })
  }
  return value
}

export function readRunnerReferenceFit(
  advancedParams: Record<string, unknown>,
): RunnerReferenceFit | undefined {
  const raw = readStringField(advancedParams, 'runnerReferenceFit')
  if (!raw) return undefined
  if (raw === 'preserve' || raw === 'crop') return raw
  throw new WorkerProviderError({
    message: `Unsupported Runner reference fit mode: ${raw}`,
    provider: 'runner',
    phase: 'request_validation',
  })
}

export function readRunnerUpscaler(advancedParams: Record<string, unknown>) {
  const value = readStringField(advancedParams, 'runnerUpscaler')
  if (!value) return null
  if (!isRunnerUpscaler(value)) {
    throw new WorkerProviderError({
      message: `Unsupported Runner upscaler: ${value}`,
      provider: 'runner',
      phase: 'request_validation',
    })
  }
  return RUNNER_UPSCALER_MANIFEST[value]
}

/**
 * Builds the ComfyUI workflow via the pure recipe→workflow mapping, then
 * POSTs it to the Modal runner's `/run`. Unlike Replicate/fal, the runner has
 * no BYOK path (the Worker authenticates with its own RUNNER_MODAL_TOKEN) and
 * no per-request model lookup call — the checkpoint/LoRA manifest is fully static (providers/runner/
 * checkpoints.ts), so this is a single request.
 */
export async function submitRunnerImageJob(
  context: WorkerImageRunContext,
  env: ExecutionEnv,
): Promise<RunnerSubmitResult> {
  const qwen = isQwenRunnerContext(context)

  const advancedParams = readAdvancedRecord(context)
  const runnerLoras = getRunnerLoraSpecs(context)
  const runnerCheckpoint = getRunnerCheckpointSpec(context)
  // v4：底模架构由 manifest 条目决定（anima-dit 底模 → Anima DiT 工作流）。即便走
  // T1 override（用下载的精确 Anima checkpoint），externalModelId 仍是 anima 家族的
  // manifest id，据此选 Anima 工作流。缺省 sdxl。
  const architecture =
    getRunnerCheckpointById(context.providerInput.externalModelId)
      ?.architecture ?? 'sdxl'
  const dimensions = getRunnerDimensions(
    advancedParams,
    context.providerInput.aspectRatio,
    architecture,
  )
  const sampling = readRunnerSampling(advancedParams)
  const upscaler = readRunnerUpscaler(advancedParams)
  const referenceFit = readRunnerReferenceFit(advancedParams)
  const hires = resolveRunnerHires(
    advancedParams.runnerHires,
    dimensions.width,
    dimensions.height,
    architecture,
  )
  const faceDetailer = resolveRunnerFaceDetailer(
    advancedParams.runnerFaceDetailer,
    architecture,
  )

  // img2img: when the request carries a reference image (base-model capability
  // maxReferenceImages > 0), hand the runner the R2 URL via `input.images_to_fetch`
  // and map referenceStrength → KSampler denoise with the same inversion the
  // fal/replicate paths use. No reference → txt2img (workflow-builder default).
  //
  // ⚠ 别改回「在这里 base64」：这个 Worker 只有 128MB 内存，整张图转 base64 会把它
  // 撑爆；就算侥幸编完，膨胀 4/3 后的请求体也会大得离谱（RunPod 时期就撞过 /run 的 10MiB 上限）。一张
  // ~8MB 的参考图正好卡在两堵墙之间（2026-08-24 同一张图连点两次分别撞上了两者）。
  // fork 侧 `ensure_input_images` 负责拉图并就地 base64——那台机器内存以 GB 计。
  // 契约见 workers/runner-comfyui-fork/README.md。
  const allReferences = getImageReferenceInputs(context)
  const referenceImage = allReferences[0]
  const RUNNER_REFERENCE_IMAGE_NAME = 'reference.png'
  let referenceImagesToFetch:
    | Array<{ name: string; url: string; source: 'r2' }>
    | undefined
  let referenceImageName: string | undefined
  let referenceDenoise: number | undefined
  if (referenceImage) {
    referenceImageName = RUNNER_REFERENCE_IMAGE_NAME
    referenceDenoise = invertReferenceStrength(
      readNumberField(advancedParams, 'referenceStrength') ?? 0.7,
    )
    referenceImagesToFetch = [
      {
        name: RUNNER_REFERENCE_IMAGE_NAME,
        url: referenceImage,
        source: 'r2',
      },
    ]
  }
  if (qwen) {
    referenceImagesToFetch = allReferences.map((url, index) => ({
      name: `reference-${index + 1}.png`,
      url,
      source: 'r2' as const,
    }))
    if (
      runnerLoras.length ||
      runnerCheckpoint ||
      hires ||
      faceDetailer ||
      upscaler
    )
      throw new Error('Qwen evaluation does not support SDXL recipe modifiers.')
  }

  let workflow: ReturnType<typeof buildRunnerWorkflowFromRequest>
  try {
    workflow = qwen
      ? buildQwenImage21Workflow({
          prompt: context.providerInput.prompt,
          negativePrompt:
            readStringField(advancedParams, 'negativePrompt') ?? undefined,
          ...dimensions,
          seed: readRunnerSeed(advancedParams) ?? randomUint32(),
          // Turbo 固定 CFG 1：旧草稿里残留的 guidanceScale / steps 不再传，免得烧色。
          referenceImageNames:
            referenceImagesToFetch?.map((image) => image.name) ?? [],
        })
      : buildRunnerWorkflowFromRequest(
          {
            externalModelId: context.providerInput.externalModelId,
            prompt: context.providerInput.prompt,
            negativePrompt:
              readStringField(advancedParams, 'negativePrompt') ?? undefined,
            width: dimensions.width,
            height: dimensions.height,
            seed: readRunnerSeed(advancedParams),
            steps:
              readPositiveNumberField(advancedParams, 'steps') ?? undefined,
            cfg: readNumberField(advancedParams, 'guidanceScale') ?? undefined,
            sampler: sampling.sampler,
            scheduler: sampling.scheduler,
            clipSkip: readRunnerClipSkip(advancedParams),
            loras: runnerLoras.map((lora) => ({
              filename: lora.filename,
              scale: lora.scale,
              clipScale: lora.clipScale,
            })),
            checkpointOverrideFilename: runnerCheckpoint?.filename,
            checkpointOverrideDefaultsId:
              runnerCheckpoint?.defaultsCheckpointId,
            checkpointOverridePredictionType: runnerCheckpoint?.predictionType,
            architecture,
            referenceImageName,
            referenceFit,
            denoise: referenceDenoise,
            upscalerModelFilename: upscaler?.filename,
            hires,
            faceDetailer,
          },
          randomUint32,
        )
  } catch (error) {
    if (error instanceof RunnerUnknownCheckpointError) {
      throw new WorkerProviderError({
        message: error.message,
        provider: 'runner',
        phase: 'workflow_build',
        errorCode: 'model_unavailable',
      })
    }
    throw error
  }

  // v2：Modal runner 在跑前按 source（r2 / civitai / huggingface）把每把 LoRA 拉到
  // models/loras/（缺则下、有则跳）。公开源未命中 R2 时还可附带 r2_cache_put_url 回填 R2。
  const lorasToFetch = runnerLoras.map((lora) => ({
    filename: lora.filename,
    url: lora.downloadUrl,
    source: lora.source ?? ('r2' as const),
    ...(lora.sha256 ? { sha256: lora.sha256 } : {}),
    ...(lora.r2CachePutUrl ? { r2_cache_put_url: lora.r2CachePutUrl } : {}),
  }))

  const runnerInput: Record<string, unknown> = { workflow }
  const runnerOutputUploadUrl = readStringField(
    advancedParams,
    'runnerOutputUploadUrl',
  )
  if (runnerOutputUploadUrl) {
    runnerInput.output_upload = {
      url: runnerOutputUploadUrl,
      content_type: 'image/png',
      cache_control: R2_OBJECT_CACHE_CONTROL,
    }
  }
  if (referenceImagesToFetch)
    runnerInput.images_to_fetch = referenceImagesToFetch
  if (lorasToFetch.length > 0) runnerInput.loras_to_fetch = lorasToFetch
  // v3 T1：fork GPU 侧据此从 Civitai 直下底模到 models/checkpoints/（缺则下、有则跳）。
  // url 不带 token（不进 job 载荷）——fork 用自己的 CIVITAI_KEY secret 加鉴权，公开
  // 底模匿名也能下。source 限 'civitai'（fork 侧域白名单，防 SSRF）。
  if (runnerCheckpoint) {
    runnerInput.checkpoint_to_fetch = {
      filename: runnerCheckpoint.filename,
      url: runnerCheckpoint.downloadUrl,
      source: 'civitai' as const,
      // v4：Anima DiT 底模落 models/diffusion_models/（缺省 checkpoints）。
      ...(runnerCheckpoint.targetDir
        ? { target_dir: runnerCheckpoint.targetDir }
        : {}),
      // v9：Civitai 公布的 SHA-256，fork 落盘前核对。
      ...(runnerCheckpoint.sha256 ? { sha256: runnerCheckpoint.sha256 } : {}),
    }
  }
  // v4：DiT 作业带上共享配件（文本编码器 / VAE），fork 首次从 HF 拉入卷后缓存。
  // 无 per-recipe 精确底模时再加清单里那一档到 models/unet/。
  if (isDitArchitecture(architecture)) {
    const companions = RUNNER_DIT_COMPANIONS[architecture]
    const checkpointCompanion = runnerCheckpoint
      ? null
      : companions.checkpoints[context.providerInput.externalModelId]
    if (!runnerCheckpoint && !checkpointCompanion) {
      throw new WorkerProviderError({
        message: `No DiT companion for Runner checkpoint: ${context.providerInput.externalModelId}`,
        provider: 'runner',
        phase: 'workflow_build',
        errorCode: 'model_unavailable',
      })
    }
    runnerInput.companions_to_fetch = checkpointCompanion
      ? [...companions.shared, checkpointCompanion]
      : companions.shared
  }
  if (upscaler) {
    runnerInput.upscaler_to_fetch = {
      filename: upscaler.filename,
      url: upscaler.downloadUrl,
      source: 'huggingface' as const,
      sha256: upscaler.sha256,
      size_bytes: upscaler.sizeBytes,
    }
  }
  if (faceDetailer) {
    const detectors = getDetectorsForMode(faceDetailer.mode ?? 'auto')
    runnerInput.detectors_to_fetch = detectors.map((detector) => ({
      filename: detector.filename,
      url: detector.downloadUrl,
      source: 'huggingface' as const,
      sha256: detector.sha256,
      size_bytes: detector.sizeBytes,
    }))
  }

  // Modal 侧的单次时限（600s）就是没人再管的作业的兜底。
  const response = await modalRunnerRequest(env, '/run', {
    method: 'POST',
    body: { input: runnerInput, target: qwen ? 'qwen' : 'main' },
  })

  if (!response.ok) {
    throw await createProviderResponseError(response, {
      provider: 'runner',
      phase: 'submit',
      fallbackMessage: `Runner submit failed with status ${response.status}`,
    })
  }

  const data = (await response.json()) as Record<string, unknown>
  const id = readStringField(data, 'id')
  if (!id) {
    throw new Error('Runner submit response did not include a job id.')
  }
  await reportProviderJobId(env, context, id)
  await reportExecutionStage(
    env,
    context,
    EXECUTION_PROGRESS_STAGES.RUNNER_QUEUED,
  )
  const outputScale = upscaler?.scale ?? 1
  return {
    id,
    width: (hires?.width ?? dimensions.width) * outputScale,
    height: (hires?.height ?? dimensions.height) * outputScale,
  }
}

export type RunnerPollStatus =
  | 'IN_QUEUE'
  | 'IN_PROGRESS'
  | 'COMPLETED'
  | 'FAILED'

/** Qwen-Image 2.1 评估走 Modal 的 `qwen` 目标，工作流与出图尺寸读法都不同。 */
export function isQwenRunnerContext(context: WorkerImageRunContext): boolean {
  return context.providerInput.externalModelId === QWEN_IMAGE_21_MODEL
}

export type RunnerPollResult =
  | { status: 'IN_QUEUE' | 'IN_PROGRESS' }
  | { status: 'FAILED'; error: string }
  | {
      status: 'COMPLETED'
      uploaded: true
      contentType?: string
      width?: number
      height?: number
      runnerExecution?: RunnerModelEvidence
    }
  | {
      status: 'COMPLETED'
      uploaded?: false
      imageBase64: string
      runnerExecution?: RunnerModelEvidence
    }

export function normalizeRunnerStatus(raw: string): RunnerPollStatus {
  const normalized = raw.toUpperCase()
  if (normalized === 'COMPLETED') return 'COMPLETED'
  if (normalized === 'IN_PROGRESS') return 'IN_PROGRESS'
  if (
    normalized === 'FAILED' ||
    normalized === 'CANCELLED' ||
    normalized === 'TIMED_OUT'
  ) {
    return 'FAILED'
  }
  return 'IN_QUEUE'
}

export async function pollRunnerImageJob(
  jobId: string,
  env: ExecutionEnv,
): Promise<RunnerPollResult> {
  const response = await modalRunnerRequest(env, `/status/${jobId}`)

  if (!response.ok) {
    throw await createProviderResponseError(response, {
      provider: 'runner',
      phase: 'status_poll',
      fallbackMessage: `Runner poll failed with status ${response.status}`,
      requestId: jobId,
    })
  }

  const data = (await response.json()) as Record<string, unknown>
  const status = normalizeRunnerStatus(readStringField(data, 'status') ?? '')

  if (status === 'FAILED') {
    const errorField = data.error
    return {
      status: 'FAILED',
      // 两种都截到 500 字：这个结果会进 Workflow 步骤输出（上限 1MiB），
      // ComfyUI 的 traceback 原话可能很长。
      error: (typeof errorField === 'string'
        ? errorField
        : JSON.stringify(errorField ?? 'Unknown runner failure')
      ).slice(0, 500),
    }
  }

  if (status !== 'COMPLETED') return { status }

  const output = isRecord(data.output) ? data.output : null
  const runnerExecution = parseRunnerModelEvidence(output?.runnerExecution)

  if (output?.uploaded === true) {
    const width = readPositiveNumberField(output, 'width') ?? undefined
    const height = readPositiveNumberField(output, 'height') ?? undefined
    const contentType = readStringField(output, 'contentType') ?? undefined
    return {
      status: 'COMPLETED',
      uploaded: true,
      ...(contentType ? { contentType } : {}),
      ...(width ? { width } : {}),
      ...(height ? { height } : {}),
      ...(runnerExecution ? { runnerExecution } : {}),
    }
  }

  const images = output && Array.isArray(output.images) ? output.images : []
  const firstImage = images.find(isRecord)
  const imageBase64 = firstImage ? readStringField(firstImage, 'data') : null

  if (!imageBase64) {
    return {
      status: 'FAILED',
      error: 'Runner output did not include image data.',
    }
  }

  return {
    status: 'COMPLETED',
    imageBase64,
    ...(runnerExecution ? { runnerExecution } : {}),
  }
}

/**
 * Best-effort cancel：工作流停止轮询（窗口耗尽）时把 Modal 侧作业撤掉，
 * 不留孤儿。失败静默——调用方正在抛真正的错误，取消失败还有 Modal 单次
 * 时限兜底。也被 `/cancel` 路由（用户主动取消）复用，那边关心结果，
 * 所以返回是否成功而不是吞掉。
 */
export async function cancelRunnerImageJob(
  jobId: string,
  env: ExecutionEnv,
): Promise<boolean> {
  try {
    const response = await modalRunnerRequest(env, `/cancel/${jobId}`, {
      method: 'POST',
    })
    return response.ok
  } catch {
    // 主错误由调用方抛出；这里只是队列卫生。
    return false
  }
}

export async function pollAndPersistRunnerImageJob(
  jobId: string,
  env: ExecutionEnv,
  imageR2Key: string,
  qwen: boolean,
): Promise<PersistedRunnerPollResult> {
  const pollResult = await pollRunnerImageJob(jobId, env)
  if (pollResult.status !== 'COMPLETED') return pollResult

  if (pollResult.uploaded) {
    // Modal 已校验 PNG 与模型加载证据并直写 R2：这里只做零内存 head 验收，不再经 128MB CF Worker 转手字节。
    const head = await env.GENERATION_BUCKET.head(imageR2Key)
    if (!head || head.size <= 0) {
      throw new Error(
        'Runner reported direct upload but output object is missing in R2.',
      )
    }
    return {
      status: 'COMPLETED',
      artifactUrl: buildR2PublicUrl(env, imageR2Key),
      imageR2Key,
      mimeType: pollResult.contentType ?? 'image/png',
      ...(pollResult.width ? { width: pollResult.width } : {}),
      ...(pollResult.height ? { height: pollResult.height } : {}),
      ...(pollResult.runnerExecution
        ? { runnerExecution: pollResult.runnerExecution }
        : {}),
    }
  }

  const imageBytes = base64ToBytes(pollResult.imageBase64)
  if (pollResult.runnerExecution) {
    const digest = await crypto.subtle.digest(
      'SHA-256',
      new Uint8Array(imageBytes),
    )
    const actualHash = Array.from(new Uint8Array(digest), (byte) =>
      byte.toString(16).padStart(2, '0'),
    ).join('')
    if (actualHash !== pollResult.runnerExecution.imageSha256)
      throw new Error('Runner model evidence does not match image bytes')
  }
  const uploaded = await uploadImageBytesToKey(
    env,
    imageBytes,
    'image/png',
    imageR2Key,
  )

  return {
    status: 'COMPLETED',
    ...uploaded,
    ...(qwen ? readQwenPngDimensions(imageBytes) : {}),
    ...(pollResult.runnerExecution
      ? { runnerExecution: pollResult.runnerExecution }
      : {}),
  }
}

// ─── Comfy Runner (ComfyUI on Modal) ─────────────────────────────────────

export interface RunnerSubmitResult {
  id: string
  width: number
  height: number
}

export type PersistedRunnerPollResult =
  | { status: 'IN_QUEUE' | 'IN_PROGRESS' }
  | { status: 'FAILED'; error: string }
  | {
      status: 'COMPLETED'
      artifactUrl: string
      imageR2Key: string
      mimeType: string
      width?: number
      height?: number
      runnerExecution?: RunnerModelEvidence
    }

export type CompletedPersistedRunnerPollResult = Extract<
  PersistedRunnerPollResult,
  { status: 'COMPLETED' }
>

export const runnerImageDriver: MultiStepImageDriver<
  RunnerSubmitResult,
  PersistedRunnerPollResult,
  CompletedPersistedRunnerPollResult
> = {
  stepNames: imageStepNames('runner'),
  submitStep: {
    retries: { limit: 1, delay: '5 seconds', backoff: 'exponential' },
    // 两次提交 + 中间等 5 秒（步骤内重试，见 lib/submit-once.ts）。
    timeout: '70 seconds',
  },
  pollStep: { retries: RETRY_TWICE, timeout: '30 seconds' },
  // Runner 用平台自己的 Modal 入口，不解密用户 key。
  submit: ({ env, context }) => submitRunnerImageJob(context, env),
  // A completed runner response contains the full image as base64.
  // Persist it before this step returns so Workflow state only stores
  // the compact R2 reference (non-stream step results are capped at 1 MiB).
  poll: ({ env, context }, submitted) =>
    pollAndPersistRunnerImageJob(
      submitted.id,
      env,
      getWorkerImageOutputKey(context),
      isQwenRunnerContext(context),
    ),
  readPoll(polled, submitted, context) {
    if (polled.status === 'FAILED') {
      throw new WorkerProviderError({
        message: `Runner image generation failed: ${polled.error ?? 'unknown'}`,
        provider: context.providerId,
        phase: 'status_poll',
        requestId: submitted.id,
      })
    }
    if (polled.status === 'COMPLETED') return { state: 'done', value: polled }
    return { state: 'pending', running: polled.status === 'IN_PROGRESS' }
  },
  runningStage: EXECUTION_PROGRESS_STAGES.RUNNER_RUNNING,
  cancelOnTimeout: async ({ env }, submitted) => {
    const ok = await cancelRunnerImageJob(submitted.id, env)
    return {
      attempted: true,
      ok,
      detail: ok ? 'Modal cancel requested.' : 'Modal cancel request failed.',
    }
  },
  // 窗口用完时上面的 cancelOnTimeout 已把作业撤掉：按有没有开始跑分开说（owner 11-05）。
  timeoutError: (submitted, context, { started }) =>
    createRunnerTimeoutError({
      provider: context.providerId,
      requestId: submitted.id,
      started,
    }),
  toResult: (submitted, completed) => ({
    artifactUrl: completed.artifactUrl,
    imageR2Key: completed.imageR2Key,
    mimeType: completed.mimeType,
    width: completed.width ?? submitted.width,
    height: completed.height ?? submitted.height,
    providerMetadata: {
      runnerJobId: submitted.id,
      ...(completed.runnerExecution
        ? { runnerExecution: completed.runnerExecution }
        : {}),
    },
  }),
}
