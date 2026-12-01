import { describe, expect, it } from 'vitest'

import {
  buildRunnerWorkflowFromRequest,
  resolveRunnerHires,
  parseRunnerModelEvidence,
  RunnerUnknownCheckpointError,
  type RunnerGenerationRequestInput,
} from './request-builder'

const FIXED_SEED = 30224931
const fixedRandomSeed = () => FIXED_SEED

describe('parseRunnerModelEvidence', () => {
  function evidence() {
    return {
      version: 1,
      evidence: 'loader-output',
      imageSha256: 'a'.repeat(64),
      models: [
        {
          kind: 'checkpoint',
          filename: 'base.safetensors',
          sha256: 'b'.repeat(64),
          sizeBytes: 1024,
        },
        {
          kind: 'lora',
          filename: 'Sue.safetensors',
          sha256: 'c'.repeat(64),
          sizeBytes: 512,
          strengthModel: 0.9,
          strengthClip: 0.8,
        },
      ],
    }
  }

  it('preserves loader order, file hashes and actual weights', () => {
    expect(parseRunnerModelEvidence(evidence())).toEqual(evidence())
    expect(parseRunnerModelEvidence(undefined)).toBeUndefined()
  })

  function ditEvidence() {
    return {
      version: 1,
      evidence: 'loader-output',
      imageSha256: 'a'.repeat(64),
      models: [
        {
          kind: 'diffusion_model',
          filename: 'anima-base-v1.0.safetensors',
          sha256: 'b'.repeat(64),
          sizeBytes: 4096,
        },
        {
          kind: 'lora',
          filename: 'civitai-3076650.safetensors',
          sha256: 'c'.repeat(64),
          sizeBytes: 512,
          strengthModel: 0.6,
        },
      ],
    }
  }

  it('accepts DiT evidence: diffusion model base with model-only LoRAs', () => {
    expect(parseRunnerModelEvidence(ditEvidence())).toEqual(ditEvidence())
  })

  it.each([
    (data: ReturnType<typeof ditEvidence>) => {
      Object.assign(data.models[1], { strengthClip: 0.6 })
    },
    (data: ReturnType<typeof ditEvidence>) => {
      data.models[1].kind = 'diffusion_model'
    },
    (data: ReturnType<typeof ditEvidence>) => {
      data.models[0].kind = 'lora'
    },
  ])('rejects malformed DiT evidence %#', (mutate) => {
    const data = ditEvidence()
    mutate(data)
    expect(() => parseRunnerModelEvidence(data)).toThrow(
      /Invalid Runner model load evidence/,
    )
  })

  it.each([
    (data: ReturnType<typeof evidence>) => {
      data.imageSha256 = 'abc'
    },
    (data: ReturnType<typeof evidence>) => {
      data.models[0].sha256 = 'abc'
    },
    (data: ReturnType<typeof evidence>) => {
      data.models.reverse()
    },
    (data: ReturnType<typeof evidence>) => {
      data.models[1].kind = 'checkpoint'
    },
    (data: ReturnType<typeof evidence>) => {
      data.models[1].strengthModel = Number.POSITIVE_INFINITY
    },
    (data: ReturnType<typeof evidence>) => {
      data.models[1].strengthClip = Number.NaN
    },
    (data: ReturnType<typeof evidence>) => {
      data.models.length = 0
    },
  ])('rejects malformed or reordered evidence %#', (mutate) => {
    const data = evidence()
    mutate(data)
    expect(() => parseRunnerModelEvidence(data)).toThrow(
      /Invalid Runner model load evidence/,
    )
  })
})

