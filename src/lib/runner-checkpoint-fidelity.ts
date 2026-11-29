import {
  normalizeToLoraBaseFamily,
  type LoraBaseFamily,
} from '@/features/lora/core'
import type { CivitaiCheckpointResolution } from '@/features/lora/server'

/**
 * Runner v3 — 保真度分级（T1/T2/T3）。给定配方的底模引用，判定 runner 能多忠实
 * 地复刻它，供出图前决定「下对底模 / 近似+提示 / 拦」。
 *
 * 纯逻辑：`resolveCheckpoint` 由调用方注入（服务端才有 server-only 的 Civitai
 * 解析），所以本模块可单测、不碰 server-only。镜像 `mountRecipeExtraLoras` 的注入
 * 风格。设计：docs/references/domains/runner.md。
 */

/**
 * runner 能自托管的底模家族：SDXL 系（illustrious/pony/anima/sdxl）共用 ComfyUI 的
 * `CheckpointLoaderSimple` 图，SD1.5 也原生可跑；DiT 系（anima-dit/z-image/krea2）
 * 走各自 profile 的 `buildDitWorkflow`。flux/moss/qwen 等其余架构 T3 拦。
 */
const RUNNER_SUPPORTED_FAMILIES: readonly LoraBaseFamily[] = [
  'illustrious',
  'pony',
  'anima',
  'sdxl',
  'sd15',
  // DiT 家族（Worker 按 manifest architecture 分派到 buildDitWorkflow）。
  'anima-dit',
  'z-image',
  'krea2',
  'moss-image',
]

function isRunnerSupportedFamily(
  family: LoraBaseFamily | null,
): family is LoraBaseFamily {
  return family !== null && RUNNER_SUPPORTED_FAMILIES.includes(family)
}

export type RunnerCheckpointFidelity =
  // T1：精确 checkpoint 解析成功且架构自托管得了 → 下这个底模，忠实还原。
  | {
      tier: 'faithful'
      checkpoint: CivitaiCheckpointResolution
      family: LoraBaseFamily
    }
  // T2：拿不到精确 checkpoint（无 id / gated / 已删），但架构已知且支持 → 用同架构
  //     可用底模近似，并提示用户「结果可能有差异」。
  | {
      tier: 'approximate'
      family: LoraBaseFamily
      requestedName: string | null
    }
  // T3：架构本期不支持自托管（flux 走 fal；krea/qwen/z-image/... 拦）。
  | {
      tier: 'unsupported'
      requestedName: string | null
      baseModelRaw: string | null
    }

export interface RecipeCheckpointReference {
  /** civitaiResources[type=checkpoint].modelVersionId（v3-1 捕获）— 精确定位。 */
  checkpointVersionId?: number | null
  checkpointHash?: string | null
  /** meta.Model — checkpoint 名，无 versionId 时的**兜底**架构信号（不可靠：Animagine
   *  等 SDXL 底模名字也含 "anima"）。仅当没有 loraBaseModel 时才用它判架构。 */
  checkpointName?: string | null
  /** LoRA 自己声明的 baseModel（Civitai 原始串，如 "Anima" / "Illustrious"）——**权威**
   *  架构信号。无精确 checkpoint 时优先用它判 T2/T3，DiT「Anima」由此被正确拦。 */
  loraBaseModel?: string | null
}

/**
 * 判定 runner 对配方底模的保真度层级。`resolveCheckpoint` 注入
 * （`resolveCivitaiCheckpointByReference` 的服务端实现），保持本函数纯净可测。
 */
export async function determineRunnerCheckpointFidelity(
  recipe: RecipeCheckpointReference,
  resolveCheckpoint: (reference: {
    modelVersionId?: number
    hash?: string
  }) => Promise<CivitaiCheckpointResolution | null>,
): Promise<RunnerCheckpointFidelity> {
  const requestedName = recipe.checkpointName?.trim() || null

  // 1. 精确解析（T1 候选）——优先 versionId，其次文件 hash，定位可下载的来源底模。
  if (recipe.checkpointVersionId != null || recipe.checkpointHash) {
    const byVersion =
      recipe.checkpointVersionId != null
        ? await resolveCheckpoint({
            modelVersionId: recipe.checkpointVersionId,
          })
        : null
    const resolved =
      byVersion ??
      (recipe.checkpointHash
        ? await resolveCheckpoint({ hash: recipe.checkpointHash })
        : null)
    if (resolved) {
      const family = normalizeToLoraBaseFamily(resolved.baseModel ?? '')
      if (isRunnerSupportedFamily(family)) {
        return { tier: 'faithful', checkpoint: resolved, family }
      }
      // 解析到了但架构自托管不了（如 Flux/Krea 的 checkpoint）。
      return {
        tier: 'unsupported',
        requestedName,
        baseModelRaw: resolved.baseModel,
      }
    }
    // 解析不到（gated/已删/网络抖动）→ 落到按名兜底（T2/T3）。
  }

  // 2. 无精确 checkpoint —— 判架构**优先用 LoRA 自己的 baseModel**（权威信号，DiT
  //    「Anima」= 值 "Anima" → normalize 归 null → 落 unsupported）；checkpoint 名字只
  //    兜底（名字含 "anima" 不可靠：Animagine/anima_pencil 都是 SDXL，会错判）。
  const loraBaseModel = recipe.loraBaseModel?.trim() || null
  const archSignal = loraBaseModel ?? requestedName
  const archFamily = archSignal ? normalizeToLoraBaseFamily(archSignal) : null
  if (isRunnerSupportedFamily(archFamily)) {
    return { tier: 'approximate', family: archFamily, requestedName }
  }
  return { tier: 'unsupported', requestedName, baseModelRaw: loraBaseModel }
}
