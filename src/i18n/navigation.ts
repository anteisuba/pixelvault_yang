import { useMemo } from 'react'
import { createNavigation } from 'next-intl/navigation'

import { routing } from '@/i18n/routing'
import { releaseOverlayLayers } from '@/lib/overlay-history'

const navigation = createNavigation(routing)

export const { Link, redirect, usePathname, getPathname } = navigation

/** 从大图 / 抽屉里 `push` 走的：先放掉它们在历史里压的层，⛔ 关浮层那一下把换页退掉。 */
export function useRouter(): ReturnType<typeof navigation.useRouter> {
  const router = navigation.useRouter()
  return useMemo(
    () => ({
      ...router,
      push: (...args: Parameters<typeof router.push>) => {
        releaseOverlayLayers()
        router.push(...args)
      },
    }),
    [router],
  )
}
