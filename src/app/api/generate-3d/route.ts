import { Generate3DRequestSchema } from '@/types'
import { ClientRequestIdSchema } from '@/types/client-request-id'
import { submit3DGeneration } from '@/services/generate-3d.service'
import { submitOnce } from '@/services/submit-idempotency.service'
import { createApiRoute } from '@/lib/api-route-factory'
import { RATE_LIMIT_CONFIGS } from '@/constants/config'

export const maxDuration = 240

export const POST = createApiRoute({
  maxDuration,
  schema: Generate3DRequestSchema.and(ClientRequestIdSchema),
  rateLimit: RATE_LIMIT_CONFIGS.generateVideo,
  routeName: 'POST /api/generate-3d',
  handler: async (clerkId, { clientRequestId, ...data }) =>
    submitOnce(clerkId, clientRequestId, (jobId) =>
      submit3DGeneration(clerkId, data, jobId),
    ),
})