describe('resolveRunnerHires', () => {
  it('aligns the source 1.45x scale down to eight-pixel latent dimensions', () => {
    expect(
      resolveRunnerHires({ scale: 1.45, denoise: 0.45 }, 672, 984, 'sdxl'),
    ).toEqual({
      width: 968,
      height: 1424,
      denoise: 0.45,
      mode: 'latent',
    })
    expect(resolveRunnerHires(undefined, 672, 984, 'sdxl')).toBeUndefined()
  })

  it.each([
    { scale: 1, denoise: 0.45 },
    { scale: 1.45, denoise: 0 },
    { scale: 1.45, denoise: Number.NaN },
    { scale: 1.45, denoise: 0.45, steps: 0 },
    { scale: 1.45, denoise: 0.45, cfg: 31 },
  ])('rejects invalid hires values %j', (value) => {
    expect(() => resolveRunnerHires(value, 672, 984, 'sdxl')).toThrow()
  })

  it('defaults DiT architectures to pixel-space hires (16px aligned for MOSS) and rejects explicit latent mode on DiT', () => {
    expect(
      resolveRunnerHires({ scale: 1.5, denoise: 0.4 }, 1024, 1024, 'anima'),
    ).toEqual({
      width: 1536,
      height: 1536,
      denoise: 0.4,
      mode: 'pixel',
    })
    expect(
      resolveRunnerHires({ scale: 1.45, denoise: 0.4 }, 832, 1216, 'moss'),
    ).toEqual({
      width: 1200,
      height: 1760,
      denoise: 0.4,
      mode: 'pixel',
    })
    expect(() =>
      resolveRunnerHires(
        { scale: 1.45, denoise: 0.45, mode: 'latent' },
        672,
        984,
        'anima',
      ),
    ).toThrow(/SDXL/)
  })

  it('shrinks an oversized source scale to fit the 2048px long edge', () => {
    expect(
      resolveRunnerHires({ scale: 2.5, denoise: 0.45 }, 672, 984, 'sdxl'),
    ).toEqual({ width: 1392, height: 2048, denoise: 0.45, mode: 'latent' })
    expect(
      resolveRunnerHires({ scale: 2, denoise: 0.45 }, 1024, 2048, 'sdxl'),
    ).toBeUndefined()
  })
})

function baseRequest(
  overrides: Partial<RunnerGenerationRequestInput> = {},
): RunnerGenerationRequestInput {
  return {
    externalModelId: 'waiIllustriousSDXL_v150',
    prompt: 'a cat in a garden',
    width: 1024,
    height: 1024,
    loras: [],
    ...overrides,
  }
}

