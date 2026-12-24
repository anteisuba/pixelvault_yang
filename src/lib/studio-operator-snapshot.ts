/**
 * 工作台快照的**按域构造**（P4-A，拍板 8）。
 *
 * ── 为什么抽出来 ────────────────────────────────────────────────────
 * 一个助手跨域（拍板 8），而**快照是这条链上唯一真正随域改变形状的东西**：
 * 服务端的每一道闸（`noSuchControl` / 档位值域 / 参考位上限）读的都是它。
 * 留在 `use-assistant-operator.ts` 里的下场是一个满是 `isImage ? … : …` 的
 * 三元式塔 —— 而那正是「图片的字段被硬塞给视频」最容易发生的形状。
 * 抽成两个纯函数之后：一个域一个构造器，两边共用的只有下面那三小段。
 *
 * ── 一条贯穿全文件的硬规矩（P1 交接的第 ② 条）────────────────────────
 * **控件不在，整个键就不给。** 填一个空值等于告诉助手「有这个框」，于是它会去
 * 写一个写不进去的字段（2026-08-22 真机实证）。拍板 19「助手只动用户看得见的
 * 旋钮」就是靠这条落地的。⛔ 别为了「形状整齐」补一个 `?? null`。
 *
 * ── 视频域的两条判据（P4-A 新增，都来自真机台账）────────────────────
 * ① **模型必须带渠道**（K-3）：同一个 Seedance 在 fal 上比 BytePlus 贵 2.2×，
 *    而助手只给 `modelId` 的话，落地那一跳会在「按偏好排序的第一条」上收敛 ——
 *    用户看到的是它换了个更贵的线路。所以视频档 `availableModels[].id` 给的是
 *    **optionId**（型号 × 渠道），标签上写清渠道与积分。
 * ② **档位全部实算**：时长 / 分辨率 / 比例逐型号有无
 *    （`getVideoModelParameterOptions`），音频槽与「能不能只挂声音」逐**线路**有无
 *    （`getVideoModelSendContract`，台账 A ②）。写死一份全集的下场是助手设了一个
 *    这条线路不支持的值，然后请求 400。
 */

import { ASSISTANT_OPERATOR_LIMITS } from '@/constants/assistant-operator'
import { getProviderLabel, type AI_ADAPTER_TYPES } from '@/constants/providers'
import { foldChannels } from '@/lib/group-models-for-picker'
import { getCapabilityConfig } from '@/constants/provider-capabilities'
import { isTagDialectAdapter } from '@/constants/prompt-dialects'
import { VARIANT_MAX_SEED } from '@/constants/studio'
import { getRunCapabilityChips } from '@/lib/model-capability-chips'
import { getModelById, isH3RunnerModel } from '@/constants/models'
import {
  getNovelAiCharacterLayoutMode,
  getNovelAiMaxCharacters,
  getNovelAiPreciseReferenceContract,
  getNovelAiTextLimit,
  NOVELAI_PRECISE_REFERENCE_ANLAS_EACH,
} from '@/constants/novelai'
import { normalizeNovelAiPreciseReferencesForModel } from '@/lib/novelai-spec'
import type { NovelAiPreciseReference } from '@/types/novelai'
import {
  IMAGE_BATCH_COUNTS,
  STUDIO_IMAGE_ASPECT_RATIOS,
  STUDIO_VIDEO_ASPECT_RATIOS,
} from '@/constants/studio'
import {
  getVideoModelParameterOptions,
  getVideoModelSendContract,
} from '@/constants/video-model-send-plan'
import {
  isVideoPickerModel,
  resolveVideoSendModelId,
} from '@/constants/video-node-modes'
import {
  getStudioVideoCapacity,
  resolveStudioVideoSend,
} from '@/lib/studio/video-workbench-slots'
import type { StudioModelOption } from '@/types/model-option'
import type {
  StudioFormState,
  VideoAudioReference,
} from '@/contexts/studio-context'
import type { AdvancedParams } from '@/types'
import type { AssistantOperatorSnapshot } from '@/types/assistant-operator'
import type {
  StudioOperatorGenerationChoices,
  StudioOperatorGenerationControls,
} from '@/types/studio-assistant-operator'

/** 快照要的那几样表单值 —— ⚠ 只列真的用到的，别把整个 `StudioFormState` 拖进来。 */
export interface StudioOperatorSnapshotForm {
  prompt: string
  negativePrompt: string | undefined
  aspectRatio: string
  /** 图片档的清晰度（`advancedParams.resolution`）。 */
  imageResolution: string | null
  imageQuality?: import('@/types').AdvancedParams['quality']
  imagePreview?: boolean
  imageBackground?: import('@/types').AdvancedParams['background']
  imageComplexity?: import('@/types').AdvancedParams['complexity']
  imageBatchCount: number
  /**
   * 参数栏那一整份高级参数 —— **专属 chip 行的现值从这里读**（进度表 21）。
   * ⚠ 与上面 `imageQuality` / `imagePreview` / `imageBackground` / `imageComplexity`
   * 几格并存不是冗余：那几格是 `specs` 那一节的成员（图片规格的一部分），这一份是**逐模型
   * 派生的那一行**的原料，键随模型变，⛔ 列不出一张固定字段表。
   */
  advancedParams: AdvancedParams
  videoDurationSeconds: number
  videoResolution: string | null
  videoAudioRefs: readonly VideoAudioReference[]
  /**
   * 具名帧槽（第二期）。⚠ 只在 `keyframe` 档有意义 —— 另外两档里图片不是帧，
   * 走的还是 `imageUpload` 那条参考轨（判据与 `studio-context` 那段头注同源）。
   */
  videoFrameSlots: { first: string | null; last: string | null }
  /** 参考视频（第二期）。上限由模型契约的 `slots.videos` 说了算。 */
  videoReferenceVideos: readonly string[]
  /** 三态：`null` = 用户没设过。⛔ 别在调用处 `?? false`。 */
  videoSoundEnabled: boolean | null
}

