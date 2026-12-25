'use client'

import { useCallback, useState, type ReactNode } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { useTranslations } from 'next-intl'

import { motionTransition } from '@/constants/motion'
import { ChevronLeft } from '@/components/icons'
import type { useImageUpload } from '@/hooks/use-image-upload'
import type { UseStudioVideoAssetsReturn } from '@/hooks/use-studio-video-assets'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import {
  studioOutlineChipOpenClass,
  studioOutlineChipSetClass,
} from '@/components/ui/chip'
import {
  ReferenceImageLibraryDialog,
  ReferenceImageMenu,
} from '@/features/studio/components/ReferenceImageChip'
import {
  StudioVideoAssetLibraryDialog,
  StudioVideoAssetMenu,
} from '@/features/studio/components/StudioVideoAssetChip'
import {
  StudioAddMenuDivider,
  StudioAddMenuItem,
  StudioAddMenuPlus,
  StudioAddMenuToggle,
  studioAddMenuContentClass,
} from '@/components/business/studio-shared/StudioAddMenuRows'
import { StudioBenchToolKey } from '@/components/business/studio-shared/chrome/StudioBenchFoot'
import {
  StudioToolPopoverContent,
  StudioToolSurface,
  StudioToolSurfaceTrigger,
  studioToolPopoverMaxHeightClass,
} from '@/components/business/studio-shared/primitives/tool-surface'

/**
 * 「＋」下半截的一行。`onSelect` = 收起抽屉去别处（开舞台面板 / 既有对话框）；
 * `page` = 在抽屉里推进一页（带 ›，左上 ‹ 回来）。
 */
export type StudioAddMenuRow = {
  key: string
  icon: ReactNode
  label: string
  /** 行尾的一句现状（已选几个 / 填了几个字）。 */
  detail?: string
} & (
  | { onSelect: () => void; page?: never; toggle?: never }
  /** 页里做完了要把整张菜单收起来的，写成函数拿 `close`。 */
  | {
      page: ReactNode | ((close: () => void) => ReactNode)
      onSelect?: never
      toggle?: never
    }
  /** 一行开关（「先搜再画」）：点整行拨开 / 关，抽屉不收。`detail` 写在标签下面。 */
  | {
      toggle: { checked: boolean; onChange: (next: boolean) => void }
      onSelect?: never
      page?: never
    }
)

interface StudioAddMenuProps {
  disabled?: boolean
  /**
   * 下半截那几行 —— 每台给自己的（图片：模板 · 角色；视频：模板 · 剧本；
   * 标签：底图重绘 · 精确参考 · 从图读串 · 改图 · 角色构图，手机再加工具行那几颗）。
   */
  rows: readonly StudioAddMenuRow[]
  /**
   * 上半截「加图」落进哪一份参考图（图片台、LoRA 台）；视频台给 `videoAssets`（与输入框
   * 顶上的素材排同一份）。都不给 = 只有下半截几行（标签台：图分底图 / 精确参考两种，
   * 各在自己那一页里加）。
   */
  images?: ReturnType<typeof useImageUpload>
  videoAssets?: UseStudioVideoAssetsReturn
  /**
   * 挂了输入框里看不见的东西（选了角色 / 填了画中文字）—— 「＋」的字变正文色，与
   * chip 的 `set` 同义；挂着的图在输入框里看得见，不算。
   */
  hasHiddenSetting?: boolean
  /**
   * `sheet` = 手机输入条那颗灰圆键 + 抽屉里带图标底块的大行；`bench` = 桌面台输入卡
   * 工具行最左的图标键 + 紧凑菜单（光图标）。
   */
  look?: 'sheet' | 'bench'
}

/** 推进一页 / 退回来时横移多少。 */
const PAGE_SHIFT_PX = 16

/**
 * 输入框里那颗「＋」（owner 2026-10-02 选「Claude 式最简」）：往这一枪里加东西的入口
 * 全收在这里，手机输入条只剩 提示词 / ＋ · 模型 · 规格 · 参数 · 生成。标签台桌面
 * 的工具行也用它（owner 2026-12-24）。
 *
 * - 上半截是加图：最近的图 · 从素材挑图 · 上传图片（每个台同一段 `ImageSourceMenu`，
 *   owner 2026-12-25）；视频档再加参考视频 · 音频（这个型号不收的不画）。
 * - 下半截一行一项，由宿主给（`rows`）。模型参数是规格旁边那颗 chip（owner
 *   2026-10-03），⛔ 不收进这里。
 *
 * ⚠ 素材库弹窗挂在菜单**外面**：点「从素材挑图」先收菜单再开弹窗，弹窗不跟着卸载。
 */
