import 'server-only'

import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from 'crypto'

const ALGORITHM = 'aes-256-gcm'

/** 密文前缀：是哪一版密钥加密的。没有前缀的旧密文就是这一版。 */
const KEY_VERSION = 'v1'

/**
 * 这一版只认前缀、还不写：本地和线上共用一个库，线上的旧代码读不了带前缀的密文，
 * 回滚之后也一样。等能读前缀的代码在线上站稳了，下一次上线再改成 true。
 */
const WRITE_KEY_VERSION = false

function getEncryptionKey(): Buffer {
  const secret = process.env.API_KEY_ENCRYPTION_SECRET
  if (!secret) {
    throw new Error('API_KEY_ENCRYPTION_SECRET environment variable is not set')
  }
  const keyBuffer = Buffer.from(secret, 'hex')
  if (keyBuffer.length !== 32) {
    throw new Error(
      'API_KEY_ENCRYPTION_SECRET must be a 32-byte hex string (64 hex chars)',
    )
  }
  return keyBuffer
}

/**
 * Encrypt a plaintext string using AES-256-GCM.
 * Returns "iv:authTag:ciphertext" (hex-encoded); a leading "v1:" is accepted on read.
 */
export function encryptApiKey(plaintext: string): string {
  const key = getEncryptionKey()
  const iv = randomBytes(12)
  const cipher = createCipheriv(ALGORITHM, key, iv)

  const encrypted = Buffer.concat([
    cipher.update(plaintext, 'utf8'),
    cipher.final(),
  ])
  const authTag = cipher.getAuthTag()

  return [
    ...(WRITE_KEY_VERSION ? [KEY_VERSION] : []),
    iv.toString('hex'),
    authTag.toString('hex'),
    encrypted.toString('hex'),
  ].join(':')
}

/**
 * Decrypt a string produced by encryptApiKey.
 */
export function decryptApiKey(encrypted: string): string {
  const key = getEncryptionKey()
  const parts = encrypted.split(':')
  if (parts[0] === KEY_VERSION) parts.shift()
  if (parts.length !== 3) {
    throw new Error('Invalid encrypted key format')
  }
  const [ivHex, authTagHex, ciphertextHex] = parts
  const iv = Buffer.from(ivHex, 'hex')
  const authTag = Buffer.from(authTagHex, 'hex')
  const ciphertext = Buffer.from(ciphertextHex, 'hex')

  const decipher = createDecipheriv(ALGORITHM, key, iv)
  decipher.setAuthTag(authTag)

  const decrypted = Buffer.concat([
    decipher.update(ciphertext),
    decipher.final(),
  ])
  return decrypted.toString('utf8')
}

/** 签名用的子密钥：按用途从主密钥派生，一种用途签的，别的用途验不过。 */
function hmacFor(purpose: string, text: string): Buffer {
  const key = Buffer.from(
    hkdfSync('sha256', getEncryptionKey(), '', purpose, 32),
  )
  return createHmac('sha256', key).update(text).digest()
}

/** 给发出去、以后要原样收回的短码签名（MCP 撤销码）。 */
export function signText(purpose: string, text: string): string {
  return hmacFor(purpose, text).toString('base64url')
}

export function verifyTextSignature(
  purpose: string,
  text: string,
  signature: string,
): boolean {
  const given = Buffer.from(signature, 'base64url')
  const expected = hmacFor(purpose, text)
  return given.length === expected.length && timingSafeEqual(given, expected)
}