describe('buildRunnerWorkflowFromRequest', () => {
  it('keeps source prompt and LoRA weights unchanged through the second pass', () => {
    const prompt = '(portrait:1.1), Sue, cyan eyes'
    const workflow = buildRunnerWorkflowFromRequest(
      baseRequest({
        prompt,
        width: 672,
        height: 984,
        seed: '2092427729',
        steps: 25,
        cfg: 7,
        sampler: 'euler_ancestral',
        loras: [{ filename: 'Sue.safetensors', scale: 0.9 }],
        hires: resolveRunnerHires(
          { scale: 1.45, denoise: 0.45 },
          672,
          984,
          'sdxl',
        ),
      }),
      fixedRandomSeed,
    )
    expect(workflow['positive-prompt'].inputs.text).toBe(prompt)
    expect(workflow.checkpoint.class_type).toBe('PixelVaultCheckpointLoader')
    expect(workflow['lora-0'].class_type).toBe('PixelVaultLoraLoader')
    expect(workflow['lora-0'].inputs.audit).toEqual(['checkpoint', 3])
    expect(workflow['save-image'].class_type).toBe('PixelVaultSaveImage')
    expect(workflow['save-image'].inputs.audit).toEqual(['lora-0', 2])
    expect(workflow['lora-0'].inputs).toMatchObject({
      strength_model: 0.9,
      strength_clip: 0.9,
    })
    expect(workflow['hires-sampler'].inputs).toMatchObject({
      seed: '2092427729',
      steps: 25,
      cfg: 7,
      denoise: 0.45,
      model: workflow.sampler.inputs.model,
      positive: workflow.sampler.inputs.positive,
      negative: workflow.sampler.inputs.negative,
    })
  })

  it('supports independent SDXL strength_clip when clipScale is supplied', () => {
    const workflow = buildRunnerWorkflowFromRequest(
      baseRequest({
        loras: [{ filename: 'style.safetensors', scale: 0.9, clipScale: 0.4 }],
      }),
      fixedRandomSeed,
    )
    expect(workflow['lora-0'].inputs).toMatchObject({
      strength_model: 0.9,
      strength_clip: 0.4,
    })
  })

  it('rejects explicit latent hires on the Anima pipeline while allowing pixel-space hires', () => {
    expect(() =>
      buildRunnerWorkflowFromRequest(
        baseRequest({
          architecture: 'anima',
          externalModelId: 'animaBase_v10',
          hires: { width: 968, height: 1424, denoise: 0.45, mode: 'latent' },
        }),
        fixedRandomSeed,
      ),
    ).toThrow(/SDXL/)

    const workflow = buildRunnerWorkflowFromRequest(
      baseRequest({
        architecture: 'anima',
        externalModelId: 'animaBase_v10',
        hires: { width: 1536, height: 1536, denoise: 0.4, mode: 'pixel' },
      }),
      fixedRandomSeed,
    )
    expect(workflow['hires-scale'].class_type).toBe('ImageScale')
    expect(workflow['hires-vae-encode'].class_type).toBe('VAEEncode')
    expect(workflow['hires-sampler'].class_type).toBe('KSampler')
    expect(workflow['save-image'].inputs.images).toEqual([
      'hires-vae-decode',
      0,
    ])
  })
  it('resolves the checkpoint manifest and applies its recommended defaults', () => {
    const workflow = buildRunnerWorkflowFromRequest(
      baseRequest(),
      fixedRandomSeed,
    )

    expect(workflow.checkpoint.inputs.ckpt_name).toBe(
      'waiIllustriousSDXL_v150.safetensors',
    )
    // WAI's author-recommended sampler (Euler a) / scheduler / clipSkip.
    expect(workflow.sampler.inputs.sampler_name).toBe('euler_ancestral')
    expect(workflow.sampler.inputs.scheduler).toBe('normal')
    expect(workflow['clip-skip'].inputs.stop_at_clip_layer).toBe(-2)
  })

  it('falls back to the injected random seed when none is provided', () => {
    const workflow = buildRunnerWorkflowFromRequest(
      baseRequest(),
      fixedRandomSeed,
    )
    expect(workflow.sampler.inputs.seed).toBe(FIXED_SEED)
  })

  it('uses an explicit seed over the random fallback', () => {
    const workflow = buildRunnerWorkflowFromRequest(
      baseRequest({ seed: 42 }),
      fixedRandomSeed,
    )
    expect(workflow.sampler.inputs.seed).toBe(42)
  })

  it('preserves an exact uint64 seed string for fork-side conversion', () => {
    const workflow = buildRunnerWorkflowFromRequest(
      baseRequest({ seed: '5536891017203' }),
      fixedRandomSeed,
    )
    expect(workflow.sampler.inputs.seed).toBe('5536891017203')
  })

  it('applies allowlisted sampler and scheduler overrides', () => {
    const workflow = buildRunnerWorkflowFromRequest(
      baseRequest({ sampler: 'dpmpp_2m', scheduler: 'karras' }),
      fixedRandomSeed,
    )
    expect(workflow.sampler.inputs.sampler_name).toBe('dpmpp_2m')
    expect(workflow.sampler.inputs.scheduler).toBe('karras')
  })

  it("applies WAI's own steps/cfg when not provided (author: steps 25–40, CFG 5–7)", () => {
    const workflow = buildRunnerWorkflowFromRequest(
      baseRequest(),
      fixedRandomSeed,
    )
    expect(workflow.sampler.inputs.steps).toBe(30)
    expect(workflow.sampler.inputs.cfg).toBe(6)
  })

  it('applies the app-provided LoRA filename + scale (v2: no allowlist resolve)', () => {
    const workflow = buildRunnerWorkflowFromRequest(
      baseRequest({
        loras: [{ filename: 'civitai-3118200.safetensors', scale: 0.9 }],
      }),
      fixedRandomSeed,
    )

    expect(workflow['lora-0'].inputs).toMatchObject({
      lora_name: 'civitai-3118200.safetensors',
      strength_model: 0.9,
      strength_clip: 0.9,
    })
  })

  it('defaults LoRA strength to 1 when scale is omitted', () => {
    const workflow = buildRunnerWorkflowFromRequest(
      baseRequest({
        loras: [{ filename: 'civitai-3118200.safetensors' }],
      }),
      fixedRandomSeed,
    )
    expect(workflow['lora-0'].inputs.strength_model).toBe(1)
  })

  it('throws RunnerUnknownCheckpointError for an unrecognized checkpoint id', () => {
    expect(() =>
      buildRunnerWorkflowFromRequest(
        baseRequest({ externalModelId: 'not-a-real-checkpoint' }),
        fixedRandomSeed,
      ),
    ).toThrow(RunnerUnknownCheckpointError)
  })

  it('forwards referenceImageName + denoise into an img2img workflow', () => {
    const workflow = buildRunnerWorkflowFromRequest(
      baseRequest({ referenceImageName: 'reference.png', denoise: 0.3 }),
      fixedRandomSeed,
    )

    expect(workflow['load-image'].inputs.image).toBe('reference.png')
    expect(workflow['vae-encode']).toBeDefined()
    expect(workflow.latent).toBeUndefined()
    expect(workflow.sampler.inputs.denoise).toBe(0.3)
    expect(workflow.sampler.inputs.latent_image).toEqual(['vae-encode', 0])
  })

  it('stays txt2img (EmptyLatentImage) when no reference image is given', () => {
    const workflow = buildRunnerWorkflowFromRequest(
      baseRequest(),
      fixedRandomSeed,
    )
    expect(workflow.latent.class_type).toBe('EmptyLatentImage')
    expect(workflow['load-image']).toBeUndefined()
    expect(workflow.sampler.inputs.denoise).toBe(1.0)
  })

  it('v3 T1: checkpointOverrideFilename overrides the baked checkpoint (any externalModelId) + uses SDXL override defaults', () => {
    const workflow = buildRunnerWorkflowFromRequest(
      baseRequest({
        // Bogus baked id — the override must bypass the manifest lookup, not throw.
        externalModelId: 'not-a-baked-checkpoint',
        checkpointOverrideFilename: 'civitai-ckpt-597138.safetensors',
      }),
      fixedRandomSeed,
    )

    expect(workflow.checkpoint.inputs.ckpt_name).toBe(
      'civitai-ckpt-597138.safetensors',
    )
    // Override defaults, not WAI's manifest CFG 6.
    expect(workflow.sampler.inputs.sampler_name).toBe('euler_ancestral')
    expect(workflow.sampler.inputs.scheduler).toBe('normal')
    expect(workflow.sampler.inputs.cfg).toBe(7.5)
    expect(workflow['model-sampling']).toBeUndefined()
  })

  // StarSigilArt 来源图（ChenkinNoob-XL Rectified-Flow）按 eps 采样出了一团青色噪点。
  it('Rectified-Flow override: ModelSamplingSD3 wraps the LoRA chain and both samplers read it', () => {
    const workflow = buildRunnerWorkflowFromRequest(
      baseRequest({
        externalModelId: 'not-a-baked-checkpoint',
        checkpointOverrideFilename: 'civitai-ckpt-2753273.safetensors',
        checkpointOverridePredictionType: 'flow',
        loras: [{ filename: 'civitai-2793270.safetensors', scale: 1 }],
        hires: { width: 1536, height: 1536, denoise: 0.4 },
      }),
      fixedRandomSeed,
    )

    expect(workflow['model-sampling']).toEqual({
      class_type: 'ModelSamplingSD3',
      inputs: { model: ['lora-0', 0], shift: 3 },
    })
    expect(workflow.sampler.inputs.model).toEqual(['model-sampling', 0])
    expect(workflow['hires-sampler'].inputs.model).toEqual([
      'model-sampling',
      0,
    ])
    // 作者推荐区间（CFG 3–6），不是通用覆盖档的 7.5。
    expect(workflow.sampler.inputs.sampler_name).toBe('euler')
    expect(workflow.sampler.inputs.cfg).toBe(5)
    expect(workflow.sampler.inputs.steps).toBe(28)
  })

  it('v-pred override: ModelSamplingDiscrete v_prediction + zsnr; recipe sampling still wins', () => {
    const workflow = buildRunnerWorkflowFromRequest(
      baseRequest({
        externalModelId: 'not-a-baked-checkpoint',
        checkpointOverrideFilename: 'civitai-ckpt-2546750.safetensors',
        checkpointOverridePredictionType: 'v_prediction',
        sampler: 'euler_ancestral',
        cfg: 4,
        steps: 30,
      }),
      fixedRandomSeed,
    )

    expect(workflow['model-sampling']).toEqual({
      class_type: 'ModelSamplingDiscrete',
      inputs: {
        model: ['checkpoint', 0],
        sampling: 'v_prediction',
        zsnr: true,
      },
    })
    expect(workflow.sampler.inputs.model).toEqual(['model-sampling', 0])
    expect(workflow.sampler.inputs.sampler_name).toBe('euler_ancestral')
    expect(workflow.sampler.inputs.cfg).toBe(4)
    expect(workflow.sampler.inputs.steps).toBe(30)
  })

  it('ignores a prediction type without an override checkpoint (pre-baked slots are eps)', () => {
    const workflow = buildRunnerWorkflowFromRequest(
      baseRequest({ checkpointOverridePredictionType: 'flow' }),
      fixedRandomSeed,
    )
    expect(workflow['model-sampling']).toBeUndefined()
    expect(workflow.sampler.inputs.model).toEqual(['checkpoint', 0])
  })

  it("uses the recipe's clipSkip over the checkpoint's own (CLIPSetLastLayer stays in the graph)", () => {
    const fromRecipe = buildRunnerWorkflowFromRequest(
      baseRequest({ clipSkip: 1 }),
      fixedRandomSeed,
    )
    expect(fromRecipe['clip-skip'].inputs.stop_at_clip_layer).toBe(-1)

    const overridden = buildRunnerWorkflowFromRequest(
      baseRequest({
        externalModelId: 'not-a-baked-checkpoint',
        checkpointOverrideFilename: 'civitai-ckpt-597138.safetensors',
        clipSkip: 3,
      }),
      fixedRandomSeed,
    )
    expect(overridden['clip-skip'].inputs.stop_at_clip_layer).toBe(-3)

    // No recipe value → the checkpoint's own (WAI = 2).
    const fallback = buildRunnerWorkflowFromRequest(
      baseRequest(),
      fixedRandomSeed,
    )
    expect(fallback['clip-skip'].inputs.stop_at_clip_layer).toBe(-2)
  })

  it('reads Pony defaults off the shared checkpoint table (author: Euler a · 25 steps · clip skip 2)', () => {
    const workflow = buildRunnerWorkflowFromRequest(
      baseRequest({ externalModelId: 'ponyDiffusionV6XL' }),
      fixedRandomSeed,
    )
    expect(workflow.sampler.inputs.sampler_name).toBe('euler_ancestral')
    expect(workflow.sampler.inputs.scheduler).toBe('normal')
    expect(workflow.sampler.inputs.steps).toBe(25)
    expect(workflow['clip-skip'].inputs.stop_at_clip_layer).toBe(-2)
  })

  it('SDXL override that names a manifest entry borrows its defaults (RIN Flanime downloaded on demand)', () => {
    const workflow = buildRunnerWorkflowFromRequest(
      baseRequest({
        externalModelId: 'rinFlanimeIllustrious_v50',
        checkpointOverrideFilename: 'civitai-ckpt-3262295.safetensors',
        checkpointOverrideDefaultsId: 'rinFlanimeIllustrious_v50',
      }),
      fixedRandomSeed,
    )

    expect(workflow.checkpoint.inputs.ckpt_name).toBe(
      'civitai-ckpt-3262295.safetensors',
    )
    expect(workflow.sampler.inputs.sampler_name).toBe('euler_ancestral')
    expect(workflow.sampler.inputs.steps).toBe(25)
    expect(workflow.sampler.inputs.cfg).toBe(7)
  })

  describe('v4 Anima DiT dispatch (architecture: "anima")', () => {
    it('builds the DiT graph (evidence UNET loader + Qwen CLIP/VAE + ModelSamplingAuraFlow), not CheckpointLoaderSimple', () => {
      const workflow = buildRunnerWorkflowFromRequest(
        baseRequest({
          architecture: 'anima',
          externalModelId: 'animaBase_v10',
        }),
        fixedRandomSeed,
      )
      // DiT loaders present, SDXL nodes absent.
      expect(workflow.unet.class_type).toBe('PixelVaultUNETLoader')
      expect(workflow.unet.inputs.unet_name).toBe('anima-base-v1.0.safetensors')
      expect(workflow['save-image'].class_type).toBe('PixelVaultSaveImage')
      expect(workflow['clip-loader'].class_type).toBe('CLIPLoader')
      expect(workflow['clip-loader'].inputs.clip_name).toBe(
        'qwen_3_06b_base.safetensors',
      )
      expect(workflow['clip-loader'].inputs.type).toBe('stable_diffusion')
      expect(workflow['vae-loader'].inputs.vae_name).toBe(
        'qwen_image_vae.safetensors',
      )
      expect(workflow['model-sampling'].class_type).toBe(
        'ModelSamplingAuraFlow',
      )
      expect(workflow['model-sampling'].inputs.shift).toBe(3.0)
      expect(workflow.checkpoint).toBeUndefined()
      expect(workflow['clip-skip']).toBeUndefined()
      // Anima sampler defaults from the manifest entry.
      expect(workflow.sampler.inputs.sampler_name).toBe('er_sde')
      expect(workflow.sampler.inputs.scheduler).toBe('simple')
      expect(workflow.sampler.inputs.cfg).toBe(4)
    })

    it('supports pure Anima Base generation with an empty LoRA list', () => {
      const workflow = buildRunnerWorkflowFromRequest(
        baseRequest({
          architecture: 'anima',
          externalModelId: 'animaBase_v10',
          loras: [],
        }),
        fixedRandomSeed,
      )

      expect(workflow['lora-0']).toBeUndefined()
      expect(workflow['model-sampling'].inputs.model).toEqual(['unet', 0])
      // No LoRA: the save node reads load evidence straight from the UNET loader.
      expect(workflow['save-image'].inputs.audit).toEqual(['unet', 1])
      expect(workflow.sampler.inputs.model).toEqual(['model-sampling', 0])
    })

    it('applies 4x-AnimeSharp after Anima VAE decode when requested', () => {
      const workflow = buildRunnerWorkflowFromRequest(
        baseRequest({
          architecture: 'anima',
          externalModelId: 'animaBase_v10',
          upscalerModelFilename: '4x-AnimeSharp.pth',
        }),
        fixedRandomSeed,
      )

      expect(workflow['upscale-model'].inputs.model_name).toBe(
        '4x-AnimeSharp.pth',
      )
      expect(workflow['upscale-image'].inputs.image).toEqual(['vae-decode', 0])
      expect(workflow['save-image'].inputs.images).toEqual(['upscale-image', 0])
    })

    it('T1 override: downloaded Anima checkpoint feeds UNETLoader + Anima override sampler', () => {
      const workflow = buildRunnerWorkflowFromRequest(
        baseRequest({
          architecture: 'anima',
          externalModelId: 'animaBase_v10',
          checkpointOverrideFilename: 'civitai-ckpt-3108589.safetensors',
        }),
        fixedRandomSeed,
      )
      expect(workflow.unet.inputs.unet_name).toBe(
        'civitai-ckpt-3108589.safetensors',
      )
      expect(workflow.sampler.inputs.sampler_name).toBe('er_sde')
      expect(workflow.sampler.inputs.steps).toBe(30)
      expect(workflow.sampler.inputs.cfg).toBe(4)
    })

    it('Anima Turbo uses its own distilled defaults (euler · simple · 10 steps · CFG 1)', () => {
      const workflow = buildRunnerWorkflowFromRequest(
        baseRequest({
          architecture: 'anima',
          externalModelId: 'animaTurbo_v11',
        }),
        fixedRandomSeed,
      )
      expect(workflow.unet.inputs.unet_name).toBe(
        'anima-turbo-v1.1.safetensors',
      )
      expect(workflow.sampler.inputs).toMatchObject({
        sampler_name: 'euler',
        scheduler: 'simple',
        steps: 10,
        cfg: 1,
      })
      expect(workflow['model-sampling'].inputs.shift).toBe(3.0)
    })

    it('user-set steps / CFG / sampler beat the checkpoint defaults', () => {
      const workflow = buildRunnerWorkflowFromRequest(
        baseRequest({
          architecture: 'anima',
          externalModelId: 'animaTurbo_v11',
          steps: 14,
          cfg: 1.5,
          sampler: 'er_sde',
        }),
        fixedRandomSeed,
      )
      expect(workflow.sampler.inputs).toMatchObject({
        sampler_name: 'er_sde',
        steps: 14,
        cfg: 1.5,
      })
    })

    it('a source turbo checkpoint borrows the Turbo defaults', () => {
      const workflow = buildRunnerWorkflowFromRequest(
        baseRequest({
          architecture: 'anima',
          externalModelId: 'animaBase_v10',
          checkpointOverrideFilename: 'civitai-ckpt-3263843.safetensors',
          checkpointOverrideDefaultsId: 'animaTurbo_v11',
        }),
        fixedRandomSeed,
      )
      expect(workflow.unet.inputs.unet_name).toBe(
        'civitai-ckpt-3263843.safetensors',
      )
      expect(workflow.sampler.inputs).toMatchObject({
        sampler_name: 'euler',
        scheduler: 'simple',
        steps: 10,
        cfg: 1,
      })
    })

    it('keeps the encoded empty negative on Anima (its authored workflow encodes one)', () => {
      const workflow = buildRunnerWorkflowFromRequest(
        baseRequest({
          architecture: 'anima',
          externalModelId: 'animaBase_v10',
        }),
        fixedRandomSeed,
      )
      expect(workflow['negative-prompt']).toEqual({
        class_type: 'CLIPTextEncode',
        inputs: { clip: ['clip-loader', 0], text: '' },
      })
      expect(workflow.latent.class_type).toBe('EmptyLatentImage')
    })

    it('chains the Anima LoRA model-only (no clip strength) and threads load evidence', () => {
      const workflow = buildRunnerWorkflowFromRequest(
        baseRequest({
          architecture: 'anima',
          externalModelId: 'animaBase_v10',
          loras: [{ filename: 'civitai-3076650.safetensors', scale: 0.6 }],
        }),
        fixedRandomSeed,
      )
      expect(workflow['lora-0'].class_type).toBe(
        'PixelVaultLoraLoaderModelOnly',
      )
      expect(workflow['lora-0'].inputs.audit).toEqual(['unet', 1])
      expect(workflow['save-image'].inputs.audit).toEqual(['lora-0', 1])
      expect(workflow['lora-0'].inputs.lora_name).toBe(
        'civitai-3076650.safetensors',
      )
      expect(workflow['lora-0'].inputs.strength_model).toBe(0.6)
      expect(workflow['lora-0'].inputs.strength_clip).toBeUndefined()
      // ModelSamplingAuraFlow wraps the LoRA-patched model.
      expect(workflow['model-sampling'].inputs.model).toEqual(['lora-0', 0])
    })
  })
})