/**
 * 工作台表单 → 快照那一份表单（宿主与 L2c 下一轮对账共用这一份映射，⛔ 各抄一遍）。
 */
export function buildWorkbenchOperatorForm(
  current: StudioFormState,
): StudioOperatorSnapshotForm {
  return {
    prompt: current.prompt,
    negativePrompt: current.advancedParams.negativePrompt,
    aspectRatio: current.aspectRatio,
    imageResolution: current.advancedParams.resolution ?? null,
    imageQuality: current.advancedParams.quality,
    imagePreview: current.advancedParams.preview,
    imageBackground: current.advancedParams.background,
    imageComplexity: current.advancedParams.complexity,
    imageBatchCount: current.imageBatchCount,
    // 专属 chip 行的现值（进度表 21）—— 整份端上去，键随模型变。
    advancedParams: current.advancedParams,
    videoDurationSeconds: current.videoDuration,
    videoResolution: current.videoResolution,
    videoAudioRefs: current.videoAudioRefs,
    // 具名帧槽 / 参考视频（第二期）—— 表单里那两处新状态原样端上去。
    videoFrameSlots: current.videoFrameSlots,
    videoReferenceVideos: current.videoReferenceVideos,
    // ⛔ 三态原样传，别 `?? false`（见词表 `setSound` 头注）。
    videoSoundEnabled: current.videoGenerateAudio,
  }
}

export interface StudioOperatorSnapshotReferences {
  items: readonly { url: string }[]
  /** ⚠ `StudioDockPanelArea` 那条 effect 跑到之前是 `Infinity` —— 调用处已兜底。 */
  limit: number
}

/**
 * 只放**用户真能跑的**（绑了 key 或该 provider 有 active key）。
 * 推荐一个跑不了的等于把人推去配置页 —— 判据与
 * `use-studio-assistant-panel-inputs` 逐字一致。
 */
function runnable(options: readonly StudioModelOption[]): StudioModelOption[] {
  return options.filter((option) => option.keyId || option.providerKeyId)
}

function clampLabel(value: string): string {
  const max = ASSISTANT_OPERATOR_LIMITS.maxLabelChars
  return value.length > max ? `${value.slice(0, Math.max(0, max - 1))}…` : value
}

/**
 * 空白 = 没有（⛔ 不是「有一个空的」）。`max` 给了就顺手截断。
 *
 * ⚠ 空串与 `null` 在这一格上必须是同一档：schema 那边拒空串，而库记录里
 * `triggerWord` 是个可以为空串的 `string` —— 归一放在这里，⛔ 不摊给每个调用点。
 */
function emptyToNull(value: string | null, max?: number): string | null {
  const trimmed = value?.trim() ?? ''
  if (!trimmed) return null
  return max !== undefined && trimmed.length > max
    ? trimmed.slice(0, max)
    : trimmed
}

/**
 * 专属 chip 行 → 快照的 `capabilities` 一节（进度表 11 + 21）。
 *
 * ⭐ **派生层只有一份**（`lib/model-capability-chips.ts`）：这里不重写「哪个能力
 * 长成哪种 chip」的判据，只把那一行 chip 翻译成助手读得懂的形状。两处各判一遍的
 * 表现是「界面上没有这颗 chip，助手却设得进去」。
 * ⭐ 一轮多个模型时按**整轮的并集**派生（`getRunCapabilityChips`，与
 * `StudioModelCapabilityChips` 同一份）：只看主模型的下场是主模型是 Lite 时
 * 助手看不见 Pro 才有的 `background`，主线路没有专属项（fal Seedream）时整节缺席。
 * 不是每个模型都认的那一项带 `models`（认它的模型 id）。
 * ⚠ 一颗都没有 → 返回 `undefined`，整节缺席（= 这一轮没有专属能力，界面上那段
 * 也整块不渲染）。⛔ 别给一个空数组 —— 那等于告诉助手「有这一行，只是空着」。
 *
 * 服务端 `set_model` 之后重算这一节也走它（拆分与反推 X8：同一轮里换到 V4.5
 * 就得马上认得「角色参考」那颗）。
 * 标签台多一格种子（`operatorSeedOption`），排在 chip 后面。
 */
export function buildOperatorCapabilities(
  models: readonly { adapterType: AI_ADAPTER_TYPES; modelId: string }[],
  params: Partial<Record<string, unknown>>,
  hasReferenceImage: boolean,
): AssistantOperatorSnapshot['capabilities'] {
  const seed = operatorSeedOption(models, params)
  const options = [
    ...getRunCapabilityChips(models).map((chip) => {
      const raw = params[chip.capability]
      return {
        key: chip.capability,
        kind: chip.kind,
        // ⚠ 现值是**原始值**而不是 `getCapabilityChipValue` 的回落值：助手要分得清
        //   「用户没设过」与「用户选了缺省值」，那正是 `inverse` 要回得去的那一档。
        value:
          typeof raw === 'string' ||
          typeof raw === 'number' ||
          typeof raw === 'boolean'
            ? raw
            : null,
        defaultValue: chip.defaultValue,
        ...(chip.options ? { options: [...chip.options] } : {}),
        ...(chip.maxLength !== undefined ? { maxLength: chip.maxLength } : {}),
        ...(chip.range
          ? {
              range: {
                min: chip.range.min,
                max: chip.range.max,
                ...(chip.range.step !== undefined
                  ? { step: chip.range.step }
                  : {}),
              },
            }
          : {}),
        available: !chip.requiresReferenceImage || hasReferenceImage,
        ...(chip.modelIndexes.length < models.length
          ? {
              models: chip.modelIndexes.map((index) => models[index]!.modelId),
            }
          : {}),
      }
    }),
    ...(seed ? [seed] : []),
  ]
  if (options.length === 0) return undefined
  return options.slice(0, ASSISTANT_OPERATOR_LIMITS.maxSpecOptions)
}

