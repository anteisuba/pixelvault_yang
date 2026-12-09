import { describe, expect, it, vi } from 'vitest'
import type { ModelMessage } from 'ai'

import {
  clearOldToolResults,
  CHAT_START_LINE,
  historyMessages,
  hydratePictures,
  lookedPicturesMessage,
  openingUserMessage,
  isUnpairedToolError,
  pairProviderToolParts,
  stripForFallback,
} from './messages'
import { renderSkill } from './skills'

const bytes = (url: string) => ({
  data: new Uint8Array(Buffer.from(url)),
  mediaType: 'image/png',
})

describe('图留在眼前', () => {
  it('存的是地址，发之前换成字节；下不来的说一句', async () => {
    const load = vi.fn(async (url: string) =>
      url.includes('broken') ? null : bytes(url),
    )
    const messages = [
      openingUserMessage('BENCH', [
        { url: 'https://cdn.test/a.png', label: '图1' },
        { url: 'https://cdn.test/broken.png', label: '图2' },
      ]),
    ]
    const [hydrated] = await hydratePictures(messages, load)
    const content = hydrated!.content as { type: string; text?: string }[]
    expect(content.filter((part) => part.type === 'image')).toHaveLength(1)
    // 点名是哪一张，并写死「你没看到、别照名字猜」（r-eval-fabrication）。
    const unloaded = content.find((part) => part.text?.includes('did NOT load'))
    expect(unloaded?.text).toContain('「图2」')
    expect(unloaded?.text).toContain('you have not seen it')
    // ⛔ 不叫创作者再 @（owner 11-17）：图是助手自己开的，@ 了走的还是同一条下载路。
    expect(unloaded?.text).toContain('Do not ask them to @')
    expect(unloaded?.text).not.toMatch(/ask them to @ it again/)
    expect(content.some((part) => part.text === '[picture: 图1]')).toBe(true)
  })

  it('超过上限时最早的那几张换成一行字，最近的留着', async () => {
    const load = vi.fn(async (url: string) => bytes(url))
    const messages: ModelMessage[] = [
      lookedPicturesMessage([
        { url: 'https://cdn.test/old.png', label: 'old' },
      ]),
      lookedPicturesMessage([
        { url: 'https://cdn.test/new-1.png', label: 'n1' },
        { url: 'https://cdn.test/new-2.png', label: 'n2' },
      ]),
    ]
    await hydratePictures(messages, load, 2, 1)
    expect(load.mock.calls.map(([url]) => url)).toEqual([
      'https://cdn.test/new-1.png',
      'https://cdn.test/new-2.png',
    ])
  })

  it('⭐ 按块换：新图一张张进来时清除点不跟着挪，攒满一块才跳（11-10：缓存前缀）', async () => {
    const load = vi.fn(async (url: string) => bytes(url))
    const looked = (count: number): ModelMessage[] =>
      Array.from({ length: count }, (_, index) =>
        lookedPicturesMessage([
          { url: `https://cdn.test/${index + 1}.png`, label: `p${index + 1}` },
        ]),
      )
    const keptOf = async (count: number) =>
      (await hydratePictures(looked(count), load, 4, 2)).map((message) =>
        (message.content as { type: string }[]).some(
          (part) => part.type === 'image',
        ),
      )
    // 上限 4、一块 2：第 5 张进来一次换掉最早 2 张；第 6 张进来那条线不动；第 7 张再跳一块。
    expect(await keptOf(4)).toEqual([true, true, true, true])
    expect(await keptOf(5)).toEqual([false, false, true, true, true])
    expect(await keptOf(6)).toEqual([false, false, true, true, true, true])
    expect(await keptOf(7)).toEqual([
      false,
      false,
      false,
      false,
      true,
      true,
      true,
    ])
  })
})

