import { cache } from 'react'
import { ArrowLeft } from '@/components/icons'
import type { Metadata } from 'next'
import { getTranslations } from 'next-intl/server'
import { notFound } from 'next/navigation'

import { getAppOrigin, SITE_NAME } from '@/constants/config'
import { getModelMessageKey, isBuiltInModel } from '@/constants/models'
import {
  ROUTES,
  creatorProfilePath,
  galleryGenerationPath,
} from '@/constants/routes'
import { Link } from '@/i18n/navigation'
import type { AppLocale } from '@/i18n/routing'
import { getGenerationVideoPosterUrl } from '@/lib/generation-media'
import {
  buildPromptAltText,
  buildPromptDescription,
  buildPromptTitleSummary,
} from '@/lib/generation-seo'
import { localeUrl, pageAddress } from '@/lib/page-address'
import { getPublicGenerationById } from '@/services/generation.service'
import type { GenerationRecord } from '@/types'

import { SharedWork } from '@/components/business/viewer/SharedWork'
import { Button } from '@/components/ui/button'

// React.cache dedupes the fetch so generateMetadata + the page body share
// one DB round trip per request instead of issuing two `findUnique`s. The
// underlying getter is the slim, public-only variant — skips snapshot /
// recipeSnapshot / evaluation, which can balloon to ~7 MB on a single row.
const loadPublicGeneration = cache(getPublicGenerationById)

interface ImageDetailPageProps {
  params: Promise<{ locale: AppLocale; id: string }>
}

/**
 * 标题 / 描述 / alt 的同一套口径（seo.md「作品详情页的文字」）：
 * 提示词公开 → 清洗后的提示词摘要；没公开 → 「@作者 的 AI 图片 · 模型」，
 * ⛔ 不拿提示词或由它派生的任何东西兜底（`prompt` 在这里已被 redact 成空串）。
 */
async function getDetailSeoText(
  locale: AppLocale,
  generation: GenerationRecord,
  modelLabel: string,
) {
  const t = await getTranslations({ locale, namespace: 'ImageDetail' })
  const type = generation.outputType
  const username = generation.creator?.username
  const prompt = generation.isPromptPublic ? generation.prompt : ''
  const summary = buildPromptTitleSummary(prompt)
  const headline = summary
    ? `${summary} · ${modelLabel}`
    : username
      ? t('seoTitleNoPrompt', { type, username, model: modelLabel })
      : t('seoTitleNoPromptAnonymous', { type, model: modelLabel })
  const description =
    buildPromptDescription(prompt) ||
    t('seoDescriptionNoPrompt', { type, model: modelLabel, site: SITE_NAME })
  const alt = buildPromptAltText(prompt) || headline
  return { headline, description, alt }
}

export async function generateMetadata({
  params,
}: ImageDetailPageProps): Promise<Metadata> {
  const { id, locale } = await params
  const generation = await loadPublicGeneration(id)

  if (!generation) {
    const t = await getTranslations({ locale, namespace: 'NotFound' })
    return { title: t('title') }
  }

  const tModels = await getTranslations({ locale, namespace: 'Models' })

  const modelLabel = isBuiltInModel(generation.model)
    ? tModels(`${getModelMessageKey(generation.model)}.label`)
    : generation.model

  const { headline, description } = await getDetailSeoText(
    locale,
    generation,
    modelLabel,
  )
  const title = `${headline} — ${SITE_NAME}`

  const ogImageUrl = `${getAppOrigin()}/api/og?type=generation&id=${id}&locale=${locale}`
  const address = pageAddress({ locale, path: galleryGenerationPath(id) })

  return {
    title,
    description,
    alternates: address.alternates,
    openGraph: {
      ...address.openGraph,
      title,
      description,
      type: 'article',
      images: [
        {
          url: ogImageUrl,
          width: 1200,
          height: 630,
          alt: description,
        },
      ],
    },
    twitter: {
      card: 'summary_large_image',
      title,
      description,
      images: [ogImageUrl],
    },
  }
}

export default async function ImageDetailPage({
  params,
}: ImageDetailPageProps) {
  const { id, locale } = await params
  const generation = await loadPublicGeneration(id)

  if (!generation) {
    notFound()
  }

  const t = await getTranslations({ locale, namespace: 'ImageDetail' })
  const tModels = await getTranslations({ locale, namespace: 'Models' })

  const modelLabel = isBuiltInModel(generation.model)
    ? tModels(`${getModelMessageKey(generation.model)}.label`)
    : generation.model

  // JSON-LD 的 `url` 必须与 canonical 逐字一致，所以走同一支。
  const pageUrl = localeUrl(locale, galleryGenerationPath(id))
  const createdAt = new Date(generation.createdAt)

  const isVideo = generation.outputType === 'VIDEO'

  const seo = await getDetailSeoText(locale, generation, modelLabel)
  const creator = generation.creator
    ? {
        '@type': 'Person',
        name: generation.creator.displayName || generation.creator.username,
        url: localeUrl(locale, creatorProfilePath(generation.creator.username)),
      }
    : { '@type': 'Organization', name: SITE_NAME }

  const jsonLd = isVideo
    ? {
        '@context': 'https://schema.org',
        '@type': 'VideoObject',
        name: seo.headline,
        description: seo.description,
        contentUrl: generation.url,
        thumbnailUrl: getGenerationVideoPosterUrl(generation) ?? undefined,
        url: pageUrl,
        duration: generation.duration ? `PT${generation.duration}S` : undefined,
        uploadDate: createdAt.toISOString(),
        creator,
      }
    : {
        '@context': 'https://schema.org',
        '@type': 'ImageObject',
        name: seo.headline,
        description: seo.description,
        contentUrl: generation.url,
        url: pageUrl,
        width: generation.width,
        height: generation.height,
        dateCreated: createdAt.toISOString(),
        creator,
      }

  // `prompt` is user-controlled, so `JSON.stringify(jsonLd)` could contain
  // `</script>` or U+2028/U+2029 separators that break out of the inline
  // script and execute. Escape the three hostile sequences inline — this
  // keeps the JSON syntactically valid while preventing both classic XSS
  // and the line-separator JS parser bug.
  const jsonLdSafe = JSON.stringify(jsonLd)
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-4 px-4 py-6 md:px-8">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: jsonLdSafe }}
      />
      <Button asChild variant="ghost" size="sm" className="self-start">
        <Link href={ROUTES.GALLERY}>
          <ArrowLeft className="size-3.5" aria-hidden />
          {t('backToGallery')}
        </Link>
      </Button>
      <SharedWork
        generation={generation}
        headline={seo.headline}
        alt={seo.alt}
      />
    </div>
  )
}
