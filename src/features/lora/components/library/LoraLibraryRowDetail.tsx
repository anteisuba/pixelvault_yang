'use client'

import { useState, type ReactNode } from 'react'
import {
  ArrowUpRight,
  Download,
  ExternalLink,
  FileDown,
  Heart,
  Info,
  Shield,
  ShieldCheck,
  Sparkles,
} from '@/components/icons'
import { useFormatter, useTranslations } from 'next-intl'
import { toast } from 'sonner'

import {
  isCivitaiBaseModelGeneratable,
  isCivitaiLoraCommerciallyUsable,
  LORA_CARD_SOURCE_IMAGE_WIDTH,
  LORA_DETAIL_IMAGE_WIDTH,
  LORA_SAMPLE_THUMBNAIL_WIDTH,
} from '@/constants/lora'
import { getCompatibleBases } from '@/features/lora/constants/lora-base-models'
import { useCivitaiModelDescription } from '@/features/lora/hooks/use-civitai-model-description'
import { useCivitaiMinedPrompts } from '@/features/lora/hooks/use-civitai-mined-prompts'
import { civitaiDisplayImageUrl } from '@/features/lora/lib/civitai-image-url'
import { cn } from '@/lib/utils'
import { useMediaReveal } from '@/components/ui/load-reveal'
import { getLoraAssetSourceUrl } from '@/features/lora/lib/lora-asset-source-url'
import type {
  LoraAssetRecord,
  CivitaiLoraLibraryItem,
  HuggingFaceLoraFile,
  HuggingFaceLoraSearchItem,
} from '@/types'
import { Button } from '@/components/ui/button'
import { FavoriteBookmark } from '@/components/ui/favorite-bookmark'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'

import { LoraSampleVideo } from './LoraSampleVideo'

// 手机（<768）库的详情抽屉内容（lora-library.md §8）：封面 + 判断字段 → 样例带 →
// 底部常驻动作条（使用此 LoRA / 收藏 / 打开来源）。刻意精简：不带试用提示词面板、
// 一键同款、复制配方等整块；样例图点击交给共享来源配方 modal（R2）。

export interface LoraLibrarySampleImage {
  url: string
  label: string
}

interface CivitaiDetailProps {
  source: 'civitai'
  item: CivitaiLoraLibraryItem
  isFavorited: boolean
  onUse: (item: CivitaiLoraLibraryItem) => void
  onFavorite: (item: CivitaiLoraLibraryItem) => void
  /** 样例带（由 pane 从 mined recipes / preview images 解析）。点击交给
   *  onSampleClick（打开共享来源配方 modal）。 */
  sampleImages: readonly LoraLibrarySampleImage[]
  onSampleClick: (index: number) => void
  onPreviewCover: (item: CivitaiLoraLibraryItem) => void
}

interface HuggingFaceDetailProps {
  source: 'huggingface'
  item: HuggingFaceLoraSearchItem
  isFavorited: (loraUrl: string) => boolean
  onUse: (item: HuggingFaceLoraSearchItem, file: HuggingFaceLoraFile) => void
  onFavorite: (
    item: HuggingFaceLoraSearchItem,
    file: HuggingFaceLoraFile,
  ) => void
  onUnfavorite: (file: HuggingFaceLoraFile) => void
  onPreviewCover: (item: HuggingFaceLoraSearchItem) => void
}

export type LoraLibraryRowDetailProps =
  | CivitaiDetailProps
  | HuggingFaceDetailProps

export function LoraLibraryRowDetail(props: LoraLibraryRowDetailProps) {
  if (props.source === 'huggingface') {
    return <HuggingFaceRowDetail {...props} />
  }
  return <CivitaiRowDetail {...props} />
}

// ── 共享布局 ────────────────────────────────────────────────────────

/** 上半段内容整段滚动，下半段是常驻动作条。 */
function DetailDrawerBody({
  cover,
  info,
  actions,
  samples,
}: {
  cover: ReactNode
  info: ReactNode
  actions: ReactNode
  samples?: ReactNode
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-4 pt-2 pb-4">
        <div className="flex items-start gap-4">
          <div className="w-2/5 max-w-60 shrink-0">{cover}</div>
          <div className="flex min-w-0 flex-1 flex-col gap-3 break-words">
            {info}
          </div>
        </div>
        {samples}
      </div>
      {actions}
    </div>
  )
}

