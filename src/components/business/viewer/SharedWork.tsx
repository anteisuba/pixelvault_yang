'use client'

import type { ReactNode } from 'react'
import { useAuth } from '@clerk/nextjs'
import { useFormatter, useLocale, useTranslations } from 'next-intl'
import { toast } from 'sonner'

import {
  ArrowUpRight,
  Download,
  FileText,
  LockKeyhole,
  MoreHorizontal,
  Plus,
  Share2,
  Wand2,
} from '@/components/icons'
import { COPIED_ACK_MS } from '@/constants/motion'
import {
  creatorProfilePath,
  galleryGenerationPath,
  promptCreatePath,
  studioCanvasEditPath,
  studioRemixPath,
} from '@/constants/routes'
import type { GenerationRecord } from '@/types'
import VideoPlayer from '@/components/business/VideoPlayer'
import { ViewerMedia } from '@/components/business/viewer/ViewerMedia'
import { ViewerPrompt } from '@/components/business/viewer/ViewerPrompt'
import {
  VIEWER_OUTLINE_ICON,
  VIEWER_OUTLINE_PILL,
} from '@/components/business/viewer/viewer-classes'
import { ProfileAvatar } from '@/components/layout/ProfileAvatar'
import { Button } from '@/components/ui/button'
import { FavoriteBookmark } from '@/components/ui/favorite-bookmark'
import {
  FeedbackButton,
  useButtonFeedback,
} from '@/components/ui/feedback-button'
import {
  ResponsiveMenu,
  ResponsiveMenuContent,
  ResponsiveMenuItem,
  ResponsiveMenuTrigger,
} from '@/components/ui/responsive-menu'
import { Spinner } from '@/components/ui/spinner'
import { useDownloadWork } from '@/hooks/use-download-work'
import { useLike } from '@/hooks/use-like'
import { useMyLikes } from '@/hooks/use-my-likes'
import { Link } from '@/i18n/navigation'
import {
  getGenerationPreviewUrl,
  getGenerationVideoPosterUrl,
} from '@/lib/generation-media'
import { getTranslatedModelLabel } from '@/lib/model-options'
import { studioArrivalBench } from '@/lib/studio-arrival'
import { formatDuration } from '@/lib/video-utils'

/** 参考图最多摆几张。 */
const MAX_REFERENCE_THUMBS = 8

/**
 * 分享出去的那一件（`/gallery/[id]`）：左边作品，右边 340 与画廊查看器同一栏 ——
 * 作者 → 做同款 · 收藏 · 分享 · 下载 · ⋯ → 提示词 → 元信息 → 参考图。手机上下排。
 */
export function SharedWork({
  generation,
  headline,
  alt,
}: {
  generation: GenerationRecord
  /** 页面唯一的 h1，与 <title>、JSON-LD `name` 同一句。 */
  headline: string
  alt: string
}) {
  return (
    <div className="flex flex-col gap-6 desk:flex-row desk:items-start">
      <SharedWorkMedia generation={generation} alt={alt} />
      <SharedWorkAside generation={generation} headline={headline} />
    </div>
  )
}

function SharedWorkMedia({
  generation,
  alt,
}: {
  generation: GenerationRecord
  alt: string
}) {
  const { outputType } = generation
  if (outputType === 'AUDIO') {
    return (
      <div className="relative h-40 min-w-0 flex-1 rounded-xl bg-muted">
        <ViewerMedia generation={generation} />
      </div>
    )
  }
  if (outputType === 'MODEL_3D') {
    return (
      <div className="relative aspect-square min-w-0 flex-1 overflow-hidden rounded-xl bg-muted">
        <ViewerMedia generation={generation} />
      </div>
    )
  }
  return (
    <div className="flex min-w-0 flex-1 justify-center">
      {outputType === 'VIDEO' ? (
        <VideoPlayer
          src={generation.url}
          poster={getGenerationVideoPosterUrl(generation) ?? undefined}
          width={generation.width}
          height={generation.height}
          label={alt}
          fit="contain"
        />
      ) : (
        // eslint-disable-next-line @next/next/no-img-element -- 派生预览直链；服务端就带着 src 与 alt。
        <img
          src={getGenerationPreviewUrl(generation)}
          alt={alt}
          width={generation.width || undefined}
          height={generation.height || undefined}
          fetchPriority="high"
          className="h-auto max-h-page-media w-auto max-w-full rounded-xl bg-muted object-contain"
        />
      )}
    </div>
  )
}

function MetaRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex gap-3 text-2sm">
      <dt className="w-16 shrink-0 text-muted-foreground">{label}</dt>
      <dd className="min-w-0 flex-1 break-words text-foreground">{children}</dd>
    </div>
  )
}

function SharedWorkAside({
  generation,
  headline,
}: {
  generation: GenerationRecord
  headline: string
}) {
  const t = useTranslations('GalleryPage.viewer')
  const tDetail = useTranslations('ImageDetail')
  const tCard = useTranslations('GalleryCard')
  const tModels = useTranslations('Models')
  const tFeedback = useTranslations('Feedback')
  const format = useFormatter()
  const locale = useLocale()
  const { isSignedIn } = useAuth()
  const linkFeedback = useButtonFeedback(COPIED_ACK_MS)
  const downloadFeedback = useButtonFeedback()
  const { download, isDownloading } = useDownloadWork()
  const { toggle: toggleLike } = useLike()

  const { withMyLikes, setMyLike } = useMyLikes([generation], !!isSignedIn)
  const isLiked = Boolean(withMyLikes([generation])[0]?.isLiked)

  // 服务端对没公开的提示词已经抹掉（domains/gallery.md 隐私红线）；这里只决定摆什么。
  const promptPublic =
    generation.isPromptPublic && generation.prompt.trim().length > 0
  const negativePrompt = generation.negativePrompt?.trim()
  const creator = generation.creator
  const creatorName =
    creator?.displayName?.trim() || creator?.username?.trim() || ''

  const handleLike = async () => {
    const next = !isLiked
    if (await toggleLike(generation.id, next)) setMyLike(generation.id, next)
  }

  const share = async () => {
    try {
      await navigator.clipboard.writeText(
        `${window.location.origin}/${locale}${galleryGenerationPath(generation.id)}`,
      )
      linkFeedback.show({ label: t('linkCopied') })
    } catch {
      toast.error(tDetail('shareFailed'))
    }
  }

  const sizeLine = [
    generation.width > 0 && generation.height > 0
      ? `${generation.width}×${generation.height}`
      : null,
    generation.duration
      ? formatDuration(Math.round(generation.duration))
      : null,
  ]
    .filter(Boolean)
    .join(' · ')
  const references = (
    generation.referenceImages?.map((reference) => reference.url) ??
    (generation.referenceImageUrl ? [generation.referenceImageUrl] : [])
  ).slice(0, MAX_REFERENCE_THUMBS)

  return (
    <aside className="flex w-full shrink-0 flex-col gap-4 desk:w-85">
      {creator?.username ? (
        <Link
          href={creatorProfilePath(creator.username)}
          aria-label={tCard('creatorProfileLabel', { name: creatorName })}
          className="touch-target-y flex max-w-full min-w-0 items-center gap-2.5 self-start rounded-lg focus-visible:shadow-focus focus-visible:outline-none"
        >
          <ProfileAvatar
            avatarUrl={creator.avatarUrl}
            name={creatorName}
            size={32}
            className="size-8"
          />
          <span className="flex min-w-0 flex-col">
            <b className="truncate text-2sm font-semibold text-foreground">
              {creatorName}
            </b>
            <small className="truncate text-2xs text-muted-foreground">
              @{creator.username}
            </small>
          </span>
        </Link>
      ) : null}

      {/* 标题多半就是提示词开头，收成两行（全文在下面）；`line-clamp` 只截显示。 */}
      <h1 className="line-clamp-2 text-xl font-semibold text-foreground">
        {headline}
      </h1>

      <div className="flex flex-wrap items-center gap-1.5">
        {promptPublic ? (
          <Button asChild size="sm">
            <Link
              href={studioRemixPath(
                studioArrivalBench(generation.outputType, generation.model),
                generation.id,
              )}
            >
              <Plus className="size-3.5" aria-hidden />
              {t('remix')}
            </Link>
          </Button>
        ) : null}
        <Button
          type="button"
          variant="secondary"
          size="icon-sm"
          onClick={() => void handleLike()}
          aria-pressed={isLiked}
          aria-label={isLiked ? tCard('unlike') : tCard('like')}
        >
          <FavoriteBookmark saved={isLiked} />
        </Button>
        <FeedbackButton
          feedback={linkFeedback.feedback}
          onClick={() => void share()}
          className={VIEWER_OUTLINE_PILL}
        >
          <Share2 className="size-3.5" aria-hidden />
          {tDetail('shareLink')}
        </FeedbackButton>
        <FeedbackButton
          feedback={downloadFeedback.feedback}
          onClick={async () => {
            if (await download(generation))
              downloadFeedback.show({ label: tFeedback('downloadStarted') })
          }}
          disabled={isDownloading}
          aria-label={
            isDownloading ? tDetail('downloading') : tDetail('download')
          }
          className={VIEWER_OUTLINE_ICON}
        >
          {isDownloading ? (
            <Spinner size="sm" />
          ) : (
            <Download className="size-3.5" aria-hidden />
          )}
        </FeedbackButton>
        <ResponsiveMenu>
          <ResponsiveMenuTrigger asChild>
            <Button variant="ghost" size="icon-sm" aria-label={t('more')}>
              <MoreHorizontal className="size-4" aria-hidden />
            </Button>
          </ResponsiveMenuTrigger>
          <ResponsiveMenuContent label={t('more')} align="end">
            {promptPublic ? (
              <ResponsiveMenuItem asChild>
                <Link
                  href={promptCreatePath({
                    prompt: generation.prompt,
                    negativePrompt: generation.negativePrompt,
                    modelId: generation.model,
                    provider: generation.provider,
                    outputType: generation.outputType,
                    generationId: generation.id,
                  })}
                >
                  <FileText aria-hidden />
                  {tDetail('savePromptTemplate')}
                </Link>
              </ResponsiveMenuItem>
            ) : null}
            {generation.outputType === 'IMAGE' ? (
              <ResponsiveMenuItem asChild>
                <Link
                  href={studioCanvasEditPath({
                    generationId: generation.id,
                    sourceUrl: generation.url,
                    width: generation.width,
                    height: generation.height,
                  })}
                >
                  <Wand2 aria-hidden />
                  {tDetail('editInStudio')}
                </Link>
              </ResponsiveMenuItem>
            ) : null}
            <ResponsiveMenuItem asChild>
              <a
                href={generation.url}
                target="_blank"
                rel="noopener noreferrer"
              >
                <ArrowUpRight aria-hidden />
                {t('openOriginal')}
              </a>
            </ResponsiveMenuItem>
          </ResponsiveMenuContent>
        </ResponsiveMenu>
      </div>

      {promptPublic ? (
        <ViewerPrompt
          text={generation.prompt}
          labels={{
            title: tDetail('promptLabel'),
            copy: t('copy'),
            expand: t('expand'),
            collapse: t('collapse'),
          }}
        />
      ) : (
        <p className="flex items-center gap-1.5 text-2sm text-muted-foreground">
          <LockKeyhole className="size-3.5 shrink-0" aria-hidden />
          {t('promptPrivate')}
        </p>
      )}

      <dl className="flex flex-col gap-2">
        {promptPublic && negativePrompt ? (
          <MetaRow label={t('negative')}>{negativePrompt}</MetaRow>
        ) : null}
        <MetaRow label={tCard('modelLabel')}>
          {getTranslatedModelLabel(tModels, generation.model)}
        </MetaRow>
        {sizeLine ? (
          <MetaRow label={tDetail('dimensionsLabel')}>
            <span className="tabular-nums">{sizeLine}</span>
          </MetaRow>
        ) : null}
        <MetaRow label={t('publishedAt')}>
          {format.dateTime(new Date(generation.createdAt), {
            year: 'numeric',
            month: 'short',
            day: 'numeric',
          })}
        </MetaRow>
      </dl>

      {references.length > 0 ? (
        <div className="flex flex-col gap-2">
          <h2 className="text-2xs font-semibold text-muted-foreground">
            {t('references')}
          </h2>
          <div className="flex flex-wrap gap-1.5">
            {references.map((url, index) => (
              // eslint-disable-next-line @next/next/no-img-element -- 参考图是生成时带的直链。
              <img
                key={`${url}-${index}`}
                src={url}
                alt={t('referenceAlt', { n: index + 1 })}
                loading="lazy"
                className="h-14.5 w-11 rounded-lg bg-muted object-cover"
              />
            ))}
          </div>
        </div>
      ) : null}
    </aside>
  )
}
