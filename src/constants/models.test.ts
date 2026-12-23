import { describe, expect, it } from 'vitest'

import {
  AI_MODELS,
  getAvailableAudioModels,
  getAvailableImageModels,
  getAvailableModels,
  getAvailableVideoModels,
  getExecutionModelId,
  getModelById,
  getModelFamily,
  getModelMessageKey,
  IMAGE_KIND,
  type ImageKind,
  isBuiltInModel,
  isRetiredModelId,
  MODEL_OPTIONS,
  normalizeModelId,
  RESERVED_MODEL_IDS,
  resolveImageKind,
  RETIRED_MODEL_IDS,
} from '@/constants/models'
import { LORA_BASE_MODELS } from '@/features/lora/core'
import { getWorkflowStudioDefaults, WORKFLOWS } from '@/constants/workflows'
import { FEATURE_FLAGS } from '@/constants/feature-flags'
import { AI_ADAPTER_TYPES } from '@/constants/providers'

/** The free models the image bench lists, in the order people see them. */
const FREE_IMAGE_BENCH_MODELS = [
  AI_MODELS.Z_IMAGE_TURBO_RUNNER,
  AI_MODELS.QWEN_IMAGE_21_RUNNER,
]

describe('models', () => {
  it('registers Ideogram 4.5 on its official route without changing retired archives', () => {
    const model = getModelById(AI_MODELS.IDEOGRAM_45)
    expect(getAvailableImageModels().map((entry) => entry.id)).toContain(
      AI_MODELS.IDEOGRAM_45,
    )
    expect(model).toMatchObject({
      adapterType: AI_ADAPTER_TYPES.IDEOGRAM,
      externalModelId: 'ideogram-4-5',
      providerConfig: { baseUrl: 'https://api.ideogram.ai' },
      maxPromptChars: 10_000,
    })
    expect(getModelMessageKey(AI_MODELS.IDEOGRAM_45)).toBe('ideogram45')
    expect(getModelFamily(AI_MODELS.IDEOGRAM_45)).toBe('Ideogram')
    expect(isRetiredModelId(AI_MODELS.IDEOGRAM_3)).toBe(true)
    expect(normalizeModelId(AI_MODELS.IDEOGRAM_3)).toBe(AI_MODELS.IDEOGRAM_3)
  })

  it('registers H3 Max Turbo as a distinct fal route with its own prompt limit', () => {
    const modelId = AI_MODELS.MINIMAX_H3_MAX_TURBO
    expect(getAvailableVideoModels().map((model) => model.id)).toContain(
      modelId,
    )
    expect(getModelById(modelId)).toMatchObject({
      adapterType: AI_ADAPTER_TYPES.FAL,
      externalModelId: 'minimax/h3-max-turbo/text-to-video',
      i2vModelId: 'minimax/h3-max-turbo/image-to-video',
      maxPromptChars: 50_000,
      videoDefaults: { resolution: '768p' },
    })
    expect(getModelMessageKey(modelId)).toBe('minimaxH3MaxTurbo')
    expect(getModelFamily(modelId)).toBe('MiniMax')
    expect(getModelById(AI_MODELS.MINIMAX_H3)?.adapterType).toBe(
      AI_ADAPTER_TYPES.MINIMAX,
    )
    expect(getModelById(AI_MODELS.MINIMAX_H3_CN)?.adapterType).toBe(
      AI_ADAPTER_TYPES.MINIMAX_CN,
    )
  })

  it('recommends Seedance 2.5 first while preserving its channel order', () => {
    // fal 那条 2026-11-11 退役（字节只走官方两站）。
    expect(
      getAvailableVideoModels()
        .slice(0, 2)
        .map((model) => model.id),
    ).toEqual([
      AI_MODELS.SEEDANCE_25_VOLCENGINE,
      AI_MODELS.SEEDANCE_25_BYTEPLUS,
    ])
  })
  it.each([
    [AI_MODELS.OPENAI_GPT_IMAGE_26_FLARE, 'openaiGptImage26Flare'],
    [AI_MODELS.OPENAI_GPT_IMAGE_26_SUNBURST, 'openaiGptImage26Sunburst'],
    [AI_MODELS.OPENAI_GPT_IMAGE_25_FLARE, 'openaiGptImage25Flare'],
    [AI_MODELS.OPENAI_GPT_IMAGE_25_SUNBURST, 'openaiGptImage25Sunburst'],
  ])(
    'makes %s selectable through the OpenAI BYOK route',
    (modelId, messageKey) => {
      expect(getAvailableImageModels().map((model) => model.id)).toContain(
        modelId,
      )
      expect(getModelById(modelId)).toMatchObject({
        adapterType: AI_ADAPTER_TYPES.OPENAI,
        externalModelId: modelId,
        maxPromptChars: 32_000,
      })
      expect(getModelMessageKey(modelId)).toBe(messageKey)
      expect(getModelFamily(modelId)).toBe('GPT Image')
    },
  )

  it('keeps renamed video model IDs canonical in the active catalog', () => {
    const modelIds = MODEL_OPTIONS.map((model) => model.id)

    expect(modelIds).toContain(AI_MODELS.VEO_31)
    expect(modelIds).toContain(AI_MODELS.HAPPYHORSE_10)
    expect(modelIds).toContain(AI_MODELS.LTX_23)
    expect(modelIds).not.toContain('veo-3')
  })

  it('resolves supported model aliases to canonical model configs', () => {
    expect(normalizeModelId('veo-3')).toBe(AI_MODELS.VEO_31)
    expect(normalizeModelId('gemini-3.1-flash-image')).toBe(
      AI_MODELS.GEMINI_FLASH_IMAGE,
    )

    expect(getModelById('veo-3')?.id).toBe(AI_MODELS.VEO_31)
    expect(getModelById('gemini-3.1-flash-image')?.id).toBe(
      AI_MODELS.GEMINI_FLASH_IMAGE,
    )
    expect(getExecutionModelId('veo-3')).toBe('fal-ai/veo3.1')
    expect(getExecutionModelId('gemini-3.1-flash-image')).toBe(
      'gemini-3.1-flash-image',
    )
  })

  it('resolves legacy video IDs for labels and family grouping', () => {
    expect(isBuiltInModel('veo-3')).toBe(true)
    expect(getModelMessageKey('veo-3')).toBe('veo31')
    expect(getModelFamily('veo-3')).toBe('Veo')
  })

  it('resolves 3D model IDs for i18n labels', () => {
    expect(getModelMessageKey(AI_MODELS.RODIN_GEN_2_5)).toBe('rodinGen25')
  })

  it('keeps retired models resolvable but hidden from available lists', () => {
    const availableModelIds = getAvailableModels().map((model) => model.id)
    const availableImageModelIds = getAvailableImageModels().map(
      (model) => model.id,
    )
    const availableVideoModelIds = getAvailableVideoModels().map(
      (model) => model.id,
    )

    for (const modelId of RETIRED_MODEL_IDS) {
      const model = getModelById(modelId)

      expect(isRetiredModelId(modelId)).toBe(true)
      expect(model).toBeDefined()
      expect(model?.available).toBe(false)
      expect(availableModelIds).not.toContain(modelId)

      if (model?.outputType === 'IMAGE') {
        expect(availableImageModelIds).not.toContain(modelId)
      }

      if (model?.outputType === 'VIDEO') {
        expect(availableVideoModelIds).not.toContain(modelId)
      }
    }

    expect(getModelMessageKey(AI_MODELS.ANIMA_PENCIL_XL)).toBe('animaPencilXl')
    expect(getModelFamily(AI_MODELS.ANIMA_PENCIL_XL)).toBe('Anima')
  })

  it('keeps every unavailable catalog model retired, reserved, or feature-flag-gated', () => {
    const retiredModelIds = new Set<string>(RETIRED_MODEL_IDS)
    const reservedModelIds = new Set<string>(RESERVED_MODEL_IDS)

    for (const model of MODEL_OPTIONS) {
      if (!model.available) {
        // Comfy Runner (Modal) models are unavailable-by-default behind
        // FEATURE_FLAGS.comfyRunner in test/CI envs — not permanently dead
        // like RETIRED_MODEL_IDS entries. See
        // docs/references/domains/runner.md.
        const isFlagGatedRunnerModel =
          model.adapterType === AI_ADAPTER_TYPES.RUNNER
        // RESERVED = fully modelled but the provider hasn't opened the API, so
        // it ships dark behind a placeholder externalModelId. Third legitimate
        // reason to be unavailable; anything outside these three is a mistake.
        expect(
          retiredModelIds.has(model.id) ||
            reservedModelIds.has(model.id) ||
            isFlagGatedRunnerModel,
          `${model.id} is unavailable but is neither retired, reserved, nor runner-flag-gated`,
        ).toBe(true)
      }
    }
  })

  it('never lets a model be both retired and reserved', () => {
    const retiredModelIds = new Set<string>(RETIRED_MODEL_IDS)
    for (const id of RESERVED_MODEL_IDS) {
      expect(
        retiredModelIds.has(id),
        `${id} cannot be reserved and retired at once`,
      ).toBe(false)
    }
  })

  it('keeps workflow recommended models active', () => {
    const availableModelIds = new Set<string>(
      getAvailableModels().map((model) => model.id),
    )

    for (const workflow of WORKFLOWS) {
      const defaults = getWorkflowStudioDefaults(workflow.id)

      for (const modelId of defaults.recommendedModelIds ?? []) {
        expect(availableModelIds.has(modelId)).toBe(true)
        expect(isRetiredModelId(modelId)).toBe(false)
        // Workflow presets feed the Image Studio picker, which only lists
        // generation entries — recommending an edit/LoRA-base entry is a dead pick.
        const model = getModelById(modelId)
        if (model?.outputType === 'IMAGE') {
          expect(resolveImageKind(model), modelId).toBe(IMAGE_KIND.GENERATE)
        }
      }
    }
  })

  it('gives every image entry one role, not derived from capability flags', () => {
    const imageModels = MODEL_OPTIONS.filter(
      (model) => model.outputType === 'IMAGE',
    )
    const idsOfKind = (kind: ImageKind) =>
      imageModels
        .filter((model) => resolveImageKind(model) === kind)
        .map((model) => model.id)

    expect(idsOfKind(IMAGE_KIND.EDIT)).toEqual([
      AI_MODELS.IDEOGRAM_45,
      AI_MODELS.FLUX_2_PRO_EDIT,
      AI_MODELS.FLUX_KONTEXT_MAX,
    ])

    for (const model of imageModels) {
      const kind = resolveImageKind(model)
      // Only LoRA bases take LoRA files (Kontext Max once claimed it falsely);
      // Z-Image Turbo is listed on both benches.
      expect(model.supportsLora === true, model.id).toBe(
        kind === IMAGE_KIND.LORA_BASE ||
          model.id === AI_MODELS.Z_IMAGE_TURBO_RUNNER,
      )
      if (FREE_IMAGE_BENCH_MODELS.includes(model.id)) {
        expect(kind).toBe(IMAGE_KIND.GENERATE)
        // Availability follows the runner flag, like every other runner entry.
        expect(model.available).toBe(FEATURE_FLAGS.comfyRunner)
      } else if (model.adapterType === AI_ADAPTER_TYPES.RUNNER) {
        expect(kind, model.id).toBe(IMAGE_KIND.LORA_BASE)
      }
      if (kind === IMAGE_KIND.EDIT) {
        expect(model.requiresReferenceImage, model.id).toBe(true)
      }
    }

    for (const base of LORA_BASE_MODELS) {
      if (!base.providerModelId) continue
      const model = getModelById(base.providerModelId)
      expect(model?.supportsLora, base.id).toBe(true)
    }

    // People without a key start on the first free model of the image bench.
    expect(
      imageModels
        .filter(
          (model) =>
            model.adapterType === AI_ADAPTER_TYPES.RUNNER &&
            resolveImageKind(model) === IMAGE_KIND.GENERATE,
        )
        .map((model) => model.id),
    ).toEqual(FREE_IMAGE_BENCH_MODELS)
  })

  it('keeps edit endpoints and LoRA bases out of generation pickers', () => {
    const generateIds = getAvailableImageModels(IMAGE_KIND.GENERATE).map(
      (model) => model.id,
    )
    for (const modelId of [
      AI_MODELS.FLUX_2_PRO_EDIT,
      AI_MODELS.FLUX_KONTEXT_MAX,
      AI_MODELS.FLUX_LORA,
      AI_MODELS.ILLUSTRIOUS_XL,
    ]) {
      expect(generateIds).not.toContain(modelId)
    }
    // The catalog still carries the retired bases so archived LoRA
    // generations keep resolving a label and a family — the gallery's
    // by-model filter reads MODEL_OPTIONS, not the available list.
    for (const modelId of [AI_MODELS.FLUX_LORA, AI_MODELS.ILLUSTRIOUS_XL]) {
      expect(getModelById(modelId)).toBeDefined()
      expect(isRetiredModelId(modelId)).toBe(true)
    }
    // Every hosted LoRA base retired 2026-09-17, so the only bases left are
    // the Comfy Runner clones behind FEATURE_FLAGS.comfyRunner.
    for (const model of getAvailableImageModels(IMAGE_KIND.LORA_BASE)) {
      expect(model.adapterType, model.id).toBe(AI_ADAPTER_TYPES.RUNNER)
    }
  })

  it('keeps supported audio generation models active', () => {
    // ELEVENLABS_V3 retired 2026-07-26 (priced ~6.7x Fish S2 Pro). SFX + Music
    // stay as non-speech audio kinds.
    expect(getAvailableAudioModels().map((model) => model.id)).toEqual([
      AI_MODELS.FISH_AUDIO_S2_PRO,
      AI_MODELS.FISH_AUDIO_S2_PRO_FREE,
      AI_MODELS.FISH_AUDIO_DRAMA_3,
      AI_MODELS.ELEVENLABS_SFX_V2,
      AI_MODELS.ELEVENLABS_MUSIC_V2,
    ])
  })

  it('uses Fish s2.1-pro execution id while keeping stable catalog key', () => {
    expect(getExecutionModelId(AI_MODELS.FISH_AUDIO_S2_PRO)).toBe('s2.1-pro')
    expect(getExecutionModelId(AI_MODELS.FISH_AUDIO_S2_PRO_FREE)).toBe(
      's2.1-pro-free',
    )
  })

  it('registers Kling O3 Pro as available and keeps the retired FLUX line out', () => {
    const available = new Set(getAvailableModels().map((m) => m.id))
    expect(available.has(AI_MODELS.KLING_O3_PRO)).toBe(true)
    for (const id of [
      AI_MODELS.FLUX_2_PRO,
      AI_MODELS.FLUX_2_PRO_EDIT,
      AI_MODELS.FLUX_2_FLASH,
      AI_MODELS.FLUX_KONTEXT_MAX,
    ]) {
      expect(available.has(id)).toBe(false)
    }
  })

  it('keeps NovelAI V4.5 and V5 available as BYOK image models', () => {
    const availableImageIds = new Set(
      getAvailableImageModels().map((model) => model.id),
    )

    for (const modelId of [
      AI_MODELS.NOVELAI_V45_FULL,
      AI_MODELS.NOVELAI_V45_CURATED,
      AI_MODELS.NOVELAI_V5_FULL,
      AI_MODELS.NOVELAI_V5_FULL_MEDIUM,
      AI_MODELS.NOVELAI_V5_CURATED,
    ]) {
      const model = getModelById(modelId)
      expect(isRetiredModelId(modelId)).toBe(false)
      expect(model?.available).toBe(true)
      expect(model?.adapterType).toBe(AI_ADAPTER_TYPES.NOVELAI)
      expect(availableImageIds.has(modelId)).toBe(true)
    }
  })
})
