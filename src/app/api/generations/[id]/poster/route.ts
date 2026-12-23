import 'server-only'

import { NextRequest, NextResponse } from 'next/server'

import { RATE_LIMIT_CONFIGS } from '@/constants/config'
import { uploadGenerationPoster } from '@/services/generation-poster.service'
import { guardUserRoute } from '@/lib/api-route-guard'
import { logger } from '@/lib/logger'

export const maxDuration = 60

/**
 * POST /api/generations/[id]/poster
 *
 * Body: raw image bytes (Content-Type header carries the mime type).
 * Used by `<ModelViewer>` for 3D and by local video uploads after the browser
 * captures a frame, so the asset browser can show a real thumbnail.
 */
export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const gate = await guardUserRoute(request, {
      routeName: 'POST /api/generations/[id]/poster',
      rateLimit: RATE_LIMIT_CONFIGS.assetUpload,
    })
    if (gate.response) return gate.response
    const { clerkId } = gate

    const { id } = await context.params
    if (!id) {
      return NextResponse.json(
        { success: false, error: 'Generation id is required' },
        { status: 400 },
      )
    }

    const mimeType = request.headers.get('content-type') ?? 'image/png'
    const arrayBuffer = await request.arrayBuffer()
    const buffer = Buffer.from(arrayBuffer)

    const generation = await uploadGenerationPoster(
      clerkId,
      id,
      buffer,
      mimeType,
    )

    return NextResponse.json({ success: true, data: { generation } })
  } catch (error) {
    const status =
      error instanceof Error && 'status' in error
        ? (error as { status: number }).status
        : 500
    const message = error instanceof Error ? error.message : 'Unknown error'
    logger.error('POST /api/generations/[id]/poster failed', {
      message,
      status,
    })
    return NextResponse.json({ success: false, error: message }, { status })
  }
}
