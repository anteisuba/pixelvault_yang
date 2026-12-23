import { NextRequest } from 'next/server'

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { z } from 'zod'

import {
  mockAuthenticated,
  mockUnauthenticated,
  mockRateLimitAllowed,
  mockRateLimitExceeded,
  createGET,
  createPOST,
  parseJSON,
} from '@/test/api-helpers'

// ─── Mocks ───────────────────────────────────────────────────────

vi.mock('@/lib/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

vi.mock('server-only', () => ({}))

import {
  createApiDownloadRoute,
  createApiGetRoute,
  createApiInternalRoute,
  createApiRoute,
} from '@/lib/api-route-factory'
import {
  ApiRequestError,
  ProviderError,
  ProviderTransientError,
  InsufficientCreditsError,
  GenerationValidationError,
} from '@/lib/errors'
import { GenerateImageServiceError } from '@/services/image/generate-image.service'

// ─── Test Schema & Route ─────────────────────────────────────────

const testSchema = z.object({
  name: z.string().min(1, 'Name is required'),
  count: z.number().int().min(1).max(100),
})

type TestResult = {
  id: string
  name: string
  seed?: bigint | number | string | null
}

const mockHandler =
  vi.fn<
    (clerkId: string, data: z.infer<typeof testSchema>) => Promise<TestResult>
  >()

const POST = createApiRoute<typeof testSchema, TestResult>({
  schema: testSchema,
  rateLimit: { limit: 10, windowSeconds: 60 },
  routeName: 'POST /api/test',
  handler: mockHandler,
})

const getSchema = z.object({
  taskType: z.string().min(1),
})

const mockGetHandler =
  vi.fn<
    (args: {
      clerkId: string | null
      data: z.infer<typeof getSchema>
      request: NextRequest
    }) => Promise<TestResult>
  >()

const PUBLIC_GET = createApiGetRoute<typeof getSchema, TestResult>({
  schema: getSchema,
  routeName: 'GET /api/public-test',
  requireAuth: false,
  skipAuth: true,
  handler: mockGetHandler,
})

const internalSchema = z.object({
  runId: z.string().min(1, 'Run ID is required'),
  count: z.number().int(),
})

interface InternalRouteResult {
  received: string
  count: number
}

const mockVerifySignature = vi.fn<(rawBody: string, request: Request) => void>()
const mockInternalHandler =
  vi.fn<
    (args: {
      request: Request
      data: z.infer<typeof internalSchema>
    }) => Promise<InternalRouteResult>
  >()

const INTERNAL_POST = createApiInternalRoute<
  typeof internalSchema,
  InternalRouteResult
>({
  schema: internalSchema,
  routeName: 'POST /api/internal/test',
  verifySignature: mockVerifySignature,
  handler: mockInternalHandler,
})

function createRawPOST(
  path: string,
  rawBody: string,
  headers: Record<string, string> = {},
) {
  return new NextRequest(new URL(path, 'http://localhost:3000'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: rawBody,
  })
}

// ─── Tests ───────────────────────────────────────────────────────

describe('createApiRoute', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockAuthenticated()
    mockRateLimitAllowed()
    mockHandler.mockResolvedValue({ id: '1', name: 'test' })
  })

  // ── Success ──

  it('returns 200 with { success: true, data } on success', async () => {
    const req = createPOST('/api/test', { name: 'hello', count: 5 })
    const res = await POST(req)
    const json = await parseJSON<{ success: boolean; data: TestResult }>(res)

    expect(res.status).toBe(200)
    expect(json.success).toBe(true)
    expect(json.data).toEqual({ id: '1', name: 'test' })
  })

  it('passes clerkId and validated data to handler', async () => {
    mockAuthenticated('user_abc')
    const req = createPOST('/api/test', { name: 'hello', count: 3 })
    await POST(req)

    expect(mockHandler).toHaveBeenCalledWith('user_abc', {
      name: 'hello',
      count: 3,
    })
  })

  it('includes rate limit headers on success', async () => {
    const req = createPOST('/api/test', { name: 'a', count: 1 })
    const res = await POST(req)

    expect(res.headers.get('X-RateLimit-Limit')).toBe('10')
    expect(res.headers.get('X-RateLimit-Remaining')).toBe('9')
  })

  it('serializes bigint fields in successful responses', async () => {
    mockHandler.mockResolvedValue({
      id: '1',
      name: 'seeded',
      seed: BigInt(42),
    })

    const req = createPOST('/api/test', { name: 'hello', count: 5 })
    const res = await POST(req)
    const json = await parseJSON<{
      success: boolean
      data: { id: string; name: string; seed: number | string }
    }>(res)

    expect(res.status).toBe(200)
    expect(json.success).toBe(true)
    expect(json.data.seed).toBe(42)
  })

  // ── Auth ──

  it('returns 401 when unauthenticated', async () => {
    mockUnauthenticated()
    const req = createPOST('/api/test', { name: 'a', count: 1 })
    const res = await POST(req)
    const json = await parseJSON<{
      success: boolean
      error: string
      errorCode: string
    }>(res)

    expect(res.status).toBe(401)
    expect(json.success).toBe(false)
    expect(json.errorCode).toBe('UNAUTHORIZED')
  })

  // ── Rate Limit ──

  it('returns 429 when rate limited', async () => {
    mockRateLimitExceeded()
    const req = createPOST('/api/test', { name: 'a', count: 1 })
    const res = await POST(req)
    const json = await parseJSON<{
      success: boolean
      error: string
      errorCode: string
    }>(res)

    expect(res.status).toBe(429)
    expect(json.success).toBe(false)
    expect(json.errorCode).toBe('RATE_LIMIT_EXCEEDED')
    expect(res.headers.get('Retry-After')).toBe('60')
    expect(res.headers.get('X-RateLimit-Remaining')).toBe('0')
  })

  // ── JSON Parse ──

  it('returns 400 for invalid JSON body', async () => {
    const req = createPOST('/api/test', undefined)
    const res = await POST(req)
    const json = await parseJSON<{ success: boolean; error: string }>(res)

    expect(res.status).toBe(400)
    expect(json.success).toBe(false)
    expect(json.error).toBe('Invalid JSON body')
  })

  // ── Zod Validation ──

  it('returns 400 with field errors on validation failure', async () => {
    const req = createPOST('/api/test', { name: '', count: 0 })
    const res = await POST(req)
    const json = await parseJSON<{
      success: boolean
      errorCode: string
      i18nKey: string
    }>(res)

    expect(res.status).toBe(400)
    expect(json.success).toBe(false)
    expect(json.errorCode).toBe('VALIDATION_ERROR')
    expect(json.i18nKey).toBe('errors.validation.invalidInput')
  })

  it('returns 400 when required fields are missing', async () => {
    const req = createPOST('/api/test', { name: 'hello' })
    const res = await POST(req)

    expect(res.status).toBe(400)
  })

  // ── GenerationError Handling ──

  it('returns mapped status for ProviderError', async () => {
    mockHandler.mockRejectedValue(
      new ProviderError('huggingface', 'Model unavailable'),
    )
    const req = createPOST('/api/test', { name: 'a', count: 1 })
    const res = await POST(req)
    const json = await parseJSON<{
      success: boolean
      errorCode: string
      i18nKey: string
    }>(res)

    expect(res.status).toBe(502)
    expect(json.success).toBe(false)
    expect(json.errorCode).toBe('PROVIDER_ERROR')
    expect(json.i18nKey).toBe('errors.provider.failed')
  })

  it('passes a ProviderError custom status through (504)', async () => {
    mockHandler.mockRejectedValue(
      new ProviderError('gemini', 'Gateway timeout', { status: 504 }),
    )
    const req = createPOST('/api/test', { name: 'a', count: 1 })
    const res = await POST(req)

    expect(res.status).toBe(504)
  })

  it('returns 403 for InsufficientCreditsError', async () => {
    mockHandler.mockRejectedValue(new InsufficientCreditsError())
    const req = createPOST('/api/test', { name: 'a', count: 1 })
    const res = await POST(req)
    const json = await parseJSON<{
      success: boolean
      errorCode: string
    }>(res)

    expect(res.status).toBe(403)
    expect(json.errorCode).toBe('FREE_LIMIT_EXCEEDED')
  })

  it('returns 400 for GenerationValidationError thrown by handler', async () => {
    mockHandler.mockRejectedValue(
      new GenerationValidationError([{ field: 'prompt', message: 'Too long' }]),
    )
    const req = createPOST('/api/test', { name: 'a', count: 1 })
    const res = await POST(req)

    expect(res.status).toBe(400)
  })

  // ── Legacy Service Error ──

  it('handles legacy GenerateImageServiceError', async () => {
    mockHandler.mockRejectedValue(
      new GenerateImageServiceError(
        'RUNNER_MONTHLY_LIMIT_EXCEEDED',
        'Out of credits',
        402,
      ),
    )

    const req = createPOST('/api/test', { name: 'a', count: 1 })
    const res = await POST(req)
    const json = await parseJSON<{
      success: boolean
      error: string
      errorCode: string
    }>(res)

    expect(res.status).toBe(402)
    expect(json.success).toBe(false)
    expect(json.error).toBe('Out of credits')
    expect(json.errorCode).toBe('RUNNER_MONTHLY_LIMIT_EXCEEDED')
  })

  it('returns a provider-specific i18n key for unsupported reference image format errors', async () => {
    mockHandler.mockRejectedValue(
      new GenerateImageServiceError(
        'PROVIDER_ERROR',
        "OpenAI error: Invalid file 'image': unsupported mimetype ('image/avif'). Supported file formats are 'image/jpeg', 'image/png', and 'image/webp'.",
        400,
      ),
    )

    const req = createPOST('/api/test', { name: 'a', count: 1 })
    const res = await POST(req)
    const json = await parseJSON<{
      success: boolean
      errorCode: string
      i18nKey: string
    }>(res)

    expect(res.status).toBe(400)
    expect(json.errorCode).toBe('PROVIDER_ERROR')
    expect(json.i18nKey).toBe('errors.provider.unsupportedOpenAiReferenceImage')
  })

  it('returns a precise i18n key for unreachable reference image errors', async () => {
    mockHandler.mockRejectedValue(
      new GenerateImageServiceError(
        'PROVIDER_ERROR',
        'fal.ai could not download the reference image. The URL is not accessible.',
        400,
      ),
    )

    const req = createPOST('/api/test', { name: 'a', count: 1 })
    const res = await POST(req)
    const json = await parseJSON<{
      success: boolean
      errorCode: string
      i18nKey: string
    }>(res)

    expect(res.status).toBe(400)
    expect(json.errorCode).toBe('PROVIDER_ERROR')
    expect(json.i18nKey).toBe('errors.provider.referenceImageUnreachable')
  })

  // ── Unknown Error ──

  it('returns 500 for unknown errors', async () => {
    mockHandler.mockRejectedValue(new Error('Something broke'))
    const req = createPOST('/api/test', { name: 'a', count: 1 })
    const res = await POST(req)
    const json = await parseJSON<{ success: boolean; error: string }>(res)

    expect(res.status).toBe(500)
    expect(json.success).toBe(false)
    expect(json.error).toBe('An unexpected error occurred. Please try again.')
  })

  it('passes the upstream message through verbatim for transient provider errors', async () => {
    // The whole point of the transient passthrough: the toast must show the
    // actual provider reason (Gemini "high demand", OpenAI "rate limit") so
    // the user can take action — not a generic "try again". So we ASSERT no
    // i18nKey is set, otherwise the client's getApiErrorMessage would resolve
    // it and override the message.
    mockHandler.mockRejectedValue(
      new ProviderTransientError(
        'The selected Gemini model is temporarily unavailable because Google is experiencing high demand.',
      ),
    )
    const req = createPOST('/api/test', { name: 'a', count: 1 })
    const res = await POST(req)
    const json = await parseJSON<{
      success: boolean
      error: string
      errorCode?: string
      i18nKey?: string
    }>(res)

    expect(res.status).toBe(503)
    expect(json.success).toBe(false)
    expect(json.errorCode).toBe('PROVIDER_TRANSIENT')
    expect(json.i18nKey).toBeUndefined()
    expect(json.error).toContain('high demand')
  })

  it('does not surface an unstructured rate-limit upstream message', async () => {
    mockHandler.mockRejectedValue(
      new Error('OpenAI returned: rate limit exceeded, try again in 20s'),
    )
    const req = createPOST('/api/test', { name: 'a', count: 1 })
    const res = await POST(req)
    const json = await parseJSON<{
      success: boolean
      error: string
      errorCode?: string
      i18nKey?: string
    }>(res)

    expect(res.status).toBe(500)
    expect(json.errorCode).toBe('INTERNAL_ERROR')
    expect(json.error).toBe('An unexpected error occurred. Please try again.')
  })

  it('does not leak an internal error just because it contains a transient keyword', async () => {
    mockHandler.mockRejectedValue(
      new Error(
        'Database rate limit table query failed at postgres://internal-host/private',
      ),
    )
    const req = createPOST('/api/test', { name: 'a', count: 1 })
    const res = await POST(req)
    const json = await parseJSON<{
      success: boolean
      error: string
      errorCode: string
    }>(res)

    expect(res.status).toBe(500)
    expect(json.errorCode).toBe('INTERNAL_ERROR')
    expect(json.error).toBe('An unexpected error occurred. Please try again.')
    expect(json.error).not.toContain('internal-host')
  })

  it('returns 503 for database quota errors', async () => {
    mockHandler.mockRejectedValue(
      new Error(
        'Your project has exceeded the data transfer quota. Upgrade your plan to increase limits.',
      ),
    )

    const req = createPOST('/api/test', { name: 'a', count: 1 })
    const res = await POST(req)
    const json = await parseJSON<{
      success: boolean
      error: string
      errorCode: string
      i18nKey: string
    }>(res)

    expect(res.status).toBe(503)
    expect(json.success).toBe(false)
    expect(json.errorCode).toBe('DATABASE_QUOTA_EXCEEDED')
    expect(json.i18nKey).toBe('errors.common.databaseUnavailable')
  })

  it('returns 500 for non-Error thrown values', async () => {
    mockHandler.mockRejectedValue('string error')
    const req = createPOST('/api/test', { name: 'a', count: 1 })
    const res = await POST(req)

    expect(res.status).toBe(500)
  })
})

