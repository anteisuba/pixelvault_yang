import { act, fireEvent, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { AI_MODELS } from '@/constants/models'
import { text } from '@/test/i18n-text'
import {
  fakeStudioServer,
  renderWithStudio,
  type StudioHandle,
} from '@/test/studio-harness'

import { StudioModelCapabilityChips } from './StudioModelCapabilityChips'

vi.mock('@clerk/nextjs', () => ({
  useAuth: () => ({ isLoaded: true, isSignedIn: true, userId: 'user-a' }),
}))
vi.mock('@/i18n/navigation', () => ({
  usePathname: () => '/studio/image',
  useRouter: () => ({ push: vi.fn() }),
}))

// 专属那颗 chip 的弹层是 Radix Popover，jsdom 没有 ResizeObserver。
class ResizeObserverMock {
  observe() {}
  unobserve() {}
  disconnect() {}
}

const T = (key: string, values?: Record<string, string | number>) =>
  text(`StudioCapabilityChips.${key}`, values)
const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
/** 「专属 · <模型名>」：模型名走真的型号文案，这里只认前缀。 */
const SECTION = new RegExp(`^${escape(T('sectionLabel', { model: '' }))}`)
const ONLY_FOR = new RegExp(
  `^${T('onlyFor', { models: '\u0000' })
    .split('\u0000')
    .map(escape)
    .join('.+')}$`,
)

/** 真工作台里挂 chip 行，再用真 reducer 选模型 / 额外模型 / 参数，用真 hook 挂参考图。 */
function renderChips(
  setup: {
    dialect?: 'tags'
    modelId?: string
    extraModelIds?: string[]
    advancedParams?: Record<string, unknown>
    referenceImages?: string[]
  } = {},
  props: React.ComponentProps<typeof StudioModelCapabilityChips> = {},
) {
  const view = renderWithStudio(<StudioModelCapabilityChips {...props} />)
  apply(view.studio.current, setup)
  return view
}

function apply(
  studio: StudioHandle,
  {
    dialect,
    modelId,
    extraModelIds = [],
    advancedParams,
    referenceImages = [],
  }: Parameters<typeof renderChips>[0] & object,
) {
  act(() => {
    if (dialect)
      studio.dispatch({ type: 'SET_PROMPT_DIALECT', payload: dialect })
    if (modelId)
      studio.dispatch({
        type: 'SET_OPTION_ID',
        payload: `workspace:${modelId}`,
      })
    for (const id of extraModelIds)
      studio.dispatch({
        type: 'TOGGLE_EXTRA_MODEL',
        payload: `workspace:${id}`,
      })
    if (advancedParams)
      studio.dispatch({ type: 'SET_ADVANCED_PARAMS', payload: advancedParams })
    for (const url of referenceImages) studio.imageUpload.addReferenceImage(url)
  })
}

describe('StudioModelCapabilityChips', () => {
  beforeEach(() => {
    fakeStudioServer()
    vi.stubGlobal('ResizeObserver', ResizeObserverMock)
  })
  afterEach(() => vi.unstubAllGlobals())

  /** 点开那颗药丸，弹层里一项一行。 */
  const openPanel = () =>
    fireEvent.click(screen.getByRole('button', { name: SECTION }))
  const row = (capability: string) =>
    screen
      .getAllByTestId('capability-row')
      .find((element) => element.dataset.capability === capability)!

  it('一颗药丸，点开一项一行', () => {
    renderChips({ modelId: AI_MODELS.OPENAI_GPT_IMAGE_26_FLARE })
    openPanel()
    expect(screen.getByText(T('capability.quality'))).toBeInTheDocument()
    expect(screen.getByText(T('capability.background'))).toBeInTheDocument()
    expect(screen.getByText(T('capability.complexity'))).toBeInTheDocument()
    expect(screen.getByRole('switch')).toBeInTheDocument()
  })

  it('没有专属能力的型号整颗不渲染', () => {
    const { container } = renderChips({ modelId: AI_MODELS.GEMINI_PRO_IMAGE })
    expect(container).toBeEmptyDOMElement()
  })

  it('还没选型号时不渲染', () => {
    const { container, studio } = renderChips()
    act(() => studio.current.dispatch({ type: 'SET_OPTION_ID', payload: '' }))
    expect(container).toBeEmptyDOMElement()
  })

  it('改过的那一项写在药丸上；没改时只写名字', () => {
    const { studio } = renderChips({
      modelId: AI_MODELS.OPENAI_GPT_IMAGE_26_FLARE,
    })
    const chip = screen.getByRole('button', { name: SECTION })
    expect(chip).toHaveTextContent(T('singleChipLabel'))
    expect(chip).not.toHaveTextContent(T('capability.quality'))
    apply(studio.current, { advancedParams: { quality: 'high' } })
    expect(chip).toHaveTextContent(
      `${T('capability.quality')} ${text('AdvancedSettings.qualityOption.high')}`,
    )
  })

  // 整个对象带过去，只换一个键 —— SET_ADVANCED_PARAMS 是整体替换。
  it('改一项不动别的参数', () => {
    const { studio } = renderChips({
      modelId: AI_MODELS.OPENAI_GPT_IMAGE_26_FLARE,
      advancedParams: { resolution: '2K', seed: 7 },
    })
    openPanel()
    fireEvent.click(screen.getByRole('switch'))
    expect(studio.current.state.advancedParams).toEqual({
      resolution: '2K',
      seed: 7,
      preview: true,
    })
    expect(screen.getByRole('switch')).toBeChecked()
  })

  it('重绘强度等挂上参考图才出现', () => {
    // NovelAI V5（标签台）的图生图滑块是官方 Strength =「重绘强度」，不是参考强度。
    const { studio } = renderChips({
      dialect: 'tags',
      modelId: AI_MODELS.NOVELAI_V5_FULL,
    })
    openPanel()
    expect(row('img2imgStrength')).toBeUndefined()
    apply(studio.current, { referenceImages: ['https://example.com/a.png'] })
    expect(row('img2imgStrength')).toBeInTheDocument()
  })

  // owner 2026-09-26「不只 GPT 有，其他模型也有」：多选时列的是这一轮所有模型的
  // 并集，⛔ 不只看主模型；只有部分模型认的那一项注明只对谁生效。
  it('列的是这一轮所有模型的专属能力，⛔ 不只看主模型', () => {
    renderChips({
      modelId: AI_MODELS.SEEDREAM_50_LITE_VOLCENGINE,
      extraModelIds: [AI_MODELS.SEEDREAM_50_PRO_VOLCENGINE],
      // Seedream 的背景 / 拆图层只在图生图成立 —— 挂一张图它们才出现。
      referenceImages: ['https://example.com/a.png'],
    })
    openPanel()

    // 两个模型都认的引导系数不注；只有 Pro 认的两项注明只对谁生效。
    expect(screen.getByText(T('capability.background'))).toBeInTheDocument()
    expect(
      screen.getByText(T('capability.layerDecomposition')),
    ).toBeInTheDocument()
    expect(screen.getAllByText(ONLY_FOR)).toHaveLength(2)
  })
})
