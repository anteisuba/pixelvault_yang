import 'server-only'

import { revalidateTag, unstable_cache } from 'next/cache'

import { HOME_V6_WALL } from '@/constants/homepage-v6'

export const CACHE_TAGS = {
  modelsAvailable: 'models:available',
  galleryPublic: 'gallery:public',
  homeWall: 'home:wall',
  sitemap: 'sitemap',
} as const

const IS_TEST = process.env.NODE_ENV === 'test' || process.env.VITEST === 'true'

/**
 * Wrap a function with `unstable_cache`, but pass through unmodified in test
 * environments where Next.js's incremental cache context is not initialized.
 * Same signature as `unstable_cache`.
 */
export function cacheableFn<TArgs extends readonly unknown[], TResult>(
  fn: (...args: TArgs) => Promise<TResult>,
  keyParts: string[],
  options: { tags: string[]; revalidate: number },
): (...args: TArgs) => Promise<TResult> {
  if (IS_TEST) return fn
  return unstable_cache(fn, keyParts, options)
}

export function invalidateModelsCache(): void {
  if (IS_TEST) return
  revalidateTag(CACHE_TAGS.modelsAvailable, 'minutes')
}

/** 收回的东西用这一档：旧的那份一次都不许再给人看。 */
const IMMEDIATELY = { expire: 0 }

/**
 * 公开的作品被收回（取消公开、收起提示词、删除、注销）后调；新公开的不调，等缓存自己过期。
 * 首页那面墙只有名单里的作品，别的收回时不清它；不给 id = 不知道收回了哪些（注销），全清。
 */
export function invalidatePublicGalleryCache(
  withdrawnIds?: readonly string[],
): void {
  if (IS_TEST) return
  revalidateTag(CACHE_TAGS.galleryPublic, IMMEDIATELY)
  if (!withdrawnIds || withdrawnIds.some((id) => HOME_V6_WALL.includes(id))) {
    revalidateTag(CACHE_TAGS.homeWall, IMMEDIATELY)
  }
}

/** 有人注销或收起主页后调：sitemap 里不再有他。 */
export function invalidateSitemapCache(): void {
  if (IS_TEST) return
  revalidateTag(CACHE_TAGS.sitemap, IMMEDIATELY)
}
