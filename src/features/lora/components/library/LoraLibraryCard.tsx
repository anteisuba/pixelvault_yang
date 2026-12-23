'use client'

import type { ReactNode } from 'react'
import { Boxes, Download, Heart, Sparkles } from '@/components/icons'
import { useTranslations } from 'next-intl'

import { MEDIA_TILE_CLASS } from '@/components/ui/media-tile'
import { useHuggingFaceShowcaseCover } from '@/features/lora/hooks/use-huggingface-showcase-cover'
import { proxyCivitaiImageUrl } from '@/features/lora/lib/civitai-image-url'
import { formatCompactNumber } from '@/lib/format-compact-number'
import { cn } from '@/lib/utils'
import type { CivitaiLoraLibraryItem, HuggingFaceLoraSearchItem } from '@/types'

import { LoraSampleVideo } from './LoraSampleVideo'

export type LoraLibraryGridCardProps =
  | { source: 'civitai'; item: CivitaiLoraLibraryItem; onOpen: () => void }
  | {
      source: 'huggingface'
      item: HuggingFaceLoraSearchItem
      onOpen: () => void
    }

/**
 * 封面框：两源缩略图分派 + HF 懒加载观察点。
 *
 * ⚠ 观察点（`setObservedElement`）必须在**渲染这个 DOM 节点的组件里**取，
 * 不能由外层 hook 打包成「事实对象」的一个字段返回——react-hooks/refs 会把
 * 整个返回对象判成 ref，之后每一次 `facts.xxx` 都报「Cannot access refs
 * during render」（24 条）。角标由 children 叠上来。
 */
function CardCover({
  children,
  ...props
}: LoraLibraryGridCardProps & { children: ReactNode }) {
  const showcase = useHuggingFaceShowcaseCover(
    props.source === 'huggingface' ? props.item.repoId : '',
    props.source === 'huggingface' ? props.item.revision : '',
    props.source === 'huggingface' ? props.item.coverImageUrl : null,
  )

  let thumbUrl: string | null = null
  if (props.source === 'civitai') {
    // ⚠ 顺序不能写成 thumb → card：`thumbImageUrl` 是 **96px 宽**的档位，这里的格子
    // 约 170–200px 宽，拿 96px 去铺等于放大 2 倍，糊得很明显（owner 2026-08-07
    // 实拍）。`cardImageUrl` 正好是 450px 档。
    const civitaiThumb =
      props.item.cardImageUrl ??
      props.item.thumbImageUrl ??
      props.item.coverImageUrl
    thumbUrl = civitaiThumb ? proxyCivitaiImageUrl(civitaiThumb) : null
  } else {
    thumbUrl = showcase.coverUrl
  }

  return (
    <span
      ref={props.source === 'huggingface' ? showcase.setObservedElement : null}
      className={cn(MEDIA_TILE_CLASS, 'block aspect-3/4 w-full')}
    >
      {thumbUrl ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={thumbUrl}
          alt=""
          loading="lazy"
          decoding="async"
          className="size-full object-cover"
        />
      ) : (
        <span className="flex size-full items-center justify-center text-muted-foreground">
          {props.source === 'huggingface' ? (
            <Boxes className="size-6" aria-hidden />
          ) : (
            <Sparkles className="size-6" aria-hidden />
          )}
        </span>
      )}
      {props.source === 'civitai' && props.item.cardVideoUrl ? (
        <LoraSampleVideo
          src={props.item.cardVideoUrl}
          badgeCorner="top-right"
        />
      ) : null}
      {children}
    </span>
  )
}

/**
 * 手机结果网格的一格。整张卡 = 一个按钮（`aria-label` 用 LoRA 名，读屏里
 * 就是「anima style, 按钮」），点开详情抽屉；卡上不放任何第二动作（拇指够不到，
 * 也会和「点卡看详情」抢命中区）。角标压在封面上而不是排在下面：375 两列时每格
 * 只有 171px，底模/来源如果占掉两行文字，名字就只剩一行截断。
 */
export function LoraLibraryGridCard(props: LoraLibraryGridCardProps) {
  const t = useTranslations('LoraWorkbench')
  const { name, baseModelFamily } = props.item
  const counts =
    props.source === 'civitai'
      ? { downloads: props.item.downloadCount, likes: props.item.thumbsUpCount }
      : { downloads: props.item.downloads, likes: props.item.likes }

  return (
    <button
      type="button"
      onClick={props.onOpen}
      aria-label={name}
      className="touch-target-y flex w-full min-w-0 flex-col rounded-12 text-left focus-visible:outline-none focus-visible:shadow-focus"
    >
      <CardCover {...props}>
        <span className="absolute top-2 left-2 rounded-full bg-black/55 px-1.5 py-0.5 text-2xs text-white">
          {props.source === 'civitai'
            ? t('librarySourceCivitaiShort')
            : t('librarySourceHfShort')}
        </span>
        {/* 底模胶囊：外层给「左右各留 8px」的可用宽，内层才 truncate——
            直接给绝对定位元素设最大宽会变成任意值类。 */}
        <span className="absolute inset-x-2 bottom-2 flex">
          <span className="truncate rounded-full bg-black/55 px-2 py-0.5 text-2xs text-white">
            {baseModelFamily}
          </span>
        </span>
      </CardCover>

      <span className="mt-2 flex min-w-0 flex-col gap-0.5 px-0.5">
        <span className="line-clamp-2 text-2sm font-semibold text-foreground">
          {name}
        </span>
        <span className="flex items-center gap-2.5 font-mono text-2xs tabular-nums text-muted-foreground">
          <span className="inline-flex items-center gap-1">
            <Download className="size-3" aria-hidden />
            <span>{formatCompactNumber(counts.downloads)}</span>
          </span>
          <span className="inline-flex items-center gap-1">
            <Heart className="size-3" aria-hidden />
            <span>{formatCompactNumber(counts.likes)}</span>
          </span>
        </span>
      </span>
    </button>
  )
}
