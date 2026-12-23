import 'server-only'

import { NextResponse, type NextRequest } from 'next/server'

import { guardUserRoute } from '@/lib/api-route-guard'
import {
  cancelRenderJob,
  type RenderJobView,
} from '@/services/video/render-video.service'

export const runtime = 'nodejs'

// ─── POST /api/studio/render/[jobId]/cancel ──────────────────────

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ jobId: string }> },
): Promise<NextResponse> {
  const gate = await guardUserRoute(request, {
    routeName: 'POST /api/studio/render/[jobId]/cancel',
  })
  if (gate.response) return gate.response
  const { clerkId } = gate
  const { jobId } = await context.params
  const job: RenderJobView | null = await cancelRenderJob(clerkId, jobId)
  if (!job) {
    return NextResponse.json(
      { success: false, error: 'Not found', errorCode: 'NOT_FOUND' },
      { status: 404 },
    )
  }
  return NextResponse.json({ success: true, data: job })
}
