'use client'

import { useState } from 'react'
import { useTranslations } from 'next-intl'
import * as Toolbar from '@radix-ui/react-toolbar'

import type { useImageUpload } from '@/hooks/use-image-upload'
import { cn } from '@/lib/utils'
import type { GenerationRecord } from '@/types'
import { AssetSelectorDialog } from '@/features/assets'
import { useStudioData, useStudioForm } from '@/contexts/studio-context'
import { ImageSourceMenu } from '@/components/business/studio-shared/ImageSourceMenu'
import {
  StudioAddMenuPlus,
  studioAddMenuContentClass,
} from '@/components/business/studio-shared/StudioAddMenuRows'
import { useStudioChipClasses } from '@/components/ui/chip'
import {
  StudioToolPopoverContent,
  StudioToolSurface,
  StudioToolSurfaceTrigger,
} from '@/components/business/studio-shared/primitives/tool-surface'

type ImageUploadState = ReturnType<typeof useImageUpload>

/** 素材库只给图片；万一混进别的（视频 / 音频），⛔ 当参考图挂上去。 */
async function addPicked(
  imageUpload: ImageUploadState,
  generations: readonly GenerationRecord[],
) {
  for (const generation of generations) {
    if (generation.outputType !== 'IMAGE') continue
    await imageUpload.addFromUrl(generation.url)
  }
}

/**
 * 「＋」里加参考图的那一段，落进宿主给的那一份 `useImageUpload` —— 图片台、LoRA 台、
 * 标签台的底图共用，⛔ 各写一份上传与张数判断。挂上的图出现在输入框里字的上面。
 */
export function ReferenceImageMenu({
  imageUpload,
  bench,
  disabled,
  onDone,
  onOpenLibrary,
}: {
  imageUpload: ImageUploadState
  bench: boolean
  disabled?: boolean
  onDone: () => void
  onOpenLibrary: () => void
}) {
  const { maxImages } = imageUpload
  return (
    <ImageSourceMenu
      bench={bench}
      count={imageUpload.referenceEntries.length + imageUpload.uploadingCount}
      max={Number.isFinite(maxImages) && maxImages > 0 ? maxImages : null}
      disabled={disabled}
      onFiles={(files) => void imageUpload.uploadFiles(files)}
      onPickAsset={(generation) => void addPicked(imageUpload, [generation])}
      onOpenLibrary={onOpenLibrary}
      onDone={onDone}
    />
  )
}

/**
 * 素材库 = 正中的挑选框（ui-spec §9 ㉔，⛔ 再跳库叠层）：多选到剩余格数为止，挑好落进参考图、
 * 框关掉回到台。每个「＋」各自挂一份，开关由宿主记着。
 */
export function ReferenceImageLibraryDialog({
  imageUpload,
  open,
  onOpenChange,
}: {
  imageUpload: ImageUploadState
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const t = useTranslations('ImageChip')
  return (
    <AssetSelectorDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t('pickTitle')}
      description={t('description')}
      mediaType="image"
      multiSelect
      maxSelection={
        Number.isFinite(imageUpload.maxImages)
          ? Math.max(
              0,
              imageUpload.maxImages - imageUpload.referenceEntries.length,
            )
          : undefined
      }
      onConfirmMany={(generations) => void addPicked(imageUpload, generations)}
    />
  )
}

/**
 * 图片台工具行左下角那颗「＋」（ui-spec §9「输入框」）：往这一枪里加图。加进来的图排在
 * 字上面那一排，钮上不写字、不报数。
 */
export function ReferenceImageChip({ disabled }: { disabled?: boolean }) {
  const t = useTranslations('ImageChip')
  const { state, dispatch } = useStudioForm()
  const { imageUpload } = useStudioData()
  const [libraryOpen, setLibraryOpen] = useState(false)
  const chip = useStudioChipClasses()
  const open = state.panels.refImage
  const setOpen = (next: boolean) =>
    dispatch({
      type: next ? 'OPEN_PANEL' : 'CLOSE_PANEL',
      payload: 'refImage',
    })

  return (
    <>
      <StudioToolSurface open={open} onOpenChange={setOpen}>
        <StudioToolSurfaceTrigger asChild>
          <Toolbar.Button
            type="button"
            disabled={disabled}
            aria-label={t('addReference')}
            className={cn(
              chip.trigger,
              'w-8 justify-center px-0',
              open && chip.open,
            )}
          >
            <StudioAddMenuPlus open={open} />
          </Toolbar.Button>
        </StudioToolSurfaceTrigger>
        <StudioToolPopoverContent
          side="top"
          align={chip.popoverAlign}
          sideOffset={chip.popoverSideOffset}
          label={t('addReference')}
          className={studioAddMenuContentClass}
        >
          <ReferenceImageMenu
            imageUpload={imageUpload}
            bench
            disabled={disabled}
            onDone={() => setOpen(false)}
            onOpenLibrary={() => setLibraryOpen(true)}
          />
        </StudioToolPopoverContent>
      </StudioToolSurface>
      {/* 挂在菜单外面：点「从素材挑图」先收菜单再开弹窗，⛔ 跟着菜单一起卸载。 */}
      <ReferenceImageLibraryDialog
        imageUpload={imageUpload}
        open={libraryOpen}
        onOpenChange={setLibraryOpen}
      />
    </>
  )
}
