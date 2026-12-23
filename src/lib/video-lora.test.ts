import { describe, it, expect } from 'vitest'
import {
  editVideoLoras,
  videoLoraInputs,
  describeVideoLoras,
} from './video-lora'

const rain = {
  name: 'Rain',
  url: 'https://cdn.test/rain.safetensors',
  scale: 0.75,
}
const light = { name: 'Light', url: 'https://cdn.test/light.safetensors' }

describe('H3 LoRA 分轮', () => {
  it('替换只动一轮，保留原权重和另一轮，移除不会误删另一轮', () => {
    expect(
      editVideoLoras([rain], {
        action: 'replace',
        asset: light,
        index: 0,
        pass: 'pass2',
      }),
    ).toEqual({
      ok: true,
      items: [
        { ...rain, pass: 'pass1' },
        { ...light, scale: 0.75, pass: 'pass2' },
      ],
    })
    expect(
      editVideoLoras([rain], { action: 'remove', index: 0, pass: 'pass1' }),
    ).toEqual({ ok: true, items: [{ ...rain, pass: 'pass2' }] })
  })
  it('同一文件不同轮次允许独立调权，保留 0，提示中不出现地址', () => {
    const result = editVideoLoras([rain], {
      action: 'weight',
      index: 0,
      pass: 'pass1',
      weight: 0,
    })
    if (!result.ok) throw new Error(result.reason)
    expect(videoLoraInputs(result.items)).toEqual([
      { url: rain.url, scale: 0, pass: 'pass1' },
      { url: rain.url, scale: 0.75, pass: 'pass2' },
    ])
    expect(describeVideoLoras(result.items)).toBe(
      'Rain [pass1] ×0, Rain [pass2] ×0.75',
    )
    expect(
      editVideoLoras(result.items, { action: 'scope', index: 0, pass: 'both' }),
    ).toEqual({ ok: false, reason: 'duplicate' })
    expect(
      editVideoLoras(result.items, {
        action: 'weight',
        index: 1,
        weight: 2.01,
      }),
    ).toEqual({ ok: false, reason: 'weight' })
    expect(
      editVideoLoras(result.items, {
        action: 'remove',
        index: 0,
        pass: 'pass2',
      }),
    ).toEqual({ ok: false, reason: 'missing' })
  })
  it('满四条不能再拆分，拒绝时不改原栈，原位替换仍可用', () => {
    const full = [rain, ...['a', 'b', 'c'].map((url) => ({ url }))]
    const before = structuredClone(full)
    expect(
      editVideoLoras(full, {
        action: 'replace',
        index: 0,
        asset: light,
        pass: 'pass1',
      }),
    ).toEqual({ ok: false, reason: 'limit' })
    expect(
      editVideoLoras(full, { action: 'replace', index: 0, asset: light }),
    ).toMatchObject({ ok: true })
    expect(full).toEqual(before)
  })
})
