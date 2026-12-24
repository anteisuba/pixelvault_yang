import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { LORA_BASE_MODELS } from '@/features/lora/constants/lora-base-models'
import {
  LoraStackProvider,
  useActiveLoraStack,
} from '@/features/lora/hooks/use-active-lora-stack'
import { __resetCivitaiLibraryCacheForTests } from '@/features/lora/hooks/use-civitai-lora-library'
import { __resetMinedPromptsCacheForTests } from '@/features/lora/hooks/use-civitai-mined-prompts'
import { __resetModelDescriptionCacheForTests } from '@/features/lora/hooks/use-civitai-model-description'
import { queryClient } from '@/lib/query-client'
import {
  LORA_STACK_CLERK_ID,
  loraAsset,
  seedLoraStack,
} from '@/test/lora-stack'
import { MOBILE_WIDTH, setViewportWidth } from '@/test/viewport'
import type { CivitaiImageRecipe } from '@/types'

import { LoraBenchLibraryPanel } from './LoraBenchLibraryPanel'

/**
 * LoRA 台「+ LoRA」（统一复用完整 LoRA 库）：
 * 默认打开「收藏」并直接露出「全部 LoRA」页签；已有挂载时通过真实「底模」下拉预筛；
 * 卡片快捷挂/卸；点卡升起完整 `LoraLibraryDetailPage`（含「常与它同挂」与就地「用这张的配方」）。
 */

const intl = vi.hoisted(() => {
  const byNamespace = new Map<
    string,
    (key: string, values?: Record<string, unknown>) => string
  >()
  const formatter = {
    number: (value: number) => String(Math.round(value)),
    relativeTime: () => 'now',
    dateTime: () => 'Aug 14',
  }
  return {
    formatter,
    t(ns: string) {
      let t = byNamespace.get(ns)
      if (!t) {
        t = (key, values) =>
          values ? `${ns}:${key}:${JSON.stringify(values)}` : `${ns}:${key}`
        byNamespace.set(ns, t)
      }
      return t
    },
  }
})
vi.mock('next-intl', () => ({
  useTranslations: (ns: string) => intl.t(ns),
  useFormatter: () => intl.formatter,
}))
vi.mock('sonner', () => ({ toast: { info: vi.fn(), error: vi.fn() } }))
vi.mock('@clerk/nextjs', () => ({
  useAuth: () => ({ isLoaded: true, userId: LORA_STACK_CLERK_ID }),
}))
vi.mock('@/i18n/navigation', () => ({
  usePathname: () => '/studio/lora',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
}))

const data = vi.hoisted(() => ({
  mine: [] as unknown[],
  recipes: [] as CivitaiImageRecipe[],
  civitaiRequests: [] as Array<Record<string, unknown>>,
}))
vi.mock('@/lib/api-client/lora-assets', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api-client/lora-assets')>()),
  listLoraAssetsAPI: async () => ({ success: true, data: data.mine }),
  listDiscoverLoraAssetsAPI: async () => ({ success: true, data: [] }),
  listCivitaiLoraAssetsAPI: async (params?: Record<string, unknown>) => {
    data.civitaiRequests.push(params ?? {})
    return {
      success: true,
      data: {
        items: [],
        page: 1,
        pageSize: 24,
        total: 0,
        totalCapped: false,
        hasNextPage: false,
        literalTotal: 0,
      },
    }
  },
  fetchCivitaiModelDescriptionAPI: async () => ({
    success: true,
    data: { descriptionText: 'Author notes', versions: [] },
  }),
  mineCivitaiLoraPromptsAPI: async () => ({
    success: true,
    data: { outfits: [], recipes: data.recipes, previewImages: [] },
  }),
}))
vi.mock('@/lib/api-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api-client')>()),
  listCharacterLorasAPI: async () => ({ success: true, data: [] }),
  fetchCivitaiLoraDownloadPolicyAPI: async () => ({
    success: true,
    data: { downloadDisabled: false },
  }),
}))

const L = (key: string, values?: Record<string, unknown>) =>
  values
    ? `LoraWorkbench.benchLibrary:${key}:${JSON.stringify(values)}`
    : `LoraWorkbench.benchLibrary:${key}`