/**
 * 标签台参数弹层里那格种子（`StudioTagsComposer` 的 `takesSeed`，判据同源）。
 * 有了它助手才能「锁住这张的种子再改」（10-21 真机：助手说「这个工作台没有种子
 * 选项，我没法替你锁」）。
 * ⚠ 只在标签台给：自然语言台没有种子那一格（owner 2026-08-22「图片工作台 seed
 * 不介入」），给了助手就会设一个界面上看不见、也清不掉的值。
 */
function operatorSeedOption(
  models: readonly { adapterType: AI_ADAPTER_TYPES; modelId: string }[],
  params: Partial<Record<string, unknown>>,
): NonNullable<AssistantOperatorSnapshot['capabilities']>[number] | null {
  const takers = models.filter(
    (model) =>
      isTagDialectAdapter(model.adapterType) &&
      getCapabilityConfig(
        model.adapterType,
        model.modelId,
      ).capabilities.includes('seed'),
  )
  if (takers.length === 0) return null
  return {
    key: 'seed',
    kind: 'seed',
    value: typeof params.seed === 'number' ? params.seed : null,
    range: { min: 0, max: VARIANT_MAX_SEED, step: 1 },
    available: true,
    ...(takers.length < models.length
      ? { models: takers.map((model) => model.modelId) }
      : {}),
  }
}

function buildReferencesNode(
  references: StudioOperatorSnapshotReferences,
): AssistantOperatorSnapshot['references'] {
  return {
    items: references.items
      // ⚠ 只放 http(s)：schema 要求是合法 URL，而 blob:/data: 会让整个请求 400。
      //   参考图的既有契约本来就只收 http(s)（见 `use-image-upload`）。
      .filter((entry) => entry.url.startsWith('http'))
      .slice(0, ASSISTANT_OPERATOR_LIMITS.maxSnapshotReferences)
      .map((entry) => ({ url: entry.url })),
    limit: references.limit,
  }
}

// ─── 图片域 ─────────────────────────────────────────────────────────

export interface ImageOperatorSnapshotInput {
  form: StudioOperatorSnapshotForm
  modelOptions: readonly StudioModelOption[]
  selectedModel: StudioModelOption | undefined
  /** 这一轮要跑的模型（`useStudioRunModels`）—— 专属 chip 行按它们的并集派生。 */
  runModels: readonly StudioModelOption[]
  references: StudioOperatorSnapshotReferences
  /**
   * 另一台图片工作台（自然语言台 ↔ 标签台）上的模型 —— 助手在这台换不到它们，要用就开那一台
   * （第 9e 步「开台」）。缺席 = 没有对面那一台。
   */
  otherModelOptions?: readonly StudioModelOption[]
  /** 标签台的提示词积木清单（缺席 = 非标签台）。 */
  tagPromptBlocks?: readonly import('@/lib/tag-prompt-blocks').TagPromptBlock[]
  /**
   * 模型的**显示名**（见 `labelOfOption`）—— 快照里每个 `label` 都走它（11-18 真机：读回里
   * 印出了 `gemini-3.1-flash-lite-image`，内置模型没有 `displayLabel` 就回落成 id）。
   */
  labelOf?: (option: StudioModelOption) => string | undefined
}

/**
 * 图片档 —— **形状与 P1/P2/P3 完全一致**（这次只是搬了个家）。
 *
 * ⚠ `availableModels` 按 `modelId` 去重：图片档的助手只挑型号，渠道由既有选路
 * 逻辑（`modelOptions` 的偏好排序）决定。⛔ 别顺手改成 optionId —— 那会让
 * `set_model` 的载荷语义在两个域之间漂，而图片档的登记簿/日志里印的是型号名。
 */
/**
 * 图片档的模型名单 —— **快照与确认卡的旋钮共用这一份**（v2 §5.1）。
 * 抽出来是因为「卡上能选到的模型」与「助手能选到的模型」必须逐条相同：两处各算
 * 一遍的表现是用户在卡上选到一个助手说「没有这个模型」的型号。
 */
/**
 * 一个模型在**界面上叫什么**（2026-09-12 实测第 5 步）。
 *
 * 🔬 实测：生成确认卡的模型旋钮上写着 `gpt-image-2.5-flare` —— 一个 id。工作区
 * 内置模型没有 `displayLabel`，这里此前直接回落到 `modelId`，而工作台自己的
 * 模型选择器读的是 i18n 那张 `Models.*.label` 表。
 * ⚠ 词表在**调用方**（`labelOf`，客户端组件里 `useTranslations('Models')`）：这个
 * 文件是纯函数层，⛔ 不把 i18n 拖进来。给不出时照旧回落到 id。
 */
function labelOfOption(
  option: StudioModelOption,
  labelOf?: (option: StudioModelOption) => string | undefined,
): string {
  return clampLabel(labelOf?.(option) ?? option.displayLabel ?? option.modelId)
}

function imageRunnableOptions(
  modelOptions: readonly StudioModelOption[],
): StudioModelOption[] {
  return [
    ...new Map(
      runnable(modelOptions).map((option) => [option.modelId, option]),
    ).values(),
  ].slice(0, ASSISTANT_OPERATOR_LIMITS.maxAvailableModels)
}

/**
 * 一个型号底下的**几条渠道**（进度表 10 + 21）。
 *
 * ⭐ 渠道身份用的是**选择器那一份**（`optionId`），⛔ 这里不重算一套分组：
 * 助手写回来的 `channelId` 必须与用户在选择器里点得到的那一行是同一个东西，
 * 否则「助手说换到 BytePlus 了」而面板上那一行没亮。
 * ⚠ 只有一条时**不给**这一节 —— 单渠道型号上「选渠道」这件事不存在（`resolveModelChannel`
 * 的 `only` 那一档会自动成立），给了只会让模型去填一个没有意义的参数。
 */
