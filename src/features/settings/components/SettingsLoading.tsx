'use client'

import { useSelectedLayoutSegment } from 'next/navigation'

import { SettingsRow, SettingsRows } from '@/components/ui/settings-section'
import { Skeleton } from '@/components/ui/skeleton'

/** 分区内容还没到：一行标题 + 几行，和真分区同一条左边线、同样宽（宽度归外壳管）。 */
export function SettingsSectionSkeleton() {
  return (
    <div aria-busy="true">
      {/* 手机的分区名在外壳顶栏上，分区里的标题只给读屏，这里也不画。 */}
      <Skeleton className="h-7 w-28 rounded-sm max-lg:hidden" />
      <SettingsRows className="mt-4 overflow-hidden rounded-16 border border-border/70 bg-card px-4 shadow-ring">
        {['w-16', 'w-20', 'w-32', 'w-24'].map((width) => (
          <SettingsRow
            key={width}
            label={<Skeleton className={`h-4 ${width} rounded-sm`} />}
          >
            <Skeleton className="h-5 w-12 rounded-sm" />
          </SettingsRow>
        ))}
      </SettingsRows>
    </div>
  )
}

/** 手机「我的」一级列表还没到。桌面没有这一页（进来就转去第一个分区），不画。 */
function SettingsIndexSkeleton() {
  return (
    <div
      aria-busy="true"
      className="min-h-svh bg-bubble dark:bg-background lg:hidden"
    >
      <div className="flex h-12 items-center border-b border-border/50 px-3" />
      <div className="px-4 pt-3 pb-6">
        <div className="flex items-center gap-3 rounded-2xl bg-card px-3.5 py-3 shadow-ring">
          <Skeleton className="size-12 rounded-full" />
          <div className="flex flex-1 flex-col gap-2">
            <Skeleton className="h-4 w-28 rounded-sm" />
            <Skeleton className="h-3 w-40 rounded-sm" />
          </div>
        </div>
        {[2, 3].map((rows) => (
          <div
            key={rows}
            className="mt-4 divide-y divide-border/60 overflow-hidden rounded-2xl bg-card shadow-ring"
          >
            {Array.from({ length: rows }, (_, index) => (
              <div
                key={index}
                className="flex min-h-12 items-center gap-3 px-3.5"
              >
                <Skeleton className="size-5 rounded-sm" />
                <Skeleton className="h-4 w-24 rounded-sm" />
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  )
}

/**
 * `/settings` 路由取数那一拍。外壳挂在布局上（`SettingsLayoutFrame`）、早就在了：分区只画板里那块
 * 内容，⛔ 再画一条自己的顶栏或另一种版心（骨架和真内容差半页，一出来整页跳一下）。
 */
export function SettingsLoading() {
  const segment = useSelectedLayoutSegment()
  return segment ? <SettingsSectionSkeleton /> : <SettingsIndexSkeleton />
}
