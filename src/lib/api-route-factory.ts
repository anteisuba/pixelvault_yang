import 'server-only'

import { NextRequest, NextResponse } from 'next/server'
import { auth } from '@clerk/nextjs/server'
import * as Sentry from '@sentry/nextjs'
import type { z } from 'zod'

import { getGenerationErrorI18nKey } from '@/constants/generation-errors'
import { logger } from '@/lib/logger'
import { isDatabaseQuotaExceededError } from '@/lib/database-utils'
import { rateLimit } from '@/lib/rate-limit'
import { runWithRequestDeadline } from '@/lib/request-deadline'
import {
  AuthError,
  ApiRequestError,
  GenerationError,
  RateLimitError,
  GenerationValidationError,
  ProviderTransientError,
  isGenerationError,
} from '@/lib/errors'
import { buildContentDisposition } from '@/services/download.service'
import { isGenerateImageServiceError } from '@/services/image/generate-image.service'

// ─── Types ───────────────────────────────────────────────────────

interface RouteTiming {
  /**
   * 路由文件里 `export const maxDuration` 的同一个值（秒）。不给 = 平台默认 300。
   * 大模型调用按它算还剩多少时间（`lib/request-deadline.ts`），赶在平台杀函数前停并说清原因。
   */
  maxDuration?: number
}

/** 整个请求跑在这条路由的截止时刻之下（见 `RouteTiming.maxDuration`）。 */
function withRouteDeadline<TArgs extends unknown[], TResult>(
  maxDuration: number | undefined,
  handler: (...args: TArgs) => Promise<TResult>,
): (...args: TArgs) => Promise<TResult> {
  return (...args) =>
    runWithRequestDeadline(maxDuration, () => handler(...args))
}

interface RouteConfig<TSchema extends z.ZodType, TResult> extends RouteTiming {
  /** Zod schema for request body validation */
  schema: TSchema
  /** Optional rate limit config */
  rateLimit?: { limit: number; windowSeconds: number }
  /** Route name for logging (e.g. 'POST /api/generate') */
  routeName: string
  /** The service function: receives (clerkId, validatedData) */
  handler: (clerkId: string, data: z.infer<TSchema>) => Promise<TResult>
}

interface GetRouteConfig<
  TSchema extends z.ZodType,
  TResult,
> extends RouteTiming {
  /** Zod schema for query string validation */
  schema: TSchema
  /** Route name for logging (e.g. 'GET /api/images') */
  routeName: string
  /** Whether Clerk auth is required */
  requireAuth?: boolean
  /** Skip Clerk auth entirely for cacheable public routes that never use viewer identity */
  skipAuth?: boolean
  /** Optional rate limit config (auth-bound routes only) */
  rateLimit?: { limit: number; windowSeconds: number }
  /**
   * Optional Cache-Control header value attached to successful responses.
   * Accepts a string (single value used for every request) or a function
   * receiving the validated query + clerkId so the route can choose
   * `public` (CDN-cacheable) vs `private` (per-viewer) based on the
   * request shape. Return `undefined` to skip the header entirely.
   */
  cacheHeader?:
    | string
    | ((args: {
        data: z.infer<TSchema>
        clerkId: string | null
      }) => string | undefined)
  /** Optional extra response headers (e.g. `X-ANTEI-Admin: 1` for admin-only UI gates). */
  extraHeaders?: (args: {
    data: z.infer<TSchema>
    clerkId: string | null
  }) => Record<string, string> | undefined
  /** Handler receives the validated query object */
  handler: (args: {
    clerkId: string | null
    data: z.infer<TSchema>
    request: NextRequest
  }) => Promise<TResult>
}

interface InternalRouteConfig<
  TSchema extends z.ZodType,
  TResult,
> extends RouteTiming {
  /** Zod schema for parsed JSON body validation */
  schema: TSchema
  /** Route name for logging (e.g. 'POST /api/internal/execution/callback') */
  routeName: string
  /** Verifies the raw body before JSON parsing. Throw to reject the request. */
  verifySignature: (rawBody: string, request: Request) => void | Promise<void>
  /** Handler receives the validated body. No Clerk identity is provided. */
  handler: (args: {
    request: Request
    data: z.infer<TSchema>
  }) => Promise<TResult>
}

