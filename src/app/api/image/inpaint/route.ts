import { RATE_LIMIT_CONFIGS } from '@/constants/config'
import { AI_MODELS } from '@/constants/models'
import { createApiRoute } from '@/lib/api-route-factory'
import {
  inpaintImage,
  persistEditedImage,
  resolveEditApiKey,
  submitIdeogramImageEdit,
} from '@/services/image/image-edit.service'
import { submitOnce } from '@/services/submit-idempotency.service'
import { ensureUser } from '@/services/user.service'
import { InpaintRequestSchema } from '@/types'
import { ClientRequestIdSchema } from '@/types/client-request-id'

export const maxDuration = 180

export const POST = createApiRoute({
  maxDuration,
  schema: InpaintRequestSchema.and(ClientRequestIdSchema),
  rateLimit: RATE_LIMIT_CONFIGS.imageEdit,
  routeName: 'POST /api/image/inpaint',
  handler: async (clerkId, { clientRequestId, ...data }) => {
    if (data.modelId === AI_MODELS.IDEOGRAM_45)
      return submitOnce(clerkId, clientRequestId, (jobId) =>
        submitIdeogramImageEdit(clerkId, data, jobId),
      )
    const user = await ensureUser(clerkId)
    const apiKey = await resolveEditApiKey(user.id, data.modelId, data.apiKeyId)
    const result = await inpaintImage({
      userId: user.id,
      imageUrl: data.imageUrl,
      maskImageUrl: data.maskImageUrl,
      prompt: data.prompt,
      apiKey,
      negativePrompt: data.negativePrompt,
      modelId: data.modelId,
      options: data.options,
    })
    const generation = await persistEditedImage({
      userId: user.id,
      resultUrl: result.imageUrl,
      sourceGenerationId: data.sourceGenerationId,
      modelId: data.modelId,
      prompt: data.prompt,
      action: 'inpaint',
      width: result.width,
      height: result.height,
    })

    return { ...result, generation }
  },
})