function channelsOf(
  modelId: string,
  modelOptions: readonly StudioModelOption[],
): { id: string; label: string }[] | undefined {
  const channels = foldChannels(
    runnable(modelOptions).filter((option) => option.modelId === modelId),
  )
  if (channels.length < 2) return undefined
  return channels
    .slice(0, ASSISTANT_OPERATOR_LIMITS.maxAvailableModels)
    .map((channel) => ({
      id: channel.channelId,
      label: clampLabel(channel.label),
    }))
}

/**
 * NovelAI 精确参考 → 快照的 `novelAiPreciseReferences` 一节。
 * 客户端构造快照与服务端 `set_model` 切模型后重算共用这一份，⛔ 不各算一遍。
 */
export function buildOperatorNovelAiPreciseReferences(
  models: readonly { modelId: string }[],
  rawRefs: readonly NovelAiPreciseReference[] | undefined,
): AssistantOperatorSnapshot['novelAiPreciseReferences'] {
  const preciseModel = models.find((option) =>
    getNovelAiPreciseReferenceContract(option.modelId),
  )
  const contract = getNovelAiPreciseReferenceContract(preciseModel?.modelId)
  if (!contract || !preciseModel) return undefined
  const httpRefs = (rawRefs ?? []).filter((entry) =>
    entry.url.startsWith('http'),
  )
  const items = normalizeNovelAiPreciseReferencesForModel(
    httpRefs,
    preciseModel.modelId,
  )
  return {
    items,
    kinds: [...contract.kinds],
    maxCount: contract.maxCount,
    strength: { ...contract.strength },
    ...(contract.fidelity ? { fidelity: { ...contract.fidelity } } : {}),
    supportsPreferSameOutfit: contract.supportsPreferSameOutfit,
    canCombineWithInpaint: contract.canCombineWithInpaint,
    supportsMultiCharacter: contract.supportsMultiCharacter,
    anlasEach: NOVELAI_PRECISE_REFERENCE_ANLAS_EACH,
  }
}

export function buildImageOperatorSnapshot({
  form,
  modelOptions,
  selectedModel,
  runModels,
  references,
  otherModelOptions,
  tagPromptBlocks,
  labelOf,
}: ImageOperatorSnapshotInput): AssistantOperatorSnapshot {
  /**
   * NovelAI 角色构图 —— 与界面同一个判据（`useNovelAiCharacters`：这一轮里第一个
   * 有角色构图的模型说了算）。
   */
  const layoutModel = runModels.find((option) =>
    getNovelAiCharacterLayoutMode(option.modelId),
  )
  const layoutMode = getNovelAiCharacterLayoutMode(layoutModel?.modelId)
  const novelAiCharacters = layoutMode
    ? {
        mode: layoutMode,
        max: getNovelAiMaxCharacters(layoutModel?.modelId),
        layout: form.advancedParams.novelAiLayout ?? null,
      }
    : undefined
  /** 画面文字与字数上限 —— 与界面计数同一个模型说了算（`useNovelAiText`）。 */
  const textLimit = getNovelAiTextLimit(layoutModel?.modelId)
  const novelAiSceneTexts = textLimit
    ? {
        items: form.advancedParams.novelAiSceneTexts ?? [],
        maxChars: textLimit.maxChars,
        latinOnly: textLimit.latinOnly,
      }
    : undefined
  const novelAiPreciseReferences = buildOperatorNovelAiPreciseReferences(
    runModels,
    form.advancedParams.novelAi?.preciseReferences,
  )
  const otherWorkbenchModels = imageRunnableOptions(
    otherModelOptions ?? [],
  ).map((option) => ({
    id: option.modelId,
    label: labelOfOption(option, labelOf),
  }))
  const availableModels = imageRunnableOptions(modelOptions).map((option) => {
    const channels = channelsOf(option.modelId, modelOptions)
    return {
      id: option.modelId,
      label: labelOfOption(option, labelOf),
      ...(channels ? { channels } : {}),
    }
  })

  const declaredAspectRatios: readonly string[] =
    (selectedModel
      ? getCapabilityConfig(selectedModel.adapterType, selectedModel.modelId)
          ?.aspectRatioOptions
      : undefined) ?? STUDIO_IMAGE_ASPECT_RATIOS

  const resolutionOptions = selectedModel
    ? [
        ...(getCapabilityConfig(
          selectedModel.adapterType,
          selectedModel.modelId,
        )?.resolutionOptions ?? []),
      ]
    : []

  /**
   * 专属 chip 行（进度表 11 + 21）—— ⚠ 只有图片档有：`StudioPromptArea` 只在
   * 图片档挂 `StudioModelCapabilityChips`。视频档不给这一节，`set_capability`
   * 在那边照旧按 `noSuchControl` 拒。
   */
  const capabilities = buildOperatorCapabilities(
    runModels,
    form.advancedParams,
    references.items.length > 0,
  )
  const extraModels = runModels
    .filter((option) => option.optionId !== selectedModel?.optionId)
    .slice(0, ASSISTANT_OPERATOR_LIMITS.maxAvailableModels)
    .map((option) => ({
      id: option.modelId,
      label: labelOfOption(option, labelOf),
    }))

  return {
    prompt: form.prompt,
    negativePrompt: form.negativePrompt ?? '',
    model: selectedModel
      ? {
          id: selectedModel.modelId,
          label: labelOfOption(selectedModel, labelOf),
          ...(channelsOf(selectedModel.modelId, modelOptions)
            ? {
                channels: channelsOf(selectedModel.modelId, modelOptions),
                // 当前跑在哪条渠道上 —— 选择器里那一行的 `optionId`。
                channelId: selectedModel.optionId,
              }
            : {}),
        }
      : null,
    ...(extraModels.length > 0 ? { extraModels } : {}),
    availableModels,
    ...(otherWorkbenchModels.length > 0 ? { otherWorkbenchModels } : {}),
    ...(novelAiCharacters ? { novelAiCharacters } : {}),
    ...(novelAiSceneTexts ? { novelAiSceneTexts } : {}),
    ...(novelAiPreciseReferences ? { novelAiPreciseReferences } : {}),
    ...(tagPromptBlocks !== undefined
      ? { tagPromptBlocks: [...tagPromptBlocks] }
      : {}),
    specs: {
      aspectRatio: form.aspectRatio,
      resolution: form.imageResolution,
      quality: form.imageQuality,
      preview: form.imagePreview,
      background: form.imageBackground,
      complexity: form.imageComplexity,
      qualityOptions: selectedModel
        ? [
            ...(getCapabilityConfig(
              selectedModel.adapterType,
              selectedModel.modelId,
            ).qualityOptions ?? []),
          ]
        : [],
      backgroundOptions: selectedModel
        ? [
            ...(getCapabilityConfig(
              selectedModel.adapterType,
              selectedModel.modelId,
            ).backgroundOptions ?? []),
          ]
        : [],
      // ⚠ 只在型号声明了 `complexityOptions`（GPT Image 2.6）时带这一格 ——
      //   缺席 = 这个型号没有构思复杂度这件事（系统提示据此整行不写）。
      ...(selectedModel &&
      getCapabilityConfig(selectedModel.adapterType, selectedModel.modelId)
        .complexityOptions?.length
        ? {
            complexityOptions: [
              ...(getCapabilityConfig(
                selectedModel.adapterType,
                selectedModel.modelId,
              ).complexityOptions ?? []),
            ],
          }
        : {}),
      // ⚠ 型号声明了比例表（Ideogram 只收 1:1）就按它裁 —— 与规格 chip（`buildImageSpecChipModel`）
      //   同一道过滤；⛔ 给全集，助手就能把台上设成一个 chip 上点不到、provider 也不收的比例。
      aspectRatioOptions: STUDIO_IMAGE_ASPECT_RATIOS.filter((ratio) =>
        declaredAspectRatios.includes(ratio),
      ),
      resolutionOptions,
    },
    count: {
      value: form.imageBatchCount,
      options: [...IMAGE_BATCH_COUNTS],
    },
    ...(capabilities ? { capabilities } : {}),
    references: buildReferencesNode(references),
  }
}