// ─── Consistent Error Response ───────────────────────────────────

export interface ErrorResponse {
  success: false
  error: string
  errorCode?: string
  i18nKey?: string
}

export interface SuccessResponse<T> {
  success: true
  data: T
}

function buildRateLimitHeaders(
  limit: number,
  remaining: number,
  windowSeconds?: number,
): Record<string, string> {
  const headers: Record<string, string> = {
    'X-RateLimit-Limit': String(limit),
    'X-RateLimit-Remaining': String(remaining),
  }

  if (windowSeconds !== undefined) {
    headers['Retry-After'] = String(windowSeconds)
  }

  return headers
}

function buildJsonErrorResponse(
  error: GenerationError,
): NextResponse<ErrorResponse> {
  return NextResponse.json<ErrorResponse>(error.toJSON(), {
    status: error.httpStatus,
  })
}

function toJsonSafe<T>(value: T): T {
  const serialized = JSON.stringify(value, (_key, currentValue) => {
    if (typeof currentValue === 'bigint') {
      const asNumber = Number(currentValue)
      return Number.isSafeInteger(asNumber) ? asNumber : currentValue.toString()
    }

    return currentValue
  })

  return serialized === undefined ? value : (JSON.parse(serialized) as T)
}

async function getClerkId(required: boolean): Promise<string | null> {
  const authResult = (await auth()) ?? { userId: null }
  const clerkId = authResult.userId ?? null

  if (required && !clerkId) {
    throw new AuthError()
  }

  return clerkId
}

async function applyUserRateLimit(
  routeName: string,
  clerkId: string,
  config: { limit: number; windowSeconds: number },
): Promise<{
  errorResponse: NextResponse<ErrorResponse> | null
  remaining: number
}> {
  const rateLimitKey = `${routeName}:${clerkId}`
  const { success: allowed, remaining } = await rateLimit(rateLimitKey, config)

  if (!allowed) {
    return {
      errorResponse: NextResponse.json<ErrorResponse>(
        new RateLimitError(config.limit, config.windowSeconds).toJSON(),
        {
          status: 429,
          headers: buildRateLimitHeaders(config.limit, 0, config.windowSeconds),
        },
      ),
      remaining: 0,
    }
  }

  return {
    errorResponse: null,
    remaining,
  }
}

