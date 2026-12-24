'use client'

import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { ImagePlus, Upload } from '@/components/icons'
import { useTranslations } from 'next-intl'

import { AssetSelectorDialog } from '@/features/assets'
import { Button } from '@/components/ui/button'
import { DropOverlay } from '@/components/ui/drop-overlay'
import { Spinner } from '@/components/ui/spinner'
import { useImageUpload } from '@/hooks/use-image-upload'
import { useIsMobile } from '@/hooks/use-mobile'
import { cn } from '@/lib/utils'
import { STUDIO_MOBILE_COMPOSER_CARD_CLASS } from '../chrome/studio-composer-card'
import { StudioStarterState } from '../chrome/StudioStarterState'
import {
  useStagePanelEscape,
  useStagePanelHeading,
} from '../chrome/use-stage-panel'
import {
  ImageEditPanelHead,
  StudioImageEditStage,
  type StudioImageEditTarget,
} from './StudioImageEditStage'

function ImageEditSourcePicker({
  onSelect,
  onBack,
  references,
}: {
  onSelect: (target: StudioImageEditTarget) => void
  onBack: () => void
  references: readonly { url: string }[]
}) {
  const t = useTranslations('StudioImageEdit')
  const {
    referenceImage,
    handleDragEnter,
    handleDragOver,
    handleDragLeave,
    handleDrop,
    isDragging,
    openFilePicker,
    isUploading,
    fileInputRef,
    handleInputChange,
  } = useImageUpload()
  const [libraryOpen, setLibraryOpen] = useState(false)
  useEffect(() => {
    if (referenceImage) onSelect({ url: referenceImage })
  }, [onSelect, referenceImage])
  const panelRef = useRef<HTMLDivElement>(null)
  const headingRef = useStagePanelHeading()
  useStagePanelEscape(onBack, { panelRef, enabled: !isUploading })

  return (
    <div
      ref={panelRef}
      className="relative flex min-h-0 flex-1 flex-col"
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <ImageEditPanelHead
        headingRef={headingRef}
        onBack={onBack}
        disabled={isUploading}
      />
      {/* 从哪下手：与各台的起手屏同一副（一句标题 + 一行说明 + 药丸），⛔ 再套一只描边的盒子。 */}
      <StudioStarterState
        title={t('pickTitle')}
        description={t('pickHint')}
        action={
          <>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={openFilePicker}
              disabled={isUploading}
              className="h-9 px-4"
            >
              {isUploading ? (
                <Spinner size="sm" />
              ) : (
                <Upload className="size-4" aria-hidden />
              )}
              {t('uploadSource')}
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => setLibraryOpen(true)}
              disabled={isUploading}
              className="h-9 px-4"
            >
              <ImagePlus className="size-4" aria-hidden />
              {t('chooseSource')}
            </Button>
            {references.length ? (
              <div className="mt-2 flex w-full flex-wrap justify-center gap-2">
                {references.map((reference, index) => (
                  <button
                    key={`${index}:${reference.url}`}
                    type="button"
                    disabled={isUploading}
                    aria-label={t('stageEditingReference', {
                      index: index + 1,
                      total: references.length,
                    })}
                    className="touch-target size-20 overflow-hidden rounded-lg border border-border focus-visible:outline-none focus-visible:shadow-focus"
                    onClick={() =>
                      onSelect({
                        url: reference.url,
                        referenceIndex: index,
                        referenceTotal: references.length,
                      })
                    }
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={reference.url}
                      alt=""
                      className="size-full object-cover"
                    />
                  </button>
                ))}
              </div>
            ) : null}
          </>
        }
      />
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        aria-label={t('uploadSource')}
        onChange={handleInputChange}
      />
      <AssetSelectorDialog
        open={libraryOpen}
        onOpenChange={setLibraryOpen}
        mediaType="image"
        title={t('chooseSource')}
        description={t('chooseSourceHint')}
        onSelect={(generation) =>
          onSelect({ url: generation.url, generationId: generation.id })
        }
      />
      <DropOverlay
        active={isDragging}
        label={t('uploadSource')}
        className="rounded-20"
      />
    </div>
  )
}

export function StudioImageEditWorkspace({
  active,
  target,
  sessionId,
  onSelect,
  onTargetChange,
  onBack,
  onChangeSource,
  onRunStateChange,
  children,
  references,
  motionClass,
}: {
  active: boolean
  /** 换场那一拍的淡入 / 淡出类（`useStageSwap`，与别的舞台面板同一套）。 */
  motionClass?: string
  target: StudioImageEditTarget | null
  sessionId: number
  onSelect: (target: StudioImageEditTarget) => void
  onTargetChange: (target: StudioImageEditTarget) => void
  onBack: () => void
  onChangeSource: () => void
  onRunStateChange: (state: 'running' | 'success' | 'error') => void
  children: (slots: {
    stage: ReactNode
    params: ReactNode
    composer: ReactNode
  }) => ReactNode
  references: readonly { url: string }[]
}) {
  const [composerContainer, setComposerContainer] =
    useState<HTMLDivElement | null>(null)
  const mobile = useIsMobile()
  useLayoutEffect(() => {
    const layout = composerContainer?.closest<HTMLElement>('.studio-layout-v2')
    // 量的是外面那条固定条（含上下留白与安全区），不是里面那张卡。
    const bar = composerContainer?.parentElement
    if (!active || !mobile || !bar || !layout) return
    const update = () =>
      layout.style.setProperty(
        '--studio-mobile-composer-height',
        `${Math.ceil(bar.getBoundingClientRect().height)}px`,
      )
    update()
    const observer = new ResizeObserver(update)
    observer.observe(bar)
    return () => {
      observer.disconnect()
      layout.style.removeProperty('--studio-mobile-composer-height')
    }
  }, [active, composerContainer, mobile])
  const body = target ? (
    <StudioImageEditStage
      key={sessionId}
      target={target}
      onBack={onBack}
      onTargetChange={onTargetChange}
      onChangeSource={onChangeSource}
      onRunStateChange={onRunStateChange}
      composerContainer={composerContainer}
      active={active}
    />
  ) : (
    <ImageEditSourcePicker
      onSelect={onSelect}
      onBack={onBack}
      references={references}
    />
  )

  return children({
    stage:
      active || target ? (
        <div
          className={
            active ? cn('flex min-h-0 flex-1 flex-col', motionClass) : 'hidden'
          }
          aria-hidden={!active}
        >
          {body}
        </div>
      ) : null,
    params:
      !mobile && target ? (
        <div
          ref={setComposerContainer}
          className={active ? undefined : 'hidden'}
        />
      ) : null,
    composer:
      mobile && target ? (
        <div
          className={cn(
            'studio-mobile-composer studio-tags-mobile-composer fixed inset-x-0 z-40 flex min-h-0 flex-col bg-surface-workbench px-2.5 pt-2.5',
            active ? motionClass : 'hidden',
          )}
        >
          <div
            ref={setComposerContainer}
            className={cn(
              'min-h-0 overflow-y-auto pb-2',
              STUDIO_MOBILE_COMPOSER_CARD_CLASS,
            )}
          />
        </div>
      ) : null,
  })
}