describe('换保守接法', () => {
  it('拿掉思考块与厂商自己跑的联网，留说的话与我们的工具调用', () => {
    const messages: ModelMessage[] = [
      { role: 'user', content: 'hi' },
      {
        role: 'assistant',
        content: [
          {
            type: 'reasoning',
            text: 'thinking',
            providerOptions: { a: { s: 'sig' } },
          },
          {
            type: 'tool-call',
            toolCallId: 's1',
            toolName: 'web_search',
            input: {},
            providerExecuted: true,
          },
          { type: 'text', text: 'ok' },
          { type: 'tool-call', toolCallId: 'c1', toolName: 'edit', input: {} },
        ],
      },
    ]
    const stripped = stripForFallback(messages)
    const assistant = stripped[1]!.content as {
      type: string
      toolName?: string
    }[]
    expect(assistant.map((part) => part.type)).toEqual(['text', 'tool-call'])
    expect(assistant[1]!.toolName).toBe('edit')
  })
})

describe('厂商自己跑的调用要成对', () => {
  const user: ModelMessage = { role: 'user', content: 'hi' }
  const assistant = (content: unknown[]): ModelMessage =>
    ({ role: 'assistant', content }) as ModelMessage
  const call = (id: string, toolName: string, caller?: string) => ({
    type: 'tool-call',
    toolCallId: id,
    toolName,
    input: {},
    providerExecuted: true,
    ...(caller
      ? { providerOptions: { anthropic: { caller: { toolId: caller } } } }
      : {}),
  })
  const result = (id: string, toolName: string) => ({
    type: 'tool-result',
    toolCallId: id,
    toolName,
    output: { type: 'json', value: {} },
  })

  it('落单的整理代码调用拿掉（连它发起的联网），成对的联网留着', () => {
    const messages = [
      user,
      assistant([
        { type: 'reasoning', text: 'hm' },
        call('s1', 'web_search'),
        result('s1', 'web_search'),
        call('c1', 'code_execution'),
        call('f1', 'web_fetch', 'c1'),
        result('f1', 'web_fetch'),
        { type: 'text', text: 'done' },
      ]),
    ]
    const [, out] = pairProviderToolParts(messages)
    const parts = out!.content as { type: string; toolCallId?: string }[]
    expect(parts.map((part) => part.toolCallId ?? part.type)).toEqual([
      'reasoning',
      's1',
      's1',
      'text',
    ])
  })

  it('都成对：原样返回同一个数组；drop 时整对拿掉', () => {
    const messages = [
      user,
      assistant([
        call('s1', 'web_search'),
        result('s1', 'web_search'),
        { type: 'text', text: 'ok' },
      ]),
    ]
    expect(pairProviderToolParts(messages)).toBe(messages)
    const [, out] = pairProviderToolParts(messages, { drop: true })
    expect(
      (out!.content as { type: string }[]).map((part) => part.type),
    ).toEqual(['text'])
  })

  it('认得出 Claude 的「没有对应结果」那一类 400', () => {
    expect(
      isUnpairedToolError(
        'messages.1: `code_execution` tool use with id `srvtoolu_01` was found without a corresponding `code_execution_tool_result` block',
      ),
    ).toBe(true)
    expect(isUnpairedToolError('Invalid `signature` in `thinking` block')).toBe(
      false,
    )
  })
})

