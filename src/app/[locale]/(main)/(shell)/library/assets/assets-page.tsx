import { auth } from '@clerk/nextjs/server'
import type { Metadata } from 'next'
import { getTranslations } from 'next-intl/server'
import { z } from 'zod'

import { PAGINATION } from '@/constants/config'

import { AssetSignedOut, KreaAssetBrowser } from '@/features/assets'
import type { AppLocale } from '@/i18n/routing'
import { GallerySearchSchema } from '@/types'
import {
  getGenerationByIdForUser,
  getPublicGenerationPage,
} from '@/services/generation.service'
import { ensureUser } from '@/services/user.service'

const AssetsPageSearchSchema = GallerySearchSchema.extend({
  generationId: z.string().trim().max(64).optional(),
})

interface AssetsPageProps {
  params: Promise<{ locale: AppLocale }>
  searchParams: Promise<{
    search?: string
    model?: string
    sort?: string
    type?: string
    projectId?: string
    published?: string
    generationId?: string
  }>
}

export async function generateMetadata({
  params,
}: AssetsPageProps): Promise<Metadata> {
  const { locale } = await params
  const t = await getTranslations({ locale, namespace: 'Metadata' })
  return {
    title: t('assets.title'),
    description: t('assets.description'),
    robots: 'noindex, nofollow',
  }
}

/**
 * /assets — Krea-style asset browser for signed-in asset management.
 * It uses the same user-scoped generation source as the legacy private
 * works feed, with sections for favorites, published assets, tools, and folders.
 */
export default async function AssetsPage({
  params,
  searchParams,
}: AssetsPageProps) {
  const { locale: _locale } = await params
  void _locale
  const rawSearchParams = await searchParams
  const filterResult = AssetsPageSearchSchema.safeParse(rawSearchParams)
  // ⭐ 初始状态 = 全部素材、不限类型（page §3.1：「不选就是全部」，
  // 图片默认不点击）。以前这里会在无参时强制 type=image，等于替用户
  // 先按了一个分面。
  const initialFilters = filterResult.success
    ? {
        search: filterResult.data.search ?? '',
        models: filterResult.data.model,
        sort: filterResult.data.sort,
        types: filterResult.data.type,
        timeRange: filterResult.data.timeRange,
        liked: false,
        published: filterResult.data.published === '1',
        projectId: filterResult.data.projectId ?? '',
      }
    : {
        search: '',
        models: [],
        sort: 'newest' as const,
        types: [],
        timeRange: 'all' as const,
        liked: false,
        published: false,
        projectId: '',
      }

  const t = await getTranslations({ locale: _locale, namespace: 'AssetsPage' })
  const { userId: clerkId } = await auth()

  if (!clerkId) {
    return (
      <div className="flex h-page items-center justify-center bg-background px-4">
        <h1 className="sr-only">{t('title')}</h1>
        <AssetSignedOut />
      </div>
    )
  }

  const user = await ensureUser(clerkId)
  const initialSelectedGeneration =
    filterResult.success && filterResult.data.generationId
      ? await getGenerationByIdForUser(filterResult.data.generationId, user.id)
      : null

  const initialPage = await getPublicGenerationPage({
    page: PAGINATION.DEFAULT_PAGE,
    limit: PAGINATION.DEFAULT_LIMIT,
    search: initialFilters.search || undefined,
    model: initialFilters.models,
    sort: initialFilters.sort,
    type: initialFilters.types,
    published: initialFilters.published,
    userId: user.id,
    projectId: initialFilters.projectId || undefined,
  })
  const filteredTotal = initialPage.total ?? initialPage.generations.length

  return (
    <KreaAssetBrowser
      initialGenerations={initialPage.generations}
      initialPage={PAGINATION.DEFAULT_PAGE}
      initialHasMore={initialPage.hasMore}
      initialNextCursor={initialPage.nextCursor}
      initialTotal={filteredTotal}
      initialFilters={initialFilters}
      initialSelectedGeneration={initialSelectedGeneration}
    />
  )
}
