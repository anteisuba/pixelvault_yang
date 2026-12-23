import 'server-only'

import { promises as dns } from 'node:dns'
import { BlockList, isIP } from 'node:net'

/** IANA 特殊用途地址里不该从服务端访问的那些：内网、环回、链路本地、组播、保留段。 */
const BLOCKED_IPV4_SUBNETS: readonly (readonly [string, number])[] = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
]

const BLOCKED_IPV6_SUBNETS: readonly (readonly [string, number])[] = [
  ['::', 96],
  ['64:ff9b:1::', 48],
  ['2001::', 23],
  ['2002::', 16],
  ['fc00::', 7],
  ['fe80::', 10],
  ['fec0::', 10],
  ['ff00::', 8],
]

/** `64:ff9b::/96` 的后 32 位就是一个 IPv4（NAT64），按那个 IPv4 判，⛔ 整段拦：DNS64 网络里公网域名也解析成它。 */
const NAT64_PREFIX = '64:ff9b::'

/**
 * 交给 `net.BlockList` 比对而不是自己拆字符串：同一个地址有多种写法（`new URL()` 会把
 * `::ffff:127.0.0.1` 改写成 `::ffff:7f00:1`），它按二进制比，映射进 IPv6 的 IPv4 也认得。
 */
const BLOCKED_ADDRESSES = new BlockList()
for (const [net, prefix] of BLOCKED_IPV4_SUBNETS) {
  BLOCKED_ADDRESSES.addSubnet(net, prefix, 'ipv4')
  BLOCKED_ADDRESSES.addSubnet(`${NAT64_PREFIX}${net}`, 96 + prefix, 'ipv6')
}
for (const [net, prefix] of BLOCKED_IPV6_SUBNETS) {
  BLOCKED_ADDRESSES.addSubnet(net, prefix, 'ipv6')
}

/**
 * 一个具体地址（IP 字面量，或域名的某条解析结果）是否落在禁区。
 * IP 字面量校验与 DNS 解析后校验共用这一份判据——两套判据必然漂移。
 */
function assertSafeAddress(address: string, source?: string): void {
  const from = source && source !== address ? ` (resolved from ${source})` : ''
  const version = isIP(address)
  if (
    version !== 0 &&
    BLOCKED_ADDRESSES.check(address, version === 4 ? 'ipv4' : 'ipv6')
  ) {
    throw new Error(`Blocked private IPv${version}: ${address}${from}`)
  }
}

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  'metadata.google.internal',
])

export interface UrlGuardOptions {
  allowedProtocols?: ReadonlyArray<'http:' | 'https:'>
}

export interface SafeFetchOptions extends Omit<RequestInit, 'redirect'> {
  allowedProtocols?: ReadonlyArray<'http:' | 'https:'>
  maxRedirects?: number
}

export function assertSafeUrl(
  rawUrl: string,
  options: UrlGuardOptions = {},
): URL {
  const { allowedProtocols = ['https:'] } = options
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    throw new Error('Invalid URL')
  }
  if (!allowedProtocols.includes(parsed.protocol as 'http:' | 'https:')) {
    throw new Error(`Disallowed protocol: ${parsed.protocol}`)
  }
  // 末尾的点是合法写法（`localhost.`），指的是同一台主机。
  const bareHost = parsed.hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '')
  if (BLOCKED_HOSTNAMES.has(bareHost)) {
    throw new Error(`Blocked hostname: ${bareHost}`)
  }
  assertSafeAddress(bareHost)
  return parsed
}

/**
 * DNS 解析后的 IP 校验。`assertSafeUrl` 只能看 URL 里写的东西——hostname 是域名
 * 时它无从判断，放行后由 `fetch` 自己解析，于是 `evil.example.com A 127.0.0.1`
 * （DNS rebinding）能整条穿过防护。这里把 hostname 的**全部**解析结果都过一遍
 * 同一份判据，任一条命中禁区即整体拒绝。
 *
 * ⚠ **残余风险：TOCTOU。** 校验用的是这次 `lookup` 的结果，真正发请求的是
 * `fetch` 自己的第二次解析——中间那一瞬 DNS 换答案仍可绕过。彻底堵住需要把
 * 已校验的地址钉进连接层（undici `Agent({ connect: { lookup } })` 作为
 * `dispatcher`），但本仓没有 undici 依赖（Node 内置的那份不可 import），而
 * Engineering Principle「加包之前先翻已有依赖」下不值得为此新增一个包。
 * 用 TTL≈0 的攻击者域名做 rebinding 的窗口仍然存在，只是从「必中」降到
 * 「要卡在两次解析之间」。
 */