function handleRouteError(
  routeName: string,
  startedAt: number,
  error: unknown,
  context: { clerkId?: string | null } = {},
): NextResponse<ErrorResponse> {
  if (isGenerationError(error)) {
    logger.warn(`${routeName} error`, {
      errorCode: error.errorCode,
      httpStatus: error.httpStatus,
      durationMs: Date.now() - startedAt,
    })
    return buildJsonErrorResponse(error)
  }

  if (isGenerateImageServiceError(error)) {
    logger.warn(`${routeName} legacy service error`, {
      code: error.code,
      status: error.status,
      error: error.message,
      durationMs: Date.now() - startedAt,
    })
    return NextResponse.json<ErrorResponse>(
      {
        success: false,
        error: error.message,
        errorCode: error.code,
        i18nKey: getGenerationErrorI18nKey(error.message) ?? undefined,
      },
      { status: error.status },
    )
  }

  if (isDatabaseQuotaExceededError(error)) {
    logger.error(`${routeName} database quota exceeded`, {
      error: error instanceof Error ? error.message : String(error),
      durationMs: Date.now() - startedAt,
    })

    return buildJsonErrorResponse(
      new ApiRequestError(
        'DATABASE_QUOTA_EXCEEDED',
        503,
        'errors.common.databaseUnavailable',
        'Database service is temporarily unavailable. The project database quota has been exceeded.',
      ),
    )
  }

  const errorMessage = error instanceof Error ? error.message : String(error)
  const errorStack = error instanceof Error ? error.stack : undefined

  logger.error(`${routeName} unhandled error`, {
    error: errorMessage,
    stack: errorStack,
    durationMs: Date.now() - startedAt,
  })

  // ⚠ Stdout logging keeps **1 hour** on Vercel Hobby, not the 24-72h this
  // comment used to claim (<https://vercel.com/docs/logs/runtime> Limits 表；
  // 2026-08-25 实测过去 24h 只查得到 2 条 runtime log)。所以 Sentry 不是
  // "structured copy"，它是**唯一活得过一小时的那一份**。Only unknown /
  // unhandled errors get here —
  // GenerationError + ApiRequestError + database quota are already handled
  // above and aren't worth paging on.
  Sentry.captureException(error, {
    tags: { route: routeName },
    user: context.clerkId ? { id: context.clerkId } : undefined,
    extra: { durationMs: Date.now() - startedAt },
  })

  // Only a short whitelist of upstream-status messages is surfaced verbatim
  // to the client (so the UI can show "service temporarily unavailable" toasts).
  // Everything else collapses to a generic string — provider names, internal
  // paths, and SQL error fragments must never reach response bodies. The
  // logger above keeps the real error for operators.
  const isTransientUpstream = error instanceof ProviderTransientError

  if (isTransientUpstream) {
    // Hand the upstream message through verbatim. We deliberately OMIT
    // i18nKey here because `getApiErrorMessage` resolves i18nKey > error
    // field — setting it would mean the user sees the generic "unexpected
    // error" translation instead of the provider's specific reason
    // (Gemini "high demand", OpenAI "rate limit", etc.). The whitelist
    // above is what makes this safe — only known transient patterns reach
    // this branch, so we can't leak SQL fragments or internal paths.
    // Status 503 (Service Unavailable) is semantically correct for
    // "upstream is temporarily down" and lets clients retry sensibly.
    return NextResponse.json<ErrorResponse>(
      {
        success: false,
        error: errorMessage,
        errorCode: 'PROVIDER_TRANSIENT',
      },
      { status: 503 },
    )
  }

  return buildJsonErrorResponse(
    new ApiRequestError(
      'INTERNAL_ERROR',
      500,
      'errors.common.unexpected',
      'An unexpected error occurred. Please try again.',
    ),
  )
}

function parseRawJsonBody(rawBody: string): unknown {
  try {
    return JSON.parse(rawBody)
  } catch {
    throw new ApiRequestError(
      'INVALID_JSON',
      400,
      'errors.validation.invalidJson',
      'Invalid JSON body',
    )
  }
}

// ─── Factory ─────────────────────────────────────────────────────

/**
 * Creates a standardized POST route handler.
 *
 * Handles in order:
 * 1. Clerk auth
 * 2. Rate limiting (with consistent X-RateLimit-* headers)
 * 3. JSON body parsing
 * 4. Zod validation (ALL field errors, not just first)
 * 5. Handler invocation
 * 6. Unified error handling (GenerationError + legacy + unknown)
 */
export function createApiRoute<TSchema extends z.ZodType, TResult>(
  config: RouteConfig<TSchema, TResult>,
) {
  const handler = async function handler(
    request: NextRequest,
  ): Promise<NextResponse<SuccessResponse<TResult> | ErrorResponse>> {
    const startedAt = Date.now()
    let routeClerkId: string | null = null

    try {
      // 1. Auth
      const clerkId = await getClerkId(true)
      if (!clerkId) throw new AuthError()
      routeClerkId = clerkId

      // 2. Rate limit
      let remaining = 0

      if (config.rateLimit) {
        const rateLimitResult = await applyUserRateLimit(
          config.routeName,
          clerkId,
          config.rateLimit,
        )

        remaining = rateLimitResult.remaining

        if (rateLimitResult.errorResponse) {
          return rateLimitResult.errorResponse
        }
      }

      // 3. Parse JSON body
      const body = await request.json().catch(() => null)
      if (!body) {
        return buildJsonErrorResponse(
          new ApiRequestError(
            'INVALID_JSON',
            400,
            'errors.validation.invalidJson',
            'Invalid JSON body',
          ),
        )
      }

      // 4. Zod validation (all field errors, consistent format)
      const parseResult = config.schema.safeParse(body)
      if (!parseResult.success) {
        const fieldErrors = parseResult.error.issues.map((issue) => ({
          field: String(issue.path?.join('.') ?? ''),
          message: issue.message,
        }))
        throw new GenerationValidationError(fieldErrors)
      }

      // 5. Call handler
      const result = await config.handler(clerkId, parseResult.data)

      // 6. Success response with rate limit headers
      logger.info(config.routeName, {
        userId: clerkId,
        durationMs: Date.now() - startedAt,
      })

      if (!config.rateLimit) {
        return NextResponse.json<SuccessResponse<TResult>>({
          success: true,
          data: toJsonSafe(result),
        })
      }

      return NextResponse.json<SuccessResponse<TResult>>(
        { success: true, data: toJsonSafe(result) },
        {
          headers: buildRateLimitHeaders(config.rateLimit.limit, remaining),
        },
      )
    } catch (error) {
      return handleRouteError(config.routeName, startedAt, error, {
        clerkId: routeClerkId,
      })
    }
  }
  return withRouteDeadline(config.maxDuration, handler)
}