// ─── 视频域 ─────────────────────────────────────────────────────────

export interface VideoOperatorSnapshotInput {
  form: StudioOperatorSnapshotForm
  modelOptions: readonly StudioModelOption[]
  selectedModel: StudioModelOption | undefined
  references: StudioOperatorSnapshotReferences
  /** 模型的显示名（同图片档 `labelOf`）。 */
  labelOf?: (option: StudioModelOption) => string | undefined
}

/**
 * 视频档一行模型长什么样：`型号 · 渠道 · N 积分`。
 *
 * ⭐ **渠道必须印出来**（K-3）：同一个型号在不同渠道上价钱差一倍多，而助手看不见
 * 价目表；把渠道与积分写进标签是让它有据可依的最省事办法（这两样界面上也都有）。
 */
function describeVideoOption(
  option: StudioModelOption,
  labelOf?: (option: StudioModelOption) => string | undefined,
): string {
  const name = labelOf?.(option) ?? option.displayLabel ?? option.modelId
  const channel = getProviderLabel(option.providerConfig)
  // 型号名里已带渠道（「Seedance 2.5（BytePlus）」）就不再印第二遍。
  const parts = name.includes(channel) ? [name] : [name, channel]
  return clampLabel([...parts, `${option.requestCount} credits`].join(' · '))
}

/**
 * 视频档的模型名单 —— 同 `imageRunnableOptions` 的理由，快照与卡共用一份。
 * ⚠ **不按 modelId 去重**（渠道就是这一档要给的信息，K-3）；⚠ 与左栏选择器同一个
 * 谓词（一行一个型号 × 渠道，`isVideoPickerModel`）—— 列用户点不到的端点就是
 * 让助手选一个界面上不存在的模型（拍板 19 的反面）。
 */
function videoRunnableOptions(
  modelOptions: readonly StudioModelOption[],
): StudioModelOption[] {
  return runnable(modelOptions)
    .filter((option) =>
      isVideoPickerModel(
        option.modelId,
        option.adapterType as AI_ADAPTER_TYPES,
      ),
    )
    .slice(0, ASSISTANT_OPERATOR_LIMITS.maxAvailableModels)
}