async function assertSafeResolvedHost(hostname: string): Promise<void> {
  const bareHost = hostname.toLowerCase().replace(/^\[|\]$/g, '')
  // IP 字面量在 assertSafeUrl 里已经判过，没有解析这一步。
  if (isIP(bareHost)) return

  let records: Array<{ address: string }>
  try {
    records = await dns.lookup(bareHost, { all: true })
  } catch (cause) {
    // 与 fetch 自己连不上时同一个长相：上层按这个认「没连上对方」、决定要不要重试。
    throw new TypeError('fetch failed', { cause })
  }
  if (records.length === 0) {
    throw new Error(`DNS resolution failed: ${bareHost}`)
  }
  for (const record of records) {
    assertSafeAddress(record.address, bareHost)
  }
}

export function isSafeUrl(rawUrl: string, options?: UrlGuardOptions): boolean {
  try {
    assertSafeUrl(rawUrl, options)
    return true
  } catch {
    return false
  }
}

function isRedirectStatus(status: number): boolean {
  return status >= 300 && status < 400
}

function resolveRedirectUrl(location: string, currentUrl: string): string {
  return new URL(location, currentUrl).toString()
}

/**
 * 跨源重定向必须把凭据头摘掉（WHATWG fetch §"HTTP-redirect fetch" 第 12 步：
 * `Authorization` / `Cookie` / `Proxy-Authorization` 在跨源跳转时删除）。
 * 我们自己走手动重定向，不摘就等于把 header 原样转发给了第三方主机。
 *
 * 这不是理论洁癖，是真实故障（2026-08-29 实测）：Civitai 的
 * `/api/download/models/:id` 307 到一个 **AWS SigV4 预签名**的 R2 链接
 * （`X-Amz-SignedHeaders=host`）。第二跳只要带上 `Authorization`，R2 就改走
 * header 签名校验并返 **400 `InvalidRequest: Missing x-amz-content-sha256`**
 * ——不带这个头则 200。也就是说：配了 Civitai token 反而让所有 LoRA 缓存请求
 * 必然失败，而报错长得像"下载挂了"。顺带把 token 泄给了 CDN 主机。
 */
const CROSS_ORIGIN_STRIPPED_HEADERS = [
  'authorization',
  'cookie',
  'proxy-authorization',
]

function stripCredentialHeadersForCrossOrigin(
  headers: HeadersInit | undefined,
): HeadersInit | undefined {
  if (!headers) return headers
  const next = new Headers(headers)
  for (const name of CROSS_ORIGIN_STRIPPED_HEADERS) {
    next.delete(name)
  }
  return next
}

export async function safeFetch(
  rawUrl: string,
  options: SafeFetchOptions = {},
): Promise<Response> {
  const {
    allowedProtocols = ['https:'],
    maxRedirects = 3,
    ...fetchOptions
  } = options

  fetchOptions.signal?.throwIfAborted()
  const initialUrl = assertSafeUrl(rawUrl, { allowedProtocols })
  await assertSafeResolvedHost(initialUrl.hostname)
  let currentUrl = initialUrl.toString()
  let currentHeaders = fetchOptions.headers

  for (let redirectCount = 0; redirectCount <= maxRedirects; redirectCount++) {
    fetchOptions.signal?.throwIfAborted()
    const response = await fetch(currentUrl, {
      ...fetchOptions,
      headers: currentHeaders,
      redirect: 'manual',
    })

    if (!isRedirectStatus(response.status)) {
      return response
    }

    const location = response.headers.get('location')
    if (!location) {
      return response
    }

    if (redirectCount === maxRedirects) {
      throw new Error('Too many redirects')
    }

    const nextUrl = assertSafeUrl(resolveRedirectUrl(location, currentUrl), {
      allowedProtocols,
    })
    await assertSafeResolvedHost(nextUrl.hostname)
    // 判据用「首跳的源」而不是「上一跳的源」：一旦摘掉就不再恢复，两种写法
    // 结果等价，而这种写法不需要额外的状态位。
    if (nextUrl.origin !== initialUrl.origin) {
      currentHeaders = stripCredentialHeadersForCrossOrigin(currentHeaders)
    }
    currentUrl = nextUrl.toString()
  }

  throw new Error('Too many redirects')
}
