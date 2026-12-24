import { useMemo, useState, type ReactNode } from 'react'
import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { StudioLibraryPickProvider } from '@/contexts/studio-library-pick'

import {
  LoraPickSelectionProvider,
  type LoraPickEntry,
  type LoraPickSelection,
} from './lora-pick-selection'
import { LoraLibraryTile } from './LoraLibraryTile'

vi.mock('next-intl', () => ({
  useTranslations:
    (namespace: string) => (key: string, values?: Record<string, unknown>) =>
      values
        ? `${namespace}:${key}(${Object.values(values).join('|')})`
        : `${namespace}:${key}`,
}))

const routerPush = vi.hoisted(() => vi.fn())
vi.mock('@/i18n/navigation', () => ({
  useRouter: () => ({ push: routerPush, replace: vi.fn() }),
}))

function PickHarness({ children }: { children: ReactNode }) {
  const [selected, setSelected] = useState<readonly LoraPickEntry[]>([])
  const value = useMemo<LoraPickSelection>(
    () => ({
      isSelected: (id) => selected.some((entry) => entry.id === id),
      toggle: (entry) =>
        setSelected((current) =>
          current.some((item) => item.id === entry.id)
            ? current.filter((item) => item.id !== entry.id)
            : [...current, entry],
        ),
    }),
    [selected],
  )
  return (
    <LoraPickSelectionProvider value={value}>
      {children}
      <output data-testid="picked">
        {selected.map((entry) => entry.id).join(',')}
      </output>
    </LoraPickSelectionProvider>
  )
}

const base = {
  name: 'Sue',
  meta: 'Illustrious · ↓ 1.2K',
  coverUrl: null,
  pickId: 'civitai:1',
}

describe('LoraLibraryTile（挑选框 ui-spec ㉔）', () => {
  it('框外：点整格开详情', () => {
    const onOpen = vi.fn()
    render(
      <LoraLibraryTile
        {...base}
        mounted={false}
        onOpen={onOpen}
        onMount={vi.fn()}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Sue' }))
    expect(onOpen).toHaveBeenCalled()
  })

  it('框里：点整格 = 圈 / 不圈，⛔ 开详情、⛔ 当场挂', () => {
    const onOpen = vi.fn()
    const onMount = vi.fn()
    render(
      <PickHarness>
        <LoraLibraryTile
          {...base}
          mounted={false}
          onOpen={onOpen}
          onMount={onMount}
        />
      </PickHarness>,
    )
    const tile = screen.getByRole('button', {
      name: 'LoraWorkbench.picker:selectLabel(Sue)',
    })
    expect(tile).toHaveAttribute('aria-pressed', 'false')
    fireEvent.click(tile)
    expect(tile).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByTestId('picked')).toHaveTextContent('civitai:1')
    expect(onOpen).not.toHaveBeenCalled()
    expect(onMount).not.toHaveBeenCalled()
    fireEvent.click(tile)
    expect(screen.getByTestId('picked')).toBeEmptyDOMElement()
  })

  it('框里已挂的：写「已挂」，点它照旧开详情', () => {
    const onOpen = vi.fn()
    render(
      <PickHarness>
        <LoraLibraryTile {...base} mounted onOpen={onOpen} onMount={vi.fn()} />
      </PickHarness>,
    )
    expect(screen.getByText('LoraWorkbench.picker:mounted')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Sue' }))
    expect(onOpen).toHaveBeenCalled()
  })

  it('LoRA 台没开：「更多」里写「去 LoRA 台用」，已挂的也能点', () => {
    const onMount = vi.fn()
    // 外壳里、没有 LoRA 台登记 = 从左栏进的库。
    render(
      <StudioLibraryPickProvider>
        <LoraLibraryTile {...base} mounted onOpen={vi.fn()} onMount={onMount} />
      </StudioLibraryPickProvider>,
    )
    fireEvent.keyDown(
      screen.getByRole('button', { name: 'LoraWorkbench.browse:more' }),
      { key: 'Enter' },
    )
    fireEvent.click(
      screen.getByRole('menuitem', {
        name: 'LoraWorkbench.browse:useOnBenchLabel(Sue)',
      }),
    )
    expect(onMount).toHaveBeenCalled()
  })
})

/** 名字那一行右端的 ⋯（窄或触屏才画，条件在类名上）：打开它，念出每一行。 */
function openNameMenu() {
  fireEvent.keyDown(
    screen.getByRole('button', { name: 'LoraWorkbench.browse:more: Sue' }),
    { key: 'Enter' },
  )
  return screen.getAllByRole('menuitem').map((item) => item.textContent)
}
const quickMount = () =>
  screen.queryByRole('button', {
    name: 'LoraWorkbench.benchLibrary:quickMount(Sue)',
  })
const ACTIONS = {
  favorite: { saved: false, onToggle: vi.fn() },
  onHandToAssistant: vi.fn(),
}

describe('LoraLibraryTile（触屏：动作收进名字旁的 ⋯）', () => {
  it('⋯ 在窄或触屏时画，⛔ 只按宽度', () => {
    render(<LoraLibraryTile {...base} mounted={false} onOpen={vi.fn()} />)
    const slot = screen.getByRole('button', {
      name: 'LoraWorkbench.browse:more: Sue',
    }).parentElement
    expect(slot).toHaveClass('hidden', 'max-md:block', 'coarse:block')
  })

  it('从左栏进的库：四件事都在 ⋯ 里，图上那颗触屏不画', () => {
    render(
      <StudioLibraryPickProvider>
        <LoraLibraryTile
          {...base}
          {...ACTIONS}
          mounted={false}
          onOpen={vi.fn()}
          onMount={vi.fn()}
        />
      </StudioLibraryPickProvider>,
    )
    expect(quickMount()).toHaveClass('coarse:hidden')
    expect(openNameMenu()).toEqual([
      'LoraWorkbench.browse:useOnBench',
      'LoraWorkbench.browse:handToAssistant',
      'LoraWorkbench.browse:favorite',
      'LoraWorkbench.browse:openDetail',
    ])
  })

  it('从 LoRA 台拉起来挑：「＋ 挂上」留在图上，⋯ 里不再写一遍', () => {
    render(
      <LoraLibraryTile
        {...base}
        {...ACTIONS}
        mounted={false}
        onOpen={vi.fn()}
        onMount={vi.fn()}
        onUnmount={vi.fn()}
      />,
    )
    expect(quickMount()).toHaveClass('coarse:opacity-100')
    expect(openNameMenu()).toEqual([
      'LoraWorkbench.browse:handToAssistant',
      'LoraWorkbench.browse:favorite',
      'LoraWorkbench.browse:openDetail',
    ])
  })

  it('要先选文件的：图上没有「挂上」，⋯ 里写「挂载…」', () => {
    render(
      <LoraLibraryTile
        {...base}
        mounted={false}
        mountChooses
        onOpen={vi.fn()}
        onMount={vi.fn()}
      />,
    )
    expect(quickMount()).toBeNull()
    expect(openNameMenu()).toEqual([
      'LoraWorkbench.browse:mountChoose',
      'LoraWorkbench.browse:openDetail',
    ])
  })
})
