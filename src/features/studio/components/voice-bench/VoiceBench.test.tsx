import type { ReactNode } from 'react'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { API_ENDPOINTS } from '@/constants/config'
import { ASSISTANT_PERSONA_DEFAULTS } from '@/constants/assistant-persona'
import { ROUTES } from '@/constants/routes'
import { ApiKeysProvider } from '@/contexts/api-keys-context'
import { fakeServer, renderWithApp } from '@/test/app-harness'
import { text } from '@/test/i18n-text'
import { characterCardFixture } from '@/test/studio-harness'
import type { VoiceBenchData } from '@/types/voice-bench'

import { VoiceBench } from './VoiceBench'

vi.mock('@clerk/nextjs', () => ({
  useAuth: () => ({ isLoaded: true, isSignedIn: true, userId: 'user-a' }),
}))
const nav = vi.hoisted(() => ({ search: '', replace: vi.fn() }))
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(nav.search),
}))
vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children }: { href: string; children: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
  usePathname: () => '/studio/voice',
  useRouter: () => ({ push: vi.fn(), replace: nav.replace }),
}))

/**
 * 只假 api-client 边界：真 `useVoiceBench` / `usePersonaVoice` / `useAssistantPersona` /
 * `useOperatorVoice` 都跑，回什么由这里定。角色卡列表走 `fakeServer`。
 */
const api = vi.hoisted(() => ({
  bench: null as unknown,
  persona: null as unknown,
  speak: vi.fn(),
  rewrite: vi.fn(),
  generation: vi.fn(),
  replay: vi.fn(),
  recipe: vi.fn(),
  updateCard: vi.fn(),
  voiceCards: [] as { id: string; name: string; voiceId: string }[],
  benchVoice: vi.fn(),
}))
/** 音色卡 id → 名字（`getVoiceCardAPI` 照这张表答；不在表里 = 查不到）。 */
const VOICE_NAMES: Record<string, string> = { v1: 'Warm', v2: 'Bright' }
vi.mock('@/lib/api-client/recipes', () => ({
  getRecipeAPI: api.recipe,
}))
vi.mock('@/lib/api-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api-client')>()),
  fetchGenerationByIdAPI: api.generation,
  fetchGenerationReplayAPI: api.replay,
  getVoiceBenchAPI: async (voice?: string) => {
    api.benchVoice(voice)
    return { success: true, data: api.bench }
  },
  getAssistantPersonaAPI: async () => ({ success: true, data: api.persona }),
  getVoiceCardAPI: async (id: string) =>
    VOICE_NAMES[id]
      ? { success: true, data: { id, name: VOICE_NAMES[id] } }
      : { success: false, error: 'not found' },
  listVoiceCardsAPI: async () => ({
    success: true,
    data: { items: api.voiceCards },
  }),
  updateCharacterCardAPI: api.updateCard,
  speakAssistantReplyAPI: api.speak,
  rewriteVoiceBenchTextAPI: api.rewrite,
  checkAudioStatusAPI: () => new Promise(() => {}),
}))

const T = (key: string) => text(`VoiceBench.${key}`)
const ok = (data: unknown) => Response.json({ success: true, data })

const HARU = {
  ...ASSISTANT_PERSONA_DEFAULTS,
  name: '晴',
  character: {
    id: 'c1',
    name: '晴',
    faceUrl: null,
    hasSpeech: true,
    hasProfile: true,
  },
}

function renderBench() {
  return renderWithApp(<VoiceBench />, { inner: ApiKeysProvider })
}

/** 等真 hook 把台词拉回来。 */
const lineRow = () => screen.findByTestId('voice-bench-line')

beforeEach(() => {
  nav.search = ''
  nav.replace.mockReset()
  api.generation.mockReset()
  api.replay.mockReset()
  api.recipe.mockReset()
  api.speak.mockReset()
  api.rewrite.mockReset()
  api.updateCard.mockReset()
  api.benchVoice.mockReset()
  api.voiceCards = []
  api.persona = HARU
  api.bench = {
    characterCardId: 'c1',
    voiceCardId: 'v1',
    lines: [
      {
        id: 'g1',
        text: '[whispering] 嘘，书会被吵醒的。',
        url: 'https://cdn.test/g1.mp3',
        duration: null,
        createdAt: '2026-11-01T00:00:00.000Z',
      },
    ],
  } satisfies Partial<VoiceBenchData> as unknown
  fakeServer()
    .on('GET', API_ENDPOINTS.CHARACTER_CARDS, () =>
      ok([characterCardFixture({ id: 'c1', name: '晴', voiceCardId: 'v1' })]),
    )
    .on('GET', API_ENDPOINTS.API_KEYS, () => ok([]))
})
afterEach(() => vi.unstubAllGlobals())