/** 封面：点开看大图；视频样例叠在上面（`children`）。 */
function DetailCover({
  src,
  alt,
  onClick,
  children,
}: {
  src: string | null
  alt: string
  onClick: () => void
  children?: ReactNode
}) {
  const t = useTranslations('LoraWorkbench')
  const { imageRef, onLoad, style, className } = useMediaReveal({
    src: src ?? '',
  })
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={!src}
      aria-label={t('viewCover')}
      className="touch-target-y relative block w-full cursor-zoom-in overflow-hidden rounded-xl bg-muted focus-visible:outline-none focus-visible:shadow-focus disabled:cursor-default"
    >
      {src ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          ref={imageRef}
          src={src}
          alt={alt}
          width={512}
          height={640}
          onLoad={onLoad}
          style={style}
          className={cn('aspect-4/5 w-full object-cover', className)}
          loading="lazy"
          decoding="async"
        />
      ) : (
        <span className="flex aspect-4/5 items-center justify-center text-muted-foreground">
          <Sparkles className="size-6" aria-hidden />
        </span>
      )}
      {children}
    </button>
  )
}

/** 样例带：横着滚的一排小图。`selectedIndex` 给了 = 点哪张上面就换哪张。 */
function SampleStrip({
  images,
  thumbnailWidth,
  selectedIndex,
  onPick,
}: {
  images: readonly LoraLibrarySampleImage[]
  thumbnailWidth: number
  selectedIndex?: number
  onPick: (index: number) => void
}) {
  const t = useTranslations('LoraWorkbench')
  return (
    <section className="flex flex-col gap-2">
      <h4 className="text-2xs text-muted-foreground">
        {t('sampleStripLabel')}
      </h4>
      <div className="scrollbar-none -mx-4 flex gap-2 overflow-x-auto px-4 py-1">
        {images.map((image, index) => (
          <button
            key={image.url}
            type="button"
            onClick={() => onPick(index)}
            aria-label={image.label}
            aria-pressed={
              selectedIndex === undefined ? undefined : index === selectedIndex
            }
            className={cn(
              'touch-target aspect-3/4 h-24 shrink-0 overflow-hidden rounded-md bg-muted transition-opacity duration-fast ease-standard focus-visible:outline-none focus-visible:shadow-focus',
              selectedIndex !== undefined &&
                index !== selectedIndex &&
                'opacity-55',
            )}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={civitaiDisplayImageUrl(image.url, thumbnailWidth)}
              alt=""
              loading="lazy"
              decoding="async"
              className="size-full object-cover"
            />
          </button>
        ))}
      </div>
    </section>
  )
}

/**
 * 抽屉底部常驻动作条：主动作占满剩余宽，收藏与外链各是一颗圆钮。留在抽屉的
 * flex 列里、⛔ fixed——fixed 会脱离抽屉贴到屏幕底，压住抽屉外的东西。
 */
function DrawerActionBar({
  primary,
  favorite,
  source,
}: {
  /** `external` = 主动作实际是外跳（不可生成的底模）——图标与语义都换掉。 */
  primary: { label: string; external?: boolean; onClick: () => void }
  favorite?: { saved: boolean; onToggle: () => void }
  /** 主动作已经是「打开来源」时不再并排放第二个同义外链。 */
  source?: { url: string; label: string } | null
}) {
  const t = useTranslations('LoraWorkbench')
  const favoriteLabel = favorite?.saved ? t('unfavorite') : t('favorite')
  return (
    <div className="keyboard-aware-bottom-padding flex shrink-0 items-center gap-2 border-t border-border bg-background px-4 pt-3">
      <Button
        type="button"
        size="lg"
        onClick={primary.onClick}
        className="touch-target-y min-w-0 flex-1"
      >
        {primary.external ? (
          <ExternalLink aria-hidden />
        ) : (
          <Sparkles aria-hidden />
        )}
        {primary.label}
      </Button>
      {favorite ? (
        <Button
          type="button"
          variant="secondary"
          size="icon-lg"
          aria-label={favoriteLabel}
          title={favoriteLabel}
          onClick={favorite.onToggle}
          className="touch-target"
        >
          <FavoriteBookmark saved={favorite.saved} className="size-4" />
        </Button>
      ) : null}
      {source ? (
        <Button
          type="button"
          variant="secondary"
          size="icon-lg"
          asChild
          className="touch-target"
        >
          <a
            href={source.url}
            target="_blank"
            rel="noreferrer"
            aria-label={source.label}
            title={source.label}
          >
            <ArrowUpRight aria-hidden />
          </a>
        </Button>
      ) : null}
    </div>
  )
}