interface DownloadRouteConfig extends RouteTiming {
  routeName: string
  rateLimit: { limit: number; windowSeconds: number }
  handler: (clerkId: string) => Promise<{
    fileName: string
    contentType: string
    body: ReadableStream<Uint8Array>
  }>
}

/**
 * 登录后下载一个边生成边发的文件。开流之前出错照常回 JSON；流开了以后出错只能断流，
 * 浏览器那边算下载失败。
 */
export function createApiDownloadRoute(config: DownloadRouteConfig) {
  const handler = async function handler(): Promise<NextResponse> {
    const startedAt = Date.now()
    let routeClerkId: string | null = null

    try {
      const clerkId = await getClerkId(true)
      if (!clerkId) throw new AuthError()
      routeClerkId = clerkId

      const { errorResponse } = await applyUserRateLimit(
        config.routeName,
        clerkId,
        config.rateLimit,
      )
      if (errorResponse) return errorResponse

      const { body, contentType, fileName } = await config.handler(clerkId)
      logger.info(config.routeName, {
        userId: clerkId,
        durationMs: Date.now() - startedAt,
      })
      return new NextResponse(body, {
        headers: {
          'Content-Type': contentType,
          'Content-Disposition': buildContentDisposition(fileName),
          'Cache-Control': 'private, no-store',
        },
      })
    } catch (error) {
      return handleRouteError(config.routeName, startedAt, error, {
        clerkId: routeClerkId,
      })
    }
  }
  return withRouteDeadline(config.maxDuration, handler)
}

// ─── Path-param route configs ─────────────────────────────────────

type IdContext = { params: Promise<Record<string, string>> }

interface GetByIdConfig<TResult> extends RouteTiming {
  routeName: string
  notFoundMessage?: string
  handler: (clerkId: string, id: string) => Promise<TResult | null | undefined>
}

interface PutByIdConfig<
  TSchema extends z.ZodType,
  TResult,
> extends RouteTiming {
  schema: TSchema
  routeName: string
  notFoundMessage?: string
  rateLimit?: { limit: number; windowSeconds: number }
  handler: (
    clerkId: string,
    id: string,
    data: z.infer<TSchema>,
  ) => Promise<TResult | null | undefined>
}

interface DeleteByIdConfig extends RouteTiming {
  routeName: string
  notFoundMessage?: string
  rateLimit?: { limit: number; windowSeconds: number }
  /** Return false to produce a 404. Return void/true for success (→ 200 { success: true }). */
  handler: (clerkId: string, id: string) => Promise<boolean | void>
}

