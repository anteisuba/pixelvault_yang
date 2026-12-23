import { NextRequest, NextResponse } from 'next/server'
import { auth } from '@clerk/nextjs/server'
import { z } from 'zod'

import { PROFILE } from '@/constants/config'
import type { CreatorProfilePageResponse } from '@/types'
import { limitViewer } from '@/lib/api-route-guard'
import { logger } from '@/lib/logger'
import { getCreatorProfile, getUserByClerkId } from '@/services/user.service'

const QuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(50)
    .default(PROFILE.POLAROID_PAGE_SIZE),
  cursor: z.string().max(256).optional(),
})

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ username: string }> },
) {
  try {
    const { userId: clerkId } = await auth()
    const { response } = await limitViewer(
      request,
      'GET /api/users/[username]',
      clerkId,
    )
    if (response) return response

    const query = QuerySchema.safeParse(
      Object.fromEntries(request.nextUrl.searchParams),
    )
    if (!query.success) {
      return NextResponse.json<CreatorProfilePageResponse>(
        { success: false, error: 'Invalid query parameters' },
        { status: 400 },
      )
    }

    const { username } = await params
    const { page, limit, cursor } = query.data
    const viewer = clerkId ? await getUserByClerkId(clerkId) : null

    const profile = await getCreatorProfile(
      username,
      viewer?.id ?? null,
      page,
      limit,
      cursor,
    )

    if (!profile) {
      return NextResponse.json<CreatorProfilePageResponse>(
        { success: false, error: 'Profile not found' },
        { status: 404 },
      )
    }

    if ('private' in profile) {
      return NextResponse.json(
        {
          success: false,
          error: 'private',
          data: {
            username: profile.username,
            displayName: profile.displayName,
            avatarUrl: profile.avatarUrl,
          },
        },
        { status: 403 },
      )
    }

    return NextResponse.json<CreatorProfilePageResponse>({
      success: true,
      data: profile,
    })
  } catch (error) {
    logger.error('[API /api/users/[username] GET] Error', {
      error: error instanceof Error ? error.message : String(error),
    })
    return NextResponse.json<CreatorProfilePageResponse>(
      { success: false, error: 'Failed to load profile' },
      { status: 500 },
    )
  }
}
