import { RATE_LIMIT_CONFIGS } from '@/constants/config'
import { completeLocalLoraDirectUpload } from '@/features/lora/server'
import { createApiRoute } from '@/lib/api-route-factory'
import { CompleteLocalLoraUploadRequestSchema } from '@/types'

export const maxDuration = 30

/**
 * POST /api/lora-assets/upload/complete
 *
 * Stage 3 of browser-direct local `.safetensors` LoRA upload: verifies the
 * object size + SafeTensors header via bounded R2 byte ranges and registers
 * the LoRA under the user's library (`source: 'trained'`, `provider: 'local'`).
 */
export const POST = createApiRoute({
  maxDuration,
  schema: CompleteLocalLoraUploadRequestSchema,
  rateLimit: RATE_LIMIT_CONFIGS.assetUpload,
  routeName: 'POST /api/lora-assets/upload/complete',
  handler: async (clerkId, data) => {
    return await completeLocalLoraDirectUpload(clerkId, data)
  },
})