describe('VoiceBench · 做同款 / 使用模板到达', () => {
  it('?remix=（自己的）：台词放进输入框、出撤销条、参数拿掉；原来别的嗓子只提示，⛔ 改卡', async () => {
    nav.search = 'remix=g9'
    api.generation.mockResolvedValue({
      success: true,
      data: {
        id: 'g9',
        prompt: '[excited] 找到了！',
        model: 'not-a-voice-tier',
        snapshot: { voiceName: 'Old Voice' },
      },
    })
    renderBench()
    const box = screen.getByRole('textbox', { name: T('placeholder') })
    await waitFor(() => expect(box).toHaveValue('[excited] 找到了！'))
    expect(
      screen.getByText(text('StudioTemplates.appliedRemix')),
    ).toBeInTheDocument()
    expect(nav.replace).toHaveBeenCalledWith('/studio/voice', {
      scroll: false,
    })
    expect(api.replay).not.toHaveBeenCalled()
    expect(api.speak).not.toHaveBeenCalled()

    fireEvent.click(
      screen.getByRole('button', { name: text('StudioTemplates.undo') }),
    )
    expect(box).toHaveValue('')
  })

  it('?template=：模板正文 + 存了的语速；⛔ 直接念', async () => {
    nav.search = 'template=r1'
    api.speak.mockReturnValue(new Promise(() => {}))
    api.recipe.mockResolvedValue({
      success: true,
      data: {
        id: 'r1',
        name: '早安',
        modelId: 'x',
        compiledPrompt: ' 早上好呀 ',
        params: { speed: 1.2 },
      },
    })
    renderBench()
    const box = screen.getByRole('textbox', { name: T('placeholder') })
    await waitFor(() => expect(box).toHaveValue('早上好呀'))
    fireEvent.keyDown(box, { key: 'Enter' })
    await waitFor(() =>
      expect(api.speak).toHaveBeenCalledWith(
        expect.objectContaining({ text: '早上好呀', speed: 1.2 }),
      ),
    )
  })
})

describe('VoiceBench · 临时音色（?voice= / 做同款带原音色）', () => {
  const note = (voice: string) =>
    text('VoiceBench.tempVoiceNote', { voice, persona: '晴' })

  it('⭐ ?voice=v2：台上说「这次用 Bright，不是晴绑的那副」，念与台词都按它；参数拿掉；⛔ 改卡', async () => {
    nav.search = 'voice=v2'
    api.speak.mockReturnValue(new Promise(() => {}))
    renderBench()
    expect(await screen.findByText(note('Bright'))).toBeInTheDocument()
    expect(nav.replace).toHaveBeenCalledWith('/studio/voice', {
      scroll: false,
    })
    await waitFor(() => expect(api.benchVoice).toHaveBeenCalledWith('v2'))
    expect(screen.getByTestId('voice-bench-voice')).toHaveTextContent('Bright')

    const box = screen.getByRole('textbox', { name: T('placeholder') })
    fireEvent.change(box, { target: { value: '换副嗓子试试' } })
    fireEvent.keyDown(box, { key: 'Enter' })
    await waitFor(() =>
      expect(api.speak).toHaveBeenCalledWith(
        expect.objectContaining({ text: '换副嗓子试试', voiceCardId: 'v2' }),
      ),
    )
    expect(api.updateCard).not.toHaveBeenCalled()
  })

  it('「换回原来的」：临时那副丢掉，再念不带 voiceCardId', async () => {
    nav.search = 'voice=v2'
    api.speak.mockReturnValue(new Promise(() => {}))
    renderBench()
    await screen.findByText(note('Bright'))
    fireEvent.click(screen.getByRole('button', { name: T('tempVoiceRevert') }))
    expect(screen.queryByTestId('voice-bench-temp-voice')).toBeNull()

    const box = screen.getByRole('textbox', { name: T('placeholder') })
    fireEvent.change(box, { target: { value: '还是原来的' } })
    fireEvent.keyDown(box, { key: 'Enter' })
    await waitFor(() => expect(api.speak).toHaveBeenCalledTimes(1))
    expect(api.speak.mock.calls[0]![0]).not.toHaveProperty('voiceCardId')
    expect(api.updateCard).not.toHaveBeenCalled()
  })

  it('「绑到「晴」」：这才改卡（voice.bind），绑上后那一行收起', async () => {
    nav.search = 'voice=v2'
    api.updateCard.mockResolvedValue({ success: true, data: {} })
    renderBench()
    await screen.findByText(note('Bright'))
    fireEvent.click(
      screen.getByRole('button', {
        name: text('VoiceBench.tempVoiceBind', { persona: '晴' }),
      }),
    )
    await waitFor(() =>
      expect(api.updateCard).toHaveBeenCalledWith('c1', { voiceCardId: 'v2' }),
    )
    await waitFor(() =>
      expect(screen.queryByTestId('voice-bench-temp-voice')).toBeNull(),
    )
  })

  it('?voice= 查不到那张卡：不用它、说一句，台上照旧是绑的那副', async () => {
    nav.search = 'voice=gone'
    renderBench()
    await lineRow()
    await waitFor(() => expect(nav.replace).toHaveBeenCalled())
    expect(screen.queryByTestId('voice-bench-temp-voice')).toBeNull()
  })

  it('⭐ 做同款（自己的）：原嗓子还在 → 当临时音色带上；撤销连它一起退', async () => {
    nav.search = 'remix=g9'
    api.voiceCards = [{ id: 'v2', name: 'Bright', voiceId: 'fish-bright' }]
    api.generation.mockResolvedValue({
      success: true,
      data: {
        id: 'g9',
        prompt: '找到了！',
        model: 'x',
        snapshot: { voiceName: '晴', voiceId: 'fish-bright' },
      },
    })
    renderBench()
    expect(await screen.findByText(note('Bright'))).toBeInTheDocument()
    fireEvent.click(
      screen.getByRole('button', { name: text('StudioTemplates.undo') }),
    )
    expect(screen.queryByTestId('voice-bench-temp-voice')).toBeNull()
  })
})