describe('之前几轮的对白', () => {
  it('空白的不算；开头是她先开的口（开场白）时前面垫一句创作者那边的开场，开场白照留', () => {
    const lines = [
      { role: 'assistant' as const, content: '你来啦。' },
      { role: 'user' as const, content: 'a' },
      { role: 'assistant' as const, content: '  ' },
      { role: 'assistant' as const, content: 'b' },
    ]
    expect(historyMessages(lines)).toEqual([
      { role: 'user', content: CHAT_START_LINE },
      { role: 'assistant', content: '你来啦。' },
      { role: 'user', content: 'a' },
      { role: 'assistant', content: 'b' },
    ])
    // 第一句话发出去那一轮：之前的对白只有开场白。
    expect(historyMessages([lines[0]!])).toEqual([
      { role: 'user', content: CHAT_START_LINE },
      { role: 'assistant', content: '你来啦。' },
    ])
    expect(historyMessages([lines[2]!])).toEqual([])
  })

  it('开场白里的 *动作* 进历史前照样洗掉（owner 10-30：留着会被照着学），只剩动作的整条不进', () => {
    expect(
      historyMessages([
        { role: 'assistant', content: '*她抬起头* 你来啦。' },
        { role: 'user', content: '嗯' },
      ]).map((line) => line.content),
    ).toEqual([CHAT_START_LINE, '你来啦。', '嗯'])
    expect(
      historyMessages([
        { role: 'assistant', content: '*她抬起头*' },
        { role: 'user', content: '嗯' },
      ]).map((line) => line.content),
    ).toEqual(['嗯'])
  })

  it('旧回复里手写的 <thought>（11-17 前）洗掉再进历史；只剩想法的那条整条不进', () => {
    const lines = [
      { role: 'user' as const, content: '改成夜景' },
      {
        role: 'assistant' as const,
        content: '<thought>\n只动环境。\n</thought>\n改好了。',
      },
      { role: 'user' as const, content: '再暗一点' },
      { role: 'assistant' as const, content: '<thought>想一下</thought>' },
      { role: 'user' as const, content: '<thought>用户写的原样留着</thought>' },
    ]
    expect(historyMessages(lines).map((line) => line.content)).toEqual([
      '改成夜景',
      '改好了。',
      '再暗一点',
      '<thought>用户写的原样留着</thought>',
    ])
  })
})