describe('Z-Image Turbo dispatch (architecture: "zimage")', () => {
  it('mirrors the official Comfy-Org template: lumina2 CLIP, ae VAE, SD3 latent, zeroed negative', () => {
    const workflow = buildRunnerWorkflowFromRequest(
      baseRequest({
        architecture: 'zimage',
        externalModelId: 'zImageTurbo_bf16',
      }),
      fixedRandomSeed,
    )
    expect(workflow.unet.class_type).toBe('PixelVaultUNETLoader')
    expect(workflow.unet.inputs.unet_name).toBe(
      'z_image_turbo_bf16.safetensors',
    )
    expect(workflow['clip-loader'].inputs).toMatchObject({
      clip_name: 'qwen_3_4b.safetensors',
      type: 'lumina2',
    })
    expect(workflow['vae-loader'].inputs.vae_name).toBe('ae.safetensors')
    expect(workflow.latent.class_type).toBe('EmptySD3LatentImage')
    expect(workflow['model-sampling'].inputs.shift).toBe(3.0)
    expect(workflow['negative-prompt']).toEqual({
      class_type: 'ConditioningZeroOut',
      inputs: { conditioning: ['positive-prompt', 0] },
    })
    // Sampling from the manifest: res_multistep · simple · 9 steps (owner) · CFG 1.
    expect(workflow.sampler.inputs).toMatchObject({
      sampler_name: 'res_multistep',
      scheduler: 'simple',
      steps: 9,
      cfg: 1,
    })
  })

  it('encodes a written negative (sent only when CFG is above 1)', () => {
    const workflow = buildRunnerWorkflowFromRequest(
      baseRequest({
        architecture: 'zimage',
        externalModelId: 'zImageTurbo_bf16',
        negativePrompt: 'blurry',
        cfg: 3,
      }),
      fixedRandomSeed,
    )
    expect(workflow['negative-prompt']).toEqual({
      class_type: 'CLIPTextEncode',
      inputs: { clip: ['clip-loader', 0], text: 'blurry' },
    })
    expect(workflow.sampler.inputs.cfg).toBe(3)
  })

  it('mounts Z-Image LoRAs model-only and threads load evidence', () => {
    const workflow = buildRunnerWorkflowFromRequest(
      baseRequest({
        architecture: 'zimage',
        externalModelId: 'zImageTurbo_bf16',
        loras: [{ filename: 'civitai-2500000.safetensors', scale: 0.8 }],
      }),
      fixedRandomSeed,
    )
    expect(workflow['lora-0'].class_type).toBe('PixelVaultLoraLoaderModelOnly')
    expect(workflow['lora-0'].inputs.strength_model).toBe(0.8)
    expect(workflow['save-image'].inputs.audit).toEqual(['lora-0', 1])
  })

  it('refuses explicit latent hires on Z-Image while supporting pixel hires + FaceDetailer', () => {
    expect(() =>
      buildRunnerWorkflowFromRequest(
        baseRequest({
          architecture: 'zimage',
          externalModelId: 'zImageTurbo_bf16',
          hires: { width: 1536, height: 1536, denoise: 0.4, mode: 'latent' },
        }),
        fixedRandomSeed,
      ),
    ).toThrow(/SDXL/)

    const workflow = buildRunnerWorkflowFromRequest(
      baseRequest({
        architecture: 'zimage',
        externalModelId: 'zImageTurbo_bf16',
        hires: { width: 1536, height: 1536, denoise: 0.35, mode: 'pixel' },
        faceDetailer: {
          denoise: 0.35,
          guideSize: 768,
          maxFaces: 4,
          mode: 'auto',
          animeModel: 'anime_face_detect_v1.4_s.onnx',
          photoModel: 'face_detection_yunet_2023mar.onnx',
        },
      }),
      fixedRandomSeed,
    )
    expect(workflow['face-detailer']).toMatchObject({
      class_type: 'PixelVaultFaceDetailer',
      inputs: {
        image: ['hires-vae-decode', 0],
        guide_size: 768,
        denoise: 0.35,
      },
    })
    expect(workflow['save-image'].inputs.images).toEqual(['face-detailer', 0])
  })
})

