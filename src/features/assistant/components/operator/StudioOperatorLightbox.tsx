'use client'

/**
 * 操作员面板的灯箱（拍板 17）——**参考图缩略图与评价卡证据图共用同一个**。
 * 外壳就是共用的 `Dialog`（ui-spec §9 查看器：`scrim` 遮罩 + 圆角 24 的大卡）：键盘焦点进来、
 * Esc / 点遮罩关、底下那层不可点都由它管。只放大一张、没有配方栏（证据图 / 网图不是生成
 * 记录），所以不进 `InPlaceViewer`。
 *
 * ⚠ 状态放模块级而不是某个父组件的 useState：要开它的地方分散在日志条、评价卡、
 * 附件 chip 三处，逐层往下传 `onZoom` 会让每一颗中间组件都多一个与自己无关的
 * prop。灯箱本来就是全屏单例，模块 store 与它的形状一致。
 */

import { useState, useSyncExternalStore } from 'react'
import Image from 'next/image'
import { useTranslations } from 'next-intl'
import { ExternalLink, ImageOff } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { useBackToClose } from '@/hooks/use-back-to-close'
import { useThirdPartyImage } from '@/hooks/use-third-party-image'
import { focusUnlessTouch } from '@/lib/touch'

/**
 * 灯箱底下那一排动作（11-18 owner 真机：找到的图点开只有一张大图，什么都做不了）。
 * 与找到的图那一组的选中条同一组：保存 · 交给她，另加「打开原页」；缺席的那颗不画。
 * ⚠ 存的是**回调**不是数据：灯箱是模块级单例，回调由开它的那一格当场给（关掉就丢）。
 */
export interface OperatorLightboxActions {
  /** 收进素材库（点了顺手关灯箱，那一格的圈会转起来）。 */
  onSave?: () => void
  /** 交给她（同选中条的「交给她」）。 */
  onHandOver?: () => void
  /** 原页（新标签开）。 */
  pageUrl?: string
}

interface LightboxState {
  url: string | null
  caption: string | null
  /** 第三方网图（助手找图）：不带 Referer、能走热链代理就走、取不到退到 `fallbackUrl`。 */
  thirdParty: boolean
  fallbackUrl: string | null
  actions: OperatorLightboxActions | null
  /** 点开那一刻焦点在哪 —— 关上还给它（radix 只认 `DialogTrigger`，这里没有）。 */
  opener: HTMLElement | null
}

const CLOSED: LightboxState = {
  url: null,
  caption: null,
  thirdParty: false,
  fallbackUrl: null,
  actions: null,
  opener: null,
}

let state: LightboxState = CLOSED
const listeners = new Set<() => void>()