describe('清旧工具结果（第 6 步）', () => {
  const limits = {
    clearToolResultsChars: 1_000,
    keepToolSteps: 2,
    clearableResultChars: 100,
  }
  const step = (id: string, value: string): ModelMessage[] => [
    {
      role: 'assistant',
      content: [
        { type: 'tool-call', toolCallId: id, toolName: 'find', input: {} },
      ],
    },
    {
      role: 'tool',
      content: [
        {
          type: 'tool-result',
          toolCallId: id,
          toolName: 'find',
          output: { type: 'text', value },
        },
      ],
    },
  ]
  const outputs = (messages: readonly ModelMessage[]) =>
    messages.flatMap((message) =>
      message.role === 'tool'
        ? message.content.map((part) =>
            part.type === 'tool-result' && part.output.type === 'text'
              ? part.output.value
              : '',
          )
        : [],
    )

  it('没超线原样不动（同一个数组）', () => {
    const messages = [
      ...step('a', 'x'.repeat(300)),
      ...step('b', 'y'.repeat(300)),
    ]
    expect(clearOldToolResults(messages, limits)).toBe(messages)
  })

  it('超线了：最近两步与短结果留着，更早的长结果换成一行', () => {
    const messages: ModelMessage[] = [
      { role: 'user', content: 'go' },
      ...step('a', `first line of a ${'x'.repeat(400)}`),
      ...step('b', 'short'),
      ...step('c', 'y'.repeat(400)),
      ...step('d', 'z'.repeat(400)),
    ]
    const cleared = outputs(clearOldToolResults(messages, limits))
    expect(cleared[0]).toMatch(
      /^\(cleared to save room; it began: "first line of a/,
    )
    expect(cleared[1]).toBe('short')
    expect(cleared[2]).toBe('y'.repeat(400))
    expect(cleared[3]).toBe('z'.repeat(400))
  })

  it('清掉的那一步里读过的技能原样留着；再清一次不变', () => {
    const skill = renderSkill('参考图分工')
    const messages: ModelMessage[] = [
      { role: 'user', content: 'go' },
      ...step('a', `${skill}\n\nTHE BENCH ${'x'.repeat(400)}`),
      ...step('b', 'y'.repeat(400)),
      ...step('c', 'z'.repeat(400)),
    ]
    const once = clearOldToolResults(messages, limits)
    const cleared = outputs(once)[0]!
    expect(cleared).toMatch(/^\(cleared to save room;/)
    expect(cleared).toContain(skill)
    expect(cleared).not.toContain('x'.repeat(400))
    expect(outputs(clearOldToolResults(once, limits))[0]).toBe(cleared)
  })
})

describe('视频片子水合（原生视频含声音 / 抽帧 / 未加载 / 超上限）', () => {
  const bytes = async () => null

  it('Gemini 原生档：look 返回的片子水合成 file part（同时保留画面与音轨）', async () => {
    const raw = [
      lookedPicturesMessage(
        [],
        [{ url: 'https://cdn.test/luxier.mp4', label: '露希尔丨' }],
      ),
    ]
    const hydrated = await hydratePictures(raw, bytes, 10, 4, {
      loadClip: async (ref) => ({
        kind: 'video',
        ref,
        clip: { data: Buffer.from([1, 2, 3, 4]), mediaType: 'video/mp4' },
      }),
    })
    expect(hydrated).toEqual([
      {
        role: 'user',
        content: [
          { type: 'text', text: 'CLIPS FROM YOUR look:' },
          { type: 'text', text: '[clip: 露希尔丨]' },
          {
            type: 'file',
            data: new Uint8Array([1, 2, 3, 4]),
            mediaType: 'video/mp4',
          },
        ],
      },
    ])
  })

  it('抽帧档：水合成带时间戳的 image parts；超出 maxClips 的旧片子换成一行提示', async () => {
    const raw = [
      openingUserMessage(
        'BOARD',
        [],
        [{ url: 'https://cdn.test/old.mp4', label: '旧镜头' }],
      ),
      lookedPicturesMessage(
        [],
        [{ url: 'https://cdn.test/new.mp4', label: '露希尔丨' }],
      ),
    ]
    const hydrated = await hydratePictures(raw, bytes, 10, 4, {
      maxClips: 1,
      loadClip: async (ref) => ({
        kind: 'frames',
        ref,
        durationSeconds: 4,
        frames: [
          {
            index: 0,
            timestampSeconds: 0.5,
            picture: {
              data: Buffer.from([9, 8]),
              mediaType: 'image/jpeg',
              width: 320,
              height: 180,
            },
          },
        ],
      }),
    })
    expect(hydrated[0]!.content).toContainEqual({
      type: 'text',
      text: '(an earlier clip — no longer in front of you; look again if you need it)',
    })
    expect(hydrated[1]!.content).toEqual([
      { type: 'text', text: 'CLIPS FROM YOUR look:' },
      { type: 'text', text: '[clip: 露希尔丨]' },
      { type: 'text', text: '[clip: 露希尔丨 · 0.5 s]' },
      {
        type: 'image',
        image: new Uint8Array([9, 8]),
        mediaType: 'image/jpeg',
      },
    ])
  })

  it('片子没加载出来：诚实落成未看未听提示，不编造画面或声音', async () => {
    const raw = [
      lookedPicturesMessage(
        [],
        [{ url: 'https://cdn.test/missing.mp4', label: '试衣间丨' }],
      ),
    ]
    const hydrated = await hydratePictures(raw, bytes, 10, 4, {
      loadClip: async (ref) => ({
        kind: 'none',
        ref,
        tooLarge: true,
        unloadable: false,
        frames: 'missing',
        note: 'too large to watch directly',
      }),
    })
    const texts = (hydrated[0]!.content as { type: string; text?: string }[])
      .filter((part) => part.type === 'text')
      .map((part) => part.text)
    expect(texts.at(-1)).toContain('「试衣间丨」 did NOT load')
    expect(texts.at(-1)).toContain('have not seen or heard it')
  })
})