describe('Krea 2 Turbo dispatch (architecture: "krea2")', () => {
  it('mirrors the official Comfy-Org template: krea2 CLIP, shared Qwen VAE, no AuraFlow shift, zeroed negative', () => {
    const workflow = buildRunnerWorkflowFromRequest(
      baseRequest({
        architecture: 'krea2',
        externalModelId: 'krea2Turbo_fp8',
        loras: [{ filename: 'civitai-3000000.safetensors', scale: 0.8 }],
      }),
      fixedRandomSeed,
    )
    expect(workflow.unet.inputs.unet_name).toBe(
      'krea2_turbo_fp8_scaled.safetensors',
    )
    expect(workflow['clip-loader'].inputs).toMatchObject({
      clip_name: 'qwen3vl_4b_fp8_scaled.safetensors',
      type: 'krea2',
    })
    expect(workflow['vae-loader'].inputs.vae_name).toBe(
      'qwen_image_vae.safetensors',
    )
    expect(workflow.latent.class_type).toBe('EmptyLatentImage')
    // The template has no ModelSamplingAuraFlow: the sampler reads the LoRA chain.
    expect(workflow['model-sampling']).toBeUndefined()
    expect(workflow.sampler.inputs.model).toEqual(['lora-0', 0])
    expect(workflow['negative-prompt'].class_type).toBe('ConditioningZeroOut')
    expect(workflow.sampler.inputs).toMatchObject({
      sampler_name: 'euler',
      scheduler: 'simple',
      steps: 8,
      cfg: 1,
    })
  })
})