export function createApiGetByIdRoute<TResult>(config: GetByIdConfig<TResult>) {
  const handler = async function handler(
    _request: NextRequest,
    context: IdContext,
  ): Promise<NextResponse<SuccessResponse<TResult> | ErrorResponse>> {
    const startedAt = Date.now()
    let routeClerkId: string | null = null
    try {
      const clerkId = await getClerkId(true)
      routeClerkId = clerkId
      const { id } = await context.params
      const result = await config.handler(clerkId!, id)
      if (result == null) {
        return NextResponse.json<ErrorResponse>(
          {
            success: false,
            error: config.notFoundMessage ?? 'Not found',
            errorCode: 'NOT_FOUND',
          },
          { status: 404 },
        )
      }
      logger.info(config.routeName, {
        userId: clerkId,
        durationMs: Date.now() - startedAt,
      })
      return NextResponse.json<SuccessResponse<TResult>>({
        success: true,
        data: toJsonSafe(result),
      })
    } catch (error) {
      return handleRouteError(config.routeName, startedAt, error, {
        clerkId: routeClerkId,
      })
    }
  }
  return withRouteDeadline(config.maxDuration, handler)
}

export function createApiPutRoute<TSchema extends z.ZodType, TResult>(
  config: PutByIdConfig<TSchema, TResult>,
) {
  const handler = async function handler(
    request: NextRequest,
    context: IdContext,
  ): Promise<NextResponse<SuccessResponse<TResult> | ErrorResponse>> {
    const startedAt = Date.now()
    let routeClerkId: string | null = null
    try {
      const clerkId = await getClerkId(true)
      routeClerkId = clerkId

      if (config.rateLimit) {
        const { errorResponse } = await applyUserRateLimit(
          config.routeName,
          clerkId!,
          config.rateLimit,
        )
        if (errorResponse) return errorResponse
      }

      const { id } = await context.params

      const body = await request.json().catch(() => null)
      if (!body) {
        return buildJsonErrorResponse(
          new ApiRequestError(
            'INVALID_JSON',
            400,
            'errors.validation.invalidJson',
            'Invalid JSON body',
          ),
        )
      }

      const parseResult = config.schema.safeParse(body)
      if (!parseResult.success) {
        const fieldErrors = parseResult.error.issues.map((issue) => ({
          field: String(issue.path?.join('.') ?? ''),
          message: issue.message,
        }))
        throw new GenerationValidationError(fieldErrors)
      }

      const result = await config.handler(clerkId!, id, parseResult.data)
      if (result == null) {
        return NextResponse.json<ErrorResponse>(
          {
            success: false,
            error: config.notFoundMessage ?? 'Not found',
            errorCode: 'NOT_FOUND',
          },
          { status: 404 },
        )
      }

      logger.info(config.routeName, {
        userId: clerkId,
        durationMs: Date.now() - startedAt,
      })
      return NextResponse.json<SuccessResponse<TResult>>({
        success: true,
        data: toJsonSafe(result),
      })
    } catch (error) {
      return handleRouteError(config.routeName, startedAt, error, {
        clerkId: routeClerkId,
      })
    }
  }
  return withRouteDeadline(config.maxDuration, handler)
}

export function createApiDeleteRoute(config: DeleteByIdConfig) {
  const handler = async function handler(
    _request: NextRequest,
    context: IdContext,
  ): Promise<NextResponse<SuccessResponse<null> | ErrorResponse>> {
    const startedAt = Date.now()
    let routeClerkId: string | null = null
    try {
      const clerkId = await getClerkId(true)
      routeClerkId = clerkId

      if (config.rateLimit) {
        const { errorResponse } = await applyUserRateLimit(
          config.routeName,
          clerkId!,
          config.rateLimit,
        )
        if (errorResponse) return errorResponse
      }

      const { id } = await context.params
      const result = await config.handler(clerkId!, id)
      if (result === false) {
        return NextResponse.json<ErrorResponse>(
          {
            success: false,
            error: config.notFoundMessage ?? 'Not found',
            errorCode: 'NOT_FOUND',
          },
          { status: 404 },
        )
      }
      logger.info(config.routeName, {
        userId: clerkId,
        durationMs: Date.now() - startedAt,
      })
      return NextResponse.json<SuccessResponse<null>>({
        success: true,
        data: null,
      })
    } catch (error) {
      return handleRouteError(config.routeName, startedAt, error, {
        clerkId: routeClerkId,
      })
    }
  }
  return withRouteDeadline(config.maxDuration, handler)
}

/**
 * Aliases of createApiPutRoute for routes that carry a path param.
 * The HTTP method is determined by the route file's export name, not here.
 */
