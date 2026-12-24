'use client'

import { useRef, type ChangeEvent } from 'react'
import { useTranslations } from 'next-intl'

import { ImagePickerPopoverBody } from '@/components/business/studio-shared/ImagePickerPopoverBody'
import type { NovelAiPreciseReferencesState } from '@/features/studio/hooks/use-novelai-precise-references'

/** 「＋ › 精确参考」那一页：上传 / 最近素材 / 素材库。素材库弹窗由宿主挂在菜单外面。 */
export function StudioPreciseReferencePicker({
  precise,
  disabled,
  onDone,
  onOpenLibrary,
}: {
  precise: NovelAiPreciseReferencesState
  disabled: boolean
  onDone: () => void
  onOpenLibrary: () => void
}) {
  const t = useTranslations('StudioTags.references')
  const tImageChip = useTranslations('ImageChip')
  const fileInputRef = useRef<HTMLInputElement>(null)

  const handleFileInput = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (file) void precise.addFile(file)
    onDone()
  }

  return (
    <>
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={handleFileInput}
        disabled={disabled || precise.isFull}
      />
      <ImagePickerPopoverBody
        dropHint={tImageChip('dropHint')}
        recentLabel={tImageChip('recentAssets')}
        recentEmptyLabel={tImageChip('recentAssetsEmpty')}
        openLibraryLabel={tImageChip('openLibrary')}
        disabledReason={
          precise.isFull
            ? t('preciseLimitReached', { max: precise.max })
            : undefined
        }
        onPickFile={() => fileInputRef.current?.click()}
        onDropFile={(file) => {
          void precise.addFile(file)
          onDone()
        }}
        onPickAsset={(generation) => {
          if (generation.outputType === 'IMAGE')
            precise.addUrls([generation.url])
          onDone()
        }}
        onOpenLibrary={() => {
          if (!precise.isFull) onOpenLibrary()
        }}
      />
    </>
  )
}