export function StudioAddMenu({
  disabled,
  rows,
  images,
  videoAssets,
  hasHiddenSetting = false,
  look = 'sheet',
}: StudioAddMenuProps) {
  const bench = look === 'bench'
  const t = useTranslations('StudioMobile')
  const transition = motionTransition('base', useReducedMotion())
  const [open, setOpen] = useState(false)
  const [pageKey, setPageKey] = useState<string | null>(null)
  const [videoPicker, setVideoPicker] = useState<'image' | 'video' | null>(null)
  const [imageLibraryOpen, setImageLibraryOpen] = useState(false)
  const activePage = rows.find((row) => row.key === pageKey && row.page)
  // 换页时菜单的高跟着内容走过去：量的是**当前那一页**自己的高。
  const [height, setHeight] = useState<number | 'auto'>('auto')
  const measurePage = useCallback((node: HTMLDivElement | null) => {
    if (!node || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => setHeight(node.offsetHeight))
    observer.observe(node)
    return () => observer.disconnect()
  }, [])

  const handleOpenChange = (next: boolean) => {
    setOpen(next)
    if (next) return
    setPageKey(null)
    setHeight('auto')
  }
  const close = () => handleOpenChange(false)

  const attach = videoAssets ? (
    <StudioVideoAssetMenu
      assets={videoAssets}
      disabled={disabled}
      bench={bench}
      onDone={close}
      onPickLibrary={setVideoPicker}
    />
  ) : images ? (
    <ReferenceImageMenu
      imageUpload={images}
      bench={bench}
      disabled={disabled}
      onDone={close}
      onOpenLibrary={() => setImageLibraryOpen(true)}
    />
  ) : null

  const root = (
    <>
      {attach}
      {attach && rows.length > 0 ? <StudioAddMenuDivider /> : null}
      {rows.map((row) =>
        row.toggle ? (
          <StudioAddMenuToggle
            key={row.key}
            icon={row.icon}
            label={row.label}
            hint={row.detail}
            checked={row.toggle.checked}
            onChange={row.toggle.onChange}
            disabled={disabled}
            testId={`studio-mobile-add-${row.key}`}
          />
        ) : (
          <StudioAddMenuItem
            key={row.key}
            icon={row.icon}
            label={row.label}
            detail={row.detail}
            bench={bench}
            pushes={Boolean(row.page)}
            disabled={disabled}
            testId={`studio-mobile-add-${row.key}`}
            onClick={() => {
              if (row.page) {
                setPageKey(row.key)
                return
              }
              close()
              row.onSelect?.()
            }}
          />
        ),
      )}
    </>
  )

  const page = activePage ? (
    <>
      <div
        className={cn(
          'flex shrink-0 items-center gap-1',
          bench ? 'h-9' : '-ml-1.5 h-11',
        )}
      >
        <Button
          type="button"
          variant="ghost"
          size={bench ? 'icon-sm' : 'icon'}
          onClick={() => setPageKey(null)}
          aria-label={t('back')}
          className={bench ? undefined : 'size-11'}
        >
          <ChevronLeft aria-hidden />
        </Button>
        <span className={cn('font-semibold', bench ? 'text-2sm' : 'text-md')}>
          {activePage.label}
        </span>
      </div>
      {typeof activePage.page === 'function'
        ? activePage.page(close)
        : activePage.page}
    </>
  ) : null

  return (
    <>
      <StudioToolSurface open={open} onOpenChange={handleOpenChange}>
        {bench ? (
          <StudioToolSurfaceTrigger asChild>
            <StudioBenchToolKey
              label={t('add')}
              active={open}
              disabled={disabled}
              data-testid="studio-mobile-add"
            >
              <StudioAddMenuPlus open={open} />
            </StudioBenchToolKey>
          </StudioToolSurfaceTrigger>
        ) : (
          <StudioToolSurfaceTrigger asChild>
            <button
              type="button"
              disabled={disabled}
              aria-label={t('add')}
              aria-haspopup="dialog"
              data-testid="studio-mobile-add"
              data-set={hasHiddenSetting ? '' : undefined}
              className={cn(
                // z-10：行首这颗只有 32，外扩要压过右边药丸的边（药丸自己远宽于 44，让出 2px 无妨）。
                'touch-target z-10 grid size-8 shrink-0 place-items-center rounded-full bg-muted text-ink-2',
                'transition-colors duration-fast ease-standard active:bg-fill-strong',
                'focus-visible:outline-none focus-visible:shadow-focus',
                'disabled:pointer-events-none disabled:opacity-45',
                hasHiddenSetting && studioOutlineChipSetClass,
                open && studioOutlineChipOpenClass,
              )}
            >
              <StudioAddMenuPlus open={open} />
            </button>
          </StudioToolSurfaceTrigger>
        )}
        <StudioToolPopoverContent
          size={bench ? 'small' : 'action'}
          side="top"
          align="start"
          sideOffset={8}
          label={t('add')}
          className={cn(
            studioToolPopoverMaxHeightClass,
            'overflow-y-auto',
            bench && studioAddMenuContentClass,
          )}
        >
          {/* 推进一页 / 退回来：两页一进一出、横移 16。外扩 6 再垫回来 = 焦点圈不被裁。 */}
          <motion.div
            initial={false}
            animate={{ height }}
            transition={transition}
            className="relative -m-1.5 overflow-hidden"
          >
            <AnimatePresence mode="popLayout" initial={false}>
              <motion.div
                key={activePage?.key ?? 'root'}
                ref={measurePage}
                initial={{
                  opacity: 0,
                  x: activePage ? PAGE_SHIFT_PX : -PAGE_SHIFT_PX,
                }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0 }}
                transition={transition}
                className="flex w-full flex-col p-1.5"
              >
                {page ?? root}
              </motion.div>
            </AnimatePresence>
          </motion.div>
        </StudioToolPopoverContent>
      </StudioToolSurface>

      {videoAssets ? (
        <StudioVideoAssetLibraryDialog
          assets={videoAssets}
          kind={videoPicker}
          onClose={() => setVideoPicker(null)}
        />
      ) : images ? (
        <ReferenceImageLibraryDialog
          imageUpload={images}
          open={imageLibraryOpen}
          onOpenChange={setImageLibraryOpen}
        />
      ) : null}
    </>
  )
}
