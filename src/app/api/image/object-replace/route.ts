import { RATE_LIMIT_CONFIGS } from '@/constants/config'
import { AI_MODELS } from '@/constants/models'
import { createApiRoute } from '@/lib/api-route-factory'
import {
  persistEditedImage,
  replaceObjects,
  resolveEditApiKey,
  submitIdeogramImageEdit,
} from '@/services/image/image-edit.service'
import { submitOnce } from '@/services/submit-idempotency.service'
import { ensureUser } from '@/services/user.service'
import { ObjectReplaceRequestSchema } from '@/types'
import { ClientRequestIdSchema } from '@/types/client-request-id'

/**
 * 多框编号 + 注释清单一次全改（E3）。
 *
 * ⚠ 收的是**注释清单**不是 mask —— 图上那些 ①②③ 只存在于 UI 和编译出来的
 * prompt 里，喂给模型的始终是干净原图（`docs/references/pages/
 * studio-image-edit.md` §5）。
 */
export const maxDuration = 180

export const POST = createApiRoute({
  maxDuration,
  schema: ObjectReplaceRequestSchema.and(ClientRequestIdSchema),
  rateLimit: RATE_LIMIT_CONFIGS.imageEdit,
  routeName: 'POST /api/image/object-replace',
  handler: async (clerkId, { clientRequestId, ...data }) => {
    if (data.modelId === AI_MODELS.IDEOGRAM_45)
      return submitOnce(clerkId, clientRequestId, (jobId) =>
        submitIdeogramImageEdit(clerkId, data, jobId),
      )
    const user = await ensureUser(clerkId)
    const apiKey = await resolveEditApiKey(user.id, data.modelId, data.apiKeyId)

    const result = await replaceObjects({
      userId: user.id,
      imageUrl: data.imageUrl,
      annotations: data.annotations,
      apiKey,
      modelId: data.modelId,
      options: data.options,
    })

    const generation = await persistEditedImage({
      userId: user.id,
      resultUrl: result.imageUrl,
      sourceGenerationId: data.sourceGenerationId,
      modelId: data.modelId,
      action: 'object-replace',
      width: result.width,
      height: result.height,
    })

    return { ...result, generation }
  },
})
