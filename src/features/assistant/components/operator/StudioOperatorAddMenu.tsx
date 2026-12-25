'use client'

/**
 * 输入区左下那颗 **＋**（P4 第 4 项，owner 2026-10-16 定稿样张；2026-12-25 起和各个台的「＋」
 * 用同一排图、同一种行）。
 *
 * 上面一行**最近的图** +「全部」；下面三行：从素材挑图 / 上传文件 / @ 角色或素材。
 * ⛔ 没有「拍照」（owner 12:31 删掉）—— 手机上「上传文件」本来就能选相机。
 *
 * ⚠ 上传必须在点击这一拍里同步 `click()` 文件框：挪到下一拍浏览器会当成
 *   脚本弹窗拦掉。其余几样等弹层关了再做，⛔ 否则焦点被还回 ＋ 上、光标丢了。
 */

import { useState } from 'react'
import { useTranslations } from 'next-intl'

import { AtSign, Images, Paperclip } from '@/components/icons'
import { Button } from '@/components/ui/button'
import {
  ResponsivePopover,
  ResponsivePopoverContent,
  ResponsivePopoverTrigger,
} from '@/components/ui/responsive-popover'
import { IconTooltip } from '@/components/ui/tooltip'
import { RecentImagesRow } from '@/components/business/studio-shared/ImageSourceMenu'
import {
  StudioAddMenuDivider,
  StudioAddMenuItem,
  StudioAddMenuPlus,
  studioAddMenuContentClass,
} from '@/components/business/studio-shared/StudioAddMenuRows'
import type { GenerationRecord } from '@/types'

interface StudioOperatorAddMenuProps {
  /** 点了最近那一行的一张：与素材库挑中同一条路，落在字上面那一排。 */
  onPickRecent(generation: GenerationRecord): void
  onOpenLibrary(): void
  onUpload(): void
  onMention(): void
}

export function StudioOperatorAddMenu({
  onPickRecent,
  onOpenLibrary,
  onUpload,
  onMention,
}: StudioOperatorAddMenuProps) {
  const t = useTranslations('StudioOperator.addMenu')
  const [open, setOpen] = useState(false)

  /** 关掉弹层后再做：让焦点先回到输入框那一侧，而不是还给 ＋。 */
  const afterClose = (action: () => void) => {
    setOpen(false)
    window.setTimeout(action, 0)
  }
  const openLibrary = () => {
    setOpen(false)
    onOpenLibrary()
  }

  return (
    <ResponsivePopover open={open} onOpenChange={setOpen}>
      <IconTooltip label={t('label')}>
        <ResponsivePopoverTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            data-testid="operator-add-toggle"
            aria-label={t('label')}
            data-state={open ? 'open' : 'closed'}
            className="data-[state=open]:bg-fill-strong data-[state=open]:text-foreground"
          >
            <StudioAddMenuPlus open={open} />
          </Button>
        </ResponsivePopoverTrigger>
      </IconTooltip>
      <ResponsivePopoverContent
        side="top"
        align="start"
        label={t('label')}
        onCloseAutoFocus={(event) => event.preventDefault()}
        /* 浮层实底（ui-spec「浮层 · 菜单」= `float` + `pop`，11-18 起不再是毛玻璃）：
           底色 / 圆角 / 阴影用 Popover 原语自带的 `bg-popover rounded-12 shadow-pop`。 */
        className={studioAddMenuContentClass}
      >
        <div data-testid="operator-add-menu" className="flex flex-col">
          <RecentImagesRow
            bench
            onPick={(generation) => afterClose(() => onPickRecent(generation))}
            onOpenLibrary={openLibrary}
          />
          <StudioAddMenuDivider />
          <StudioAddMenuItem
            bench
            icon={<Images aria-hidden />}
            label={t('library')}
            testId="operator-add-library"
            onClick={openLibrary}
          />
          <StudioAddMenuItem
            bench
            icon={<Paperclip aria-hidden />}
            label={t('upload')}
            testId="operator-add-upload"
            onClick={() => {
              // ⚠ 同步点文件框（见头注），之后再关弹层。
              onUpload()
              setOpen(false)
            }}
          />
          <StudioAddMenuItem
            bench
            icon={<AtSign aria-hidden />}
            label={t('mention')}
            testId="operator-add-mention"
            onClick={() => afterClose(onMention)}
          />
        </div>
      </ResponsivePopoverContent>
    </ResponsivePopover>
  )
}