function DetailTitle({ children }: { children: ReactNode }) {
  return (
    <h3 className="text-md leading-snug font-semibold text-foreground">
      {children}
    </h3>
  )
}

function FieldRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-2xs text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-2sm text-foreground">{children}</dd>
    </div>
  )
}

function TriggerWord({ children }: { children: ReactNode }) {
  return (
    <code className="rounded-md bg-muted px-1.5 py-0.5 font-mono text-2xs break-all">
      {children}
    </code>
  )
}

/** 状态小标：状态色只落在图标上，⛔ 整块染色。 */
function MetaBadge({
  icon,
  hint,
  children,
}: {
  icon: ReactNode
  hint?: string
  children: ReactNode
}) {
  return (
    <span
      title={hint}
      className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-2xs text-ink-2 [&_svg]:size-3 [&_svg]:shrink-0"
    >
      {icon}
      {children}
    </span>
  )
}

function SourceLink({
  href,
  title,
  children,
}: {
  href: string
  title?: string
  children: ReactNode
}) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      title={title}
      className="inline-flex max-w-full items-center gap-1 rounded-sm underline-offset-4 hover:underline focus-visible:outline-none focus-visible:shadow-focus"
    >
      <span className="truncate">{children}</span>
      <ExternalLink className="size-3 shrink-0" aria-hidden />
    </a>
  )
}

/** 这一族在这里出不了图：一句话，主动作同时换成去来源站。 */
function UnsupportedHint({ children }: { children: ReactNode }) {
  return (
    <p className="flex items-start gap-1.5 text-2xs text-muted-foreground">
      <Info
        className="mt-0.5 size-3 shrink-0 text-status-warning"
        aria-hidden
      />
      {children}
    </p>
  )
}

function Metrics({ downloads, likes }: { downloads: number; likes: number }) {
  const format = useFormatter()
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-2xs text-muted-foreground tabular-nums">
      <span className="inline-flex items-center gap-1">
        <Download className="size-3" aria-hidden />
        {format.number(downloads)}
      </span>
      <span className="inline-flex items-center gap-1">
        <Heart className="size-3" aria-hidden />
        {format.number(likes)}
      </span>
    </div>
  )
}

// ── civitai 分支 ────────────────────────────────────────────────────

