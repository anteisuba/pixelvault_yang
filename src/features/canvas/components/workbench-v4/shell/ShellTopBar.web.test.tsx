// ⚠ 用 `fireEvent` 不是 `user-event`：本仓没装 `@testing-library/user-event`。
import { act, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { CANVAS_SHELL_LAYOUT } from '@/constants/canvas-shell'
import { studioOperatorYield } from '@/features/assistant/hooks'

import { ShellTopBar } from './ShellTopBar'

/**
 * 画布顶栏右上那一格的回归闸（D7b ④，owner 2026-09-20）。
 *
 * 钉两件事：
 *  ① 「助手」胶囊（`shell-assistant-toggle`）**不再渲染**；
 *  ② 外壳里头像收在左上，「剪辑台」贴着画布右边距（与小地图同一条右边），⛔ 替头像留位。
 */

vi.mock('next-intl', () => ({
  useTranslations: () => (key: string) => key,
}))

vi.mock('./ShellProjectPill', () => ({
  ShellProjectPill: () => <div data-testid="shell-project-pill" />,
}))

function renderTopBar() {
  render(
    <ShellTopBar
      projectName="借伞"
      projects={[]}
      currentProjectId="p1"
      isSaving={false}
      onSwitchProject={vi.fn()}
      onCreateProject={vi.fn()}
      onRenameProject={vi.fn()}
      onDuplicateProject={vi.fn()}
      onDeleteProject={vi.fn()}
      onOpenEditDesk={vi.fn()}
    />,
  )
}

describe('ShellTopBar', () => {
  beforeEach(() => studioOperatorYield.jump(0))

  it('① 「助手」胶囊已退场，右上只剩「剪辑台」（镜头表 H1 起坐在画布上，⛔ 顶栏不再有入口）', () => {
    renderTopBar()
    expect(screen.queryByTestId('shell-assistant-toggle')).toBeNull()
    expect(screen.getByTestId('shell-edit-desk')).toBeTruthy()
    expect(screen.queryByTestId('shell-shot-table')).toBeNull()
  })

  it('② 剪辑台贴着画布右边距，⛔ 替收起的头像留位', () => {
    renderTopBar()
    const row = screen.getByTestId('shell-edit-desk').parentElement
    expect(row?.style.right).toBe(`${CANVAS_SHELL_LAYOUT.edgeInsetPx}px`)
  })

  it('③ 剪辑台跟同一根助手让位值移动', async () => {
    renderTopBar()
    const row = screen.getByTestId('shell-edit-desk').parentElement
    act(() => studioOperatorYield.set(470))
    await waitFor(() =>
      expect(row?.style.right).toBe(
        `${470 + CANVAS_SHELL_LAYOUT.edgeInsetPx}px`,
      ),
    )
  })
})
