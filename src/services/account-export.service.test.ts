/** 导出我的数据：每张按人存的表都表过态；夹在 JSON 列里的内部键不出去。 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  PROFILE_MODELS,
  SECTIONS,
  toExportJson,
  WITHHELD_MODELS,
} from './account-export.service'

describe('account export', () => {
  it('every table that belongs to a person is exported or withheld on purpose', () => {
    const schema = readFileSync(
      join(process.cwd(), 'prisma', 'schema.prisma'),
      'utf8',
    )
    const personal = [...schema.matchAll(/^model (\w+) \{([\s\S]*?)^\}/gm)]
      .filter(([, , body]) => /^\s+(?:userId|followerId)\s+String/m.test(body))
      .map(([, name]) => name)
    const decided = [
      ...PROFILE_MODELS,
      ...Object.values(SECTIONS).map((section) => section.model),
      ...Object.keys(WITHHELD_MODELS),
    ]

    expect(personal).toContain('Generation')
    expect(decided.sort()).toEqual(personal.sort())
  })

  it('drops key ids, storage paths and provider ids at any depth', () => {
    const json = toExportJson({
      seed: BigInt('9007199254740993'),
      settings: {
        steps: 20,
        apiKeyId: 'key_1',
        referenceAudioStorageKey: 'voices/a.mp3',
        shots: [{ url: 'https://cdn.test/a.png', storageKey: 'a.png' }],
        modelR2Key: '3d/a.glb',
        providerJobId: 'job_1',
      },
    })

    expect(JSON.parse(json)).toEqual({
      seed: '9007199254740993',
      settings: { steps: 20, shots: [{ url: 'https://cdn.test/a.png' }] },
    })
  })
})
