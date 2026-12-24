'use client'

import { useState, type ReactNode } from 'react'
import { useTranslations } from 'next-intl'

import { ChevronLeft, ChevronRight, Plus } from '@/components/icons'
import type { UseStudioVideoAssetsReturn } from '@/hooks/use-studio-video-assets'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import {
  studioOutlineChipOpenClass,
  studioOutlineChipSetClass,
} from '@/components/ui/chip'
import { Switch } from '@/components/ui/switch'
import {
  ReferenceImageCountLine,
  ReferenceImageLibraryDialog,
  ReferenceImagePickerBody,
} from '@/features/studio/components/ReferenceImageChip'
import {
  StudioVideoAssetLibraryDialog,
  StudioVideoAssetMenu,
} from '@/features/studio/components/StudioVideoAssetChip'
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
  /** 视频档那一份素材（与输入框顶上的素材排同一份）；不给 = 参考图。 */
  videoAssets?: UseStudioVideoAssetsReturn
  /**
   * 挂了输入框里看不见的东西（选了角色 / 填了画中文字）—— 「＋」的字变正文色，与
   * chip 的 `set` 同义；挂着的图在输入框里看得见，不算。
   */
  hasHiddenSetting?: boolean
  /**
   * 上半截「挂素材」那块（参考图 / 视频素材）要不要出。LoRA 台的参考图住在装配栏
   * 里、不走工作台那份参考图状态，所以它的「＋」只有下半截几行。
   */
  attachments?: boolean
  /**
   * `sheet` = 手机输入条那颗灰圆键 + 抽屉里带图标底块的大行；`bench` = 桌面台输入卡
   * 工具行最左的图标键 + 紧凑菜单（40 一行，光图标）。
   */
  look?: 'sheet' | 'bench'
}

/**
 * 输入框里那颗「＋」（owner 2026-10-02 选「Claude 式最简」）：往这一枪里加东西的入口
 * 全收在这里，手机输入条只剩 提示词 / ＋ · 模型 · 规格 · 参数 · 生成。标签台桌面
 * 的工具行也用它（owner 2026-12-24）。
 *
 * - 上半截是「挂素材」本体：参考图（上传 · 最近素材 · 素材库），视频档 = 与桌面
 *   「素材」chip 同一份菜单（图 · 参考视频 · 音频）。
 * - 下半截一行一项，由宿主给（`rows`）。模型参数是规格旁边那颗 chip（owner
 *   2026-10-03），⛔ 不收进这里。
 *
 * ⚠ 素材库弹窗挂在抽屉**外面**：点「素材库」先收抽屉再开弹窗，弹窗不跟着卸载
 *   （与 `ReferenceImageChip` 同一个理由）。
 */