const illustriousBase = LORA_BASE_MODELS.find(
  (base) => base.family === 'illustrious' && !base.translationKey,
)!
const animaBase = LORA_BASE_MODELS.find(
  (base) => base.family === 'anima-dit' && !base.translationKey,
)!

const fit = loraAsset('fit', {
  name: 'Fits',
  baseModelFamily: 'Illustrious',
  triggerWord: 'fit_trigger, second',
  modelId: 1,
  modelVersionId: 11,
})
const flux = loraAsset('flux', {
  name: 'FluxOnly',
  baseModelFamily: 'Flux.1 D',
})

const recipe = (
  n: number,
  extraLoras?: CivitaiImageRecipe['extraLoras'],
): CivitaiImageRecipe => ({
  imageUrl: `https://image.civitai.com/x/${n}.jpg`,
  source: 'model_version_image',
  prompt: `prompt ${n}`,
  nsfwLevel: 1,
  ...(extraLoras ? { extraLoras } : {}),
})

function StackProbe() {
  const stack = useActiveLoraStack()
  return (
    <output aria-label="stack">
      {stack.items.map((entry) => entry.asset.name).join(',')}
    </output>
  )
}

function renderPanel(
  props: Partial<Parameters<typeof LoraBenchLibraryPanel>[0]> = {},
  options?: { waitForSeededStack?: boolean },
) {
  const onClose = vi.fn()
  const onMakeSame = vi.fn()
  const onOpenFullLibrary = vi.fn()
  function Harness() {
    const stack = useActiveLoraStack()
    if (options?.waitForSeededStack && stack.items.length === 0) return null
    return (
      <LoraBenchLibraryPanel
        stage={{ base: illustriousBase, baseLabel: 'Illustrious XL' }}
        onClose={onClose}
        onOpenFullLibrary={onOpenFullLibrary}
        onMakeSame={onMakeSame}
        {...props}
      />
    )
  }
  render(
    <LoraStackProvider>
      <Harness />
      <StackProbe />
    </LoraStackProvider>,
  )
  return { onClose, onMakeSame, onOpenFullLibrary }
}

beforeEach(() => {
  window.localStorage.clear()
  queryClient.clear()
  __resetCivitaiLibraryCacheForTests()
  __resetMinedPromptsCacheForTests()
  __resetModelDescriptionCacheForTests()
  data.mine = [fit, flux]
  data.recipes = []
  data.civitaiRequests = []
})

afterEach(() => vi.unstubAllGlobals())

