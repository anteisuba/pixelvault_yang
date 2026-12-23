import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'

import { RATE_LIMIT_CONFIGS } from '@/constants/config'
import { AI_ADAPTER_TYPES } from '@/constants/providers'
import {
  VOICE_API_ERROR_CODES,
  VOICE_LIBRARY_SORT_BY_VALUES,
  VOICE_TRAIN_MAX_FILES,
  VOICE_TRAIN_MAX_FILE_BYTES,
} from '@/constants/voice-cards'
import { ensureUser } from '@/services/user.service'
import { findActiveKeyForAdapter } from '@/services/apiKey.service'
import { listVoices, createVoice } from '@/services/fish-audio-voice.service'
import { createClonedVoiceCard } from '@/features/cards/server'
import { isSupportedAudioMime } from '@/services/audio-reference.service'
import { getFishAudioVoiceLibraryApiKey } from '@/lib/platform-keys'
import { guardUserRoute } from '@/lib/api-route-guard'
import { getClientIp } from '@/lib/client-ip'
import { logger } from '@/lib/logger'
import { rateLimit } from '@/lib/rate-limit'

export const maxDuration = 60
const PUBLIC_VOICE_LIBRARY_CACHE_CONTROL =
  'public, s-maxage=300, stale-while-revalidate=900'

const FISH_AUDIO_KEY_REQUIRED_ERROR = {
  success: false,
  errorCode: VOICE_API_ERROR_CODES.MISSING_API_KEY,
  error: 'Fish Audio API key is required.',
} as const

const PUBLIC_VOICE_LIBRARY_UNAVAILABLE_ERROR = {
  success: false,
  errorCode: VOICE_API_ERROR_CODES.PUBLIC_LIBRARY_UNAVAILABLE,
  error: 'Fish Audio public voice library is unavailable.',
} as const

const VOICE_TRAIN_MAX_TOTAL_BYTES =
  VOICE_TRAIN_MAX_FILES * VOICE_TRAIN_MAX_FILE_BYTES

function isUploadedAudio(value: FormDataEntryValue): value is File {
  if (typeof value !== 'object' || value === null) return false

  const candidate = value as {
    arrayBuffer?: unknown
    size?: unknown
    type?: unknown
  }
  return (
    typeof candidate.arrayBuffer === 'function' &&
    typeof candidate.size === 'number' &&
    typeof candidate.type === 'string'
  )
}

// ─── GET /api/voices — list voices (public + my voices) ──────────

const ListQuerySchema = z.object({
  self: z
    .string()
    .optional()
    .transform((v) => v === 'true'),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(20),
  search: z.string().optional(),
  language: z.string().optional(),
  sortBy: z.enum(VOICE_LIBRARY_SORT_BY_VALUES).optional(),
})

export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url)
    const parsed = ListQuerySchema.safeParse({
      self: searchParams.get('self') ?? undefined,
      page: searchParams.get('page') ?? undefined,
      pageSize: searchParams.get('pageSize') ?? undefined,
      search: searchParams.get('search') ?? undefined,
      language: searchParams.get('language') ?? undefined,
      sortBy: searchParams.get('sortBy') ?? undefined,
    })

    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: 'Invalid query parameters' },
        { status: 400 },
      )
    }

    const { self, page, pageSize, search, language, sortBy } = parsed.data
    if (!self) {
      // 匿名可达 + 平台 key：按 IP 限，挡换参数绕 CDN 缓存刷平台 key。
      const limited = await rateLimit(
        `voices:public:${getClientIp(request.headers)}`,
        RATE_LIMIT_CONFIGS.anonymousPlatformRead,
      )
      if (!limited.success) {
        return NextResponse.json(
          {
            success: false,
            errorCode: VOICE_API_ERROR_CODES.RATE_LIMITED,
            error: 'Too many requests.',
          },
          { status: 429 },
        )
      }

      const publicLibraryApiKey = getFishAudioVoiceLibraryApiKey()
      if (!publicLibraryApiKey) {
        return NextResponse.json(PUBLIC_VOICE_LIBRARY_UNAVAILABLE_ERROR, {
          status: 503,
        })
      }

      const result = await listVoices(publicLibraryApiKey, {
        pageSize,
        pageNumber: page,
        title: search,
        language,
        sortBy,
      })

      const response = NextResponse.json({ success: true, data: result })
      response.headers.set('Cache-Control', PUBLIC_VOICE_LIBRARY_CACHE_CONTROL)
      return response
    }

    const gate = await guardUserRoute(request, {
      routeName: 'GET /api/voices?self=true',
      rateLimit: RATE_LIMIT_CONFIGS.authedRead,
    })
    if (gate.response) return gate.response
    const { clerkId } = gate

    const dbUser = await ensureUser(clerkId)
    const apiKey = await findActiveKeyForAdapter(
      dbUser.id,
      AI_ADAPTER_TYPES.FISH_AUDIO,
    )

    if (!apiKey) {
      return NextResponse.json(FISH_AUDIO_KEY_REQUIRED_ERROR, { status: 400 })
    }

    const result = await listVoices(apiKey.keyValue, {
      self: true,
      pageSize,
      pageNumber: page,
      title: search,
      language,
      sortBy,
    })

    return NextResponse.json({ success: true, data: result })
  } catch (error) {
    logger.error('GET /api/voices error', {
      error: error instanceof Error ? error.message : String(error),
    })
    return NextResponse.json(
      { success: false, error: 'Failed to list voices' },
      { status: 500 },
    )
  }
}

