'use client'

import { useRef } from 'react'
import { useTranslations } from 'next-intl'

import { StudioStageBackButton } from '@/components/business/studio-shared/chrome/StudioStageBackButton'
import {
  useStagePanelEscape,
  useStagePanelHeading,
} from '@/components/business/studio-shared/chrome/use-stage-panel'
import { StudioCardPicker } from '@/features/studio/components/StudioCardPicker'

/**
 * 舞台上的「角色」面板（10-25 用户定，桌面图片台）：舞台出图那块换成角色挑选，头部只有
 * 标题与「返回结果」—— 与模板面板同一副头。挑图 / 造型 / 张数上限都在 `StudioCardPicker` 里，
 * 挑了当场生效，所以这里没有「完成」。手机仍在「＋」抽屉里挑。
 */
export function StudioCardsStagePanel({ onClose }: { onClose: () => void }) {
  const t = useTranslations('StudioV2')
  const panelRef = useRef<HTMLElement>(null)
  const headingRef = useStagePanelHeading()
  useStagePanelEscape(onClose, { panelRef })
  return (
    <section
      ref={panelRef}
      data-testid="studio-cards-stage-panel"
      className="flex min-h-0 flex-1 flex-col gap-4"
    >
      <div className="flex h-9 shrink-0 items-center gap-2.5">
        {/* ⚠ `outline-none`：打开时焦点被程序挪到这里（给读屏一个落点）。 */}
        <h2
          ref={headingRef}
          tabIndex={-1}
          className="mr-auto truncate text-md font-semibold outline-none"
        >
          {t('characters')}
        </h2>
        <StudioStageBackButton onClick={onClose} />
      </div>
      {/* 列表自己滚、吃满舞台高度（11-17：不再按半屏收着，下面空一大截）。 */}
      <div className="mx-auto flex min-h-0 w-full max-w-4xl flex-1 flex-col">
        <StudioCardPicker fill hideTitle />
      </div>
    </section>
  )
}
