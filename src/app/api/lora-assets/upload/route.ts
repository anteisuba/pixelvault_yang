import { RATE_LIMIT_CONFIGS } from '@/constants/config'
import { createLocalLoraDirectUpload } from '@/features/lora/server'
import { createApiRoute } from '@/lib/api-route-factory'
import { CreateLocalLoraUploadRequestSchema } from '@/types'

export const maxDuration = 10

/**
 * POST /api/lora-assets/upload
 *
 * Stage 1 of browser-direct local `.safetensors` LoRA upload: signs a single
 * R2 PUT under `lora-weights/<userId>/` so multi-hundred-MB weights never
 * pass through a Next.js function.
 */
export const POST = createApiRoute({
  maxDuration,
  schema: CreateLocalLoraUploadRequestSchema,
  rateLimit: RATE_LIMIT_CONFIGS.assetUpload,
  routeName: 'POST /api/lora-assets/upload',
  handler: async (clerkId, data) => {
    return await createLocalLoraDirectUpload(clerkId, data)
  },
})