// ─── POST /api/voices — create voice (clone) ─────────────────────

export async function POST(request: NextRequest) {
  try {
    const gate = await guardUserRoute(request, {
      routeName: 'POST /api/voices',
      rateLimit: RATE_LIMIT_CONFIGS.sensitiveWrite,
    })
    if (gate.response) return gate.response
    const { clerkId } = gate

    const dbUser = await ensureUser(clerkId)
    const apiKey = await findActiveKeyForAdapter(
      dbUser.id,
      AI_ADAPTER_TYPES.FISH_AUDIO,
    )

    if (!apiKey) {
      return NextResponse.json(FISH_AUDIO_KEY_REQUIRED_ERROR, { status: 400 })
    }

    const contentLength = Number(request.headers.get('content-length') ?? 0)
    if (contentLength > VOICE_TRAIN_MAX_TOTAL_BYTES * 1.05) {
      return NextResponse.json(
        {
          success: false,
          error: 'Voice upload exceeds the total size limit.',
          errorCode: 'VOICE_UPLOAD_TOO_LARGE',
        },
        { status: 413 },
      )
    }

    const formData = await request.formData()
    const title = formData.get('title')
    if (!title || typeof title !== 'string' || !title.trim()) {
      return NextResponse.json(
        { success: false, error: 'Title is required' },
        { status: 400 },
      )
    }

    // Collect voice files
    const voiceEntries = formData.getAll('voices')
    const voiceFiles = voiceEntries.filter(isUploadedAudio)
    if (voiceFiles.length === 0) {
      return NextResponse.json(
        { success: false, error: 'At least one voice audio file is required' },
        { status: 400 },
      )
    }
    if (voiceFiles.length !== voiceEntries.length) {
      return NextResponse.json(
        {
          success: false,
          error: 'Every voice upload must be an audio file.',
          errorCode: 'UNSUPPORTED_VOICE_FILE_TYPE',
        },
        { status: 400 },
      )
    }
    if (voiceFiles.length > VOICE_TRAIN_MAX_FILES) {
      return NextResponse.json(
        {
          success: false,
          error: `A maximum of ${VOICE_TRAIN_MAX_FILES} voice files is allowed.`,
          errorCode: 'TOO_MANY_VOICE_FILES',
        },
        { status: 413 },
      )
    }

    for (const file of voiceFiles) {
      if (!isSupportedAudioMime(file.type)) {
        return NextResponse.json(
          {
            success: false,
            error: 'Every voice upload must be an audio file.',
            errorCode: 'UNSUPPORTED_VOICE_FILE_TYPE',
          },
          { status: 400 },
        )
      }
      if (file.size > VOICE_TRAIN_MAX_FILE_BYTES) {
        return NextResponse.json(
          {
            success: false,
            error: `Each voice file must be ${Math.round(
              VOICE_TRAIN_MAX_FILE_BYTES / 1024 / 1024,
            )} MB or smaller.`,
            errorCode: 'VOICE_FILE_TOO_LARGE',
          },
          { status: 413 },
        )
      }
    }

    const voices: Buffer[] = []
    const voiceFileNames: string[] = []
    for (const file of voiceFiles) {
      const arrayBuffer = await file.arrayBuffer()
      voices.push(Buffer.from(arrayBuffer))
      voiceFileNames.push(file.name)
    }

    // Optional texts
    const textsRaw = formData.getAll('texts') as string[]
    const texts = textsRaw.length > 0 ? textsRaw : undefined

    const description = formData.get('description') as string | null
    const enhance = formData.get('enhance_audio_quality') === 'true'

    const voice = await createVoice(apiKey.keyValue, {
      title: title.trim(),
      voices,
      voiceFileNames,
      texts,
      visibility: 'private',
      description: description ?? undefined,
      enhanceAudioQuality: enhance,
    })

    const sample = voice.samples.find((item) => item.audio || item.text)
    const voiceCard = await createClonedVoiceCard(clerkId, {
      name: voice.title || title.trim(),
      voiceId: voice.id,
      referenceAudioUrl: sample?.audio || null,
      sampleText: texts?.[0] ?? sample?.text ?? null,
    })

    return NextResponse.json(
      { success: true, data: voice, voiceCard },
      { status: 201 },
    )
  } catch (error) {
    logger.error('POST /api/voices error', {
      error: error instanceof Error ? error.message : String(error),
    })
    return NextResponse.json(
      { success: false, error: 'Failed to create voice' },
      { status: 500 },
    )
  }
}
