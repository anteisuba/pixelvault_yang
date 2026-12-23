import { describe, it, expect } from 'vitest'

import { PROMPT_TEXT_GUARD_MAX_CHARS } from '@/constants/config'
import { AdvancedParamsSchema, CivitaiImageRecipeSchema } from '@/types'

describe('Latent hires parameter contracts', () => {
  it('preserves explicit second-pass parameters', () => {
    const runnerHires = { scale: 1.45, denoise: 0.45, steps: 20, cfg: 6 }
    expect(AdvancedParamsSchema.parse({ runnerHires }).runnerHires).toEqual(
      runnerHires,
    )
    expect(AdvancedParamsSchema.parse({}).runnerHires).toBeUndefined()
  })

  it.each([
    { scale: 1, denoise: 0.45 },
    { scale: 5, denoise: 0.45 },
    { scale: 1.45, denoise: 0 },
    { scale: 1.45, denoise: 1.1 },
    { scale: 1.45, denoise: 0.45, steps: 0 },
    { scale: 1.45, denoise: 0.45, steps: 1.5 },
    { scale: 1.45, denoise: 0.45, cfg: 31 },
  ])('rejects invalid execution hires parameters %j', (runnerHires) => {
    expect(AdvancedParamsSchema.safeParse({ runnerHires }).success).toBe(false)
  })

  it('accepts source hiresSteps zero as metadata for inheriting first-pass steps', () => {
    const recipe = CivitaiImageRecipeSchema.parse({
      imageUrl: 'https://cdn.test/source.png',
      source: 'model_version_image',
      prompt: '(portrait:1.1), Sue',
      hiresUpscale: 1.45,
      hiresUpscaler: 'Latent',
      denoisingStrength: 0.45,
      hiresSteps: 0,
      hiresCfgScale: 7,
    })
    expect(recipe.hiresSteps).toBe(0)
    expect(recipe.hiresCfgScale).toBe(7)
  })
})