function CivitaiRowDetail({
  item,
  isFavorited,
  onUse,
  onFavorite,
  sampleImages,
  onSampleClick,
  onPreviewCover,
}: CivitaiDetailProps) {
  const t = useTranslations('LoraWorkbench')
  const isGeneratable = isCivitaiBaseModelGeneratable(item.baseModelFamily)
  const isCommercial = isCivitaiLoraCommerciallyUsable(item.allowCommercialUse)
  const needsAttribution = item.allowNoCredit === false
  // 作者描述懒加载（面板展开时才拉一次 /models/:id）；无描述/失败则不渲染。
  // 库侧只读展示、不带复制块（复制归 Generate 上下文）。
  const { descriptionText } = useCivitaiModelDescription(item.modelId)

  const coverUrl = item.coverImageUrl ?? sampleImages[0]?.url

  return (
    <DetailDrawerBody
      cover={
        <DetailCover
          src={
            coverUrl
              ? civitaiDisplayImageUrl(coverUrl, LORA_DETAIL_IMAGE_WIDTH)
              : null
          }
          alt={item.name}
          onClick={() => {
            if (item.coverImageUrl) onPreviewCover(item)
            else if (sampleImages.length > 0) onSampleClick(0)
          }}
        >
          {item.cardVideoUrl ? (
            <LoraSampleVideo src={item.cardVideoUrl} />
          ) : null}
        </DetailCover>
      }
      info={
        <>
          <div className="flex flex-col gap-1">
            <DetailTitle>{item.name}</DetailTitle>
            <Metrics
              downloads={item.downloadCount}
              likes={item.thumbsUpCount}
            />
          </div>

          <dl className="flex flex-col gap-2.5">
            <FieldRow label={t('communityTriggerWord')}>
              <span className="inline-flex flex-wrap items-center gap-1.5">
                <TriggerWord>{item.triggerWord}</TriggerWord>
                {item.triggerSource === 'inferred' ? (
                  <MetaBadge
                    icon={<Info className="text-status-warning" aria-hidden />}
                    hint={t('triggerSourceInferredHint')}
                  >
                    {t('triggerSourceInferredBadge')}
                  </MetaBadge>
                ) : null}
              </span>
            </FieldRow>
            <FieldRow label={t('communityBaseModel')}>
              {item.baseModelFamily}
            </FieldRow>
            <FieldRow label={t('communitySource')}>
              <SourceLink href={item.modelPageUrl}>
                {t('librarySourceCivitai')}
              </SourceLink>
            </FieldRow>
            <FieldRow label={t('licenseLabel')}>
              <span className="inline-flex flex-wrap items-center gap-1.5">
                {isCommercial ? (
                  <MetaBadge
                    icon={
                      <ShieldCheck
                        className="text-status-applied"
                        aria-hidden
                      />
                    }
                  >
                    {t('licenseCommercial')}
                  </MetaBadge>
                ) : (
                  <MetaBadge
                    icon={<Shield aria-hidden />}
                    hint={t('licensePersonalUseHint')}
                  >
                    {t('licensePersonalUse')}
                  </MetaBadge>
                )}
                {needsAttribution ? (
                  <MetaBadge
                    icon={<Info aria-hidden />}
                    hint={t('licenseAttributionRequiredHint')}
                  >
                    {t('licenseAttributionRequired')}
                  </MetaBadge>
                ) : null}
              </span>
            </FieldRow>
            <FieldRow label={t('safetyLabel')}>
              {item.isNsfw ? (
                <MetaBadge
                  icon={<Shield className="text-status-warning" aria-hidden />}
                >
                  {t('safetySensitive')}
                </MetaBadge>
              ) : (
                <MetaBadge
                  icon={
                    <ShieldCheck className="text-status-applied" aria-hidden />
                  }
                >
                  {t('safetySafe')}
                </MetaBadge>
              )}
            </FieldRow>
          </dl>

          {descriptionText ? (
            <p className="line-clamp-3 text-2sm text-muted-foreground">
              {descriptionText}
            </p>
          ) : null}

          <p className="text-2xs text-muted-foreground">
            {t('detailAuthor', {
              name: item.creatorName ?? t('communityUnknownCreator'),
            })}
          </p>

          {!isGeneratable ? (
            <UnsupportedHint>
              {t('externalInspectorHint', { family: item.baseModelFamily })}
            </UnsupportedHint>
          ) : null}
        </>
      }
      samples={
        sampleImages.length > 0 ? (
          <SampleStrip
            images={sampleImages}
            thumbnailWidth={LORA_SAMPLE_THUMBNAIL_WIDTH}
            onPick={onSampleClick}
          />
        ) : null
      }
      actions={
        <DrawerActionBar
          primary={{
            label: isGeneratable
              ? t('useThisLora')
              : t('communityOpenInCivitai'),
            external: !isGeneratable,
            onClick: () => onUse(item),
          }}
          favorite={{ saved: isFavorited, onToggle: () => onFavorite(item) }}
          source={
            isGeneratable
              ? { url: item.modelPageUrl, label: t('communityOpenSource') }
              : null
          }
        />
      }
    />
  )
}

// ── HuggingFace 分支（含文件选择门：多文件仓库先选文件再使用/收藏）──────

