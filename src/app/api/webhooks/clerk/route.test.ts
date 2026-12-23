import { NextRequest } from 'next/server'
import { headers } from 'next/headers'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { POST } from './route'
import {
  provisionVerifiedClerkUser,
  closeUserAccount,
} from '@/services/user.service'
import { logger } from '@/lib/logger'

const verifiedEvent = vi.hoisted(() => ({ value: {} as object }))

vi.mock('server-only', () => ({}))
vi.mock('next/headers', () => ({
  headers: vi.fn(),
}))
vi.mock('svix', () => ({
  Webhook: vi.fn(function WebhookMock() {
    return {
      verify: vi.fn(() => verifiedEvent.value),
    }
  }),
}))
vi.mock('@/services/user.service', () => ({
  provisionVerifiedClerkUser: vi.fn(),
  closeUserAccount: vi.fn(),
}))
vi.mock('@/lib/logger', () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}))

const VALID_SVIX_HEADERS: Record<string, string> = {
  'svix-id': 'msg_test',
  'svix-timestamp': String(Math.floor(Date.now() / 1000)),
  'svix-signature': 'v1,fake-sig',
}

function makeFakeRequest(body: object) {
  return new NextRequest('http://localhost/api/webhooks/clerk', {
    method: 'POST',
    body: JSON.stringify(body),
    headers: {
      'content-type': 'application/json',
    },
  })
}

function mockHeaders(extra: Record<string, string> = {}) {
  const map = { ...VALID_SVIX_HEADERS, ...extra }
  vi.mocked(headers).mockResolvedValue(
    new Headers(map) as Awaited<ReturnType<typeof headers>>,
  )
}

function mockWebhookVerify(result: object) {
  verifiedEvent.value = result
}

beforeEach(() => {
  vi.clearAllMocks()
  process.env.CLERK_WEBHOOK_SECRET = 'test-secret'
})

describe('POST /api/webhooks/clerk', () => {
  it('returns 400 when svix headers are missing', async () => {
    vi.mocked(headers).mockResolvedValue(
      new Headers() as Awaited<ReturnType<typeof headers>>,
    )

    const res = await POST(makeFakeRequest({}))

    expect(res.status).toBe(400)
  })

  it('provisions user.created only from a verified primary email', async () => {
    mockHeaders()
    mockWebhookVerify({
      type: 'user.created',
      data: {
        id: 'clerk_abc',
        primary_email_address_id: 'email_primary',
        email_addresses: [
          {
            id: 'email_primary',
            email_address: 'test@example.com',
            verification: { status: 'verified' },
          },
        ],
        first_name: 'Test',
        last_name: 'User',
        image_url: 'https://example.com/avatar.jpg',
        has_image: true,
        username: null,
      },
    })

    const res = await POST(makeFakeRequest({}))

    expect(res.status).toBe(200)
    expect(provisionVerifiedClerkUser).toHaveBeenCalledWith({
      clerkId: 'clerk_abc',
      email: 'test@example.com',
      emailVerificationStatus: 'verified',
      displayName: 'Test User',
      avatarUrl: 'https://example.com/avatar.jpg',
      fromNotice: true,
    })
  })

  it('⭐ has_image false（Clerk 自己画的默认头像）→ 不当头像存', async () => {
    mockHeaders()
    mockWebhookVerify({
      type: 'user.created',
      data: {
        id: 'clerk_abc',
        primary_email_address_id: 'email_primary',
        email_addresses: [
          {
            id: 'email_primary',
            email_address: 'test@example.com',
            verification: { status: 'verified' },
          },
        ],
        first_name: 'Test',
        last_name: 'User',
        image_url: 'https://img.clerk.com/eyJ0eXBlIjoiZGVmYXVsdCJ9',
        has_image: false,
        username: null,
      },
    })

    await POST(makeFakeRequest({}))

    expect(provisionVerifiedClerkUser).toHaveBeenCalledWith(
      expect.objectContaining({ avatarUrl: null }),
    )
  })

  it('returns 200 without provisioning an unverified user.created event', async () => {
    mockHeaders()
    mockWebhookVerify({
      type: 'user.created',
      data: {
        id: 'clerk_unverified',
        primary_email_address_id: 'email_primary',
        email_addresses: [
          {
            id: 'email_primary',
            email_address: 'unverified@example.com',
            verification: { status: 'unverified' },
          },
        ],
      },
    })

    const res = await POST(makeFakeRequest({}))

    expect(res.status).toBe(200)
    expect(provisionVerifiedClerkUser).not.toHaveBeenCalled()
    expect(logger.warn).toHaveBeenCalledWith(
      'Clerk user event skipped until primary email is verified',
      {
        clerkId: 'clerk_unverified',
        eventType: 'user.created',
      },
    )
  })

  it('provisions user.updated when its primary email is verified', async () => {
    mockHeaders()
    mockWebhookVerify({
      type: 'user.updated',
      data: {
        id: 'clerk_abc',
        primary_email_address_id: 'email_primary',
        email_addresses: [
          {
            id: 'email_secondary',
            email_address: 'secondary@example.com',
          },
          {
            id: 'email_primary',
            email_address: 'updated@example.com',
            verification: { status: 'verified' },
          },
        ],
        first_name: 'Updated',
        last_name: 'Name',
        image_url: 'https://example.com/avatar.jpg',
        has_image: true,
        username: 'updateduser',
      },
    })

    const res = await POST(makeFakeRequest({}))

    expect(res.status).toBe(200)
    expect(provisionVerifiedClerkUser).toHaveBeenCalledWith({
      clerkId: 'clerk_abc',
      email: 'updated@example.com',
      emailVerificationStatus: 'verified',
      displayName: 'Updated Name',
      avatarUrl: 'https://example.com/avatar.jpg',
      fromNotice: true,
    })
  })

  it('skips user.updated when it lacks a verified primary email match', async () => {
    mockHeaders()
    mockWebhookVerify({
      type: 'user.updated',
      data: {
        id: 'clerk_abc',
        primary_email_address_id: 'email_missing',
        email_addresses: [
          {
            id: 'email_secondary',
            email_address: 'secondary@example.com',
          },
        ],
        first_name: 'Updated',
        last_name: 'Name',
        image_url: null,
        has_image: false,
        username: null,
      },
    })

    const res = await POST(makeFakeRequest({}))

    expect(res.status).toBe(200)
    expect(provisionVerifiedClerkUser).not.toHaveBeenCalled()
  })

  it('handles user.deleted and calls closeUserAccount', async () => {
    mockHeaders()
    mockWebhookVerify({
      type: 'user.deleted',
      data: { id: 'clerk_abc', deleted: true },
    })

    const res = await POST(makeFakeRequest({}))

    expect(res.status).toBe(200)
    expect(closeUserAccount).toHaveBeenCalledWith('clerk_abc')
  })

  it('returns 200 and ignores unknown event types', async () => {
    mockHeaders()
    mockWebhookVerify({ type: 'session.created', data: { id: 'session_abc' } })

    const res = await POST(makeFakeRequest({}))

    expect(res.status).toBe(200)
    expect(provisionVerifiedClerkUser).not.toHaveBeenCalled()
    expect(closeUserAccount).not.toHaveBeenCalled()
    expect(logger.info).toHaveBeenCalledWith(
      'Unhandled Clerk webhook event ignored',
      { eventType: 'session.created' },
    )
  })
})
