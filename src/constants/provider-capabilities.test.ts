import { describe, it, expect } from 'vitest'

import { AI_ADAPTER_TYPES } from '@/constants/providers'
import { AI_MODELS } from '@/constants/models'
import {
  ADAPTER_CAPABILITIES,
  getCapabilityConfig,
  getMaxCharacterReferenceImages,
  getMaxReferenceImages,
  hasCapability,
} from '@/constants/provider-capabilities'
import {
  NOVELAI_DEFAULT_QUALITY_PRESET,
  NOVELAI_DEFAULT_UC_PRESET,
} from '@/constants/novelai'
import { getRunnerCheckpointById } from '@/constants/runner-checkpoints'

describe('provider-capabilities', () => {
  it('Z-Image 的步数 / CFG 缺省就是检查点推荐值，也不摆不起作用的负面词', () => {
    const config = getCapabilityConfig(
      AI_ADAPTER_TYPES.RUNNER,
      AI_MODELS.Z_IMAGE_TURBO_RUNNER,
    )
    const checkpoint = getRunnerCheckpointById('zImageTurbo_bf16')
    expect(config.steps?.default).toBe(checkpoint?.recommendedSteps)
    expect(config.guidanceScale?.default).toBe(checkpoint?.recommendedCfg)
    expect(config.capabilities).not.toContain('negativePrompt')
    // LoRA 台读的几格照旧来自 adapter 默认。
    expect(config.loraScale).toBeDefined()
    expect(config.referenceStrength).toBeDefined()
  })

  it('Nano Banana 人物参考上限按官方（Pro 5 / Flash 4 / 2.1 4），合计仍 14；Lite 不另设', () => {
    const gemini = AI_ADAPTER_TYPES.GEMINI
    expect(getMaxReferenceImages(gemini, AI_MODELS.GEMINI_PRO_IMAGE)).toBe(14)
    expect(
      getMaxCharacterReferenceImages(gemini, AI_MODELS.GEMINI_PRO_IMAGE),
    ).toBe(5)
    expect(
      getMaxCharacterReferenceImages(gemini, AI_MODELS.GEMINI_FLASH_IMAGE),
    ).toBe(4)
    expect(
      getMaxCharacterReferenceImages(gemini, AI_MODELS.GEMINI_NANO_BANANA_21),
    ).toBe(4)
    expect(
      getMaxCharacterReferenceImages(gemini, AI_MODELS.GEMINI_FLASH_LITE_IMAGE),
    ).toBe(Infinity)
  })

  it('exposes official Ideogram references and only universally valid generation quality levels', () => {
    const config = getCapabilityConfig(
      AI_ADAPTER_TYPES.IDEOGRAM,
      AI_MODELS.IDEOGRAM_45,
    )
    expect(config.maxReferenceImages).toBe(5)
    expect(config.referenceImageMode).toBe('native')
    expect(config.capabilities).toContain('inpaint')
    expect(config.qualityOptions).toEqual(['medium', 'low', 'high'])
    expect(config.resolutionOptions).toEqual(['1K', '2K'])
    expect(config.aspectRatioOptions).toEqual(['1:1'])
    expect(config.capabilities).not.toContain('background')
  })

  it.each([
    AI_MODELS.OPENAI_GPT_IMAGE_26_FLARE,
    AI_MODELS.OPENAI_GPT_IMAGE_26_SUNBURST,
  ])('exposes complexity alongside extended quality for %s', (modelId) => {
    const config = getCapabilityConfig(AI_ADAPTER_TYPES.OPENAI, modelId)
    expect(config.capabilities).toContain('complexity')
    // `high` 必须排第一 —— chip 缺省取 options[0] 且不发送，官方缺省就是 high。
    expect(config.complexityOptions).toEqual(['high', 'medium', 'low'])
    expect(config.qualityOptions).toEqual([
      'auto',
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
    ])
    expect(config.maxReferenceImages).toBe(16)
  })

  it.each([
    AI_MODELS.OPENAI_GPT_IMAGE_25_FLARE,
    AI_MODELS.OPENAI_GPT_IMAGE_25_SUNBURST,
    AI_MODELS.OPENAI_GPT_IMAGE_2,
  ])('keeps complexity off %s', (modelId) => {
    const config = getCapabilityConfig(AI_ADAPTER_TYPES.OPENAI, modelId)
    expect(config.capabilities).not.toContain('complexity')
    expect(config.complexityOptions).toBeUndefined()
  })

  it.each([
    AI_MODELS.OPENAI_GPT_IMAGE_25_FLARE,
    AI_MODELS.OPENAI_GPT_IMAGE_25_SUNBURST,
  ])('exposes native editing and extended quality for %s', (modelId) => {
    const config = getCapabilityConfig(AI_ADAPTER_TYPES.OPENAI, modelId)
    expect(config.maxReferenceImages).toBe(16)
    expect(config.referenceImageMode).toBe('native')
    expect(config.qualityOptions).toEqual([
      'auto',
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
    ])
    expect(config.capabilities).not.toContain('style')
    expect(
      getCapabilityConfig(AI_ADAPTER_TYPES.OPENAI, AI_MODELS.OPENAI_GPT_IMAGE_2)
        .qualityOptions,
    ).not.toContain('max')
  })

  // 火山 Ark 的 `background` 是 5.0 Pro 专属（文档「模型支持」一栏只列它），
  // 所以这颗 chip 只能出现在两条原生线上——fal 那条 5.0 Pro 的入参里根本没有
  // 这个字段，Lite / 4.5 也没有。
  it.each([
    [AI_ADAPTER_TYPES.VOLCENGINE, AI_MODELS.SEEDREAM_50_PRO_VOLCENGINE],
    [AI_ADAPTER_TYPES.BYTEPLUS, AI_MODELS.SEEDREAM_50_PRO_BYTEPLUS],
  ])('offers a transparent background on %s %s', (adapterType, modelId) => {
    const config = getCapabilityConfig(adapterType, modelId)
    expect(config.capabilities).toContain('background')
    // `opaque` 必须排第一 —— chip 的缺省值取 options[0]，而文档的默认值是
    // opaque；排反了默认态就会变成「发 transparent」。
    expect(config.backgroundOptions).toEqual(['opaque', 'transparent'])
    expect(config.referenceDependentCapabilities).toContain('background')
    // 声明 capabilities 是整体替换，原有三项不能在这次覆盖里掉队。
    expect(config.capabilities).toEqual([
      'seed',
      'resolution',
      'imageAnalysis',
      'background',
      'layerDecomposition',
    ])
  })

  it.each([
    [AI_ADAPTER_TYPES.VOLCENGINE, undefined],
    [AI_ADAPTER_TYPES.BYTEPLUS, undefined],
    [AI_ADAPTER_TYPES.VOLCENGINE, AI_MODELS.SEEDREAM_50_LITE_VOLCENGINE],
    [AI_ADAPTER_TYPES.BYTEPLUS, AI_MODELS.SEEDREAM_50_LITE_BYTEPLUS],
    [AI_ADAPTER_TYPES.FAL, AI_MODELS.SEEDREAM_50_PRO],
  ])('keeps the transparent background off %s %s', (adapterType, modelId) => {
    const config = getCapabilityConfig(adapterType, modelId)
    expect(config.capabilities).not.toContain('background')
    expect(config.backgroundOptions).toBeUndefined()
  })

  // `layer_decomposition` 与 `background` 同档：文档「模型支持」只列 5.0 pro。
  // 两颗都依赖参考图，但**依赖的理由不同**（透明底要带 alpha 的输入，图层拆分
  // 要一张待拆分图），所以两者并列声明。同时开会被生成服务拦下（文档：
  // layer decomposition 不收 `background`）。
  it.each([
    [AI_ADAPTER_TYPES.VOLCENGINE, AI_MODELS.SEEDREAM_50_PRO_VOLCENGINE],
    [AI_ADAPTER_TYPES.BYTEPLUS, AI_MODELS.SEEDREAM_50_PRO_BYTEPLUS],
  ])('offers layer decomposition on %s %s', (adapterType, modelId) => {
    const config = getCapabilityConfig(adapterType, modelId)
    expect(config.capabilities).toContain('layerDecomposition')
    expect(config.referenceDependentCapabilities).toEqual([
      'background',
      'layerDecomposition',
    ])
  })

  it.each([
    [AI_ADAPTER_TYPES.VOLCENGINE, AI_MODELS.SEEDREAM_50_LITE_VOLCENGINE],
    [AI_ADAPTER_TYPES.BYTEPLUS, AI_MODELS.SEEDREAM_50_LITE_BYTEPLUS],
    [AI_ADAPTER_TYPES.FAL, AI_MODELS.SEEDREAM_50_PRO],
    [AI_ADAPTER_TYPES.OPENAI, AI_MODELS.OPENAI_GPT_IMAGE_25_FLARE],
  ])('keeps layer decomposition off %s %s', (adapterType, modelId) => {
    expect(
      getCapabilityConfig(adapterType, modelId).capabilities,
    ).not.toContain('layerDecomposition')
  })

  it('every AI_ADAPTER_TYPES entry has a capabilities config', () => {
    for (const adapterType of Object.values(AI_ADAPTER_TYPES)) {
      const config = ADAPTER_CAPABILITIES[adapterType]
      expect(
        config,
        `Missing capabilities config for ${adapterType}`,
      ).toBeDefined()
      expect(Array.isArray(config.capabilities)).toBe(true)
    }
  })

  it('getCapabilityConfig returns correct config for known adapter', () => {
    const config = getCapabilityConfig(AI_ADAPTER_TYPES.OPENAI)
    expect(config.capabilities).toContain('quality')
    expect(config.capabilities).toContain('background')
    expect(config.capabilities).toContain('style')
    expect(config.qualityOptions).toBeDefined()
  })

  it('hasCapability returns true for supported capabilities', () => {
    expect(hasCapability(AI_ADAPTER_TYPES.NOVELAI, 'negativePrompt')).toBe(true)
    expect(hasCapability(AI_ADAPTER_TYPES.NOVELAI, 'guidanceScale')).toBe(true)
    expect(hasCapability(AI_ADAPTER_TYPES.NOVELAI, 'steps')).toBe(true)
    expect(hasCapability(AI_ADAPTER_TYPES.NOVELAI, 'seed')).toBe(true)
    expect(hasCapability(AI_ADAPTER_TYPES.NOVELAI, 'img2imgStrength')).toBe(
      true,
    )
  })

  // NovelAI 的图生图滑块是官方 Strength（越大改得越多，原样发），⛔ 不是跨家共用
  // 的「参考强度」（越高越像原图、发送时 1 − x）。缺省 0.7 = 网页端缺省。
  it('NovelAI 用重绘强度而不是参考强度，五个型号都一样', () => {
    for (const modelId of [
      AI_MODELS.NOVELAI_V45_FULL,
      AI_MODELS.NOVELAI_V45_CURATED,
      AI_MODELS.NOVELAI_V5_FULL,
      AI_MODELS.NOVELAI_V5_FULL_MEDIUM,
      AI_MODELS.NOVELAI_V5_CURATED,
    ]) {
      const config = getCapabilityConfig(AI_ADAPTER_TYPES.NOVELAI, modelId)
      expect(config.capabilities).toContain('img2imgStrength')
      expect(config.capabilities).not.toContain('referenceStrength')
      expect(config.img2imgStrength?.default).toBe(0.7)
    }
  })

  it('NovelAI V5 Full Medium 锁死步数 / 采样器 / CFG Rescale / 自定义负面，只开放有效控件', () => {
    const config = getCapabilityConfig(
      AI_ADAPTER_TYPES.NOVELAI,
      AI_MODELS.NOVELAI_V5_FULL_MEDIUM,
    )
    expect(config.capabilities).toEqual([
      'guidanceScale',
      'seed',
      'img2imgStrength',
      'img2imgNoise',
      'qualityToggle',
      'inpaint',
    ])
    expect(config.guidanceScale?.default).toBe(4)
    expect(config.qualityToggleOptions?.[0]).toBe(
      NOVELAI_DEFAULT_QUALITY_PRESET,
    )
    expect(config.capabilities).not.toContain('negativePrompt')
    expect(config.capabilities).not.toContain('ucPreset')
    expect(config.capabilities).not.toContain('steps')
    expect(config.capabilities).not.toContain('sampler')
    expect(config.capabilities).not.toContain('cfgRescale')
  })

  // 官方网页端缺省：质量标签开（Standard）、UC Heavy —— chip 的缺省档就是 options[0]。
  it('NovelAI 质量标签 / UC 预设的缺省档与官方一致', () => {
    for (const modelId of [
      AI_MODELS.NOVELAI_V45_FULL,
      AI_MODELS.NOVELAI_V45_CURATED,
      AI_MODELS.NOVELAI_V5_FULL,
      AI_MODELS.NOVELAI_V5_CURATED,
    ]) {
      const config = getCapabilityConfig(AI_ADAPTER_TYPES.NOVELAI, modelId)
      expect(config.qualityToggleOptions?.[0]).toBe(
        NOVELAI_DEFAULT_QUALITY_PRESET,
      )
      expect(config.ucPresetOptions?.[0]).toBe(NOVELAI_DEFAULT_UC_PRESET)
      // 关得掉。
      expect(config.qualityToggleOptions).toContain('off')
      expect(config.ucPresetOptions).toContain('none')
    }
  })

  it('V4.5 Curated 没有 Furry Focus（官方 undesiredcontent 页）', () => {
    expect(
      getCapabilityConfig(
        AI_ADAPTER_TYPES.NOVELAI,
        AI_MODELS.NOVELAI_V45_CURATED,
      ).ucPresetOptions,
    ).not.toContain('furry')
    expect(
      getCapabilityConfig(AI_ADAPTER_TYPES.NOVELAI, AI_MODELS.NOVELAI_V45_FULL)
        .ucPresetOptions,
    ).toContain('furry')
  })

  it('hasCapability returns false for unsupported capabilities', () => {
    // Gemini has no capabilities
    expect(hasCapability(AI_ADAPTER_TYPES.GEMINI, 'negativePrompt')).toBe(false)
    expect(hasCapability(AI_ADAPTER_TYPES.GEMINI, 'guidanceScale')).toBe(false)
    // OpenAI doesn't support diffusion-specific params
    expect(hasCapability(AI_ADAPTER_TYPES.OPENAI, 'negativePrompt')).toBe(false)
    expect(hasCapability(AI_ADAPTER_TYPES.OPENAI, 'guidanceScale')).toBe(false)
    expect(hasCapability(AI_ADAPTER_TYPES.OPENAI, 'seed')).toBe(false)
  })

  // Ark 图片接口的参数表里 4.x / 5.x 都没有 `guidance_scale`（3.0 才有），
  // 滑杆拖了也不起作用 —— 两站、每个 Seedream 型号都不该长出它。
  it.each([
    [AI_ADAPTER_TYPES.VOLCENGINE, undefined],
    [AI_ADAPTER_TYPES.BYTEPLUS, undefined],
    [AI_ADAPTER_TYPES.VOLCENGINE, AI_MODELS.SEEDREAM_50_PRO_VOLCENGINE],
    [AI_ADAPTER_TYPES.BYTEPLUS, AI_MODELS.SEEDREAM_50_PRO_BYTEPLUS],
    [AI_ADAPTER_TYPES.VOLCENGINE, AI_MODELS.SEEDREAM_55_VOLCENGINE],
    [AI_ADAPTER_TYPES.BYTEPLUS, AI_MODELS.SEEDREAM_55_BYTEPLUS],
    [AI_ADAPTER_TYPES.VOLCENGINE, AI_MODELS.SEEDREAM_50_LITE_VOLCENGINE],
  ])('offers no guidance slider on %s %s', (adapterType, modelId) => {
    const config = getCapabilityConfig(adapterType, modelId)
    expect(config.capabilities).not.toContain('guidanceScale')
    expect(config.guidanceScale).toBeUndefined()
  })

  it('numeric range configs have valid min < max and positive step', () => {
    for (const [adapterType, config] of Object.entries(ADAPTER_CAPABILITIES)) {
      for (const rangeName of [
        'guidanceScale',
        'steps',
        'referenceStrength',
        'img2imgStrength',
      ] as const) {
        const range = config[rangeName]
        if (range) {
          expect(
            range.min,
            `${adapterType}.${rangeName}.min should be < max`,
          ).toBeLessThan(range.max)
          expect(
            range.step,
            `${adapterType}.${rangeName}.step should be > 0`,
          ).toBeGreaterThan(0)
          expect(
            range.default,
            `${adapterType}.${rangeName}.default should be >= min`,
          ).toBeGreaterThanOrEqual(range.min)
          expect(
            range.default,
            `${adapterType}.${rangeName}.default should be <= max`,
          ).toBeLessThanOrEqual(range.max)
        }
      }
    }
  })

  it('OpenAI option arrays are non-empty when declared', () => {
    const config = getCapabilityConfig(AI_ADAPTER_TYPES.OPENAI)
    expect(config.qualityOptions!.length).toBeGreaterThan(0)
    expect(config.backgroundOptions!.length).toBeGreaterThan(0)
    expect(config.styleOptions!.length).toBeGreaterThan(0)
  })

  // B9 (D6): FLUX LoRA reference-image img2img is enabled — the workbench
  // gates the reference chip on getMaxReferenceImages > 0, and the strength
  // slider on the inherited FAL referenceStrength range.
  it('FLUX LoRA accepts one reference image with an inherited strength range', () => {
    expect(
      getMaxReferenceImages(AI_ADAPTER_TYPES.FAL, AI_MODELS.FLUX_LORA),
    ).toBe(1)
    const config = getCapabilityConfig(
      AI_ADAPTER_TYPES.FAL,
      AI_MODELS.FLUX_LORA,
    )
    expect(config.referenceStrength).toBeDefined()
    expect(config.capabilities).toContain('referenceStrength')
  })

  // J4: the adapter default is a conservative floor, not a capability. Callers
  // that know their model MUST pass it — ArenaForm shipped without it and
  // collapsed GPT Image 2 from 16 reference images to 1, which additionally
  // turned the picker into a single-select input. This pins the gap so the
  // adapter-only reading can never look "good enough" again.
  it('resolves GPT Image 2 to its model cap, not the OPENAI adapter floor', () => {
    expect(getMaxReferenceImages(AI_ADAPTER_TYPES.OPENAI)).toBe(1)
    expect(
      getMaxReferenceImages(
        AI_ADAPTER_TYPES.OPENAI,
        AI_MODELS.OPENAI_GPT_IMAGE_2,
      ),
    ).toBe(16)
  })

  it('exposes fal edit-capable T2I models at their official reference caps', () => {
    expect(
      getMaxReferenceImages(AI_ADAPTER_TYPES.FAL, AI_MODELS.FLUX_2_PRO),
    ).toBe(8)
    expect(
      getMaxReferenceImages(AI_ADAPTER_TYPES.FAL, AI_MODELS.FLUX_2_PRO_EDIT),
    ).toBe(8)
    expect(
      getMaxReferenceImages(AI_ADAPTER_TYPES.FAL, AI_MODELS.FLUX_2_FLASH),
    ).toBe(4)
    expect(
      getMaxReferenceImages(AI_ADAPTER_TYPES.FAL, AI_MODELS.SEEDREAM_50_PRO),
    ).toBe(10)
    expect(
      getMaxReferenceImages(AI_ADAPTER_TYPES.FAL, AI_MODELS.SEEDREAM_50_LITE),
    ).toBe(10)
    expect(
      getMaxReferenceImages(AI_ADAPTER_TYPES.FAL, AI_MODELS.RECRAFT_V4_PRO),
    ).toBe(0)
  })

  // fal OpenAPI (2026-09-17): none of these endpoints declare a `loras` input,
  // yet the worker serializes `loras` into every fal image body — so a LoRA
  // badge here promised a mount fal silently drops.
  it.each([
    AI_MODELS.FLUX_2_PRO,
    AI_MODELS.FLUX_2_PRO_EDIT,
    AI_MODELS.SEEDREAM_45,
    AI_MODELS.SEEDREAM_50_PRO,
    AI_MODELS.SEEDREAM_50_LITE,
  ])('does not advertise LoRA on %s', (modelId) => {
    expect(hasCapability(AI_ADAPTER_TYPES.FAL, 'lora', modelId)).toBe(false)
  })

  // Neither `bytedance/seedream/v5/pro/*` nor `…/v5/lite/*` has a `seed` input.
  it.each([AI_MODELS.SEEDREAM_50_PRO, AI_MODELS.SEEDREAM_50_LITE])(
    'does not advertise seed on %s',
    (modelId) => {
      expect(hasCapability(AI_ADAPTER_TYPES.FAL, 'seed', modelId)).toBe(false)
    },
  )

  // `fal-ai/flux-lora` keeps guidance_scale / num_inference_steps / loras but
  // has no negative_prompt, unlike the generic FAL adapter default.
  it('keeps FLUX LoRA diffusion knobs but drops negativePrompt', () => {
    const caps = getCapabilityConfig(
      AI_ADAPTER_TYPES.FAL,
      AI_MODELS.FLUX_LORA,
    ).capabilities
    expect(caps).toContain('lora')
    expect(caps).toContain('guidanceScale')
    expect(caps).toContain('steps')
    expect(caps).not.toContain('negativePrompt')
  })
})