export function buildVideoOperatorSnapshot({
  form,
  modelOptions,
  selectedModel,
  references,
  labelOf,
}: VideoOperatorSnapshotInput): AssistantOperatorSnapshot {
  /**
   * ⚠ **不按 modelId 去重**：一个型号在几条渠道上就是几行，那正是这一档要给的
   * 信息。⛔ 去重就等于把渠道选择又交回给「排序里的第一条」。
   */
  const availableModels = videoRunnableOptions(modelOptions).map((option) => ({
    id: option.optionId,
    label: describeVideoOption(option, labelOf),
    // 目录 id —— 换模型时按它查新模型的写法规则（选项 id 查不到）。
    catalogId: option.modelId,
  }))

  const params = getVideoModelParameterOptions(
    selectedModel?.modelId,
    selectedModel?.adapterType as AI_ADAPTER_TYPES | undefined,
  )
  // 目录里可能声明了我们不提供的比例 —— 与 `StudioVideoSpecPopover` 同一道过滤。
  const aspectRatioOptions = params.aspectRatios.filter((ratio) =>
    (STUDIO_VIDEO_ASPECT_RATIOS as readonly string[]).includes(ratio),
  )
  const hasAnySpecOption =
    params.durations.length > 0 ||
    aspectRatioOptions.length > 0 ||
    params.resolutions.length > 0

  /**
   * ⭐ 素材轨的容量与这一枪实际跑的端点（owner 09-24 去掉模式）。参考视频 / 音频
   * 那几格按型号的**参考端点**算 —— 选中的是关键帧端点时它们都是 0，照它算助手
   * 连一段音频都挂不上。负面框、出声开关按**实际端点**的契约给。
   */
  const adapterType = selectedModel?.adapterType as AI_ADAPTER_TYPES | undefined
  const capacity = getStudioVideoCapacity(selectedModel?.modelId, adapterType)
  const send = selectedModel
    ? resolveStudioVideoSend(selectedModel.modelId, adapterType, {
        first: form.videoFrameSlots.first,
        last: form.videoFrameSlots.last,
        references: references.items.map((item) => item.url),
        videos: form.videoReferenceVideos,
        audios: form.videoAudioRefs.length,
      })
    : null
  const contract = send
    ? getVideoModelSendContract(send.modelId, adapterType)
    : null

  /**
   * 出声开关的三态（台账 A「顺带」）。
   * ⚠ `effective` 与界面上那颗 Switch 显示的值**逐字同源**：用户设过就用他的，
   *   没设过用模型目录默认（多数是开）。两处算法分叉的表现是「开关是开的，
   *   助手却以为它关着」。
   */
  const supportsSound = Boolean(contract?.parameters.generateAudio)
  const soundEffective =
    form.videoSoundEnabled ??
    (selectedModel
      ? (getModelById(selectedModel.modelId)?.videoDefaults?.generateAudio ??
        true)
      : true)

  const audioSlots = capacity.audios

  /**
   * 具名帧槽。**型号吃首尾帧才给**（`capacity.frames`）—— 缺席即拒，那正是
   * `mount_reference slot:'first'` 在不吃帧的型号上该有的行为。
   * ⚠ `slots` 是**能力声明**（1 = 只有首帧），不是数量上限：声明 1 的型号上写尾帧会被
   * 静默丢掉，那正是这条闸要拦的东西。
   */
  const frameReferences =
    capacity.frames > 0 && selectedModel
      ? {
          ...(form.videoFrameSlots.first
            ? { first: { url: form.videoFrameSlots.first } }
            : {}),
          ...(capacity.frames === 2 && form.videoFrameSlots.last
            ? { last: { url: form.videoFrameSlots.last } }
            : {}),
          slots: capacity.frames === 2 ? (2 as const) : (1 as const),
        }
      : null

  /** 参考视频位。⚠ 型号没有参考端点（容量 0）时整节缺席 —— 助手因此连试都不会试。 */
  const videoSlots = capacity.videos

  return {
    prompt: form.prompt,
    // ⭐ 负面框**只在实际端点收这个字段时**给（owner 09-24 视频画板 W6）：大多数视频
    //    模型没有它，给了助手就会往里写、发送时再被静默丢掉。缺席 = set_negative 被拒，
    //    助手改写进正文（`planSetText` 那条退回）。
    negativePrompt: contract?.parameters.negativePrompt
      ? (form.negativePrompt ?? '')
      : undefined,
    model: selectedModel
      ? {
          id: selectedModel.optionId,
          label: describeVideoOption(selectedModel, labelOf),
          catalogId: selectedModel.modelId,
        }
      : null,
    availableModels,
    ...(isH3RunnerModel(selectedModel?.modelId)
      ? { videoLoras: form.advancedParams.loras ?? [] }
      : {}),
    // ⛔ 视频档**没有** `specs` / `count` 这两节：前者形状不同（走 `videoSpecs`），
    //    后者是图片概念（视频恒单条）。缺席即拒，那正是它们该有的行为。
    ...(hasAnySpecOption || selectedModel
      ? {
          videoSpecs: {
            durationSeconds: params.durations.includes(
              form.videoDurationSeconds,
            )
              ? form.videoDurationSeconds
              : null,
            aspectRatio: aspectRatioOptions.includes(form.aspectRatio)
              ? form.aspectRatio
              : null,
            resolution:
              form.videoResolution &&
              params.resolutions.includes(form.videoResolution)
                ? form.videoResolution
                : null,
            durationOptions: [...params.durations].slice(
              0,
              ASSISTANT_OPERATOR_LIMITS.maxVideoDurationOptions,
            ),
            aspectRatioOptions: aspectRatioOptions.slice(
              0,
              ASSISTANT_OPERATOR_LIMITS.maxSpecOptions,
            ),
            resolutionOptions: [...params.resolutions].slice(
              0,
              ASSISTANT_OPERATOR_LIMITS.maxSpecOptions,
            ),
            // 带图时上游钉死的那个比例（第二期）。⚠ 原样透传契约，⛔ 别在这里
            // 判「现在有没有图」—— 那是规划器的事（`aspectLockedByFirstFrame`）。
            aspectRatioLock: contract?.imageAspectRatioLock ?? null,
          },
        }
      : {}),
    // 型号没有参考档时参考图整节缺席（左栏素材轨也不收参考图）。
    ...(capacity.references !== 0
      ? { references: buildReferencesNode(references) }
      : {}),
    ...(frameReferences ? { frameReferences } : {}),
    ...(videoSlots > 0
      ? {
          videoReferences: {
            items: form.videoReferenceVideos
              .filter((url) => url.startsWith('http'))
              .slice(0, ASSISTANT_OPERATOR_LIMITS.maxSnapshotReferences)
              .map((url) => ({ url })),
            limit: videoSlots,
          },
        }
      : {}),
    // ⚠ 槽位为 0（这条线路不吃音频参考）时整节缺席 —— 与界面上那句
    //   「这个模型不支持」对应，助手因此连试都不会试。
    ...(audioSlots > 0
      ? {
          audioReferences: {
            items: form.videoAudioRefs
              .slice(0, ASSISTANT_OPERATOR_LIMITS.maxSnapshotReferences)
              .map((ref) => ({
                url: ref.url,
                ...(ref.fileName ? { label: clampLabel(ref.fileName) } : {}),
                ...(ref.ownerName
                  ? { ownerName: clampLabel(ref.ownerName) }
                  : {}),
              })),
            limit: audioSlots,
            // ⚠ 挂了音频就走参考端点 —— 问那个端点（还没挂时选中的是关键帧端点）。
            requiresVisual: Boolean(
              selectedModel &&
              getVideoModelSendContract(
                resolveVideoSendModelId(
                  selectedModel.modelId,
                  adapterType,
                  true,
                ),
                adapterType,
              ).slots.audioRequiresVisual,
            ),
          },
        }
      : {}),
    ...(supportsSound
      ? { sound: { value: form.videoSoundEnabled, effective: soundEffective } }
      : {}),
  }
}

