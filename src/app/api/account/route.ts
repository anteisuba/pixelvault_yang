import { RATE_LIMIT_CONFIGS } from '@/constants/config'
import { createApiRoute } from '@/lib/api-route-factory'
import { closeOwnAccount } from '@/services/account.service'
import { CloseAccountRequestSchema } from '@/types/account'

/** 注销账号。请求体是本人照着输的登录邮箱。 */
export const DELETE = createApiRoute<typeof CloseAccountRequestSchema, null>({
  schema: CloseAccountRequestSchema,
  routeName: 'DELETE /api/account',
  rateLimit: RATE_LIMIT_CONFIGS.sensitiveWrite,
  handler: async (clerkId, { email }) => {
    await closeOwnAccount(clerkId, email)
    return null
  },
})
