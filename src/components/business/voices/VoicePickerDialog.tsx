'use client'

import { useRef, useState } from 'react'
import { useTranslations } from 'next-intl'

import { VOICE_LIBRARY_SOURCE_LABEL } from '@/constants/voice-cards'
import { useIsMobile } from '@/hooks/use-mobile'
import { useVoiceLibrary } from '@/hooks/use-voice-library'
import {
  canPreviewVoiceSample,
  useVoiceSamplePreview,
} from '@/hooks/use-voice-sample-preview'
import type { VoiceCardRecord } from '@/types'
import type { VoiceAsset } from '@/types/voice-library'
import { cn } from '@/lib/utils'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  LibraryGrid,
  LibraryNewTile,
  LibraryTileSkeletonGrid,
} from '@/components/ui/library-kit'
import {
  LIBRARY_PICKER_DIALOG_CLASS,
  LibraryPickerHeader,
} from '@/components/ui/library-picker'
import { Mic } from '@/components/icons'
import { PageLoadError } from '@/components/business/PageLoadError'
import { BenchLibrarySheet } from '@/components/business/studio-shared/chrome/BenchLibrarySheet'
import { VoiceCloneDialog } from '@/components/business/voices/VoiceCloneDialog'

import {
  VoiceLibraryPhoneRow,
  VoicePhoneCloneKey,
  VoicePhoneSkeletonList,
} from './VoiceLibraryPhoneRow'
import {
  VoiceFavoritesEmpty,
  VoiceLibraryFilters,
  VoiceLibraryNoResults,
  VoiceLibraryScopeSelect,
  VoiceLibrarySectionRail,
  VoiceLibraryTail,
  VoiceLibraryTile,
  visibleVoices,
} from './VoicesLibraryDesk'

interface VoicePickerDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** 挑中的那一副（公开库的先收藏成一张音色卡再给，宿主只认卡）。框随后自己关。 */
  onPick: (card: VoiceCardRecord) => void
  /** 正在用的那一张：写「已在」、点不了。 */
  currentId?: string | null
  /** 位置满了：标题旁写一句，格子都点不了。 */
  fullLabel?: string | null
}

/**
 * 挑音色（ui-spec ㉔，样件 E S26）：正中的框，里面是声音库那副骨架（左栏全部 · 收藏 ·
 * 我的克隆，搜索 + 语言切换条）。只填一个位置：点一格就选上、框关掉，⛔ 黑条；头像照旧试听。
 * 手机换成接近满屏的底部抽屉，里面是库那一套行；它自己占一层系统返回，⛔ 连外面那层一起关。
 * 取数、收藏、分流全走 `useVoiceLibrary`（与库整页、画布同一份）。
 */
export function VoicePickerDialog({
  open,
  onOpenChange,
  ...rest
}: VoicePickerDialogProps) {
  const t = useTranslations('VoicesPage.picker')
  if (useIsMobile()) {
    return (
      <BenchLibrarySheet
        open={open}
        onOpenChange={onOpenChange}
        title={t('title')}
        description={t('description')}
      >
        <VoicePickerBody {...rest} phone onClose={() => onOpenChange(false)} />
      </BenchLibrarySheet>
    )
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton={false}
        className={LIBRARY_PICKER_DIALOG_CLASS}
      >
        <DialogTitle className="sr-only">{t('title')}</DialogTitle>
        <DialogDescription className="sr-only">
          {t('description')}
        </DialogDescription>
        {open ? (
          <VoicePickerBody {...rest} onClose={() => onOpenChange(false)} />
        ) : null}
      </DialogContent>
    </Dialog>
  )
}