// ─── LoRA 装配台（P4-C）─────────────────────────────────────────────

export interface LoraOperatorSnapshotInput {
  loraParameters?: AssistantOperatorSnapshot['loraParameters']
  sourceRecipe?: AssistantOperatorSnapshot['sourceRecipe']
  viewingRecipe?: AssistantOperatorSnapshot['viewingRecipe']
  prompt: string
  /** `undefined` = 没有负面框。装配台有（可折叠那一格），所以正常总是给。 */
  negativePrompt: string | undefined
  /** 底模。`null` = 还没选。 */
  base: { id: string; label: string } | null
  /** 能切到哪些底模（界面上底模选择器里列的那些）。 */
  availableBases: readonly { id: string; label: string }[]
  /** 当前底模的家族（`sdxl` / `anima-dit` / `flux`…）。 */
  baseFamily: string | null
  /** 一次出几张。同 Seed 权重对比开着时张数被锁住：`options` 只有实际会出的那一档。 */
  count?: { value: number; options: readonly number[] }
  /** 装配台上挂着的那些（含启停、兼容判定、触发词与推荐提示词）。 */
  loras: readonly {
    id: string
    name: string
    weight: number
    enabled: boolean
    family: string | null
    compatible: boolean
    /** 触发词。空白与 `null` 同义，这里统一归一成 `null`。 */
    triggerWord: string | null
    /** 触发词在不在正文里 —— 由宿主按正文算好传进来，⛔ 不在这里重算。 */
    triggerEnabled: boolean
    /** 作者推荐提示词；超长在这里 clamp。 */
    recommendedPrompt: string | null
    /**
     * 来源图提示词（Civitai 挖来的那几条）。条数与长度的上限都在这里落，
     * ⛔ 不摊给宿主：宿主手上那份是缓存原样，截断口径只该有一处。
     */
    sourcePrompts: readonly string[]
  }[]
  references: StudioOperatorSnapshotReferences
  /** 权重值域 —— 与 `[[lora]]` 推荐块共用那一对数，⛔ 别在调用处抄一份。 */
  minWeight: number
  maxWeight: number
  /** 库页现在的筛选（网址上那几个参数，lora-assistant §13.1）。缺席 = 按库页默认。 */
  libraryFilters?: NonNullable<
    AssistantOperatorSnapshot['loras']
  >['libraryFilters']
}

/**
 * LoRA 装配台档。
 *
 * ── 缺的那两节都是**真的没有那个控件**（拍板 19）────────────────────
 *  · **没有 `specs`**：装配台有比例却没有清晰度，而 `set_specs` 的两个字段都是
 *    必填（台账 AE/BG/BS）。给一个只填得出一半的 specs 节，等于摆一条永远无解的
 *    工具（2026-08-30「三连红而表单没动」那个形状）。比例这颗旋钮因此在本片
 *    够不着 —— 补它是独立一件，见 `ASSISTANT_OPERATOR_TOOLS_BY_DOMAIN` 里的注释。
 *  · **没有 `videoSpecs` / `audioReferences` / `sound`**：那是视频档的东西。
 *
 * ⚠ `references` 照给：装配台**有**参考图卡（逐底模按能力开关，`maxImages` 为 0
 * 时就是这个底模不吃参考图）—— 上限由宿主算好传进来，与工作台那条同一个口径。
 */
