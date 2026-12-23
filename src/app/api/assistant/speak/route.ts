import 'server-only'

import { RATE_LIMIT_CONFIGS } from '@/constants/config'
import { createApiRoute } from '@/lib/api-route-factory'
import { submitOnce } from '@/services/submit-idempotency.service'
import { speakAsPersona } from '@/services/voice-speak.service'
import { AssistantSpeakRequestSchema } from '@/types/assistant-speak'
import { ClientRequestIdSchema } from '@/types/client-request-id'

/** 对话里 🔊 念她的回复（②c-2）：派一条念的任务，回 jobId，客户端用音频状态那条路等它好。 */
export const POST = createApiRoute({
  schema: AssistantSpeakRequestSchema.and(ClientRequestIdSchema),
  routeName: 'POST /api/assistant/speak',
  rateLimit: RATE_LIMIT_CONFIGS.generateAudio,
  handler: async (clerkId, { clientRequestId, ...data }) =>
    submitOnce(clerkId, clientRequestId, (jobId) =>
      speakAsPersona(clerkId, data, jobId),
    ),
})
