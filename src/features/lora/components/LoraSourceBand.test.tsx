import { fireEvent, render, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { LoraStackProvider } from '@/features/lora/hooks/use-active-lora-stack'
import {
  LORA_STACK_CLERK_ID,
  loraAsset,
  seedLoraStack,
} from '@/test/lora-stack'
import type { CivitaiImageRecipe } from '@/types'

import { LoraSourceBand, type LoraSourceBandMode } from './LoraSourceBand'
import { LoraSourceStagePanel } from './LoraSourceStagePanel'

vi.mock('next-intl', () => ({
  useTranslations:
    (ns: string) => (key: string, values?: Record<string, unknown>) =>
      values ? `${ns}:${key}:${JSON.stringify(values)}` : `${ns}:${key}`,
}))
vi.mock('@clerk/nextjs', () => ({
  useAuth: () => ({ isLoaded: true, userId: LORA_STACK_CLERK_ID }),
}))

const sampleRecipe = (
  n: number,
  extraLoras?: CivitaiImageRecipe['extraLoras'],
): CivitaiImageRecipe => ({
  imageUrl: `https://image.civitai.com/x/${n}.jpg`,
  source: 'model_version_image',
  prompt: `prompt ${n}`,
  nsfwLevel: 1,
  ...(extraLoras ? { extraLoras } : {}),
})

beforeEach(() => {
  window.localStorage.clear()
})

describe('LoraSourceBand（顶栏「出过的图」入口药丸）', () => {
  function renderPill(props: {
    mode: LoraSourceBandMode
    onExpand?: () => void
    onFold?: () => void
  }) {
    return render(
      <LoraSourceBand
        mode={props.mode}
        onExpand={props.onExpand ?? vi.fn()}
        onFold={props.onFold ?? vi.fn()}
        groups={[{ id: 'a', name: 'Aki \\(style\\)', cover: null }]}
        activeGroupId="a"
        count={5}
        lineThumbs={[]}
      />,
    )
  }

  it('没挂 LoRA 时不渲染', () => {
    renderPill({ mode: 'hidden' })
    expect(screen.queryByTestId('lora-source-band')).not.toBeInTheDocument()
  })

  it('点击在 line / open 之间切换并反转义名字里的括号', () => {
    const onExpand = vi.fn()
    const onFold = vi.fn()
    const { unmount } = renderPill({ mode: 'line', onExpand, onFold })
    const btn = screen.getByRole('button', { expanded: false })
    expect(btn).toHaveTextContent('Aki (style)')
    fireEvent.click(btn)
    expect(onExpand).toHaveBeenCalledTimes(1)
    unmount()

    renderPill({ mode: 'open', onExpand, onFold })
    fireEvent.click(screen.getByRole('button', { expanded: true }))
    expect(onFold).toHaveBeenCalledTimes(1)
  })
})

describe('LoraSourceStagePanel（方案 A 右侧全高舞台「出过的图」设计 1）', () => {
  const recipes: CivitaiImageRecipe[] = [
    sampleRecipe(1, [
      { modelVersionId: 101, name: 'kieed style', weight: 0.6 },
      { modelVersionId: 202, name: 'FFstyle', weight: 0.5 },
    ]),
    sampleRecipe(2, [
      { modelVersionId: 303, name: 'Denia', weight: 0.8 },
      { modelVersionId: 202, name: 'FFstyle', weight: 0.5 },
    ]),
    sampleRecipe(3, []),
  ]
  const oftenMountedExtras = [
    { extra: { modelVersionId: 202, name: 'FFstyle' }, count: 2 },
    { extra: { modelVersionId: 303, name: 'Denia' }, count: 2 },
  ]

  it('挂 6 把 LoRA 时全部自动换行露出，不截断隐藏；Esc 关闭（查看器打开时不抢 Esc）', () => {
    const onClose = vi.fn()
    const groups = Array.from({ length: 6 }, (_, i) => ({
      id: `g-${i}`,
      name: `LoRA ${i + 1}`,
      cover: null,
    }))
    const { rerender } = render(
      <LoraStackProvider>
        <LoraSourceStagePanel
          open
          onClose={onClose}
          dismissible
          groups={groups}
          activeGroupId="g-0"
          onSelectGroup={vi.fn()}
          bandKind="recipes"
          assetName="LoRA 1"
          recipes={recipes}
          oftenMountedExtras={oftenMountedExtras}
          extraMountStatusByKey={{}}
          onMountExtra={vi.fn()}
          onOpenViewer={vi.fn()}
        />
      </LoraStackProvider>,
    )

    const groupBar = screen.getByRole('group', {
      name: 'LoraWorkbench.generate.band:groupsLabel',
    })
    expect(within(groupBar).getAllByRole('button')).toHaveLength(6)
    expect(groupBar.className).toContain('flex-wrap')

    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)

    rerender(
      <LoraStackProvider>
        <LoraSourceStagePanel
          open
          onClose={onClose}
          dismissible={false}
          groups={groups}
          activeGroupId="g-0"
          onSelectGroup={vi.fn()}
          bandKind="recipes"
          assetName="LoRA 1"
          recipes={recipes}
          oftenMountedExtras={oftenMountedExtras}
          extraMountStatusByKey={{}}
          onMountExtra={vi.fn()}
          onOpenViewer={vi.fn()}
        />
      </LoraStackProvider>,
    )
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('每卡展示该图挂载的 LoRA 摘要；点右栏同挂可筛选并保留原始配方下标，挂载按钮独立不误触筛选', async () => {
    seedLoraStack([
      {
        asset: loraAsset('ff', {
          name: 'FFstyle',
          modelVersionId: 202,
        }),
      },
    ])
    const onOpenViewer = vi.fn()
    const onMountExtra = vi.fn()

    render(
      <LoraStackProvider>
        <LoraSourceStagePanel
          open
          onClose={vi.fn()}
          groups={[{ id: 'a', name: 'Main', cover: null }]}
          activeGroupId="a"
          onSelectGroup={vi.fn()}
          bandKind="recipes"
          assetName="Main"
          recipes={recipes}
          oftenMountedExtras={oftenMountedExtras}
          extraMountStatusByKey={{}}
          onMountExtra={onMountExtra}
          onOpenViewer={onOpenViewer}
        />
      </LoraStackProvider>,
    )

    // 3 张卡都展示，且图 3 标「单挂主 LoRA」
    expect(
      screen.getByText('LoraWorkbench.generate.band:soloSample'),
    ).toBeInTheDocument()

    // 点右栏 Denia 筛选 → 只剩图 #2（原始下标 1）
    fireEvent.click(
      screen.getByRole('button', {
        name: /LoraWorkbench\.generate\.band:filterByExtra.*Denia/,
      }),
    )
    const thumbsAfterFilter = screen.getAllByRole('button', {
      name: /LoraPromptControl\.generate:sourceImagePreviewLabel/,
    })
    expect(thumbsAfterFilter).toHaveLength(1)
    expect(thumbsAfterFilter[0]).toHaveAttribute('data-recipe-thumb', '1')

    // 点筛选出的卡打开查看器：传出的仍是原始下标 1
    fireEvent.click(thumbsAfterFilter[0]!)
    expect(onOpenViewer).toHaveBeenCalledWith(1, thumbsAfterFilter[0])

    // 点独立的「挂载」按钮不取消筛选，直接触发 onMountExtra
    const mountBtn = screen.getByRole('button', {
      name: 'LoraPromptControl.generate:recipeExtraMount',
    })
    fireEvent.click(mountBtn)
    expect(onMountExtra).toHaveBeenCalledWith(
      expect.objectContaining({ modelVersionId: 303, name: 'Denia' }),
    )
    expect(
      screen.getAllByRole('button', {
        name: /LoraPromptControl\.generate:sourceImagePreviewLabel/,
      }),
    ).toHaveLength(1)

    // 点「重置」恢复全部 3 张
    fireEvent.click(
      screen.getByRole('button', {
        name: 'LoraWorkbench.generate.band:filterReset',
      }),
    )
    expect(
      screen.getAllByRole('button', {
        name: /LoraPromptControl\.generate:sourceImagePreviewLabel/,
      }),
    ).toHaveLength(3)
  })

  it('无同挂推荐时自动隐藏右栏，不留空白列', () => {
    render(
      <LoraStackProvider>
        <LoraSourceStagePanel
          open
          onClose={vi.fn()}
          groups={[{ id: 'a', name: 'Main', cover: null }]}
          activeGroupId="a"
          onSelectGroup={vi.fn()}
          bandKind="recipes"
          assetName="Main"
          recipes={[sampleRecipe(1, [])]}
          oftenMountedExtras={[]}
          extraMountStatusByKey={{}}
          onMountExtra={vi.fn()}
          onOpenViewer={vi.fn()}
        />
      </LoraStackProvider>,
    )

    expect(
      screen.queryByRole('complementary', {
        name: 'LoraWorkbench.generate:oftenMountedWith',
      }),
    ).toBeNull()
  })
})
