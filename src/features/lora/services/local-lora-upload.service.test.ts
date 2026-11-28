import { describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))

import { inferBaseModelFamily } from './lora-asset.service'

describe('inferBaseModelFamily', () => {
  it('classifies DiT, SDXL, SD1.5, and FLUX training base models accurately', () => {
    expect(inferBaseModelFamily('anima-base')).toBe('anima-dit')
    expect(inferBaseModelFamily('Anima')).toBe('anima-dit')
    expect(inferBaseModelFamily('anima-turbo-v1.1')).toBe('anima-dit')
    expect(inferBaseModelFamily('anima-pencil-xl')).toBe('sdxl')
    expect(inferBaseModelFamily('moss-image')).toBe('moss-image')
    expect(inferBaseModelFamily('Krea 2 Turbo')).toBe('krea2')
    expect(inferBaseModelFamily('ZImageTurbo')).toBe('z-image')
    expect(inferBaseModelFamily('Qwen-Image-2.1')).toBe('qwen')
    expect(inferBaseModelFamily('illustrious-v2')).toBe('illustrious')
    expect(inferBaseModelFamily('noobai-XL-Vpred-1.0')).toBe('illustrious')
    expect(inferBaseModelFamily('pony-v6')).toBe('pony')
    expect(inferBaseModelFamily('sd15')).toBe('sd15')
    expect(inferBaseModelFamily('flux-dev-fal')).toBe('flux')
  })

  it('preserves unrecognized base model names instead of mislabeling as flux', () => {
    expect(inferBaseModelFamily('CustomArch')).toBe('CustomArch')
  })
})