export function buildLoraOperatorSnapshot({
  loraParameters,
  sourceRecipe,
  viewingRecipe,
  prompt,
  negativePrompt,
  base,
  availableBases,
  baseFamily,
  count,
  loras,
  references,
  minWeight,
  maxWeight,
  libraryFilters,
}: LoraOperatorSnapshotInput): AssistantOperatorSnapshot {
  return {
    ...(loraParameters ? { loraParameters } : {}),
    ...(sourceRecipe ? { sourceRecipe } : {}),
    ...(viewingRecipe
      ? {
          viewingRecipe: {
            ...viewingRecipe,
            loraName: clampLabel(viewingRecipe.loraName),
          },
        }
      : {}),
    prompt,
    negativePrompt: negativePrompt ?? '',
    model: base
      ? { id: base.id, label: clampLabel(base.label) }
      : /**
         * ⚠ `null` 而不是缺席：装配台**有**底模选择器，只是还没选 —— 那两件事
         * 在协议里是不同的档（缺席 = 这个工作台不选模型）。
         */
        null,
    availableModels: availableBases
      .slice(0, ASSISTANT_OPERATOR_LIMITS.maxAvailableModels)
      .map((option) => ({ id: option.id, label: clampLabel(option.label) })),
    ...(count
      ? { count: { value: count.value, options: [...count.options] } }
      : {}),
    references: buildReferencesNode(references),
    loras: {
      items: loras
        .slice(0, ASSISTANT_OPERATOR_LIMITS.maxSnapshotReferences)
        .map((item) => ({
          id: item.id,
          name: clampLabel(item.name),
          weight: item.weight,
          enabled: item.enabled,
          family: item.family,
          compatible: item.compatible,
          triggerWord: emptyToNull(item.triggerWord),
          triggerEnabled: item.triggerEnabled,
          recommendedPrompt: emptyToNull(
            item.recommendedPrompt,
            ASSISTANT_OPERATOR_LIMITS.maxPromptChars,
          ),
          // 空白的丢掉（⛔ 不留空串：schema 拒，而那也不是一条配方），逐条截断，
          // 再按条数封顶 —— 顺序不能反，先截条数会把空白条算进名额。
          sourcePrompts: item.sourcePrompts
            .map((entry) =>
              emptyToNull(entry, ASSISTANT_OPERATOR_LIMITS.maxPromptChars),
            )
            .filter((entry): entry is string => entry !== null)
            .slice(0, ASSISTANT_OPERATOR_LIMITS.maxLoraSourcePrompts),
        })),
      baseFamily,
      minWeight,
      maxWeight,
      ...(libraryFilters ? { libraryFilters } : {}),
    },
  }
}

// ─── 生成确认卡的四颗旋钮（v2 §5.1，commit #9）──────────────────────────

/**
 * **卡上四颗旋钮的真值视图**（§5.2「工作台是真值，卡是它的一个可编辑视图」）。
 *
 * ⭐ 与快照住同一个文件、共用同两条 `*RunnableOptions`：卡上能选到的模型 / 比例 /
 * 清晰度 / 张数，与助手在 `read_state` 里读到的**必须逐条相同**。两处各算一遍的
 * 表现是「卡上选得到、助手说没有」，而那种不一致没有任何测试抓得住。
 * ⚠ `choicesByModel` 对**每个可选模型**各算一份：换模型那一刻要立刻知道新模型的
 * 可选值（§5.1 的回落判据），而那一刻没有网络往返。名单上限本来就只有
 * `maxAvailableModels` 条，⛔ 不值得为它做懒算。
 */
export function buildImageGenerationControls({
  modelOptions,
  selectedModel,
  aspectRatio,
  resolution,
  count,
  labelOf,
}: {
  modelOptions: readonly StudioModelOption[]
  selectedModel: StudioModelOption | undefined
  aspectRatio: string
  resolution: string | null
  count: number
  /** 模型的**显示名**（见 `labelOfOption`）—— 不给就回落到 id。 */
  labelOf?: (option: StudioModelOption) => string | undefined
}): StudioOperatorGenerationControls {
  const options = imageRunnableOptions(modelOptions)
  const choicesByModel: Record<string, StudioOperatorGenerationChoices> = {}
  for (const option of options) {
    choicesByModel[option.modelId] = {
      aspectRatios: [...STUDIO_IMAGE_ASPECT_RATIOS],
      resolutions: [
        ...(getCapabilityConfig(option.adapterType, option.modelId)
          ?.resolutionOptions ?? []),
      ],
      counts: [...IMAGE_BATCH_COUNTS],
    }
  }
  return {
    model: selectedModel
      ? {
          id: selectedModel.modelId,
          label: labelOfOption(selectedModel, labelOf),
        }
      : null,
    models: options.map((option) => ({
      id: option.modelId,
      label: labelOfOption(option, labelOf),
    })),
    aspectRatio,
    resolution,
    count,
    choicesByModel,
  }
}

/**
 * 视频档的四颗旋钮。
 *
 * ⚠ **张数恒空**：视频一次就是一条片子，`counts: []` 的意思是「这一档没有这颗
 * 旋钮」——卡上因此不画它（§5.1 那条「LoRA 域单次出图，不显示」的同一条判据）。
 * ⚠ 比例照 `STUDIO_VIDEO_ASPECT_RATIOS` 过一道：目录里会声明我们不提供的比例
 * （与 `buildVideoOperatorSnapshot` 逐字同源的那道过滤）。
 * ⚠ 模型 id 是 **optionId**（型号 × 渠道，K-3）—— 与快照 `availableModels` 同源。
 */
export function buildVideoGenerationControls({
  modelOptions,
  selectedModel,
  aspectRatio,
  resolution,
  labelOf,
}: {
  modelOptions: readonly StudioModelOption[]
  selectedModel: StudioModelOption | undefined
  aspectRatio: string
  resolution: string | null
  /** 模型的**显示名**（见 `labelOfOption`）—— 不给就回落到 id。 */
  labelOf?: (option: StudioModelOption) => string | undefined
}): StudioOperatorGenerationControls {
  const options = videoRunnableOptions(modelOptions)
  const choicesByModel: Record<string, StudioOperatorGenerationChoices> = {}
  for (const option of options) {
    const params = getVideoModelParameterOptions(
      option.modelId,
      option.adapterType as AI_ADAPTER_TYPES,
    )
    choicesByModel[option.optionId] = {
      aspectRatios: params.aspectRatios.filter((ratio) =>
        (STUDIO_VIDEO_ASPECT_RATIOS as readonly string[]).includes(ratio),
      ),
      resolutions: [...params.resolutions],
      counts: [],
    }
  }
  return {
    model: selectedModel
      ? {
          id: selectedModel.optionId,
          label: describeVideoOption(selectedModel, labelOf),
        }
      : null,
    models: options.map((option) => ({
      id: option.optionId,
      label: describeVideoOption(option, labelOf),
    })),
    aspectRatio,
    resolution,
    // 卡上不画它（`counts: []`），这里给 1 是「这一枪出一条」的诚实读数。
    count: 1,
    choicesByModel,
  }
}