export const createApiPostByIdRoute = createApiPutRoute
export const createApiPatchByIdRoute = createApiPutRoute

/**
 * Creates a standardized internal POST route handler.
 *
 * Handles in order:
 * 1. Raw body read
 * 2. Caller-provided signature verification
 * 3. JSON parsing
 * 4. Zod validation
 * 5. Handler invocation
 * 6. Unified error handling
 *
 * This is for machine-to-machine callbacks/webhooks. It does not perform Clerk
 * auth and must not replace user-facing route factories.
 */
export function createApiInternalRoute<TSchema extends z.ZodType, TResult>(
  config: InternalRouteConfig<TSchema, TResult>,
) {
  const handler = async function handler(
    request: NextRequest,
  ): Promise<NextResponse<SuccessResponse<TResult> | ErrorResponse>> {
    const startedAt = Date.now()
    const routeClerkId: string | null = null

    try {
      const rawBody = await request.text()
      await config.verifySignature(rawBody, request)

      const body = parseRawJsonBody(rawBody)
      const parseResult = config.schema.safeParse(body)

      if (!parseResult.success) {
        const fieldErrors = parseResult.error.issues.map((issue) => ({
          field: String(issue.path?.join('.') ?? ''),
          message: issue.message,
        }))
        throw new GenerationValidationError(fieldErrors)
      }

      const result = await config.handler({
        request,
        data: parseResult.data,
      })

      logger.info(config.routeName, {
        durationMs: Date.now() - startedAt,
      })

      return NextResponse.json<SuccessResponse<TResult>>({
        success: true,
        data: toJsonSafe(result),
      })
    } catch (error) {
      return handleRouteError(config.routeName, startedAt, error, {
        clerkId: routeClerkId,
      })
    }
  }
  return withRouteDeadline(config.maxDuration, handler)
}

export function createApiGetRoute<TSchema extends z.ZodType, TResult>(
  config: GetRouteConfig<TSchema, TResult>,
) {
  const handler = async function handler(
    request: NextRequest,
  ): Promise<NextResponse<SuccessResponse<TResult> | ErrorResponse>> {
    const startedAt = Date.now()
    let routeClerkId: string | null = null

    try {
      const shouldReadAuth =
        config.requireAuth === true || config.skipAuth !== true
      const clerkId = shouldReadAuth
        ? await getClerkId(config.requireAuth ?? false)
        : null
      routeClerkId = clerkId

      if (config.rateLimit && clerkId) {
        const { errorResponse: rateLimitedResponse } = await applyUserRateLimit(
          config.routeName,
          clerkId,
          config.rateLimit,
        )

        if (rateLimitedResponse) {
          return rateLimitedResponse
        }
      }

      const searchParams = Object.fromEntries(new URL(request.url).searchParams)
      const parseResult = config.schema.safeParse(searchParams)

      if (!parseResult.success) {
        throw new ApiRequestError(
          'INVALID_QUERY',
          400,
          'errors.gallery.invalidQuery',
          'Invalid query parameters',
        )
      }

      const result = await config.handler({
        clerkId,
        data: parseResult.data,
        request,
      })

      logger.info(config.routeName, {
        userId: clerkId,
        durationMs: Date.now() - startedAt,
      })

      const response = NextResponse.json<SuccessResponse<TResult>>({
        success: true,
        data: toJsonSafe(result),
      })

      if (config.cacheHeader) {
        const value =
          typeof config.cacheHeader === 'function'
            ? config.cacheHeader({ data: parseResult.data, clerkId })
            : config.cacheHeader
        if (value) {
          response.headers.set('Cache-Control', value)
        }
      }

      if (config.extraHeaders) {
        const extra = config.extraHeaders({ data: parseResult.data, clerkId })
        if (extra) {
          for (const [key, value] of Object.entries(extra)) {
            response.headers.set(key, value)
          }
        }
      }

      return response
    } catch (error) {
      return handleRouteError(config.routeName, startedAt, error, {
        clerkId: routeClerkId,
      })
    }
  }
  return withRouteDeadline(config.maxDuration, handler)
}
