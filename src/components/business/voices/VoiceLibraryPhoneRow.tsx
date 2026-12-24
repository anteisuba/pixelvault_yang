'use client'

import type { ReactNode } from 'react'
import { useTranslations } from 'next-intl'

import { Mic, MoreHorizontal } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { FavoriteBookmark } from '@/components/ui/favorite-bookmark'
import {
  ResponsiveMenu,
  ResponsiveMenuContent,
  ResponsiveMenuTrigger,
} from '@/components/ui/responsive-menu'
import { Skeleton } from '@/components/ui/skeleton'
import { VoiceAvatarButton } from '@/components/business/voices/VoiceAvatar'
import { screenItemProps } from '@/lib/assistant-screen-scan'

interface VoiceLibraryPhoneRowProps {
  name: string
  cover: string | null
  meta: string
  playing: boolean
  loading: boolean
  progress: number
  canPreview: boolean
  onPreview(): void
  /** 库里：点一行 = 试听，右端收藏与底部动作单。 */
  manage?: {
    favorite?: {
      saved: boolean
      label: string
      pending?: boolean
      onToggle(): void
    }
    moreLabel: string
    moreDisabled?: boolean
    menuItems: ReactNode
  }
  /** 挑音色时：点一行 = 选中（试听只在头像上）；`takenLabel` = 正在用的那一副，点不了。 */
  pick?: { label: string; onPick?: () => void; takenLabel?: string }
}

/** 手机端 Apple Voice Memos / Music 风格的音色行：圆形可点试听头像 + 名字 / 来源。库与挑音色共用。 */
export function VoiceLibraryPhoneRow({
  name,
  cover,
  meta,
  playing,
  loading,
  progress,
  canPreview,
  onPreview,
  manage,
  pick,
}: VoiceLibraryPhoneRowProps) {
  const t = useTranslations('VoicesPage')
  const favorite = manage?.favorite
  return (
    <div
      data-testid="voice-tile"
      className="flex min-h-16 items-center gap-3 px-1 py-2.5 transition-colors duration-fast active:bg-muted"
      {...screenItemProps('voice', name, cover)}
    >
      <VoiceAvatarButton
        cover={cover}
        fallback="letter"
        name={name}
        size="library"
        glyph="always"
        playing={playing}
        loading={loading}
        progress={progress}
        disabled={!canPreview}
        ariaLabel={playing ? t('stopPreview') : t('preview')}
        onToggle={onPreview}
      />
      <button
        type="button"
        aria-label={pick?.onPick ? pick.label : undefined}
        disabled={pick ? !pick.onPick : !canPreview}
        onClick={pick ? pick.onPick : onPreview}
        className="touch-target-y flex min-w-0 flex-1 flex-col items-start justify-center self-stretch text-left focus-visible:outline-none focus-visible:shadow-focus disabled:pointer-events-none"
      >
        <span className="w-full truncate text-2sm font-semibold text-foreground">
          {name}
        </span>
        <span className="w-full truncate text-2xs text-muted-foreground">
          {meta}
        </span>
      </button>
      {pick?.takenLabel ? (
        <span className="shrink-0 rounded-full bg-muted px-2.5 py-1 text-2xs text-muted-foreground">
          {pick.takenLabel}
        </span>
      ) : null}
      {manage ? (
        <div className="flex shrink-0 items-center gap-1">
          {favorite ? (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-pressed={favorite.saved}
              aria-busy={favorite.pending || undefined}
              aria-label={favorite.label}
              disabled={favorite.pending}
              onClick={() => {
                if (!favorite.pending) favorite.onToggle()
              }}
            >
              <FavoriteBookmark saved={favorite.saved} />
            </Button>
          ) : null}
          <ResponsiveMenu modal={false}>
            <ResponsiveMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={manage.moreLabel}
                disabled={manage.moreDisabled}
              >
                <MoreHorizontal aria-hidden />
              </Button>
            </ResponsiveMenuTrigger>
            <ResponsiveMenuContent align="end" label={name}>
              {manage.menuItems}
            </ResponsiveMenuContent>
          </ResponsiveMenu>
        </div>
      ) : null}
    </div>
  )
}

/** 与上面那一行同形的灰块：首屏在拿、往下滚在拿下一页。 */
export function VoicePhoneSkeletonList({ count = 6 }: { count?: number }) {
  return (
    <div aria-hidden className="divide-y divide-border/60">
      {Array.from({ length: count }, (_, index) => (
        <div
          key={index}
          className="flex min-h-16 items-center gap-3 px-1 py-2.5"
        >
          <Skeleton className="size-10 shrink-0 rounded-full bg-muted" />
          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
            <Skeleton className="h-3.5 w-2/5 rounded-sm bg-muted" />
            <Skeleton className="h-3 w-3/5 rounded-sm bg-muted" />
          </div>
        </div>
      ))}
    </div>
  )
}

/** 搜索那一行最右的「克隆音色」（手机没有虚线格子可放）。 */
export function VoicePhoneCloneKey({ onClone }: { onClone(): void }) {
  const t = useTranslations('VoicesPage')
  return (
    <button
      type="button"
      aria-label={t('clone')}
      onClick={onClone}
      className="touch-target grid size-9 shrink-0 place-items-center rounded-full bg-foreground text-background shadow-soft transition-transform duration-fast ease-standard active:scale-98 focus-visible:outline-none focus-visible:shadow-focus"
    >
      <Mic className="size-4" aria-hidden />
    </button>
  )
}