describe('VoiceBench（配音台 ③）', () => {
  it('一行一句：句首语气单独摆，▶ 和「放回输入框」各一颗；写一句按回车就念', async () => {
    api.speak.mockReturnValue(new Promise(() => {}))
    renderBench()
    const row = await lineRow()
    expect(row).toHaveTextContent('[whispering]')
    expect(row).toHaveTextContent('嘘，书会被吵醒的。')
    const box = screen.getByRole('textbox', { name: T('placeholder') })
    fireEvent.click(screen.getByRole('button', { name: T('editLine') }))
    expect(box).toHaveValue('[whispering] 嘘，书会被吵醒的。')

    fireEvent.change(box, { target: { value: '欢迎来到图书馆。' } })
    fireEvent.keyDown(box, { key: 'Enter' })
    // 真 useVoiceBench 排上一句、交给念那一跳。
    await waitFor(() =>
      expect(api.speak).toHaveBeenCalledWith(
        expect.objectContaining({ text: '欢迎来到图书馆。' }),
      ),
    )
    expect(screen.getByText(T('pending'))).toBeInTheDocument()
  })

  it('语气菜单：点一个就把 [标记] 插到光标处', async () => {
    renderBench()
    await lineRow()
    const box = screen.getByRole('textbox') as HTMLTextAreaElement
    fireEvent.change(box, { target: { value: '别回头走吧' } })
    box.setSelectionRange(3, 3)
    fireEvent.click(screen.getByTestId('voice-bench-cues'))
    fireEvent.click(screen.getByRole('button', { name: T('cues.sighing') }))
    expect(box.value).toBe('别回头[sighing]走吧')
  })

  it('语气菜单按整张输入卡定位：打开时量的是输入卡，⛔ 量不到就跑去屏幕左上角', async () => {
    renderBench()
    await lineRow()
    const card = screen.getByTestId('voice-bench-composer')
    const measured = vi.spyOn(card, 'getBoundingClientRect')
    fireEvent.click(screen.getByTestId('voice-bench-cues'))
    await screen.findByRole('dialog', { name: T('cue') })
    await waitFor(() => expect(measured).toHaveBeenCalled())
  })

  it('语气药丸显示台词里已写的语气（11-17：选了开心按钮还写着「语气」）；删了字就回到「语气」', async () => {
    renderBench()
    await lineRow()
    const box = screen.getByRole('textbox') as HTMLTextAreaElement
    const chip = screen.getByTestId('voice-bench-cues')
    expect(chip).toHaveTextContent(T('cue'))
    fireEvent.click(chip)
    fireEvent.click(screen.getByRole('button', { name: T('cues.happy') }))
    expect(box.value).toBe('[happy]')
    expect(chip).toHaveTextContent(T('cues.happy'))
    expect(chip).toHaveAttribute('data-picked', 'happy')

    fireEvent.change(box, { target: { value: '没有语气了' } })
    expect(chip).toHaveTextContent(T('cue'))
    expect(chip).not.toHaveAttribute('data-picked')
  })

  it('语速药丸：默认 1.0 不带语速；挑了 1.2× 就照传，药丸上显示', async () => {
    api.speak.mockReturnValue(new Promise(() => {}))
    renderBench()
    await lineRow()
    const box = screen.getByRole('textbox', { name: T('placeholder') })
    const chip = screen.getByTestId('voice-bench-speed')
    expect(chip).toHaveTextContent(T('speed'))

    fireEvent.change(box, { target: { value: '第一句' } })
    fireEvent.keyDown(box, { key: 'Enter' })
    await waitFor(() => expect(api.speak).toHaveBeenCalledTimes(1))
    expect(api.speak.mock.calls[0]![0]).not.toHaveProperty('speed')

    fireEvent.pointerDown(chip, { button: 0, ctrlKey: false })
    fireEvent.click(await screen.findByRole('menuitemradio', { name: /1\.2×/ }))
    expect(chip).toHaveTextContent('1.2×')
    fireEvent.change(box, { target: { value: '第二句' } })
    fireEvent.keyDown(box, { key: 'Enter' })
    await waitFor(() => expect(api.speak).toHaveBeenCalledTimes(2))
    expect(api.speak.mock.calls[1]![0]).toMatchObject({
      text: '第二句',
      speed: 1.2,
    })
  })

  it('按她说：改好的字回到输入框，⛔ 直接念', async () => {
    api.rewrite.mockResolvedValue({
      success: true,
      data: { text: '欢迎光临～这里是图书馆哦。' },
    })
    renderBench()
    await lineRow()
    const box = screen.getByRole('textbox', { name: T('placeholder') })
    fireEvent.change(box, { target: { value: '欢迎来到图书馆。' } })
    fireEvent.click(screen.getByTestId('voice-bench-rewrite'))
    expect(api.rewrite).toHaveBeenCalledWith({ text: '欢迎来到图书馆。' })
    await waitFor(() => expect(box).toHaveValue('欢迎光临～这里是图书馆哦。'))
    expect(api.speak).not.toHaveBeenCalled()
  })

  it('还没念过：起手屏三句例子，点了只放进输入框、⛔ 直接念', async () => {
    api.bench = { characterCardId: 'c1', voiceCardId: 'v1', lines: [] }
    renderBench()
    const example = T('starterExamples.a')
    fireEvent.click(await screen.findByRole('button', { name: example }))
    expect(screen.getByRole('textbox', { name: T('placeholder') })).toHaveValue(
      example,
    )
    expect(api.speak).not.toHaveBeenCalled()
  })

  it('默认助手：先换个角色，⛔ 输入框', async () => {
    api.persona = { ...ASSISTANT_PERSONA_DEFAULTS, character: null }
    api.bench = { characterCardId: null, voiceCardId: null, lines: [] }
    renderBench()
    expect(await screen.findByText(T('noPersonaTitle'))).toBeInTheDocument()
    expect(screen.queryByTestId('voice-bench-composer')).toBeNull()
  })

  it('一个角色都没有：带去音色库挑一副，⛔ 点开只剩默认助手的换人菜单', async () => {
    fakeServer()
      .on('GET', API_ENDPOINTS.CHARACTER_CARDS, () => ok([]))
      .on('GET', API_ENDPOINTS.API_KEYS, () => ok([]))
    api.persona = { ...ASSISTANT_PERSONA_DEFAULTS, character: null }
    api.bench = { characterCardId: null, voiceCardId: null, lines: [] }
    renderBench()
    expect(
      await screen.findByRole('link', { name: T('goVoiceLibrary') }),
    ).toHaveAttribute('href', ROUTES.VOICES)
    expect(screen.queryByText(T('noPersonaTitle'))).toBeNull()
  })

  it('还在念 / 缺嗓子的那一句就地标出来', async () => {
    // 第一句服务端说「没绑嗓子」，第二句一直在念。
    api.speak
      .mockResolvedValueOnce({
        success: false,
        error: 'unbound',
        errorCode: 'ASSISTANT_VOICE_UNBOUND',
      })
      .mockReturnValueOnce(new Promise(() => {}))
    renderBench()
    await lineRow()
    const box = screen.getByRole('textbox', { name: T('placeholder') })
    fireEvent.change(box, { target: { value: '走吧\n在呢' } })
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(
      await screen.findByRole('button', { name: T('pickVoice') }),
    ).toBeInTheDocument()
    expect(screen.getByText(T('pending'))).toBeInTheDocument()
  })
})
