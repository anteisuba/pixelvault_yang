/**
 * 新内核：记忆、之前几轮的摘要、和角色聊天、「/」点名的技能（第 6 步）。
 * 真库（L2a）：记忆、会话摘要、角色卡、日记、技能都是库里的行；只假模型那一头
 * （主模型见 `fake-model.ts`；聊天前想的那一步与后台摘要走 `llmTextCompletion`）。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))
vi.mock('next/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/server')>()),
  after: vi.fn(),
}))
vi.mock('@ai-sdk/anthropic', async (importOriginal) =>
  (await import('@/test/assistant-bench/fake-model')).fakeAnthropic(
    await importOriginal(),
  ),
)
vi.mock('@ai-sdk/openai', async (importOriginal) =>
  (await import('@/test/assistant-bench/fake-model')).fakeOpenAI(
    await importOriginal(),
  ),
)
const sideModel = vi.hoisted(() => ({
  /** 聊天前想的那一步回什么（`null` = 没想出来）。 */
  chatPlan: null as unknown,
  calls: [] as { purpose?: string; systemPrompt: string }[],
}))
vi.mock('@/services/llm-text.service', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/llm-text.service')>()),
  llmTextCompletion: async (input: {
    purpose?: string
    systemPrompt: string
  }) => {
    sideModel.calls.push(input)
    if (input.purpose === 'character-chat-mood') {
      if (!sideModel.chatPlan) throw new Error('no plan')
      return JSON.stringify(sideModel.chatPlan)
    }
    if (input.systemPrompt.includes('These messages are leaving her view'))
      return JSON.stringify({
        decisions: ['他说起了冬天的图书馆'],
        preferences: [],
        openItems: [],
        names: [],
      })
    return '{}'
  },
}))

import { after } from 'next/server'

import { db } from '@/lib/db'
import { logger } from '@/lib/logger'
import { assistantV3TurnFingerprint } from '@/lib/assistant-v3-history'
import {
  fakeModels,
  promptOf,
  resetFakeModels,
  scriptedModel,
  textTurn,
  toolTurn,
} from '@/test/assistant-bench/fake-model'
import {
  collect,
  imageRequest,
  kernelUser,
  type KernelUser,
} from '@/test/assistant-bench/kernel-harness'
import { createTestCard } from '@/test/int/cards'
import { resetDatabase } from '@/test/int/db'

import { runAssistantNext } from './kernel'

let user: KernelUser

beforeEach(async () => {
  await resetDatabase()
  resetFakeModels()
  vi.mocked(after).mockClear()
  sideModel.chatPlan = null
  sideModel.calls = []
  user = await kernelUser()
})

const run = (request: Parameters<typeof runAssistantNext>[1]) =>
  collect(runAssistantNext(user.clerkId, request))

const sentPrompt = () => promptOf(fakeModels.main.doStreamCalls[0]!)

/**
 * 和她聊的那一轮 = 没台（11-18 去掉「聊天 / 工作」开关后只看这个）：首页、小配方还没挂上。
 * ⚠ 台上带着 `chatCharacterId` 的旧聊天会话照样是干活那一套（有台 = 那台的全部工具）。
 */
const chatRequest = (
  message: string,
  overrides: Parameters<typeof imageRequest>[1] = {},
) =>
  imageRequest(message, {
    domain: 'home',
    workspaceKey: 'home',
    snapshot: { prompt: '', availableModels: [] },
    ...overrides,
  })

/** 响应发完之后排队的那几件，一件一件跑完（假模型回什么见上面）。 */
async function runAfterTasks() {
  for (const [task] of vi.mocked(after).mock.calls)
    if (typeof task === 'function') await task()
}

function memory(text: string, characterCardId: string | null = null) {
  return db.assistantMemory.create({
    data: {
      userId: user.id,
      scope: 'GLOBAL',
      kind: 'PREFERENCE',
      source: 'ASSISTANT',
      text,
      characterCardId,
    },
  })
}