describe('LoraBenchLibraryPanel（统一复用完整 LoRA 库）', () => {
  it('手机顶上只有两行：标题带 ✕；页签和筛选在下面那一条横滚里，搜索在它右边', async () => {
    setViewportWidth(MOBILE_WIDTH, { touch: true })
    const { onClose } = renderPanel({ variant: 'sheet' })
    await screen.findByRole('button', { name: 'Fits' })

    const header = screen.getByRole('heading', { name: L('title') })
      .parentElement as HTMLElement
    expect(within(header).queryByRole('tablist')).toBeNull()
    const row = screen
      .getByRole('tablist', { name: L('tabsLabel') })
      .closest('[data-libbar="scroll"]') as HTMLElement
    expect(row).not.toBeNull()
    // 筛选药丸和页签同一条，⛔ 另起一行。
    expect(within(row).getAllByRole('button').length).toBeGreaterThan(0)
    expect(row.parentElement).toContainElement(
      screen.getByTestId('library-search-open'),
    )

    fireEvent.click(
      within(header).getByRole('button', { name: 'StudioShell:backToResults' }),
    )
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('默认打开「收藏」并直接露出「全部 LoRA」页签；空台不预筛底模，卡片可直接快捷挂/卸', async () => {
    renderPanel()
    expect(
      await screen.findByRole('button', { name: 'Fits' }),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'FluxOnly' })).toBeInTheDocument()

    // 「收藏」默认选中，「全部 LoRA」直接可见
    expect(
      screen.getByRole('tab', {
        name: /LoraWorkbench\.benchLibrary:tabFavorites/,
      }),
    ).toHaveAttribute('aria-selected', 'true')
    expect(
      screen.getByRole('tab', { name: 'LoraWorkbench:librarySectionAllLoras' }),
    ).toBeInTheDocument()

    // 卡片右上角一键挂上 & 卸下
    fireEvent.click(
      screen.getByRole('button', { name: L('quickMount', { name: 'Fits' }) }),
    )
    expect(screen.getByLabelText('stack')).toHaveTextContent('Fits')
    fireEvent.click(
      screen.getByRole('button', { name: L('quickUnmount', { name: 'Fits' }) }),
    )
    expect(screen.getByLabelText('stack')).toHaveTextContent('')
  })

  it('台上已有挂载时，底模下拉默认预筛到当前家族；切到「全部 LoRA」同步按该家族请求服务端', async () => {
    seedLoraStack([
      { asset: loraAsset('seed', { baseModelFamily: 'Illustrious' }) },
    ])
    renderPanel({}, { waitForSeededStack: true })

    expect(
      await screen.findByRole('button', { name: 'Fits' }),
    ).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'FluxOnly' })).toBeNull()

    fireEvent.click(
      screen.getByRole('tab', { name: 'LoraWorkbench:librarySectionAllLoras' }),
    )
    await waitFor(() => expect(data.civitaiRequests.length).toBeGreaterThan(0))
    expect(data.civitaiRequests[0]).toMatchObject({
      baseModel: 'Illustrious',
    })
  })

  it('收藏里没有匹配当前底模家族的条目时，自动回落显示全部收藏避免空屏', async () => {
    seedLoraStack([{ asset: loraAsset('seed', { baseModelFamily: 'Anima' }) }])
    renderPanel(
      { stage: { base: animaBase, baseLabel: 'Anima Base v1.0' } },
      { waitForSeededStack: true },
    )

    expect(
      await screen.findByRole('button', { name: 'Fits' }),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'FluxOnly' })).toBeInTheDocument()
  })

  it('点卡片升起完整详情页（含常与它同挂）；点样例「用这张的配方」就地落台并收起面板', async () => {
    data.recipes = [
      recipe(1, [{ modelVersionId: 901, name: 'Companion Style' }]),
      recipe(2, [{ modelVersionId: 901, name: 'Companion Style' }]),
    ]
    const { onMakeSame, onClose } = renderPanel()

    fireEvent.click(await screen.findByRole('button', { name: 'Fits' }))
    const detail = await screen.findByTestId('lora-library-detail')
    expect(
      await within(detail).findByText('Companion Style'),
    ).toBeInTheDocument()

    // 点样例打开查看器 → 点「用这张的配方」
    const samples = await within(detail).findAllByRole('button', {
      name: /LoraWorkbench:viewer\.imageAlt/,
    })
    fireEvent.click(samples[0]!)
    fireEvent.click(
      await screen.findByRole('button', {
        name: /LoraWorkbench\.browse:useRecipe/,
      }),
    )

    await waitFor(() => expect(onMakeSame).toHaveBeenCalledTimes(1))
    expect(onMakeSame.mock.calls[0]![0]).toMatchObject({ id: 'fit' })
    expect(onMakeSame.mock.calls[0]![1]).toMatchObject({
      imageUrl: 'https://image.civitai.com/x/1.jpg',
    })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('从已挂药丸「看详情」带 initialAsset 进来时直接开完整详情页；Esc 先收详情不关面板', async () => {
    const { onClose } = renderPanel({ initialAsset: fit })
    expect(await screen.findByTestId('lora-library-detail')).toBeInTheDocument()

    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() =>
      expect(screen.queryByTestId('lora-library-detail')).toBeNull(),
    )
    expect(onClose).not.toHaveBeenCalled()
  })

  it('焦点落到标题；停在面板外的那颗键上按 Esc 也收得掉', async () => {
    const outside = document.createElement('button')
    document.body.appendChild(outside)
    outside.focus()
    const { onClose } = renderPanel()
    await screen.findByRole('button', { name: 'Fits' })
    expect(screen.getByRole('heading', { name: L('title') })).toHaveFocus()

    outside.focus()
    fireEvent.keyDown(outside, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
    outside.remove()
  })

  it('顶栏「打开完整库」和「返回结果」正常触发回调', async () => {
    const { onClose, onOpenFullLibrary } = renderPanel()
    expect(
      await screen.findByRole('button', { name: 'Fits' }),
    ).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: L('openFullLibrary') }))
    expect(onOpenFullLibrary).toHaveBeenCalledTimes(1)

    fireEvent.click(
      screen.getByRole('button', { name: 'StudioShell:backToResults' }),
    )
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
