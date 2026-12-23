import type { MetadataRoute } from 'next'

import { SITEMAP_MAX_URLS, SITEMAP_QUERY_BATCH_SIZE } from '@/constants/config'
import {
  ROUTES,
  creatorProfilePath,
  galleryGenerationPath,
} from '@/constants/routes'
import { LOCALES } from '@/i18n/routing'
import { CACHE_TAGS, cacheableFn } from '@/lib/cache-tags'
import { logger } from '@/lib/logger'
import { localeUrl } from '@/lib/page-address'
import {
  listPublicGenerationRefs,
  type PublicGenerationRef,
} from '@/services/generation.service'
import { listPublicCreatorUsernames } from '@/services/user.service'

/**
 * `/sitemap.xml` — one file, every public URL.
 *
 * ⚠ Deliberately **not** `generateSitemaps`. That convention moves the real
 * documents to `/sitemap/<id>.xml` while still claiming `/sitemap.xml` as a
 * metadata route, so a hand-written index at that path is a build-time route
 * collision (`Conflicting route and metadata at /sitemap.xml`) — and the path
 * Search Console already has on file would stop being the sitemap. A single
 * file also stays correct up to `SITEMAP_MAX_URLS`, which the catalogue is
 * nowhere near.
 *
 * The catalogue is walked in `SITEMAP_QUERY_BATCH_SIZE` batches so no single
 * query loads the whole table; a short batch ends the walk.
 */
const sitemapLogger = logger.child({ route: '/sitemap.xml' })

export const dynamic = 'force-dynamic'

const STATIC_ROUTES = [ROUTES.HOME, ROUTES.GALLERY] as const

/** 作品 + 创作者一共放得下多少个：每个要占三语三条。 */
const ENTITY_BUDGET =
  Math.floor(SITEMAP_MAX_URLS / LOCALES.length) - STATIC_ROUTES.length

/** 每批单独存一小时（Next 一条缓存最多 2 MB，整份存不下）；有人注销就提前清掉。 */
const BATCH_CACHE = { tags: [CACHE_TAGS.sitemap], revalidate: 3600 }
const readGenerations = cacheableFn(
  listPublicGenerationRefs,
  ['sitemap:generations:v1'],
  BATCH_CACHE,
)
const readCreators = cacheableFn(
  listPublicCreatorUsernames,
  ['sitemap:creators:v1'],
  BATCH_CACHE,
)

/**
 * Walk a keyset-paginated reader until it returns a short batch or the budget
 * is full. A failing batch ends the walk and keeps whatever was already
 * collected: a sitemap missing its tail still beats Search Console fetching a
 * 500.
 */
async function collectBatches<T>(
  read: (limit: number, after?: T) => Promise<T[]>,
  label: string,
): Promise<T[]> {
  const collected: T[] = []

  while (collected.length < ENTITY_BUDGET) {
    let batch: T[]
    try {
      batch = await read(SITEMAP_QUERY_BATCH_SIZE, collected.at(-1))
    } catch (error) {
      sitemapLogger.warn('Sitemap walk stopped early', {
        label,
        collected: collected.length,
        error: error instanceof Error ? error.message : 'Unknown error',
      })
      return collected
    }

    collected.push(...batch)

    if (batch.length < SITEMAP_QUERY_BATCH_SIZE) break
  }

  return collected
}

function getStaticEntries(): MetadataRoute.Sitemap {
  return LOCALES.flatMap((locale) =>
    STATIC_ROUTES.map((route) => ({
      url: localeUrl(locale, route),
      lastModified: new Date(),
      changeFrequency: 'weekly' as const,
      priority: route === ROUTES.HOME ? 1.0 : 0.8,
    })),
  )
}

function getGenerationEntries(
  generations: PublicGenerationRef[],
): MetadataRoute.Sitemap {
  return LOCALES.flatMap((locale) =>
    generations.map((generation) => ({
      url: localeUrl(locale, galleryGenerationPath(generation.id)),
      lastModified: new Date(generation.createdAt),
      changeFrequency: 'monthly' as const,
      priority: 0.6,
    })),
  )
}

function getCreatorEntries(usernames: string[]): MetadataRoute.Sitemap {
  return LOCALES.flatMap((locale) =>
    usernames.map((username) => ({
      url: localeUrl(locale, creatorProfilePath(username)),
      changeFrequency: 'weekly' as const,
      priority: 0.5,
    })),
  )
}

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const [generations, creators] = await Promise.all([
    collectBatches(readGenerations, 'generations'),
    collectBatches(readCreators, 'creators'),
  ])

  // 两边都多时各占一半，一边用不完的让给另一边：⛔ 作品一多就把创作者全挤掉。
  const creatorCount = Math.min(
    creators.length,
    Math.max(Math.floor(ENTITY_BUDGET / 2), ENTITY_BUDGET - generations.length),
  )
  const generationCount = Math.min(
    generations.length,
    ENTITY_BUDGET - creatorCount,
  )
  if (generations.length + creators.length > generationCount + creatorCount) {
    sitemapLogger.warn('Sitemap truncated at the single-file URL ceiling', {
      generations: generationCount,
      creators: creatorCount,
      ceiling: SITEMAP_MAX_URLS,
    })
  }

  return [
    ...getStaticEntries(),
    ...getGenerationEntries(generations.slice(0, generationCount)),
    ...getCreatorEntries(creators.slice(0, creatorCount)),
  ]
}
