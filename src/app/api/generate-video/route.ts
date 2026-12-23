import { GenerateVideoRequestSchema } from '@/types'
import { ClientRequestIdSchema } from '@/types/client-request-id'
import { submitVideoGeneration } from '@/services/generate-video.service'
import { submitOnce } from '@/services/submit-idempotency.service'
import { createApiRoute } from '@/lib/api-route-factory'
import { RATE_LIMIT_CONFIGS } from '@/constants/config'

export const maxDuration = 240

export const POST = createApiRoute({
  maxDuration,
  schema: GenerateVideoRequestSchema.and(ClientRequestIdSchema),
  rateLimit: RATE_LIMIT_CONFIGS.generateVideo,
  routeName: 'POST /api/generate-video',
  handler: async (clerkId, { clientRequestId, ...data }) =>
    submitOnce(clerkId, clientRequestId, (jobId) =>
      submitVideoGeneration(clerkId, data, jobId),
    ),
})