describe('createApiGetRoute', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockAuthenticated('user_should_not_be_read')
    mockGetHandler.mockResolvedValue({ id: '1', name: 'public' })
  })

  it('can skip Clerk auth for cacheable public routes', async () => {
    const req = createGET('/api/public-test', { taskType: 'portrait' })
    const res = await PUBLIC_GET(req)
    const json = await parseJSON<{ success: boolean; data: TestResult }>(res)

    expect(res.status).toBe(200)
    expect(json).toEqual({ success: true, data: { id: '1', name: 'public' } })
    expect(mockGetHandler).toHaveBeenCalledWith(
      expect.objectContaining({
        clerkId: null,
        data: { taskType: 'portrait' },
      }),
    )
  })
})

describe('createApiDownloadRoute', () => {
  const handler =
    vi.fn<Parameters<typeof createApiDownloadRoute>[0]['handler']>()
  const DOWNLOAD = createApiDownloadRoute({
    routeName: 'GET /api/test/download',
    rateLimit: { limit: 5, windowSeconds: 3600 },
    handler,
  })

  beforeEach(() => {
    vi.clearAllMocks()
    mockAuthenticated()
    mockRateLimitAllowed()
    handler.mockResolvedValue({
      fileName: 'data.json',
      contentType: 'application/json',
      body: new Response('{"a":1}').body!,
    })
  })

  it('streams the file as an attachment nobody else may cache', async () => {
    const response = await DOWNLOAD()

    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('application/json')
    expect(response.headers.get('content-disposition')).toBe(
      'attachment; filename="data.json"',
    )
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(await response.text()).toBe('{"a":1}')
  })

  it('answers in JSON when it cannot start: signed out, too often, broken', async () => {
    mockUnauthenticated()
    expect((await DOWNLOAD()).status).toBe(401)

    mockAuthenticated()
    mockRateLimitExceeded()
    expect((await DOWNLOAD()).status).toBe(429)
    expect(handler).not.toHaveBeenCalled()

    mockRateLimitAllowed()
    handler.mockRejectedValue(new Error('database is down'))
    const response = await DOWNLOAD()
    expect(response.status).toBe(500)
    expect(await parseJSON(response)).toMatchObject({
      success: false,
      errorCode: 'INTERNAL_ERROR',
    })
  })
})

