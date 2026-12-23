import 'server-only'

import { RATE_LIMIT_CONFIGS } from '@/constants/config'
import { createApiGetRoute } from '@/lib/api-route-factory'
import {
  HuggingFaceLoraSearchQuerySchema,
  type HuggingFaceLoraSearchResult,
} from '@/types'
import { searchHuggingFaceLoras } from '@/features/lora/server'

const PUBLIC_CACHE = 'public, s-maxage=300, stale-while-revalidate=1800'

/**
 * GET /api/lora-assets/huggingface
 *
 * Discovery endpoint. It returns repositories plus concrete
 * SafeTensors files; the authenticated favorite route persists the selected
 * file into the user's LoRA library.
 */
export const GET = createApiGetRoute({
  schema: HuggingFaceLoraSearchQuerySchema,
  routeName: 'GET /api/lora-assets/huggingface',
  rateLimit: RATE_LIMIT_CONFIGS.authedRead,
  cacheHeader: PUBLIC_CACHE,
  handler: async ({ data }): Promise<HuggingFaceLoraSearchResult> =>
    searchHuggingFaceLoras(data),
})
