import 'server-only'

import { auth } from '@clerk/nextjs/server'
import { NextResponse } from 'next/server'

import { RATE_LIMIT_CONFIGS } from '@/constants/config'
import { getClientIp } from '@/lib/client-ip'
import {
  ApiRequestError,
  AuthError,
  RateLimitError,
  isGenerationError,
  type GenerationError,
} from '@/lib/errors'
import { logger } from '@/lib/logger'
import { rateLimit, type RateLimitOptions } from '@/lib/rate-limit'

/**
 * 接口门口的几道检查：登录、来源、限流。路由工厂和不走工厂的路由用同一份。
 */

export interface ErrorResponse {
  success: false
  error: string
  errorCode?: string
  i18nKey?: string
}

export function buildJsonErrorResponse(
  error: GenerationError,
  headers?: Record<string, string>,
): NextResponse<ErrorResponse> {
  return NextResponse.json<ErrorResponse>(error.toJSON(), {
    status: error.httpStatus,
    headers,
  })
}

export async function getClerkId(required: true): Promise<string>
export async function getClerkId(required: boolean): Promise<string | null>
export async function getClerkId(required: boolean): Promise<string | null> {
  const clerkId = (await auth())?.userId ?? null
  if (required && !clerkId) throw new AuthError()
  return clerkId
}

function hostOf(origin: string): string | null {
  try {
    return new URL(origin).host
  } catch {
    return null
  }
}

/**
 * 写请求带了 `Origin` 就必须是本站：和请求自己的主机一致。浏览器发写请求都会带它，
 * 不带的是脚本和测试，照常往下走登录。
 */
export function assertSameOrigin(request: Request): void {
  const origin = request.headers.get('origin')
  if (origin === null) return

  const host =
    request.headers.get('x-forwarded-host')?.split(',')[0]?.trim() ||
    request.headers.get('host') ||
    new URL(request.url).host
  if (hostOf(origin) === host.toLowerCase()) return

  throw new ApiRequestError(
    'ORIGIN_NOT_ALLOWED',
    403,
    'errors.transport.forbidden',
    'This request did not come from this site',
  )
}

interface ViewerLimitResult {
  /** 超了就是要直接还给调用方的 429。 */
  response: NextResponse<ErrorResponse> | null
  headers: Record<string, string>
}

/**
 * 每条路由各算各的：登录了按人（路由没写就用 `signedInDefault`），没登录按 IP。
 */
export async function limitViewer(
  request: Request,
  routeName: string,
  clerkId: string | null,
  userLimit: RateLimitOptions = RATE_LIMIT_CONFIGS.signedInDefault,
): Promise<ViewerLimitResult> {
  const options = clerkId ? userLimit : RATE_LIMIT_CONFIGS.anonymousRead
  const viewer = clerkId ?? `ip:${getClientIp(request.headers)}`
  const { success, remaining } = await rateLimit(
    `${routeName}:${viewer}`,
    options,
  )
  const headers = {
    'X-RateLimit-Limit': String(options.limit),
    'X-RateLimit-Remaining': String(success ? remaining : 0),
  }

  return {
    response: success
      ? null
      : buildJsonErrorResponse(
          new RateLimitError(options.limit, options.windowSeconds),
          { ...headers, 'Retry-After': String(options.windowSeconds) },
        ),
    headers,
  }
}

type UserRouteGate =
  | { clerkId: string; response: null }
  | { clerkId: null; response: NextResponse<ErrorResponse> }

/**
 * 不走工厂的路由（表单上传、自定义响应体）开头的那道门：来源（只看写请求）→ 登录 →
 * 按人限流。`response` 不为空就直接返回它。
 */
export async function guardUserRoute(
  request: Request,
  config: { routeName: string; rateLimit?: RateLimitOptions },
): Promise<UserRouteGate> {
  try {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      assertSameOrigin(request)
    }
    const clerkId = await getClerkId(true)
    const { response } = await limitViewer(
      request,
      config.routeName,
      clerkId,
      config.rateLimit,
    )
    return response ? { clerkId: null, response } : { clerkId, response: null }
  } catch (error) {
    if (!isGenerationError(error)) throw error
    logger.warn(`${config.routeName} refused`, { errorCode: error.errorCode })
    return { clerkId: null, response: buildJsonErrorResponse(error) }
  }
}
