import { GenerateAudioRequestSchema } from '@/types'
import { ClientRequestIdSchema } from '@/types/client-request-id'
import { submitAudioGeneration } from '@/services/generate-audio.service'
import { submitOnce } from '@/services/submit-idempotency.service'
import { createApiRoute } from '@/lib/api-route-factory'
import { RATE_LIMIT_CONFIGS } from '@/constants/config'

// 同步的那几种音频在请求里等服务商出完，120 秒不够。
export const maxDuration = 300

export const POST = createApiRoute({
  maxDuration,
  schema: GenerateAudioRequestSchema.and(ClientRequestIdSchema),
  rateLimit: RATE_LIMIT_CONFIGS.generateAudio,
  routeName: 'POST /api/generate-audio',
  handler: async (clerkId, { clientRequestId, ...data }) =>
    submitOnce(clerkId, clientRequestId, (jobId) =>
      submitAudioGeneration(clerkId, data, { jobId }),
    ),
})
