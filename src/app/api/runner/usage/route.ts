import 'server-only'

import { NextResponse } from 'next/server'

import { guardUserRoute } from '@/lib/api-route-guard'
import { logger } from '@/lib/logger'
import { getRunnerUsage } from '@/services/usage.service'
import { ensureUser } from '@/services/user.service'
import type { RunnerUsageResult } from '@/types'

interface SuccessBody {
  success: true
  data: RunnerUsageResult
}
interface ErrorBody {
  success: false
  error: string
}

// 当前用户的 runner 月度额度——随每次生成变化，不缓存。
export async function GET(
  request: Request,
): Promise<NextResponse<SuccessBody | ErrorBody>> {
  const gate = await guardUserRoute(request, {
    routeName: 'GET /api/runner/usage',
  })
  if (gate.response) return gate.response
  const { clerkId } = gate

  try {
    const dbUser = await ensureUser(clerkId)
    const data = await getRunnerUsage(dbUser.id)
    const response = NextResponse.json<SuccessBody>({ success: true, data })
    response.headers.set('Cache-Control', 'no-store')
    return response
  } catch (error) {
    logger.warn('GET /api/runner/usage failed', {
      error: error instanceof Error ? error.message : 'Unknown',
    })
    return NextResponse.json<ErrorBody>(
      { success: false, error: 'Failed to load runner usage' },
      { status: 502 },
    )
  }
}
