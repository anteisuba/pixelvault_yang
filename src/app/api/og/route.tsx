import { ImageResponse } from 'next/og'
import { NextRequest } from 'next/server'
import { getTranslations } from 'next-intl/server'

import { SITE_NAME } from '@/constants/config'
import { isAppLocale, routing, type AppLocale } from '@/i18n/routing'
import { limitViewer } from '@/lib/api-route-guard'
import {
  BRAND_ACCENT,
  BRAND_BG,
  BRAND_BORDER,
  BRAND_FG,
  BRAND_MUTED,
} from '@/lib/design-tokens'
import {
  getGenerationModel3DVisualUrl,
  getGenerationPreviewUrl,
  getGenerationVideoPosterUrl,
} from '@/lib/generation-media'
import { getTranslatedModelLabel } from '@/lib/model-options'
import { getPublicGenerationById } from '@/services/generation.service'
import { getCreatorProfile } from '@/services/user.service'
import type { GenerationRecord } from '@/types'

export const runtime = 'nodejs'

const BRAND = SITE_NAME
const BG = BRAND_BG
const FG = BRAND_FG
const MUTED = BRAND_MUTED
const ACCENT = BRAND_ACCENT
const BORDER = BRAND_BORDER

/**
 * Dynamic OG image generation.
 *
 * Usage:
 *   /api/og?type=generation&id=<generationId>&locale=<locale>
 *   /api/og?type=profile&username=<username>&locale=<locale>
 */
export async function GET(request: NextRequest) {
  const { response } = await limitViewer(request, 'GET /api/og', null)
  if (response) return response

  const { searchParams } = request.nextUrl
  const type = searchParams.get('type')
  const requested = searchParams.get('locale') ?? ''
  const locale = isAppLocale(requested) ? requested : routing.defaultLocale

  if (type === 'generation') {
    return generateGenerationOG(searchParams.get('id'), locale)
  }
  if (type === 'profile') {
    return generateProfileOG(searchParams.get('username'), locale)
  }

  return new Response('Missing or invalid type parameter', { status: 400 })
}

// ─── Generation OG ──────────────────────────────────────────────

/** 能当图片画的那张；声音没有，视频和 3D 拿不到封面也没有（⛔ 把视频、模型文件塞给 `<img>`）。 */
function stillOf(generation: GenerationRecord): string | null {
  if (generation.outputType === 'AUDIO') return null
  if (generation.outputType === 'VIDEO')
    return getGenerationVideoPosterUrl(generation)
  if (generation.outputType === 'MODEL_3D')
    return getGenerationModel3DVisualUrl(generation)
  return getGenerationPreviewUrl(generation)
}

async function generateGenerationOG(id: string | null, locale: AppLocale) {
  if (!id) {
    return new Response('Missing id', { status: 400 })
  }

  // 公开读取：可见性判据在查询里（`isPublic: true`），拿不到行就是没有可
  // 公开的东西可画。
  const generation = await getPublicGenerationById(id)
  if (!generation) {
    return fallbackOG()
  }

  const promptSnippet = generation.isPromptPublic
    ? generation.prompt.length > 120
      ? generation.prompt.slice(0, 117) + '...'
      : generation.prompt
    : generation.creator
      ? `@${generation.creator.username}`
      : ''

  const isVideo = generation.outputType === 'VIDEO'
  const still = stillOf(generation)
  const tModels = await getTranslations({ locale, namespace: 'Models' })

  return new ImageResponse(
    <div
      style={{
        width: '100%',
        height: '100%',
        display: 'flex',
        backgroundColor: BG,
      }}
    >
      {/* Left: image preview */}
      <div
        style={{
          width: 630,
          height: 630,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: '#f0efe8',
          overflow: 'hidden',
          position: 'relative',
        }}
      >
        {still && (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={still}
            alt=""
            width={630}
            height={630}
            style={{ objectFit: 'cover', width: '100%', height: '100%' }}
          />
        )}
        {isVideo && (
          <div
            style={{
              position: 'absolute',
              bottom: 20,
              left: 20,
              backgroundColor: 'rgba(0,0,0,0.6)',
              padding: 14,
              borderRadius: 28,
              display: 'flex',
            }}
          >
            <svg width="28" height="28" viewBox="0 0 24 24">
              <path d="M7 4v16l13-8z" fill="#fff" />
            </svg>
          </div>
        )}
      </div>

      {/* Right: metadata */}
      <div
        style={{
          flex: 1,
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
          padding: '48px 40px',
        }}
      >
        {/* Accent bar */}
        <div
          style={{
            width: 48,
            height: 4,
            backgroundColor: ACCENT,
            borderRadius: 2,
            display: 'flex',
          }}
        />

        {/* Prompt */}
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 16,
            marginTop: 24,
          }}
        >
          <p
            style={{
              fontSize: 28,
              color: FG,
              lineHeight: 1.4,
              fontFamily: 'serif',
              margin: 0,
            }}
          >
            {promptSnippet}
          </p>
        </div>

        {/* Model + dimensions */}
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            marginTop: 'auto',
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
            }}
          >
            <span
              style={{
                fontSize: 16,
                color: MUTED,
              }}
            >
              {getTranslatedModelLabel(tModels, generation.model)}
            </span>
            {generation.width > 0 && generation.height > 0 && (
              <span style={{ fontSize: 16, color: MUTED }}>
                {`${generation.width}×${generation.height}`}
              </span>
            )}
          </div>

          {/* Brand */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              borderTop: `1px solid ${BORDER}`,
              paddingTop: 16,
              marginTop: 8,
            }}
          >
            <span
              style={{
                fontSize: 22,
                fontWeight: 700,
                color: FG,
                letterSpacing: -0.5,
              }}
            >
              {BRAND}
            </span>
          </div>
        </div>
      </div>
    </div>,
    { width: 1200, height: 630 },
  )
}

