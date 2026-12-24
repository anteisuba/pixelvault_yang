'use client'

import { useRef, useState, type ChangeEvent, type ReactNode } from 'react'
import * as Toolbar from '@radix-ui/react-toolbar'
import { useTranslations } from 'next-intl'

import { Film, ImageIcon, Music, Plus, Upload } from '@/components/icons'
import { AssetSelectorDialog } from '@/features/assets'
import { useStudioChipClasses } from '@/components/ui/chip'
import {
  StudioToolPopoverContent,
  StudioToolSurface,
  StudioToolSurfaceTrigger,
} from '@/components/business/studio-shared/primitives/tool-surface'
import { useStudioForm } from '@/contexts/studio-context'
import { StudioAddMenuItem } from '@/features/studio/components/StudioAddMenuRows'
import type { UseStudioVideoAssetsReturn } from '@/hooks/use-studio-video-assets'
import { useVideoModelOptions } from '@/hooks/use-video-model-options'
import { getTranslatedModelLabel } from '@/lib/model-options'
import { cn } from '@/lib/utils'

interface StudioVideoAssetChipProps {
  /** 宿主（提示词区）那一份 —— 与输入框里的素材排同一份。 */
  assets: UseStudioVideoAssetsReturn
  disabled?: boolean
}

interface AddItem {
  key: 'upload' | 'image' | 'video' | 'audio'
  icon: ReactNode
  label: string
  /** 挂满了才有：几个 / 最多几个。这一行灰着、不藏（与画布视频卡同一条）。 */
  full: { count: number; max: number } | null
}

interface StudioVideoAssetMenuProps {
  /** 宿主那一份 —— 与输入框里的素材排同一份。 */
  assets: UseStudioVideoAssetsReturn
  disabled?: boolean
  /** 桌面浮层的紧凑行；不带 = 手机抽屉的大行（与 `StudioAddMenu` 的 `look` 同义）。 */
  bench: boolean
  /** 落了一项（或交给了素材库 / 音频面板）—— 宿主收起自己的弹层。 */
  onDone: () => void
  /** 素材库挑图 / 挑视频 —— 弹窗由宿主挂在弹层**外面**，收起弹层时它不跟着卸载。 */
  onPickLibrary: (kind: 'image' | 'video') => void
}

/**
 * 「往这一枪里挂东西」的菜单身体：上传图片 / 从素材库选图 / 选参考视频 / 添加音频，
 * 这个型号不收的不画，挂满了的灰着写几个；原因最多一句，写在最底下。工具行这颗 chip 与
 * 手机输入条的「＋」抽屉共用（owner 2026-10-02），⛔ 不在宿主里各算一份容量。
 */
export function StudioVideoAssetMenu({
  assets,
  disabled,
  bench,
  onDone,
  onPickLibrary,
}: StudioVideoAssetMenuProps) {
  const t = useTranslations('StudioVideoSlots')
  const tModels = useTranslations('Models')
  const { state, dispatch } = useStudioForm()
  const { selectedModel } = useVideoModelOptions(state.selectedOptionId ?? '')
  const fileInputRef = useRef<HTMLInputElement>(null)

  const { capacity } = assets
  const model = selectedModel
    ? getTranslatedModelLabel(tModels, selectedModel.modelId)
    : ''
  const audios = state.videoAudioRefs.length

  // 图进哪一格按型号定（`addImage`）：收参考 → 参考；不收 → 首帧、尾帧。满没满也按那一格算。
  const intoReferences = capacity.references !== 0
  const imageCount = assets.images.filter((image) =>
    intoReferences ? image.role === 'reference' : image.role !== 'reference',
  ).length
  const imageMax = intoReferences ? capacity.references : capacity.frames
  const full = (count: number, max: number | null) =>
    max !== null && count >= max ? { count, max } : null
  const imagesFull = full(imageCount, imageMax)
  const videosFull = full(assets.videos.length, capacity.videos)
  const audiosFull = full(audios, capacity.audios)

  // 还没选型号时能力表是空的 —— 只说「先选型号」，⛔ 不说某个空名字「不收」。
  const items: AddItem[] = [
    ...(model && assets.acceptsImages
      ? [
          {
            key: 'upload' as const,
            icon: <Upload className="size-4" />,
            label: t('uploadImage'),
            full: imagesFull,
          },
          {
            key: 'image' as const,
            icon: <ImageIcon className="size-4" />,
            label: t('pickImage'),
            full: imagesFull,
          },
        ]
      : []),
    ...(model && capacity.videos > 0
      ? [
          {
            key: 'video' as const,
            icon: <Film className="size-4" />,
            label: t('pickVideo'),
            full: videosFull,
          },
        ]
      : []),
    ...(model && capacity.audios > 0
      ? [
          {
            key: 'audio' as const,
            icon: <Music className="size-4" />,
            label: t('addAudio'),
            full: audiosFull,
          },
        ]
      : []),
  ]
  // 整张菜单最多一句原因：先说最挡路的那一条。
  const note = !model
    ? t('menu.pickModel')
    : items.length === 0
      ? t('menu.noImage', { model })
      : imagesFull && assets.acceptsImages
        ? t('menu.imagesFull', imagesFull)
        : videosFull && capacity.videos > 0
          ? t('menu.videosFull', videosFull)
          : audiosFull && capacity.audios > 0
            ? t('menu.audiosFull', audiosFull)
            : null

  const pick = (key: AddItem['key']) => {
    if (key === 'upload') {
      fileInputRef.current?.click()
      return
    }
    onDone()
    if (key === 'audio') dispatch({ type: 'OPEN_PANEL', payload: 'videoAudio' })
    else onPickLibrary(key)
  }

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? [])
    event.target.value = ''
    onDone()
    // 一张一张传：编号跟着选的顺序走。
    void (async () => {
      for (const file of files) await assets.uploadImageFile(file)
    })()
  }

  return (
    <>
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        multiple
        className="hidden"
        onChange={handleFileChange}
        disabled={disabled || !assets.acceptsImages || imagesFull !== null}
      />
      <div className="flex flex-col">
        {items.map((item) => (
          <StudioAddMenuItem
            key={item.key}
            icon={item.icon}
            label={item.label}
            detail={
              item.full ? `${item.full.count}/${item.full.max}` : undefined
            }
            bench={bench}
            disabled={disabled || item.full !== null}
            testId={`studio-video-add-${item.key}`}
            onClick={() => pick(item.key)}
          />
        ))}
        {note ? (
          <p
            data-testid="studio-video-add-note"
            className={cn(
              'py-1.5 text-2xs text-muted-foreground',
              bench ? 'px-2.5' : 'px-1.5',
            )}
          >
            {note}
          </p>
        ) : null}
      </div>
    </>
  )
}