describe('MOSS Image SFT dispatch (architecture: "moss")', () => {
  it('mirrors the official Comfy-Org template: moss_image CLIP, FLUX.2 small VAE, EmptyFlux2LatentImage, SLG layer 22', () => {
    const workflow = buildRunnerWorkflowFromRequest(
      baseRequest({
        architecture: 'moss',
        externalModelId: 'mossImageSft_bf16',
        negativePrompt: 'worst quality',
        loras: [{ filename: 'civitai-4000000.safetensors', scale: 0.75 }],
      }),
      fixedRandomSeed,
    )
    expect(workflow.unet.inputs.unet_name).toBe(
      'moss_image_sft_bf16.safetensors',
    )
    expect(workflow['clip-loader'].inputs).toMatchObject({
      clip_name: 'qwen3.5_9b_int8_convrot.safetensors',
      type: 'moss_image',
    })
    expect(workflow['vae-loader'].inputs.vae_name).toBe(
      'flux2-vae_small.safetensors',
    )
    expect(workflow.latent.class_type).toBe('EmptyFlux2LatentImage')
    expect(workflow['model-sampling']).toBeUndefined()
    expect(workflow['skip-layer-guidance']).toEqual({
      class_type: 'SkipLayerGuidanceDiTSimple',
      inputs: {
        model: ['lora-0', 0],
        double_layers: '',
        single_layers: '22',
        start_percent: 0,
        end_percent: 0.5,
      },
    })
    expect(workflow.sampler.inputs.model).toEqual(['skip-layer-guidance', 0])
    expect(workflow['negative-prompt']).toEqual({
      class_type: 'CLIPTextEncode',
      inputs: { clip: ['clip-loader', 0], text: 'worst quality' },
    })
    expect(workflow.sampler.inputs).toMatchObject({
      sampler_name: 'er_sde',
      scheduler: 'simple',
      steps: 25,
      cfg: 2.5,
    })
    expect(workflow['save-image'].inputs.audit).toEqual(['lora-0', 1])
  })
})
