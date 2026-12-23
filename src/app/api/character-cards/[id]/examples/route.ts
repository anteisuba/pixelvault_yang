import 'server-only'

import { RATE_LIMIT_CONFIGS } from '@/constants/config'
import { createApiPostByIdRoute } from '@/lib/api-route-factory'
import { addCharacterExample } from '@/features/cards/server'
import { CharacterExampleAddSchema } from '@/types'

export const POST = createApiPostByIdRoute({
  schema: CharacterExampleAddSchema,
  routeName: 'POST /api/character-cards/[id]/examples',
  rateLimit: RATE_LIMIT_CONFIGS.authedWrite,
  handler: async (clerkId, id, data) => addCharacterExample(clerkId, id, data),
})