async function malfoyCard() {
  const card = await createTestCard(user.id, {
    name: '马尔福',
    persona: {
      identity: '斯莱特林的学生',
      behavior: '嘴硬心软',
      speech: '说话带点傲慢。偶尔叫你「笨蛋」。',
      boundaries: '不会当着别人面道谢',
      learnedPhrases: ['摸鱼', '绝了'],
      relationship: '叫你「波特」，嘴上嫌弃其实很在意',
      scenario: '图书馆的午后',
      examples: [{ user: '', reply: '哼，别以为我会谢你。' }],
    },
  })
  await db.characterJournal.create({
    data: {
      userId: user.id,
      characterCardId: card.id,
      text: '今天他又来借书，我假装没看见。',
    },
  })
  return card
}

describe('记忆与之前几轮（第 6 步）', () => {
  it('「关于你」那几条带编号进系统提示；隐身一条都不读', async () => {
    const row = await memory('人物图默认 3:4')
    fakeModels.main = scriptedModel([textTurn('好。')])
    await run(imageRequest('出一张人物'))
    expect(sentPrompt()).toContain(
      `[记忆·${row.id.slice(0, 8)}] 人物图默认 3:4`,
    )

    fakeModels.main = scriptedModel([textTurn('好。')])
    await run(imageRequest('出一张人物', { incognito: true }))
    expect(sentPrompt()).not.toContain('人物图默认 3:4')
  })

  it('滑出去的那几轮：摘要接在系统提示里，管过的那一轮不再原样发', async () => {
    const first = [
      { role: 'user' as const, content: '主角是马尔福，冬装' },
      { role: 'assistant' as const, content: '记住了。' },
    ]
    const conversation = await db.assistantConversation.create({
      data: {
        userId: user.id,
        surface: 'IMAGE_STUDIO',
        title: '马尔福',
        messages: [],
        historySummary: [
          {
            through: assistantV3TurnFingerprint(first),
            turns: 1,
            decisions: ['主角是马尔福、冬装'],
            preferences: [],
            openItems: [],
            names: [],
          },
        ],
      },
    })
    fakeModels.main = scriptedModel([textTurn('好。')])
    await run(
      imageRequest('再来一张', {
        conversationId: conversation.id,
        messages: [
          ...first,
          { role: 'user', content: '换个背景' },
          { role: 'assistant', content: '换成雪地了。' },
          { role: 'user', content: '再来一张' },
        ],
      }),
    )
    const prompt = sentPrompt()
    expect(prompt).toContain('EARLIER IN THIS CONVERSATION')
    expect(prompt).toContain('主角是马尔福、冬装')
    expect(prompt).not.toContain('主角是马尔福，冬装')
    expect(prompt).toContain('换成雪地了。')
  })

  it('没台和角色聊：同一个稳定前缀 + 只看不改那张单子、角色卡在设置之前、记忆读她那份、故事向摘要、每轮末尾一句别出戏', async () => {
    const card = await malfoyCard()
    const other = await createTestCard(user.id, {
      name: '小雪',
      persona: { identity: '图书馆管理员' },
    })
    await memory('他怕冷', card.id)
    await memory('她喜欢猫', other.id)
    sideModel.chatPlan = {
      mood: '别扭',
      intensity: 2,
      why: '他突然跑来打招呼',
      stance: '嘴上嫌弃',
      reply: 'full',
    }
    // 聊得够久：最早那几条滑出窗口，后台按故事补一份摘要。
    const earlier = Array.from({ length: 24 }, (_, index) => [
      { role: 'user' as const, content: `第 ${index + 1} 句` },
      { role: 'assistant' as const, content: `回第 ${index + 1} 句` },
    ]).flat()
    const conversation = await db.assistantConversation.create({
      data: {
        userId: user.id,
        surface: 'HOME',
        title: '和马尔福',
        messages: [],
      },
    })
    fakeModels.main = scriptedModel([textTurn('哼，又是你。')])
    const events = await run(
      chatRequest('你好呀', {
        conversationId: conversation.id,
        chatCharacterId: card.id,
        chatVoice: { expressive: false },
        messages: [...earlier, { role: 'user', content: '你好呀' }],
      }),
    )
    // ②c-2：她说的那几段带记号，界面拆成气泡。
    const said = events.filter(
      (event) => event.type === 'message' || event.type === 'message_delta',
    )
    expect(said.length).toBeGreaterThan(0)
    expect(
      said.every(
        (event) =>
          'chat' in event && event.chat && 'spoken' in event && event.spoken,
      ),
    ).toBe(true)
    const prompt = sentPrompt()
    expect(prompt).toContain('CREATOR SAID: 你好呀')
    expect(prompt).toContain('you are them, talking the way they really talk')
    expect(prompt).not.toContain('STAY IN CHARACTER')
    // 11-18：一个稳定前缀，按「有没有台」换段（⛔ 再有一整份聊天专用的系统提示）。
    expect(prompt).toContain("You are ANTEI's creative assistant")
    expect(prompt).toContain('WHAT YOU CAN DO WITHOUT A BENCH')
    // 11-18 晚：没台也带干活那一整套（改库 / 设置 / 记忆、开台），只是没有表单可改。
    expect(prompt).toContain('HOW YOU WORK')
    expect(prompt.indexOf('THE CHARACTER — you are 马尔福')).toBeLessThan(
      prompt.indexOf("THIS CREATOR'S SETTINGS"),
    )
    expect(prompt).toContain('图书馆的午后')
    // C：她自己写的关系和最近一篇日记跟着聊天走。
    expect(prompt).toContain('叫你「波特」，嘴上嫌弃其实很在意')
    expect(prompt).toContain('「今天他又来借书，我假装没看见。」')
    expect(prompt).toContain('(You are 马尔福 — 说话带点傲慢。')
    // 示例对白不再跟着提醒走（10-26：英文示例把中文聊天带成英文、照着示例说）。
    expect(prompt).not.toContain('You sound like')
    expect(prompt).toContain(
      'Answer what the creator just said, in Simplified Chinese only (never mix untranslated words or catchphrases from another language) — only the words you would send, no actions or narration.',
    )
    expect(prompt).toContain(
      "What you won't do, and your flaws: 不会当着别人面道谢",
    )
    // 10-31 三层：回之前想的那一步（心情、怎么对你）跟着提醒走；她不用讨好你。
    expect(prompt).toContain(
      'Right now you feel 别扭 (他突然跑来打招呼) — let it show in how you answer, never say it. How you take this message: 嘴上嫌弃.',
    )
    expect(prompt).toContain('you are not here to keep the creator happy')
    // F：学到的说法在卡上、像发消息一样一行一个气泡。
    expect(prompt).toContain(
      "Words you've picked up from the creator: 「摸鱼」 「绝了」",
    )
    expect(prompt).toContain('one line is one message bubble')
    // 开着声音：方括号语气提示的写法进这一轮（10-26 换内核后丢了，念出来没情绪）。
    expect(prompt).toContain('HOW YOUR VOICE SOUNDS')
    expect(prompt).toContain('[laughing]')
    // 记忆读她那份，⛔ 别的角色那份。
    expect(prompt).toContain('他怕冷')
    expect(prompt).not.toContain('她喜欢猫')

    // 后台那一跳按故事写摘要，存在会话上。
    await runAfterTasks()
    const stored = await db.assistantConversation.findUniqueOrThrow({
      where: { id: conversation.id },
      select: { historySummary: true },
    })
    expect(JSON.stringify(stored.historySummary)).toContain(
      '他说起了冬天的图书馆',
    )
  })

  it('聊天一轮：先想的那一步成「我的想法」；两行日志带上计时（11-11 等第一个字）', async () => {
    const card = await malfoyCard()
    sideModel.chatPlan = {
      mood: '别扭',
      intensity: 2,
      why: '他突然跑来打招呼',
      stance: '嘴上嫌弃',
      reply: 'full',
    }
    fakeModels.main = scriptedModel([textTurn('哼，又是你。')])
    const info = vi.spyOn(logger, 'info')
    const events = await run(
      chatRequest('你好呀', { chatCharacterId: card.id }),
    )
    const logged = [...info.mock.calls]
    info.mockRestore()

    expect(
      events.flatMap((event) => (event.type === 'thought' ? [event.line] : [])),
    ).toEqual(['他突然跑来打招呼.', '**嘴上嫌弃**.'])
    const line = (message: string) =>
      logged.find(([text]) => text === message)?.[1] as
        | Record<string, unknown>
        | undefined
    // 每次模型调用那一行：属于哪一轮哪一跳、第一个分片等了多久。
    expect(line('assistant llm call')).toMatchObject({
      purpose: 'next',
      hop: 1,
      turn: expect.stringMatching(/^[0-9a-f-]{8}$/),
      ttftMs: expect.any(Number),
    })
    // 一跳收尾那一行：怎么收的、几次调用，以及准备 / 先想一步 / 第一段正文各等了多久。
    const end = line('assistant turn end')
    expect(end).toMatchObject({
      purpose: 'turnEnd',
      outcome: 'done',
      chat: true,
      hop: 1,
      calls: 1,
      prepMs: expect.any(Number),
      planMs: expect.any(Number),
      firstTextMs: expect.any(Number),
      wallMs: expect.any(Number),
    })
    expect(end?.turn).toBe(line('assistant llm call')?.turn)
    // 发给 worker 的一行最多 24 格（多了整行拒收）。
    expect(
      Object.keys(line('assistant llm call') ?? {}).length,
    ).toBeLessThanOrEqual(24)
    expect(Object.keys(end ?? {}).length).toBeLessThanOrEqual(24)
  })

  it('带着接力条却读不回轮状态的那一跳：当成新开的一轮，照样先想一步', async () => {
    const card = await malfoyCard()
    sideModel.chatPlan = {
      mood: '别扭',
      intensity: 1,
      why: '',
      stance: '嘴上嫌弃',
      reply: 'full',
    }
    fakeModels.main = scriptedModel([textTurn('哼。')])
    await run(
      chatRequest('你好呀', {
        chatCharacterId: card.id,
        v3: {
          transcript: [
            {
              type: 'board',
              text: 'bench',
              turn: { id: '00000000-0000-4000-8000-000000000000', hop: 1 },
            },
          ],
        },
      } as never),
    )
    expect(
      sideModel.calls.filter((call) => call.purpose === 'character-chat-mood'),
    ).toHaveLength(1)
  })

  it('她决定不回（10-31 三层）：⛔ 调主模型、⛔ 发任何字，只收尾', async () => {
    const card = await malfoyCard()
    sideModel.chatPlan = {
      mood: '生气',
      intensity: 3,
      why: '他拿我和别人比',
      stance: '不理他',
      reply: 'none',
    }
    fakeModels.main = scriptedModel([textTurn('不该出现')])
    const events = await run(
      chatRequest('别不理我啊', { chatCharacterId: card.id }),
    )
    expect(
      sideModel.calls.some((call) => call.purpose === 'character-chat-mood'),
    ).toBe(true)
    expect(fakeModels.main.doStreamCalls).toHaveLength(0)
    expect(
      events.some(
        (event) => event.type === 'message' || event.type === 'message_delta',
      ),
    ).toBe(false)
    expect(events.at(-1)).toMatchObject({ type: 'done' })
  })

  it('首页挂着小配方 + 选着角色：不短路聊天栈（心情、多气泡、故事向、角色记忆照跑，同时保留首页画图能力）', async () => {
    const card = await malfoyCard()
    await db.assistantPersona.create({
      data: { userId: user.id, characterCardId: card.id },
    })
    await memory('他怕冷', card.id)
    sideModel.chatPlan = {
      mood: '别扭',
      intensity: 2,
      why: '他半夜才冒泡',
      stance: '嘴硬关心',
      reply: 'full',
    }
    fakeModels.main = scriptedModel([
      toolTurn({
        id: 'f1',
        name: 'find',
        input: { query: '怕冷', kinds: ['memories'] },
      }),
      toolTurn({
        id: 'e1',
        name: 'edit',
        input: { changes: [{ op: 'remember', text: '他最近迷上热可可' }] },
      }),
      textTurn('怎么这么晚还没睡。\n去喝点热的。'),
    ])
    const events = await run(
      imageRequest('刚忙完好冷啊', {
        domain: 'home',
        workspaceKey: 'home',
      }),
    )
    // 1) 心情规划正常跑；「我的想法」不泄露原始心情词或数值刻度，只留原因与立场
    expect(
      sideModel.calls.filter((call) => call.purpose === 'character-chat-mood'),
    ).toHaveLength(1)
    const thoughtLines = events.flatMap((event) =>
      event.type === 'thought' ? [event.line] : [],
    )
    expect(thoughtLines.some((line) => line.includes('嘴硬关心'))).toBe(true)
    expect(thoughtLines.join('\n')).not.toContain('别扭')
    expect(thoughtLines.join('\n')).not.toContain('2/3')
    // 2) 回复事件带 chat + spoken（前端拆成多气泡 + 语音念读）
    const said = events.filter(
      (event) => event.type === 'message' || event.type === 'message_delta',
    )
    expect(said.length).toBeGreaterThan(0)
    expect(
      said.every(
        (event) =>
          'chat' in event && event.chat && 'spoken' in event && event.spoken,
      ),
    ).toBe(true)
    // 3) 系统提示同时保有首页画图说明与聊天人设/多气泡规矩 + 用户原话
    const firstPrompt = promptOf(fakeModels.main.doStreamCalls[0]!)
    expect(firstPrompt).toContain('THE PAGE: HOME')
    expect(firstPrompt).toContain('THE DRAFT — what is in it right now.')
    expect(firstPrompt).toContain('you are not here to keep the creator happy')
    expect(firstPrompt).toContain('one line is one message bubble')
    expect(firstPrompt).toContain('Right now you feel 别扭')
    expect(firstPrompt).toContain('CREATOR SAID: 刚忙完好冷啊')
    // 4) find memories 搜得到她自己的角色记忆
    const afterFind = promptOf(fakeModels.main.doStreamCalls[1]!)
    expect(afterFind).toContain('他怕冷')
    // 5) remember 默认记在她自己身上，而不是落成全局
    const saved = await db.assistantMemory.findFirst({
      where: { userId: user.id, text: '他最近迷上热可可' },
    })
    expect(saved?.characterCardId).toBe(card.id)
  })

  it('「/」点名的技能：全文进这一轮的消息；关掉的内置在设置那段点名', async () => {
    await db.assistantSkill.createMany({
      data: [
        {
          userId: user.id,
          name: '冬装三视图',
          description: '冬装角色出三视图',
          body: '三视图一律白底，正侧背。',
        },
        {
          userId: user.id,
          name: '参考图分工',
          description: '',
          builtinSlug: 'reference-roles',
          enabled: false,
        },
      ],
    })
    fakeModels.main = scriptedModel([textTurn('好。')])
    await run(imageRequest('/冬装三视图 马尔福'))
    const prompt = sentPrompt()
    expect(prompt).toContain('THE CREATOR CALLED THIS SKILL WITH /冬装三视图')
    expect(prompt).toContain('三视图一律白底，正侧背。')
    expect(prompt).toContain('what they wrote after it: 马尔福')
    expect(prompt).toContain(
      'SKILLS THE CREATOR TURNED OFF — do not read these: 技能·参考图分工',
    )
    expect(prompt).not.toContain('- 技能·冬装三视图')
  })

  it('⭐ 方案 B 切片 4：首页空草稿按前哨 intent 懒投影 L3（chat 折叠 40 模型表单、craft 展开），L1 缓存前缀逐字不变', async () => {
    const card = await malfoyCard()
    await db.assistantPersona.create({
      data: { userId: user.id, characterCardId: card.id },
    })
    const emptyHomeDraft = (text: string) =>
      imageRequest(text, {
        domain: 'home',
        workspaceKey: 'home',
        timeZone: 'Asia/Tokyo',
        snapshot: {
          prompt: '',
          negativePrompt: '',
          model: { id: 'nai-diffusion-4-5-full', label: 'NAI 4.5' },
          availableModels: [{ id: 'nai-diffusion-4-5-full', label: 'NAI 4.5' }],
          specs: {
            aspectRatio: '1:1',
            resolution: 'auto',
            aspectRatioOptions: ['1:1', '16:9'],
            resolutionOptions: ['1K', '2K'],
          },
          count: { value: 1, options: [1, 2, 4] },
        },
      })

    // 1) 纯 chat 态 + 空草稿：折叠 THE DRAFT 与模型方言，保留时间感、人设、原话
    sideModel.chatPlan = {
      intent: 'chat',
      memoryQuery: '',
      mood: '平静',
      intensity: 0,
      why: '深夜闲聊',
      stance: '随口接话',
      reply: 'full',
    }
    fakeModels.main = scriptedModel([textTurn('怎么还不睡。')])
    await run(emptyHomeDraft('今天好累啊'))
    const chatCall = fakeModels.main.doStreamCalls[0]!
    const chatPrompt = promptOf(chatCall)
    expect(chatPrompt).toContain('THE PAGE: HOME')
    expect(chatPrompt).toContain('HOME — conversing with the creator')
    expect(chatPrompt).toContain('CREATOR SAID: 今天好累啊')
    expect(chatPrompt).toMatch(
      /TODAY: \d{4}-\d{2}-\d{2} \([^)]+\) · \d{2}:\d{2} \(/,
    )
    expect(chatPrompt).not.toContain('THE DRAFT — what is in it right now.')
    expect(chatPrompt).not.toContain('THE MODEL ON THE BENCH NOW')

    // 2) 切换到 craft 态：L3 懒展开 THE DRAFT 与模型方言，L1 system 段与上一轮逐字相同
    resetFakeModels()
    sideModel.chatPlan = {
      intent: 'craft',
      memoryQuery: '雨夜少女',
      mood: '平静',
      intensity: 0,
      why: '要出图',
      stance: '开工',
      reply: 'none', // 即使前哨误返 none，craft 意图也强制改为 full，绝不吞请求
    }
    fakeModels.main = scriptedModel([textTurn('我先帮你把草稿摆好。')])
    const craftEvents = await run(emptyHomeDraft('帮我画一张雨夜街景少女'))
    expect(craftEvents.some((event) => event.type === 'message')).toBe(true)
    const craftCall = fakeModels.main.doStreamCalls[0]!
    const craftPrompt = promptOf(craftCall)
    expect(craftPrompt).toContain('THE DRAFT — what is in it right now.')
    expect(craftPrompt).toContain('THE MODEL ON THE BENCH NOW')
    // L1 system 消息完全一致，保住 KV Cache
    const systemTextOf = (call: typeof chatCall) =>
      call.prompt
        .filter((msg) => msg.role === 'system')
        .map((msg) => msg.content)
        .join('\n')
    expect(systemTextOf(craftCall)).toBe(systemTextOf(chatCall))
  })
})
