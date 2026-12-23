'use client'

import { useTranslations } from 'next-intl'

import { X } from '@/components/icons'
import type { GenerationRecord, ProjectRecord } from '@/types'
import { AssetRecipe } from '@/features/assets/components/AssetRecipe'
import {
  InPlaceViewer,
  useInPlaceViewer,
} from '@/components/business/viewer/InPlaceViewer'
import {
  ViewerMedia,
  viewerRatioOf,
} from '@/components/business/viewer/ViewerMedia'
import { Button } from '@/components/ui/button'
import { RollingNumber } from '@/components/ui/rolling-number'
import { getGenerationThumbnailUrl } from '@/lib/generation-media'
import { isGifMimeType } from '@/lib/gif-image'

interface AssetViewerProps {
  generation: GenerationRecord
  /** 能翻的那组：当前已加载、当前筛选结果里的图片（pages/assets.md §3「详情」）。 */
  images: readonly GenerationRecord[]
  onNavigate: (next: GenerationRecord) => void
  /** 关上的动画演完了（或做同款要离开这一页）：由宿主把这一张放下。 */
  onClose: () => void
  folders: ProjectRecord[]
  onCreateFolder: (name: string) => Promise<ProjectRecord | null>
  onFoldersChanged: (memberships: Record<string, string[]>) => void
  onFoldersUndone: () => void
  onDeleted: (id: string) => void
  /** 撤销删除：把这一张放回原处（删除先在界面上生效，5 秒后才落库）。 */
  onRestored: (generation: GenerationRecord) => void
  onUpdated: (id: string, patch: Partial<GenerationRecord>) => void
  /** 音频封面回退链算出的那一张（与瓦片同一张）。 */
  audioCoverUrl?: string
  /** 手机：整屏看图 + 底部上滑的配方（`InPlaceViewer` 的 `phone`）。 */
  phone?: boolean
}

/**
 * 素材的就地查看器（pages/assets.md §3「详情」· 设计画布「A / B 点开 = 就地查看器」）：
 * 外壳是共用的 `InPlaceViewer`（长出来 / 缩回去 · 舞台 · 缩略轨 · Esc 与方向键），
 * 这里只给舞台上的那一件和右边 340「这张的配方」。
 */
export function AssetViewer(props: AssetViewerProps) {
  const t = useTranslations('AssetsPage')
  const { generation, images, onNavigate, onClose, audioCoverUrl, phone } =
    props

  return (
    <InPlaceViewer
      current={generation}
      items={generation.outputType === 'IMAGE' ? images : []}
      onNavigate={onNavigate}
      onClose={onClose}
      label={t('viewer.label')}
      tileAttribute="data-asset-tile-id"
      ratioOf={viewerRatioOf}
      darkStage={generation.outputType === 'VIDEO'}
      media={
        <ViewerMedia
          key={generation.id}
          generation={generation}
          audioCoverUrl={audioCoverUrl}
        />
      }
      thumbnailOf={getGenerationThumbnailUrl}
      originalOf={(item) =>
        item.outputType === 'IMAGE' && !isGifMimeType(item.mimeType)
          ? item.url
          : undefined
      }
      thumbLabel={(n) => t('viewer.thumb', { n })}
      previousLabel={t('detailPreviousImage')}
      nextLabel={t('detailNextImage')}
      phone={phone}
    >
      <AssetViewerAside {...props} />
    </InPlaceViewer>
  )
}

/** 右边 340：标题行（第几张 · 关上）+ 与整页共用的那份配方。 */
function AssetViewerAside({
  generation,
  onClose,
  folders,
  onCreateFolder,
  onFoldersChanged,
  onFoldersUndone,
  onDeleted,
  onRestored,
  onUpdated,
}: AssetViewerProps) {
  const api = useInPlaceViewer()
  const t = useTranslations('AssetsPage')

  return (
    <>
      <div className="flex items-center gap-2.5 px-5">
        <b className="text-md font-semibold text-foreground">
          {t('viewer.title')}
        </b>
        {api.hasRail ? (
          <span className="font-mono text-2xs tabular-nums text-muted-foreground">
            <span className="sr-only">
              {api.index + 1} / {api.total}
            </span>
            {/* 翻图时第几张往上 / 往下滚（原型 K）。 */}
            <span aria-hidden className="inline-flex items-center gap-1">
              <RollingNumber value={api.index + 1} />
              <span>/ {api.total}</span>
            </span>
          </span>
        ) : null}
        <Button
          type="button"
          variant="secondary"
          size="icon-sm"
          autoFocus
          onClick={api.requestClose}
          aria-label={t('viewer.close')}
          className="ml-auto text-ink-2 hover:text-foreground"
        >
          <X aria-hidden />
        </Button>
      </div>

      <AssetRecipe
        generation={generation}
        folders={folders}
        onCreateFolder={onCreateFolder}
        onFoldersChanged={onFoldersChanged}
        onFoldersUndone={onFoldersUndone}
        onLeave={(reason) => {
          // 做同款要换页：直接放下；删除：缩回那一格再放下。
          if (reason === 'remix') onClose()
          else api.requestClose()
        }}
        onDeleted={onDeleted}
        onRestored={onRestored}
        onUpdated={onUpdated}
        onOverlayChange={api.setKeyboardBlocked}
      />
    </>
  )
}