describe('createApiInternalRoute', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockVerifySignature.mockImplementation(() => undefined)
    mockInternalHandler.mockImplementation(async ({ data }) => ({
      received: data.runId,
      count: data.count,
    }))
  })

  it('returns an ApiRequestError response when signature verification rejects', async () => {
    mockVerifySignature.mockImplementation(() => {
      throw new ApiRequestError(
        'INVALID_TEST_SIGNATURE',
        401,
        'errors.auth.unauthorized',
        'Invalid test signature',
      )
    })

    const rawBody = JSON.stringify({ runId: 'run_123', count: 1 })
    const req = createRawPOST('/api/internal/test', rawBody)
    const res = await INTERNAL_POST(req)
    const json = await parseJSON<{
      success: boolean
      errorCode: string
      error: string
    }>(res)

    expect(res.status).toBe(401)
    expect(json.success).toBe(false)
    expect(json.errorCode).toBe('INVALID_TEST_SIGNATURE')
    expect(json.error).toBe('Invalid test signature')
    expect(mockInternalHandler).not.toHaveBeenCalled()
  })

  it('returns 400 with a field-level issue when schema validation fails', async () => {
    const rawBody = JSON.stringify({ runId: '', count: 1 })
    const req = createRawPOST('/api/internal/test', rawBody)
    const res = await INTERNAL_POST(req)
    const json = await parseJSON<{
      success: boolean
      errorCode: string
      error: string
    }>(res)

    expect(res.status).toBe(400)
    expect(json.success).toBe(false)
    expect(json.errorCode).toBe('VALIDATION_ERROR')
    expect(json.error).toContain('Run ID is required')
    expect(mockInternalHandler).not.toHaveBeenCalled()
  })

  it('passes validated data to handler and returns data on success', async () => {
    const rawBody = JSON.stringify({ runId: 'run_123', count: 2 })
    const req = createRawPOST('/api/internal/test', rawBody)
    const res = await INTERNAL_POST(req)
    const json = await parseJSON<{
      success: boolean
      data: InternalRouteResult
    }>(res)

    expect(res.status).toBe(200)
    expect(json.success).toBe(true)
    expect(json.data).toEqual({ received: 'run_123', count: 2 })
    expect(mockVerifySignature).toHaveBeenCalledWith(rawBody, req)
    expect(mockInternalHandler).toHaveBeenCalledWith(
      expect.objectContaining({
        request: req,
        data: { runId: 'run_123', count: 2 },
      }),
    )
  })
})
