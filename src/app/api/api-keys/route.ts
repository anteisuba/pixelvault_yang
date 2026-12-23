import 'server-only'

import { z } from 'zod'

import { CreateApiKeySchema } from '@/types'
import { isH3PublicEnabled, RATE_LIMIT_CONFIGS } from '@/constants/config'
import { isAdmin, isH3QuotaExempt } from '@/lib/admin'
import { ensureUser } from '@/services/user.service'
import { listUserApiKeys, createApiKey } from '@/services/apiKey.service'
import { createApiGetRoute, createApiRoute } from '@/lib/api-route-factory'

export const GET = createApiGetRoute({
  schema: z.object({}),
  routeName: 'GET /api/api-keys',
  requireAuth: true,
  rateLimit: RATE_LIMIT_CONFIGS.authedRead,
  extraHeaders: ({ clerkId }) => {
    const headers: Record<string, string> = {}
    if (clerkId && isAdmin(clerkId)) headers['X-ANTEI-Admin'] = '1'
    if (!isH3PublicEnabled() && !(clerkId && isH3QuotaExempt(clerkId))) {
      headers['X-ANTEI-H3-Public'] = '0'
    }
    return Object.keys(headers).length > 0 ? headers : undefined
  },
  handler: async ({ clerkId }) => {
    const dbUser = await ensureUser(clerkId!)
    return listUserApiKeys(dbUser.id)
  },
})

export const POST = createApiRoute({
  schema: CreateApiKeySchema,
  routeName: 'POST /api/api-keys',
  rateLimit: RATE_LIMIT_CONFIGS.sensitiveWrite,
  handler: async (clerkId, data) => {
    const dbUser = await ensureUser(clerkId)
    return createApiKey(
      dbUser.id,
      data.modelId,
      data.adapterType,
      data.providerConfig,
      data.label,
      data.keyValue,
    )
  },
})
