import { createCipheriv } from 'node:crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))

import {
  decryptApiKey,
  encryptApiKey,
  signText,
  verifyTextSignature,
} from './crypto'

const SECRET = 'ab'.repeat(32)
const PLAIN = 'sk-test-not-a-real-key'

beforeEach(() => {
  vi.stubEnv('API_KEY_ENCRYPTION_SECRET', SECRET)
})

describe('encryptApiKey / decryptApiKey', () => {
  it('这一版还不写版本号（线上旧代码读不了），带版本号的照样读得出', () => {
    const encrypted = encryptApiKey(PLAIN)
    expect(encrypted.split(':')).toHaveLength(3)
    expect(decryptApiKey(encrypted)).toBe(PLAIN)
    expect(decryptApiKey(`v1:${encrypted}`)).toBe(PLAIN)
  })

  it('加版本号之前存下的密文照样读得出', () => {
    const iv = Buffer.alloc(12, 7)
    const cipher = createCipheriv('aes-256-gcm', Buffer.from(SECRET, 'hex'), iv)
    const body = Buffer.concat([cipher.update(PLAIN, 'utf8'), cipher.final()])
    const stored = [iv, cipher.getAuthTag(), body]
      .map((part) => part.toString('hex'))
      .join(':')

    expect(decryptApiKey(stored)).toBe(PLAIN)
  })

  it('不认识的版本直接报错', () => {
    expect(() => decryptApiKey(`v9:${encryptApiKey(PLAIN)}`)).toThrow(
      'Invalid encrypted key format',
    )
  })
})

describe('signText / verifyTextSignature', () => {
  it('内容、用途、签名有一样不对就不过', () => {
    const signature = signText('undo', 'content')
    expect(verifyTextSignature('undo', 'content', signature)).toBe(true)
    expect(verifyTextSignature('undo', 'other', signature)).toBe(false)
    expect(verifyTextSignature('else', 'content', signature)).toBe(false)
    expect(verifyTextSignature('undo', 'content', '')).toBe(false)
  })
})
