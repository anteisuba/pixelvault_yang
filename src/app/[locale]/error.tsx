'use client'

import type { ComponentProps } from 'react'

import { RouteErrorState } from '@/components/business/RouteErrorState'

/** 首页、登录、条款、分享页，以及应用外壳自己出错时。 */
export default function LocaleErrorPage(
  props: ComponentProps<typeof RouteErrorState>,
) {
  return (
    <main className="flex min-h-svh flex-col">
      <RouteErrorState {...props} />
    </main>
  )
}