function VoicePickerBody({
  onPick,
  currentId,
  fullLabel,
  phone = false,
  onClose,
}: Omit<VoicePickerDialogProps, 'open' | 'onOpenChange'> & {
  phone?: boolean
  onClose: () => void
}) {
  const t = useTranslations('VoicesPage')
  const tPicker = useTranslations('VoicesPage.picker')
  const tCommon = useTranslations('Common')
  const library = useVoiceLibrary({ initialTab: 'public' })
  const preview = useVoiceSamplePreview()
  const [pendingId, setPendingId] = useState<string | null>(null)
  // 配音间那边照样能克隆（owner 10-23）：「我的克隆」第一格虚线「克隆音色」。
  const [cloning, setCloning] = useState(false)
  const { onAll, needle, mine, publicVoices } = visibleVoices(library)
  const scrollRef = useRef<HTMLDivElement>(null)
  const full = Boolean(fullLabel)

  const finish = (card: VoiceCardRecord) => {
    preview.stop()
    onPick(card)
    onClose()
  }
  const pickAsset = async (asset: VoiceAsset) => {
    if (pendingId) return
    setPendingId(asset.id)
    // 公开库的嗓子要先落成一张音色卡（新卡只能从返回值拿，⛔ 再读过期的 favoriteCardOf）。
    const card =
      library.favoriteCardOf(asset) ?? (await library.toggleFavorite(asset))
    setPendingId(null)
    if (card) finish(card)
  }

  const select = (tab: typeof library.tab) => {
    preview.stop()
    library.setTab(tab)
  }

  const renderCard = (card: VoiceCardRecord) => {
    const target = {
      id: card.id,
      url: card.sampleAudioUrl ?? card.referenceAudioUrl,
      voiceId: card.voiceId,
    }
    const taken = card.id === currentId
    const shared = {
      name: card.name,
      cover: card.coverImage,
      meta: card.referenceAudioUrl
        ? t('library.metaCloned')
        : t('sourceFavorite'),
      playing: preview.playingId === card.id,
      loading: preview.loadingId === card.id,
      progress: preview.progress,
      canPreview: canPreviewVoiceSample(target),
      onPreview: () => preview.toggle(target),
    }
    const pickLabel = tPicker('pickLabel', { name: card.name })
    const pick = full || taken ? undefined : () => finish(card)
    return phone ? (
      <VoiceLibraryPhoneRow
        key={card.id}
        {...shared}
        pick={{
          label: pickLabel,
          onPick: pick,
          takenLabel: taken ? tPicker('taken') : undefined,
        }}
      />
    ) : (
      <VoiceLibraryTile
        key={card.id}
        {...shared}
        onPick={pick}
        pickLabel={pickLabel}
        taken={taken}
        takenLabel={tPicker('taken')}
      />
    )
  }

  const renderAsset = (asset: VoiceAsset) => {
    const target = {
      id: asset.id,
      url: asset.sampleUrl,
      voiceId: asset.voiceId,
    }
    const shared = {
      name: asset.title,
      cover: asset.coverImage,
      meta: [
        VOICE_LIBRARY_SOURCE_LABEL,
        asset.author,
        ...asset.tags.slice(0, 1),
      ]
        .filter(Boolean)
        .join(' · '),
      playing: preview.playingId === asset.id,
      loading: preview.loadingId === asset.id || pendingId === asset.id,
      progress: preview.progress,
      canPreview: canPreviewVoiceSample(target),
      onPreview: () => preview.toggle(target),
    }
    const pickLabel = tPicker('pickLabel', { name: asset.title })
    const pick = full ? undefined : () => void pickAsset(asset)
    return phone ? (
      <VoiceLibraryPhoneRow
        key={asset.id}
        {...shared}
        pick={{ label: pickLabel, onPick: pick }}
      />
    ) : (
      <VoiceLibraryTile
        key={asset.id}
        {...shared}
        onPick={pick}
        pickLabel={pickLabel}
      />
    )
  }

  const empty =
    !library.isLoading && mine.length === 0 && publicVoices.length === 0
  // 四态（同素材挑选框 `AssetPickerBrowser`）：首屏在拿 = 与格子同形的灰块；首屏没拿到 = 一句话 + 重试；
  // 搜了没有 = 回显搜索词 + 清除；收藏是空的 = 一句话 + 去「全部」挑（「我的克隆」空着时第一格就是克隆）。
  const body =
    library.isLoading && mine.length === 0 && publicVoices.length === 0 ? (
      phone ? (
        <VoicePhoneSkeletonList />
      ) : (
        <LibraryTileSkeletonGrid count={8} />
      )
    ) : library.error && empty ? (
      <PageLoadError
        title={library.error}
        onRetry={library.retry}
        retrying={library.isLoading}
        className="my-2"
      />
    ) : empty && needle ? (
      <VoiceLibraryNoResults library={library} />
    ) : empty && library.tab === 'favorites' ? (
      <VoiceFavoritesEmpty onBrowseAll={() => select('public')} />
    ) : empty && library.tab === 'public' ? (
      <VoiceLibraryNoResults library={library} />
    ) : (
      <div className="flex flex-col gap-6">
        {phone ? (
          <div className="divide-y divide-border/60">
            {mine.map(renderCard)}
            {publicVoices.map(renderAsset)}
          </div>
        ) : (
          <LibraryGrid>
            {library.tab === 'cloned' && !needle ? (
              <LibraryNewTile
                label={t('clone')}
                icon={<Mic aria-hidden />}
                onClick={() => setCloning(true)}
              />
            ) : null}
            {mine.map(renderCard)}
            {publicVoices.map(renderAsset)}
          </LibraryGrid>
        )}
        {/* 扩载（同库整页）：往下滚自己接；没拿到 = 「这批没拿到 · 重试」（已看到的一个不动，接着拿同一页）。 */}
        {onAll ? (
          <VoiceLibraryTail
            library={library}
            scrollRef={scrollRef}
            itemCount={publicVoices.length}
          />
        ) : null}
      </div>
    )

  return (
    <>
      <LibraryPickerHeader
        title={tPicker('title')}
        lock={fullLabel}
        closeLabel={tCommon('close')}
        onClose={onClose}
      />
      <div
        className={cn(
          'flex min-h-0 flex-1',
          phone ? 'px-4 pt-3' : 'gap-6 pt-4 pr-5 pl-3',
        )}
      >
        {phone ? null : (
          <VoiceLibrarySectionRail library={library} onSelect={select} />
        )}
        <div className="flex min-w-0 flex-1 flex-col">
          <VoiceLibraryFilters
            library={library}
            scope={
              phone ? (
                <VoiceLibraryScopeSelect library={library} onSelect={select} />
              ) : null
            }
            trailingAction={
              phone && library.tab !== 'favorites' ? (
                <VoicePhoneCloneKey onClone={() => setCloning(true)} />
              ) : null
            }
          />
          <div
            ref={scrollRef}
            className="mt-3 min-h-0 flex-1 overflow-y-auto overscroll-contain pb-6"
          >
            {body}
          </div>
        </div>
      </div>
      <VoiceCloneDialog
        open={cloning}
        onOpenChange={setCloning}
        onCreated={() => {
          void library.refreshCards()
          setCloning(false)
        }}
      />
    </>
  )
}
