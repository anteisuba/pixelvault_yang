import { NextRequest, NextResponse } from 'next/server'

import { RATE_LIMIT_CONFIGS } from '@/constants/config'
import { NovelAiTagQuerySchema } from '@/types/novelai-tags'
import { guardUserRoute } from '@/lib/api-route-guard'
import {
  NovelAiTagsError,
  suggestNovelAiTags,
} from '@/services/novelai-tags.service'

export async function GET(request: NextRequest) {
  const gate = await guardUserRoute(request, {
    routeName: 'GET /api/novelai/tag-suggestions',
    rateLimit: RATE_LIMIT_CONFIGS.authedRead,
  })
  if (gate.response) return gate.response
  const { clerkId } = gate
  const parsed = NovelAiTagQuerySchema.safeParse(
    Object.fromEntries(request.nextUrl.searchParams),
  )
  if (!parsed.success)
    return NextResponse.json(
      { success: false, error: 'Invalid tag query' },
      { status: 400 },
    )
  try {
    const data = await suggestNovelAiTags(clerkId, parsed.data)
    return NextResponse.json(
      { success: true, data },
      { headers: { 'Cache-Control': 'private, no-store' } },
    )
  } catch (error) {
    return NextResponse.json(
      {
        success: false,
        error: 'NovelAI tag suggestions unavailable',
        errorCode:
          error instanceof NovelAiTagsError ? error.code : 'UPSTREAM_ERROR',
      },
      { status: error instanceof NovelAiTagsError ? error.status : 502 },
    )
  }
}