function emit(next: LightboxState): void {
  state = next
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export interface OperatorLightboxOptions {
  /**
   * 这张是**第三方网图**（附录 I §3.4）：自家 R2 / CDN 的图别传 —— 那些不需要改写。
   * 原图三成取不到，`fallbackUrl`（通常是搜索结果的缩略图）兜底，先给看小图。
   */
  thirdParty?: boolean
  fallbackUrl?: string
  /** 底下那一排动作；缺席 = 只看（参考图缩略图、证据图）。 */
  actions?: OperatorLightboxActions
}

export function openOperatorLightbox(
  url: string,
  caption?: string,
  options?: OperatorLightboxOptions,
): void {
  emit({
    url,
    caption: caption ?? null,
    thirdParty: options?.thirdParty ?? false,
    fallbackUrl: options?.fallbackUrl ?? null,
    actions: options?.actions ?? null,
    opener:
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null,
  })
}

export function closeOperatorLightbox(): void {
  if (state.url === null) return
  emit(CLOSED)
}

/** 大图按自己的比例放，最高 80svh（与全仓看大图同一档）。 */
const MEDIA_CLASS = 'image-preview-media h-auto w-auto rounded-12'

export function StudioOperatorLightbox() {
  const t = useTranslations('StudioOperator')
  const lightbox = useSyncExternalStore(
    subscribe,
    () => state,
    () => CLOSED,
  )
  const open = lightbox.url !== null
  /** 关上那一下还画着刚才那张：⛔ 退场时先塌成一张空卡。 */
  const [shown, setShown] = useState(lightbox)
  if (open && shown !== lightbox) setShown(lightbox)
  useBackToClose(open, closeOperatorLightbox)

  const label = shown.caption ?? t('lightboxLabel')
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) closeOperatorLightbox()
      }}
    >
      <DialogContent
        aria-describedby={undefined}
        closeLabel={t('lightboxClose')}
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          focusUnlessTouch(shown.opener)
        }}
        className="w-max min-w-72 justify-items-center gap-2 rounded-24 p-3 sm:max-w-3xl"
      >
        <DialogTitle className="sr-only">{label}</DialogTitle>
        {!shown.url ? null : shown.thirdParty ? (
          <ThirdPartyLightboxImage
            url={shown.url}
            fallbackUrl={shown.fallbackUrl}
            alt={label}
            unavailableLabel={t('web.previewUnavailable')}
          />
        ) : (
          /* ⚠ `unoptimized` 是全局默认（`next.config` 关了优化），这里跟着走 ——
             写 `sizes` / `quality` 在本仓是死配置（台账：next/image 全局关了优化）。 */
          <Image
            src={shown.url}
            alt={label}
            width={1024}
            height={1024}
            className={MEDIA_CLASS}
          />
        )}
        {shown.caption || shown.actions ? (
          /* `w-0 min-w-full`：图多宽这一行就多宽，⛔ 长图注把卡撑开。 */
          <div className="flex w-0 min-w-full flex-wrap items-center gap-2 px-1">
            {shown.caption ? (
              <span
                data-testid="operator-lightbox-caption"
                className="min-w-40 flex-1 truncate text-2sm text-muted-foreground"
              >
                {shown.caption}
              </span>
            ) : null}
            {shown.actions ? (
              <LightboxActions
                actions={shown.actions}
                onDone={closeOperatorLightbox}
              />
            ) : null}
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}

/** 灯箱底下的动作：保存 · 交给她（主钮）· 打开原页；做完一件就关灯箱。 */
function LightboxActions({
  actions,
  onDone,
}: {
  actions: OperatorLightboxActions
  onDone(): void
}) {
  const t = useTranslations('StudioOperator')
  const { onSave, onHandOver, pageUrl } = actions
  return (
    <div
      data-testid="operator-lightbox-actions"
      className="ml-auto flex flex-wrap items-center justify-end gap-2"
    >
      {pageUrl ? (
        <Button asChild variant="ghost" size="sm">
          <a
            href={pageUrl}
            target="_blank"
            rel="noopener noreferrer"
            data-testid="operator-lightbox-open-page"
          >
            <ExternalLink aria-hidden />
            {t('web.openPage')}
          </a>
        </Button>
      ) : null}
      {onSave ? (
        <Button
          type="button"
          variant={onHandOver ? 'secondary' : 'default'}
          size="sm"
          data-testid="operator-lightbox-save"
          onClick={() => {
            onSave()
            onDone()
          }}
        >
          {t('web.save')}
        </Button>
      ) : null}
      {onHandOver ? (
        <Button
          type="button"
          size="sm"
          data-testid="operator-lightbox-hand-over"
          onClick={() => {
            onHandOver()
            onDone()
          }}
        >
          {t('web.handOver')}
        </Button>
      ) : null}
    </div>
  )
}

/** 第三方网图的大图：⛔ 不带我们的 Referer；全都取不到时画占位，⛔ 不出破图标。 */
function ThirdPartyLightboxImage({
  url,
  fallbackUrl,
  alt,
  unavailableLabel,
}: {
  url: string
  fallbackUrl: string | null
  alt: string
  unavailableLabel: string
}) {
  const image = useThirdPartyImage(url, fallbackUrl)
  if (!image.src) {
    return (
      <div
        data-testid="operator-lightbox-unavailable"
        className="grid aspect-square w-full place-content-center justify-items-center gap-2 rounded-12 bg-muted p-8 text-2sm text-muted-foreground"
      >
        <ImageOff className="size-6" />
        <span>{unavailableLabel}</span>
      </div>
    )
  }
  return (
    <Image
      key={image.src}
      src={image.src}
      alt={alt}
      width={1024}
      height={1024}
      referrerPolicy={image.referrerPolicy}
      onError={image.onError}
      className={MEDIA_CLASS}
    />
  )
}
