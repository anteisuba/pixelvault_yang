import { NextResponse } from 'next/server'

import type { UsageSummary } from '@/types'
import { guardUserRoute } from '@/lib/api-route-guard'
import { ensureUser } from '@/services/user.service'
import { getUserUsageSummary } from '@/services/usage.service'

export async function GET(request: Request) {
  const gate = await guardUserRoute(request, {
    routeName: 'GET /api/usage-summary',
  })
  if (gate.response) return gate.response
  const { clerkId } = gate

  const user = await ensureUser(clerkId)
  const usageSummary = await getUserUsageSummary(user.id)

  const summary: UsageSummary = usageSummary
    ? {
        ...usageSummary,
        lastRequestAt: usageSummary.lastRequestAt?.toISOString() ?? null,
      }
    : {
        totalRequests: 0,
        successfulRequests: 0,
        failedRequests: 0,
        last30DaysRequests: 0,
        lastRequestAt: null,
      }

  return NextResponse.json(summary)
}
