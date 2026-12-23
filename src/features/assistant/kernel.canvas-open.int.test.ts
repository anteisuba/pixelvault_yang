/**
 * 新内核：画布（第 9a 步，一批交给浏览器落、停在 canvas_sync）与开台（第 9e 步，停在 bench_open）。
 * 真库（L2a）：真开轮、真执行器；只假模型那一头（`fake-model.ts`）。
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

import type { AssistantOperatorRequest } from '@/types/assistant-operator'
import { db } from '@/lib/db'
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
  relayOf,
  payloadOf,
  stepsOf,
  type KernelUser,
} from '@/test/assistant-bench/kernel-harness'
import { resetDatabase } from '@/test/int/db'
import { AI_MODELS } from '@/constants/models'

import { runAssistantNext } from './kernel'

let user: KernelUser

beforeEach(async () => {
  await resetDatabase()
  resetFakeModels()
  user = await kernelUser()
})

const run = (request: AssistantOperatorRequest) =>
  collect(runAssistantNext(user.clerkId, request))

const rolesOf = (call: number) =>
  fakeModels.main.doStreamCalls[call]!.prompt.map((message) => message.role)

describe('画布（第 9a 步）', () => {
  const SHOT = 'video16f1cb3f-4164-4eb7-8d49-a429fa5fff0f'
  const NEW = 'image7bc23597-15e6-4026-9e34-0e2613ee3479'
  const card = (id: string, name: string, kind: 'image' | 'video') => ({
    id,
    name,
    kind,
    subtype: kind === 'video' ? 'shot' : 'character',
    text: '',
  })
  let projectId = ''

  beforeEach(async () => {
    projectId = (
      await db.nodeWorkflowProject.create({
        data: {
          userId: user.id,
          name: '短片',
          state: { nodes: [], edges: [] },
        },
      })
    ).id
  })

  const canvasRequest = (
    nodes: ReturnType<typeof card>[],
    overrides: Partial<AssistantOperatorRequest> = {},
  ) =>
    ({
      workspaceKey: `canvas:${projectId}`,
      domain: 'canvas',
      messages: [{ role: 'user', content: '加一张角色卡连到镜头上' }],
      snapshot: {
        prompt: '',
        availableModels: [],
        canvas: {
          currentShotNo: null,
          selectedNodeIds: [],
          shots: [{ expanded: true, shotNo: 1, title: 'S1', nodes }],
        },
      },
      ...overrides,
    }) as AssistantOperatorRequest

  it('H3 画布助手分轮调权，一批只写目标视频卡，不把下载地址写进模型指令', async () => {
    const url = 'https://cdn.test/secret-lora.safetensors'
    const shot = {
      ...card(SHOT, '镜头1', 'video'),
      model: AI_MODELS.MINIMAX_H3_PRISM_RUNNER,
      parameters: {
        options: {},
        values: { loras: [{ name: 'Rain', url, scale: 0.75 }] },
      },
    }
    fakeModels.main = scriptedModel([
      toolTurn({
        id: 'edit_h3',
        name: 'edit',
        input: {
          changes: [
            {
              op: 'lora_weight',
              card: 'vid-16f1cb',
              lora: 'Rain',
              pass: 'pass2',
              weight: 0.4,
            },
            {
              op: 'lora_weight',
              card: 'vid-16f1cb',
              lora: 'Rain',
              pass: 'pass1',
              weight: 0.9,
            },
          ],
        },
      }),
    ])
    const events = await run(canvasRequest([shot]))
    const steps = stepsOf(events).filter((s) => s.status !== 'running')
    expect(steps.map((s) => s.tool)).toEqual(['canvas_batch'])
    expect(payloadOf(steps[0]!)).toEqual({
      ops: [
        {
          op: 'set_params',
          target: SHOT,
          params: {
            loras: [
              { name: 'Rain', url, scale: 0.9, pass: 'pass1' },
              { name: 'Rain', url, scale: 0.4, pass: 'pass2' },
            ],
          },
        },
      ],
    })
    expect(promptOf(fakeModels.main.doStreamCalls[0]!)).not.toContain(url)
    expect(events.at(-1)).toMatchObject({ reason: 'canvas_sync' })
  })

  it('加卡 + 连线合成一批交给浏览器落，停在 canvas_sync；落完那一跳补上新卡的句柄再接着跑', async () => {
    fakeModels.main = scriptedModel([
      toolTurn({
        id: 'e1',
        name: 'edit',
        input: {
          changes: [
            {
              op: 'add_card',
              ref: 'new1',
              type: 'image/character',
              name: '女主',
              text: 'a girl, full body',
            },
            {
              op: 'connect',
              from: 'new1',
              to: 'vid-16f1cb',
              port: 'reference',
            },
          ],
        },
      }),
    ])
    const hop1 = await run(canvasRequest([card(SHOT, '镜头1', 'video')]))
    const batch = stepsOf(hop1).filter(
      (step) => step.tool === 'canvas_batch' && step.status !== 'running',
    )
    expect(batch).toHaveLength(1)
    expect(
      (payloadOf(batch[0]!) as { ops: unknown[] }).ops.length,
    ).toBeGreaterThanOrEqual(2)
    expect(hop1.at(-1)).toMatchObject({
      type: 'stopped',
      reason: 'canvas_sync',
    })
    const transcript = relayOf(hop1)
    expect(transcript).toHaveLength(1)

    fakeModels.main = scriptedModel([textTurn('加好了。')])
    const hop2 = await run(
      canvasRequest(
        [card(SHOT, '镜头1', 'video'), card(NEW, '女主', 'image')],
        {
          priorSteps: [
            {
              tool: 'canvas_batch',
              status: 'done',
              summary: '加卡',
              thisTurn: true,
            },
          ],
          v3: { transcript },
        } as Partial<AssistantOperatorRequest>,
      ),
    )
    expect(hop2.at(-1)).toMatchObject({ type: 'done' })
    expect(rolesOf(0)).toEqual(['system', 'user', 'assistant', 'tool'])
    const sent = promptOf(fakeModels.main.doStreamCalls[0]!)
    expect(sent).toContain('Landed.')
    expect(sent).toContain('new1 → img-7bc235')
  })

  it('同一步里 edit 之后的 look / generate 不跑（板子还在落）', async () => {
    fakeModels.main = scriptedModel([
      toolTurn(
        {
          id: 'e1',
          name: 'edit',
          input: {
            changes: [{ op: 'set_card', card: 'vid-16f1cb', name: '开场' }],
          },
        },
        { id: 'g1', name: 'generate', input: { cards: ['vid-16f1cb'] } },
      ),
    ])
    const hop1 = await run(canvasRequest([card(SHOT, '镜头1', 'video')]))
    expect(hop1.find((event) => event.type === 'confirm')).toBeUndefined()
    expect(hop1.at(-1)).toMatchObject({ reason: 'canvas_sync' })
  })

  it('画布上没给卡的 generate 回一句要列卡', async () => {
    fakeModels.main = scriptedModel([
      toolTurn({ id: 'g1', name: 'generate', input: {} }),
      textTurn('好。'),
    ])
    await run(canvasRequest([card(SHOT, '镜头1', 'video')]))
    expect(promptOf(fakeModels.main.doStreamCalls[1]!)).toContain(
      'generate on the canvas needs cards',
    )
  })

  it('画布对话把创作者刚发的消息（CREATOR SAID）与 @ 引用一起送给模型，不漏发成空消息', async () => {
    const SUPERMARKET = 'text11111111-1111-4111-8111-111111111111'
    const FITTING = 'text22222222-2222-4222-8222-222222222222'
    fakeModels.main = scriptedModel([textTurn('我看过这两段了。')])
    await run(
      canvasRequest(
        [
          {
            id: SUPERMARKET,
            name: '超市丨',
            kind: 'text',
            subtype: 'script',
            text: '第一段剧本',
          },
          {
            id: FITTING,
            name: '试衣间丨',
            kind: 'text',
            subtype: 'script',
            text: '第二段剧本',
          },
        ] as unknown as ReturnType<typeof card>[],
        {
          messages: [
            { role: 'user', content: '前面聊过一句' },
            { role: 'assistant', content: '好的，收到。' },
            {
              role: 'user',
              content:
                '你看下 「超市丨」 和 「试衣间丨」 ，这两段的接续有点问题',
            },
          ],
          mentions: [
            {
              kind: 'text',
              id: SUPERMARKET,
              label: '超市丨',
              scope: 'canvas',
              nodeId: SUPERMARKET,
            },
            {
              kind: 'text',
              id: FITTING,
              label: '试衣间丨',
              scope: 'canvas',
              nodeId: FITTING,
            },
          ],
        },
      ),
    )
    const sent = promptOf(fakeModels.main.doStreamCalls[0]!)
    expect(sent).toContain(
      'CREATOR SAID: 你看下 「超市丨」 和 「试衣间丨」 ，这两段的接续有点问题',
    )
    expect(sent).toContain('「超市丨」')
    expect(sent).toContain('「试衣间丨」')
  })

  it('画布已有产出的参考音频卡（空台词）：板子标明不要生成，generate 拦截不弹确认卡', async () => {
    const AUDIO = 'audio33333333-3333-4333-8333-333333333333'
    fakeModels.main = scriptedModel([
      toolTurn({
        id: 'g1',
        name: 'generate',
        input: { cards: ['aud-333333'] },
      }),
      textTurn(
        '好的，这张音频卡已经有现成音频了，我直接连线用它，不重新生成。',
      ),
    ])
    const events = await run(
      canvasRequest([
        {
          id: AUDIO,
          name: '露希尔参考音',
          kind: 'audio',
          subtype: 'voice',
          model: 'fish-audio-s2-pro',
          hasOutput: true,
          text: '',
        } as unknown as ReturnType<typeof card>,
      ]),
    )
    expect(events.find((event) => event.type === 'confirm')).toBeUndefined()
    expect(promptOf(fakeModels.main.doStreamCalls[0]!)).toContain(
      'ready reference audio',
    )
    expect(promptOf(fakeModels.main.doStreamCalls[1]!)).toContain(
      'do NOT call generate on it',
    )
  })

  it('画布同一批 generate 同时传入已连作参考音频的音频卡与视频卡：拦掉音频卡重生成，只生成视频卡', async () => {
    const AUDIO = 'audio44444444-4444-4444-8444-444444444444'
    fakeModels.main = scriptedModel([
      toolTurn({
        id: 'g1',
        name: 'generate',
        input: { cards: ['aud-444444', 'vid-16f1cb'] },
      }),
    ])
    const events = await run(
      canvasRequest([
        {
          id: AUDIO,
          name: '露希尔参考音',
          kind: 'audio',
          subtype: 'voice',
          model: 'fish-audio-s2-pro',
          hasOutput: true,
          text: '参考台词原文',
        } as unknown as ReturnType<typeof card>,
        {
          id: SHOT,
          name: '露希尔丨',
          kind: 'video',
          subtype: 'shot',
          model: 'seedance-2-0',
          text: 'a girl in a store',
          inputs: [{ slot: 'voice', from: AUDIO, edgeId: 'e-voice' }],
        } as unknown as ReturnType<typeof card>,
      ]),
    )
    const confirm = events.find((event) => event.type === 'confirm')
    expect(confirm).toBeDefined()
    expect(confirm).toMatchObject({
      type: 'confirm',
      confirm: {
        kind: 'generate',
        request: {
          canvasNode: { id: SHOT, name: '露希尔丨' },
        },
      },
    })
    expect(
      (confirm as { confirm?: { request?: { canvasNodes?: unknown } } }).confirm
        ?.request?.canvasNodes,
    ).toBeUndefined()
  })

  it('画布空音频卡没有台词时调 generate：在服务端拦下，不落成必失败的音频生成', async () => {
    const AUDIO = 'audio55555555-5555-4555-8555-555555555555'
    fakeModels.main = scriptedModel([
      toolTurn({
        id: 'g1',
        name: 'generate',
        input: { cards: ['aud-555555'] },
      }),
      textTurn('这张音频卡还没有台词，不能直接生成。'),
    ])
    const events = await run(
      canvasRequest([
        {
          id: AUDIO,
          name: '新建配音',
          kind: 'audio',
          subtype: 'voice',
          model: 'fish-audio-s2-pro',
          hasOutput: false,
          text: '',
        } as unknown as ReturnType<typeof card>,
      ]),
    )
    expect(events.find((event) => event.type === 'confirm')).toBeUndefined()
    expect(promptOf(fakeModels.main.doStreamCalls[1]!)).toContain(
      'has no dialogue prompt',
    )
  })
})

describe('开台（第 9e 步）', () => {
  const openTags = { id: 'o1', name: 'open', input: { bench: 'tags' } }

  it('开到标签台：停在 bench_open 交接力条；到了那一跳，open 的结果是新台的板子，接着跑', async () => {
    fakeModels.main = scriptedModel([toolTurn(openTags)])
    const hop1 = await run(imageRequest('改成 NAI 标签再出一张'))
    expect(hop1.at(-1)).toMatchObject({
      type: 'stopped',
      reason: 'bench_open',
      open: { workspace: 'image-tags' },
    })
    const transcript = relayOf(hop1)
    expect(transcript).toHaveLength(1)

    fakeModels.main = scriptedModel([textTurn('到了，接着改。')])
    const hop2 = await run(
      imageRequest('改成 NAI 标签再出一张', {
        workspaceKey: 'image-tags',
        v3: { transcript },
      } as Partial<AssistantOperatorRequest>),
    )
    expect(hop2.at(-1)).toMatchObject({ type: 'done' })
    expect(rolesOf(0)).toEqual(['system', 'user', 'assistant', 'tool'])
    const sent = promptOf(fakeModels.main.doStreamCalls[0]!)
    expect(sent).toContain('Opened the tag bench')
    expect(sent).toContain('a girl in a garden')
  })

  it('浏览器没换过去（还在原台）：如实说没开成，⛔ 不当成到了', async () => {
    fakeModels.main = scriptedModel([toolTurn(openTags)])
    const transcript = relayOf(await run(imageRequest('改成 NAI 标签再出一张')))
    fakeModels.main = scriptedModel([textTurn('没开成。')])
    await run(
      imageRequest('改成 NAI 标签再出一张', {
        v3: { transcript },
      } as Partial<AssistantOperatorRequest>),
    )
    expect(promptOf(fakeModels.main.doStreamCalls[0]!)).toContain(
      'the tag bench did not open',
    )
  })

  it('同一步里 open 之后的调用不跑；已经在那个台上就直说，不白跳', async () => {
    fakeModels.main = scriptedModel([
      toolTurn(openTags, {
        id: 'call_1',
        name: 'edit',
        input: {
          changes: [
            {
              op: 'prompt',
              mode: 'edit',
              edits: [{ find: 'girl', replace: 'boy' }],
            },
          ],
        },
      }),
      // 第二跳不会来：第一跳停在 bench_open。
    ])
    const hop1 = await run(imageRequest('换台再改'))
    expect(stepsOf(hop1).some((step) => step.tool === 'set_prompt')).toBe(false)
    expect(hop1.at(-1)).toMatchObject({ reason: 'bench_open' })

    fakeModels.main = scriptedModel([
      toolTurn({ id: 'o2', name: 'open', input: { bench: 'image' } }),
      textTurn('就在这儿。'),
    ])
    const events = await run(imageRequest('打开图片台'))
    expect(events.at(-1)).toMatchObject({ type: 'done' })
    expect(promptOf(fakeModels.main.doStreamCalls[1]!)).toContain(
      'You are on the image bench already',
    )
  })
})