// ─── Profile OG ─────────────────────────────────────────────────

async function generateProfileOG(username: string | null, locale: AppLocale) {
  if (!username) {
    return new Response('Missing username', { status: 400 })
  }

  const profile = await getCreatorProfile(username, null, 1, 4)
  if (!profile || 'private' in profile) {
    return fallbackOG()
  }

  const displayName = profile.displayName ?? profile.username
  const t = await getTranslations({ locale, namespace: 'CreatorProfile' })
  const stills = profile.generations.map(stillOf).filter((url) => url !== null)

  return new ImageResponse(
    <div
      style={{
        width: '100%',
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        backgroundColor: BG,
        padding: '48px 56px',
      }}
    >
      {/* Top: avatar + name + stats */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 24 }}>
        {profile.avatarUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={profile.avatarUrl}
            alt=""
            width={80}
            height={80}
            style={{ borderRadius: '50%', objectFit: 'cover' }}
          />
        ) : (
          <div
            style={{
              width: 80,
              height: 80,
              borderRadius: '50%',
              backgroundColor: BORDER,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: 32,
              fontWeight: 700,
              color: MUTED,
            }}
          >
            {displayName.charAt(0).toUpperCase()}
          </div>
        )}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <span style={{ fontSize: 36, fontWeight: 700, color: FG }}>
            {displayName}
          </span>
          <span style={{ fontSize: 18, color: MUTED }}>
            {`@${profile.username} · ${profile.publicImageCount} ${t('works')} · ${profile.followerCount} ${t('followers')}`}
          </span>
        </div>
      </div>

      {profile.bio && (
        <p
          style={{
            fontSize: 20,
            color: MUTED,
            fontFamily: 'serif',
            marginTop: 20,
            lineHeight: 1.5,
          }}
        >
          {profile.bio.length > 140
            ? profile.bio.slice(0, 137) + '...'
            : profile.bio}
        </p>
      )}

      {/* Image grid preview */}
      <div
        style={{
          display: 'flex',
          gap: 12,
          marginTop: 'auto',
          paddingTop: 24,
        }}
      >
        {stills.map((url) => (
          <div
            key={url}
            style={{
              width: 240,
              height: 240,
              borderRadius: 16,
              overflow: 'hidden',
              border: `1px solid ${BORDER}`,
              display: 'flex',
            }}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={url}
              alt=""
              width={240}
              height={240}
              style={{ objectFit: 'cover', width: '100%', height: '100%' }}
            />
          </div>
        ))}
        {stills.length === 0 && (
          <div
            style={{
              flex: 1,
              height: 240,
              borderRadius: 16,
              backgroundColor: '#f0efe8',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: MUTED,
              fontSize: 20,
            }}
          >
            {t('noPublicImages')}
          </div>
        )}
      </div>

      {/* Brand footer */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          borderTop: `1px solid ${BORDER}`,
          paddingTop: 16,
          marginTop: 24,
        }}
      >
        <span
          style={{
            fontSize: 22,
            fontWeight: 700,
            color: FG,
            letterSpacing: -0.5,
          }}
        >
          {BRAND}
        </span>
      </div>
    </div>,
    { width: 1200, height: 630 },
  )
}

// ─── Fallback ───────────────────────────────────────────────────

function fallbackOG() {
  return new ImageResponse(
    <div
      style={{
        width: '100%',
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: BG,
        gap: 16,
      }}
    >
      <span
        style={{
          fontSize: 48,
          fontWeight: 700,
          color: FG,
          letterSpacing: -1,
        }}
      >
        {BRAND}
      </span>
    </div>,
    { width: 1200, height: 630 },
  )
}