/** 素材库 —— 一次落一个（与帧槽、参考视频的消费端同形），⛔ 不为统一改成多选。 */
export function StudioVideoAssetLibraryDialog({
  assets,
  kind,
  onClose,
}: {
  assets: UseStudioVideoAssetsReturn
  kind: 'image' | 'video' | null
  onClose: () => void
}) {
  const t = useTranslations('StudioVideoSlots')
  return (
    <AssetSelectorDialog
      open={kind !== null}
      onOpenChange={(next) => {
        if (!next) onClose()
      }}
      onSelect={(generation) => {
        if (kind) assets.acceptGeneration(generation, kind)
        onClose()
      }}
      title={t('libraryTitle')}
      description={t('libraryDescription')}
      mediaType={kind === 'video' ? 'video' : 'image'}
    />
  )
}

/**
 * 视频台工具行左下角的「+」（owner 2026-09-27 视频台 A；11-04 由回形针「素材」改成「+」）：往这一枪里挂图、参考视频、
 * 音频的唯一一颗按钮。挂上的东西出现在输入框顶上那一排（`StudioVideoAssetRail`），
 * 拖进输入框是同一个入口。
 */
export function StudioVideoAssetChip({
  assets,
  disabled,
}: StudioVideoAssetChipProps) {
  const t = useTranslations('StudioVideoSlots')
  const chip = useStudioChipClasses()
  const [open, setOpen] = useState(false)
  const [picker, setPicker] = useState<'image' | 'video' | null>(null)

  return (
    <>
      <StudioToolSurface open={open} onOpenChange={setOpen}>
        <StudioToolSurfaceTrigger asChild>
          <Toolbar.Button
            type="button"
            disabled={disabled}
            aria-label={t('chipLabel')}
            data-testid="video-asset-add"
            className={cn(
              chip.trigger,
              // 与图片台同一颗「+」圆钮（ui-spec.md §9「输入框」；owner 2026-11-04 F）：
              // 挂上的东西排在输入框顶上那一排，钮上不写字。
              'w-8 justify-center px-0',
              open && chip.open,
            )}
          >
            <Plus className="size-4 shrink-0" aria-hidden />
          </Toolbar.Button>
        </StudioToolSurfaceTrigger>
        <StudioToolPopoverContent
          side="top"
          align={chip.popoverAlign}
          sideOffset={chip.popoverSideOffset}
          label={t('add')}
          className="w-62 p-1.5"
        >
          <StudioVideoAssetMenu
            assets={assets}
            disabled={disabled}
            bench
            onDone={() => setOpen(false)}
            onPickLibrary={setPicker}
          />
        </StudioToolPopoverContent>
      </StudioToolSurface>

      <StudioVideoAssetLibraryDialog
        assets={assets}
        kind={picker}
        onClose={() => setPicker(null)}
      />
    </>
  )
}