describe('AdvancedParamsSchema', () => {
  it.each(['xhigh', 'max'])('accepts GPT Image 2.5 quality %s', (quality) => {
    const result = AdvancedParamsSchema.safeParse({ quality })
    expect(result.success && result.data.quality).toBe(quality)
  })

  it('rejects unknown quality levels', () => {
    expect(AdvancedParamsSchema.safeParse({ quality: 'ultra' }).success).toBe(
      false,
    )
  })

  it('accepts empty object', () => {
    const result = AdvancedParamsSchema.safeParse({})
    expect(result.success).toBe(true)
  })

  it('accepts all valid fields', () => {
    const result = AdvancedParamsSchema.safeParse({
      negativePrompt: 'blurry, low quality',
      guidanceScale: 7.5,
      steps: 30,
      seed: 42,
      referenceStrength: 0.7,
      quality: 'high',
      resolution: '2K',
      background: 'transparent',
      style: 'vivid',
    })
    expect(result.success).toBe(true)
    expect(result.data).toEqual({
      negativePrompt: 'blurry, low quality',
      guidanceScale: 7.5,
      steps: 30,
      seed: 42,
      referenceStrength: 0.7,
      quality: 'high',
      resolution: '2K',
      background: 'transparent',
      style: 'vivid',
    })
  })

  it('accepts each valid resolution tier', () => {
    for (const resolution of ['auto', '1K', '2K', '4K'] as const) {
      const result = AdvancedParamsSchema.safeParse({ resolution })
      expect(result.success).toBe(true)
      expect(result.data?.resolution).toBe(resolution)
    }
  })

  it('rejects an invalid resolution value', () => {
    const result = AdvancedParamsSchema.safeParse({ resolution: '8K' })
    expect(result.success).toBe(false)
  })

  it('accepts partial fields', () => {
    const result = AdvancedParamsSchema.safeParse({
      guidanceScale: 5,
      seed: 100,
    })
    expect(result.success).toBe(true)
    expect(result.data?.guidanceScale).toBe(5)
    expect(result.data?.seed).toBe(100)
    expect(result.data?.negativePrompt).toBeUndefined()
  })

  it('accepts only the allowlisted Runner upscaler', () => {
    expect(
      AdvancedParamsSchema.safeParse({ runnerUpscaler: '4x-AnimeSharp' })
        .success,
    ).toBe(true)
    expect(
      AdvancedParamsSchema.safeParse({ runnerUpscaler: 'arbitrary.pth' })
        .success,
    ).toBe(false)
  })

  it('rejects guidanceScale out of range', () => {
    const result = AdvancedParamsSchema.safeParse({ guidanceScale: 999 })
    expect(result.success).toBe(false)
  })

  it('rejects negative guidanceScale', () => {
    const result = AdvancedParamsSchema.safeParse({ guidanceScale: -1 })
    expect(result.success).toBe(false)
  })

  it('rejects steps out of range', () => {
    const result = AdvancedParamsSchema.safeParse({ steps: 0 })
    expect(result.success).toBe(false)
    const result2 = AdvancedParamsSchema.safeParse({ steps: 200 })
    expect(result2.success).toBe(false)
  })

  it('rejects non-integer steps', () => {
    const result = AdvancedParamsSchema.safeParse({ steps: 10.5 })
    expect(result.success).toBe(false)
  })

  it('rejects referenceStrength out of range', () => {
    const below = AdvancedParamsSchema.safeParse({ referenceStrength: 0 })
    expect(below.success).toBe(false)
    const above = AdvancedParamsSchema.safeParse({ referenceStrength: 1.0 })
    expect(above.success).toBe(false)
  })

  it('accepts referenceStrength at boundary values', () => {
    const min = AdvancedParamsSchema.safeParse({ referenceStrength: 0.01 })
    expect(min.success).toBe(true)
    const max = AdvancedParamsSchema.safeParse({ referenceStrength: 0.99 })
    expect(max.success).toBe(true)
  })

  it('rejects seed out of range', () => {
    const result = AdvancedParamsSchema.safeParse({ seed: -2 })
    expect(result.success).toBe(false)
    const result2 = AdvancedParamsSchema.safeParse({ seed: 4294967296 })
    expect(result2.success).toBe(false)
  })

  it('accepts seed value of -1 (random)', () => {
    const result = AdvancedParamsSchema.safeParse({ seed: -1 })
    expect(result.success).toBe(true)
  })

  it('negativePrompt has no product cap — only the abuse guard', () => {
    // owner 2026-09-27：原来的 2000 是我们自己定的数，删了。
    expect(
      AdvancedParamsSchema.safeParse({ negativePrompt: 'x'.repeat(2001) })
        .success,
    ).toBe(true)
    expect(
      AdvancedParamsSchema.safeParse({
        negativePrompt: 'x'.repeat(PROMPT_TEXT_GUARD_MAX_CHARS + 1),
      }).success,
    ).toBe(false)
  })
})

describe('OpenAI input fidelity', () => {
  // OpenAI 拒收 `input_fidelity`（2.5 Flare 生产 400，2026-10-08）：卡上存着的
  // 旧值在 schema 这一层被剥掉，⛔ 不能再一路送到 provider。
  it('strips a stored input fidelity instead of sending it on', () => {
    expect(AdvancedParamsSchema.parse({ inputFidelity: 'high' })).toEqual({})
  })

  it('服务端给 Runner 补的下载规格不收客户端的', () => {
    const url = 'https://example.com/weights.safetensors'
    expect(
      AdvancedParamsSchema.parse({
        steps: 20,
        runnerLoras: [
          { filename: 'a.safetensors', downloadUrl: url, scale: 1 },
        ],
        runnerCheckpoint: { filename: 'b.safetensors', downloadUrl: url },
        runnerCheckpointApproximate: true,
        runnerOutputUploadUrl: url,
      }),
    ).toEqual({ steps: 20 })
  })
})

describe('VolcEngine layer decomposition contract', () => {
  it('accepts the documented boolean switch', () => {
    expect(
      AdvancedParamsSchema.parse({ layerDecomposition: true })
        .layerDecomposition,
    ).toBe(true)
  })

  // 不设 = 不发这个字段；provider 自己的默认就是 false。
  it('leaves the field undefined when nobody set it', () => {
    expect(AdvancedParamsSchema.parse({}).layerDecomposition).toBeUndefined()
  })

  it.each(['true', 1, 'auto'])('rejects %j', (layerDecomposition) => {
    expect(AdvancedParamsSchema.safeParse({ layerDecomposition }).success).toBe(
      false,
    )
  })
})
