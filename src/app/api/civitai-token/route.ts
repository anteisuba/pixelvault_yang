import 'server-only'

import { NextResponse } from 'next/server'
import { z } from 'zod'

import { CivitaiTokenSchema } from '@/types'
import { RATE_LIMIT_CONFIGS } from '@/constants/config'
import {
  setCivitaiToken,
  hasCivitaiToken,
  deleteCivitaiToken,
} from '@/features/lora/server'
import { createApiGetRoute, createApiRoute } from '@/lib/api-route-factory'
import { guardUserRoute } from '@/lib/api-route-guard'

export const GET = createApiGetRoute({
  schema: z.object({}),
  routeName: 'GET /api/civitai-token',
  requireAuth: true,
  rateLimit: RATE_LIMIT_CONFIGS.authedRead,
  handler: async ({ clerkId }) => {
    const hasToken = await hasCivitaiToken(clerkId!)
    return { hasToken }
  },
})

export const PUT = createApiRoute({
  schema: CivitaiTokenSchema,
  routeName: 'PUT /api/civitai-token',
  rateLimit: RATE_LIMIT_CONFIGS.sensitiveWrite,
  handler: async (clerkId, data) => {
    await setCivitaiToken(clerkId, data.token)
    return {}
  },
})

// DELETE is intentionally manual: no path param and no body — factory gap
export async function DELETE(request: Request) {
  const gate = await guardUserRoute(request, {
    routeName: 'DELETE /api/civitai-token',
    rateLimit: RATE_LIMIT_CONFIGS.sensitiveWrite,
  })
  if (gate.response) return gate.response
  const { clerkId } = gate
  await deleteCivitaiToken(clerkId)
  return NextResponse.json({ success: true })
}
