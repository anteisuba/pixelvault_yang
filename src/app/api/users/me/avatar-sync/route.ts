import { NextRequest, NextResponse } from 'next/server'

import { RATE_LIMIT_CONFIGS } from '@/constants/config'
import { guardUserRoute } from '@/lib/api-route-guard'
import { logger } from '@/lib/logger'
import { refreshAvatarFromClerk } from '@/services/user.service'

export async function POST(request: NextRequest) {
  try {
    const gate = await guardUserRoute(request, {
      routeName: 'POST /api/users/me/avatar-sync',
      rateLimit: RATE_LIMIT_CONFIGS.outboundProbe,
    })
    if (gate.response) return gate.response
    const { clerkId } = gate

    const user = await refreshAvatarFromClerk(clerkId)
    return NextResponse.json({
      success: true,
      data: { avatarUrl: user?.avatarUrl ?? null },
    })
  } catch (error) {
    logger.error('[API /api/users/me/avatar-sync] Error', {
      error: error instanceof Error ? error.message : String(error),
    })
    return NextResponse.json(
      { success: false, error: 'Failed to sync avatar' },
      { status: 500 },
    )
  }
}