function fileLabel(filename: string): string {
  return filename.split('/').at(-1) ?? filename
}

function HuggingFaceRowDetail({
  item,
  isFavorited,
  onUse,
  onFavorite,
  onUnfavorite,
  onPreviewCover,
}: HuggingFaceDetailProps) {
  const t = useTranslations('LoraWorkbench')
  const needsExplicitPick = item.files.length > 1
  const [selectedFilename, setSelectedFilename] = useState<string | null>(() =>
    needsExplicitPick ? null : (item.files[0]?.filename ?? null),
  )

  const selectedFile =
    item.files.find((file) => file.filename === selectedFilename) ?? null
  const isGeneratable = selectedFile
    ? getCompatibleBases(selectedFile.baseModelFamily).some(
        (base) => base.available,
      )
    : false
  const selectedIsFavorited = selectedFile
    ? isFavorited(selectedFile.downloadUrl)
    : false
  const opensRepo = selectedFile !== null && !isGeneratable

  // 未选文件时 loud 引导（toast），不静默选 files[0]——多文件 repo 文件差异
  // = 不同底模家族，选错会挂错桶（拍板②）。
  const requireSelection = () => toast.error(t('hfSelectFileFirst'))

  return (
    <DetailDrawerBody
      cover={
        <DetailCover
          src={item.coverImageUrl}
          alt={item.name}
          onClick={() => onPreviewCover(item)}
        />
      }
      info={
        <>
          <div className="flex flex-col gap-1">
            <DetailTitle>{item.name}</DetailTitle>
            <Metrics downloads={item.downloads} likes={item.likes} />
          </div>

          <dl className="flex flex-col gap-2.5">
            <FieldRow label={t('communityTriggerWord')}>
              {item.triggerWord ? (
                <TriggerWord>{item.triggerWord}</TriggerWord>
              ) : (
                <span className="text-muted-foreground">
                  {t('huggingFaceNoTrigger')}
                </span>
              )}
            </FieldRow>
            <FieldRow label={t('communityBaseModel')}>
              {item.baseModelFamily}
            </FieldRow>
            <FieldRow label={t('communitySource')}>
              <SourceLink href={item.modelPageUrl} title={item.repoId}>
                {item.repoId}
              </SourceLink>
            </FieldRow>
            {item.license ? (
              <FieldRow label={t('huggingFaceLicenseLabel')}>
                {item.license}
              </FieldRow>
            ) : null}
          </dl>

          {/* 文件选择——多文件仓库不静默选 files[0]（拍板②：文件差异=不同底模
              家族，选错会挂错桶）。 */}
          {needsExplicitPick ? (
            <div className="flex flex-col gap-1">
              <label
                htmlFor={`hf-detail-file-${item.repoId}`}
                className="text-2xs text-muted-foreground"
              >
                {t('huggingFaceSelectFile')}
              </label>
              <Select
                value={selectedFilename ?? undefined}
                onValueChange={setSelectedFilename}
              >
                <SelectTrigger
                  id={`hf-detail-file-${item.repoId}`}
                  className="w-full"
                >
                  <SelectValue placeholder={t('hfSelectFileFirst')} />
                </SelectTrigger>
                <SelectContent>
                  {item.files.map((file) => (
                    <SelectItem key={file.filename} value={file.filename}>
                      <span
                        className="block max-w-64 truncate"
                        title={`${fileLabel(file.filename)} · ${file.baseModelFamily}`}
                      >
                        {fileLabel(file.filename)} · {file.baseModelFamily}
                      </span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ) : selectedFile ? (
            <p className="flex min-w-0 items-center gap-1 text-2xs text-muted-foreground">
              <FileDown className="size-3 shrink-0" aria-hidden />
              <span className="truncate" title={selectedFile.filename}>
                {fileLabel(selectedFile.filename)}
              </span>
            </p>
          ) : null}

          {opensRepo ? (
            <UnsupportedHint>
              {t('huggingFaceExternalInspectorHint', {
                family: selectedFile.baseModelFamily,
              })}
            </UnsupportedHint>
          ) : null}
        </>
      }
      actions={
        <DrawerActionBar
          primary={{
            label: opensRepo ? t('huggingFaceOpenRepo') : t('useThisLora'),
            external: opensRepo,
            onClick: () => {
              if (!selectedFile) return requireSelection()
              if (!isGeneratable) {
                window.open(item.modelPageUrl, '_blank', 'noopener,noreferrer')
                return
              }
              onUse(item, selectedFile)
            },
          }}
          favorite={{
            saved: selectedIsFavorited,
            onToggle: () => {
              if (!selectedFile) return requireSelection()
              if (selectedIsFavorited) onUnfavorite(selectedFile)
              else onFavorite(item, selectedFile)
            },
          }}
          source={
            opensRepo
              ? null
              : { url: item.modelPageUrl, label: t('huggingFaceOpenRepo') }
          }
        />
      }
    />
  )
}

// ── 我的 LoRA（收藏 / 自训）─────────────────────────────────────────

export function LoraAssetDetail({
  asset,
  onUse,
}: {
  asset: LoraAssetRecord
  onUse: () => void
}) {
  const t = useTranslations('LoraWorkbench')
  const sourceUrl = getLoraAssetSourceUrl(asset)
  const minedPrompts = useCivitaiMinedPrompts(
    asset.provider === 'civitai' ? asset : null,
  )
  // 带配方的图在前，作者没带配方的示例图在后（作者的图必放）。
  const sampleUrls =
    minedPrompts.recipes.length > 0 || minedPrompts.previewImages.length > 0
      ? [
          ...minedPrompts.recipes.map((recipe) => recipe.imageUrl),
          ...minedPrompts.previewImages.map((preview) => preview.imageUrl),
        ]
      : asset.previewImageUrls
  const images = [
    ...new Set(
      [asset.coverImageUrl, ...sampleUrls].filter((url): url is string =>
        Boolean(url),
      ),
    ),
  ]
  const [imageIndex, setImageIndex] = useState(0)
  return (
    <DetailDrawerBody
      cover={
        images[imageIndex] ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={civitaiDisplayImageUrl(
              images[imageIndex],
              LORA_DETAIL_IMAGE_WIDTH,
            )}
            alt={asset.name}
            className="aspect-4/5 w-full rounded-xl bg-muted object-contain"
          />
        ) : (
          <div className="grid aspect-4/5 w-full place-items-center rounded-xl bg-muted text-muted-foreground">
            <Sparkles className="size-6" aria-hidden />
          </div>
        )
      }
      info={
        <>
          <DetailTitle>{asset.name}</DetailTitle>
          <dl className="flex flex-col gap-2.5">
            <FieldRow label={t('communityTriggerWord')}>
              <TriggerWord>{asset.triggerWord}</TriggerWord>
            </FieldRow>
            <FieldRow label={t('communityBaseModel')}>
              {asset.baseModelFamily}
            </FieldRow>
            {sourceUrl ? (
              <FieldRow label={t('communitySource')}>
                <SourceLink href={sourceUrl}>
                  {asset.provider === 'huggingface'
                    ? t('librarySourceHuggingFace')
                    : asset.provider === 'civitai'
                      ? t('librarySourceCivitai')
                      : t('assetActionOpenSource')}
                </SourceLink>
              </FieldRow>
            ) : null}
            {asset.sourceSnapshot?.license.label ? (
              <FieldRow label={t('licenseLabel')}>
                {asset.sourceSnapshot.license.label}
              </FieldRow>
            ) : null}
          </dl>
        </>
      }
      samples={
        images.length > 1 ? (
          <SampleStrip
            images={images.map((url, index) => ({
              url,
              label: t('sampleImageAlt', { n: index + 1 }),
            }))}
            thumbnailWidth={LORA_CARD_SOURCE_IMAGE_WIDTH}
            selectedIndex={imageIndex}
            onPick={setImageIndex}
          />
        ) : undefined
      }
      actions={
        <DrawerActionBar
          primary={{ label: t('use'), onClick: onUse }}
          source={
            sourceUrl
              ? { url: sourceUrl, label: t('assetActionOpenSource') }
              : null
          }
        />
      }
    />
  )
}
