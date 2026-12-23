import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'

import { guardUserRoute } from '@/lib/api-route-guard'
import { logger } from '@/lib/logger'
import { ensureUser } from '@/services/user.service'
import { getGenerationsByCharacterCard } from '@/services/generation.service'

const QuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  cursor: z.string().optional(),
})

// ─── GET /api/character-cards/[id]/generations ────────────────────

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const gate = await guardUserRoute(request, {
      routeName: 'GET /api/character-cards/[id]/generations',
    })
    if (gate.response) return gate.response
    const { clerkId } = gate

    const { id: cardId } = await params
    const searchParams = Object.fromEntries(request.nextUrl.searchParams)
    const query = QuerySchema.safeParse(searchParams)
    if (!query.success) {
      return NextResponse.json(
        { success: false, error: 'Invalid query parameters' },
        { status: 400 },
      )
    }

    const dbUser = await ensureUser(clerkId)
    const page = await getGenerationsByCharacterCard(
      cardId,
      dbUser.id,
      query.data,
    )

    return NextResponse.json({
      success: true,
      data: {
        generations: page.generations,
        total: page.total,
        hasMore: page.hasMore,
        nextCursor: page.nextCursor,
      },
    })
  } catch (error) {
    logger.error('[API /api/character-cards/[id]/generations] Error', {
      error: error instanceof Error ? error.message : String(error),
    })
    return NextResponse.json(
      { success: false, error: 'Failed to fetch generations' },
      { status: 500 },
    )
  }
}