export function StudioAddMenu({
  disabled,
  rows,
  videoAssets,
  hasHiddenSetting = false,
  attachments = true,
  look = 'sheet',
}: StudioAddMenuProps) {
  const bench = look === 'bench'
  const t = useTranslations('StudioMobile')
  const [open, setOpen] = useState(false)
  const [pageKey, setPageKey] = useState<string | null>(null)
  const [videoPicker, setVideoPicker] = useState<'image' | 'video' | null>(null)

  const isVideo = videoAssets !== undefined
  const [imageLibraryOpen, setImageLibraryOpen] = useState(false)
  const activePage = rows.find((row) => row.key === pageKey && row.page)

  const handleOpenChange = (next: boolean) => {
    setOpen(next)
    if (!next) setPageKey(null)
  }
  const close = () => handleOpenChange(false)

  const root = (
    <div className="flex flex-col gap-3">
      {!attachments ? null : isVideo ? (
        <StudioVideoAssetMenu
          assets={videoAssets}
          disabled={disabled}
          onDone={close}
          onPickLibrary={setVideoPicker}
        />
      ) : (
        <ReferenceImagePickerBody
          disabled={disabled}
          onDone={close}
          onOpenLibrary={() => {
            close()
            setImageLibraryOpen(true)
          }}
          headerSlot={<ReferenceImageCountLine />}
        />
      )}
      {rows.length > 0 ? (
        <>
          {attachments ? (
            <div className="h-px bg-border/60" aria-hidden />
          ) : null}
          <div className="flex flex-col">
            {rows.map((row) =>
              row.toggle ? (
                <AddSheetToggleRow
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
                <AddSheetRow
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
          </div>
        </>
      ) : null}
    </div>
  )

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
              <Plus aria-hidden />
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
              <Plus className="size-4" aria-hidden />
            </button>
          </StudioToolSurfaceTrigger>
        )}
        <StudioToolPopoverContent
          size="action"
          side="top"
          align="start"
          sideOffset={8}
          label={t('add')}
          className={cn(
            studioToolPopoverMaxHeightClass,
            'overflow-y-auto',
            bench && 'rounded-16',
            bench && (activePage ? 'p-3.5' : 'w-60 p-1.5'),
          )}
        >
          {activePage ? (
            <div className="flex flex-col gap-2">
              <div className="-ml-2 flex h-11 items-center gap-1">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  onClick={() => setPageKey(null)}
                  aria-label={t('back')}
                  className="size-11"
                >
                  <ChevronLeft aria-hidden />
                </Button>
                <span className="text-md font-semibold">
                  {activePage.label}
                </span>
              </div>
              {typeof activePage.page === 'function'
                ? activePage.page(close)
                : activePage.page}
            </div>
          ) : (
            root
          )}
        </StudioToolPopoverContent>
      </StudioToolSurface>

      {attachments && isVideo ? (
        <StudioVideoAssetLibraryDialog
          assets={videoAssets}
          kind={videoPicker}
          onClose={() => setVideoPicker(null)}
        />
      ) : null}
      {attachments && !isVideo ? (
        <ReferenceImageLibraryDialog
          open={imageLibraryOpen}
          onOpenChange={setImageLibraryOpen}
        />
      ) : null}
    </>
  )
}

function AddSheetRow({
  icon,
  label,
  detail,
  bench,
  onClick,
  disabled,
  pushes,
  testId,
}: {
  icon: ReactNode
  label: string
  detail?: string
  bench: boolean
  onClick: () => void
  disabled?: boolean
  /** 点下去是在抽屉里推进一页（带 ›），不是收起抽屉去别处。 */
  pushes?: boolean
  testId: string
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      data-testid={testId}
      className={cn(
        'touch-target-y flex w-full items-center text-left text-2sm text-foreground transition-colors duration-fast ease-standard hover:tint-hover active:bg-muted focus-visible:outline-none focus-visible:shadow-focus disabled:pointer-events-none disabled:opacity-45',
        bench
          ? 'min-h-10 gap-2.5 rounded-lg px-2.5 coarse:min-h-11'
          : 'min-h-12 gap-3 rounded-12 px-1.5',
      )}
    >
      <span
        className={cn(
          'grid shrink-0 place-items-center text-ink-2',
          !bench && 'size-8 rounded-md bg-muted',
        )}
        aria-hidden
      >
        {icon}
      </span>
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {detail ? (
        <span className="max-w-40 truncate text-2xs tabular-nums text-muted-foreground">
          {detail}
        </span>
      ) : null}
      {pushes && !bench ? (
        <ChevronRight
          className="size-4 shrink-0 text-muted-foreground"
          aria-hidden
        />
      ) : null}
    </button>
  )
}

/** 抽屉里的一行开关：点整行都算（`label` 包着右边那颗 `Switch`）。 */
function AddSheetToggleRow({
  icon,
  label,
  hint,
  checked,
  onChange,
  disabled,
  testId,
}: {
  icon: ReactNode
  label: string
  hint?: string
  checked: boolean
  onChange: (next: boolean) => void
  disabled?: boolean
  testId: string
}) {
  return (
    <label className="flex min-h-13 w-full items-center gap-3 rounded-12 px-1.5 py-1.5 text-left text-2sm text-foreground transition-colors duration-fast ease-standard hover:tint-hover active:bg-muted has-disabled:pointer-events-none has-disabled:opacity-45">
      <span
        className="grid size-8 shrink-0 place-items-center rounded-md bg-muted text-ink-2"
        aria-hidden
      >
        {icon}
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate">{label}</span>
        {hint ? (
          <span className="text-2xs text-muted-foreground">{hint}</span>
        ) : null}
      </span>
      <Switch
        checked={checked}
        onCheckedChange={onChange}
        disabled={disabled}
        data-testid={testId}
        // 整行已经变淡，拨子不再淡第二次。
        className="disabled:opacity-100"
      />
    </label>
  )
}
