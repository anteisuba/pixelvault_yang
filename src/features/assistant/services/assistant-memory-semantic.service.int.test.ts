/**
 * L2a 真库（方案 B 切片 3）：AssistantMemory 的 Vectorize 同步、三段融合注入、
 * 创作态审美/经验过滤与混合翻记忆（fakeSemanticIndex 只在网络边界假掉）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))

import {
  ASSISTANT_MEMORY_KIND_IDS,
  ASSISTANT_MEMORY_SCOPE_IDS,
} from '@/constants/assistant-memory'
import { characterNamespace, userNamespace } from '@/constants/semantic-search'
import { db } from '@/lib/db'
import { fakeSemanticIndex } from '@/test/fake-semantic-index'
import { createTestCard } from '@/test/int/cards'
import { createTestUser, resetDatabase } from '@/test/int/db'

import {
  addAssistantRuleMemory,
  createCharacterMemory,
  deleteAssistantMemory,
  listNextAssistantMemoriesForPrompt,
  searchAssistantMemories,
} from './assistant-memory.service'

let me: Awaited<ReturnType<typeof createTestUser>>
let card: Awaited<ReturnType<typeof createTestCard>>
let index: ReturnType<typeof fakeSemanticIndex>

beforeEach(async () => {
  await resetDatabase()
  me = await createTestUser()
  card = await createTestCard(me.id, { name: '铃' })
  index = fakeSemanticIndex()
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

async function flushMicrotasks() {
  await new Promise((resolve) => setTimeout(resolve, 20))
}

describe('助手记忆语义召回与创作态过滤（方案 B 切片 3，真库）', () => {
  it('写入角色记忆进 card-<id>，写入全局记忆进 user-<id>；删除时同步清向量', async () => {
    const charMem = await createCharacterMemory(
      me.id,
      card.id,
      '养了一只叫土豆的橘猫',
    )
    const { memory: globalMem } = await addAssistantRuleMemory(me.id, {
      scope: ASSISTANT_MEMORY_SCOPE_IDS.global,
      kind: ASSISTANT_MEMORY_KIND_IDS.fact,
      text: '平时在东京做独立动画',
    })
    await flushMicrotasks()

    expect(index.entries(characterNamespace(card.id))[charMem.id]).toBe(
      '养了一只叫土豆的橘猫',
    )
    expect(index.entries(userNamespace(me.id))[globalMem.id]).toBe(
      '平时在东京做独立动画',
    )

    await deleteAssistantMemory(me.id, charMem.id)
    await flushMicrotasks()
    expect(
      index.entries(characterNamespace(card.id))[charMem.id],
    ).toBeUndefined()
  })

  it('三段注入：旧的高相关记忆被语义捞起；纯角色聊天态（craft=false）过滤审美/经验，创作态保留', async () => {
    const oldCat = await db.assistantMemory.create({
      data: {
        userId: me.id,
        scope: 'CARDS',
        kind: 'FACT',
        source: 'ASSISTANT',
        characterCardId: card.id,
        text: '养了一只叫土豆的橘猫',
        updatedAt: new Date('2026-09-01T00:00:00.000Z'),
      },
    })
    const pinnedMem = await db.assistantMemory.create({
      data: {
        userId: me.id,
        scope: 'CARDS',
        kind: 'RULE',
        source: 'CREATOR',
        characterCardId: card.id,
        pinned: true,
        text: '别剧透最新话',
        updatedAt: new Date('2026-09-02T00:00:00.000Z'),
      },
    })
    const tasteMem = await db.assistantMemory.create({
      data: {
        userId: me.id,
        scope: 'GLOBAL',
        kind: 'PREFERENCE',
        source: 'ASSISTANT',
        text: '审美：偏好柔和逆光和低饱和皮肤',
        updatedAt: new Date('2026-11-30T10:00:00.000Z'),
      },
    })
    const lessonMem = await db.assistantMemory.create({
      data: {
        userId: me.id,
        scope: 'GLOBAL',
        kind: 'FACT',
        source: 'ASSISTANT',
        text: '经验：改发色时同时降参考图强度',
        updatedAt: new Date('2026-11-30T11:00:00.000Z'),
      },
    })
    const generalGlobal = await db.assistantMemory.create({
      data: {
        userId: me.id,
        scope: 'GLOBAL',
        kind: 'FACT',
        source: 'ASSISTANT',
        text: '喜欢喝无糖乌龙茶',
        updatedAt: new Date('2026-11-30T12:00:00.000Z'),
      },
    })
    // 填几条更新的角色记忆把 oldCat 挤出前 4 名近期位。
    for (let i = 1; i <= 5; i += 1) {
      await db.assistantMemory.create({
        data: {
          userId: me.id,
          scope: 'CARDS',
          kind: 'FACT',
          source: 'ASSISTANT',
          characterCardId: card.id,
          text: `近期日常 ${i}`,
          updatedAt: new Date(`2026-11-2${i}T00:00:00.000Z`),
        },
      })
    }

    index.answer([oldCat.id])

    const chatMems = await listNextAssistantMemoriesForPrompt(me.id, {
      characterCardId: card.id,
      query: '猫咪今天又拆家了',
      craft: false,
      limit: 5,
    })
    const chatIds = chatMems.map((m) => m.id)
    expect(chatIds).toContain(pinnedMem.id)
    expect(chatIds).toContain(oldCat.id)
    expect(chatIds).toContain(generalGlobal.id)
    expect(chatIds).not.toContain(tasteMem.id)
    expect(chatIds).not.toContain(lessonMem.id)

    const craftMems = await listNextAssistantMemoriesForPrompt(me.id, {
      characterCardId: card.id,
      query: '修一下这张图的发色',
      craft: true,
      limit: 6,
    })
    const craftIds = craftMems.map((m) => m.id)
    expect(craftIds).toContain(tasteMem.id)
    expect(craftIds).toContain(lessonMem.id)
  })

  it('find(memories) 融合字面与语义命中，且严格按归属与活跃态回表校验', async () => {
    const other = await createTestUser()
    const myCat = await db.assistantMemory.create({
      data: {
        userId: me.id,
        scope: 'CARDS',
        kind: 'FACT',
        source: 'ASSISTANT',
        characterCardId: card.id,
        text: '养了一只叫土豆的橘猫',
      },
    })
    const sleeping = await db.assistantMemory.create({
      data: {
        userId: me.id,
        scope: 'CARDS',
        kind: 'FACT',
        source: 'ASSISTANT',
        characterCardId: card.id,
        text: '已经沉睡的猫咪记忆',
        dormantAt: new Date('2026-10-01T00:00:00.000Z'),
      },
    })
    const othersMem = await db.assistantMemory.create({
      data: {
        userId: other.id,
        scope: 'GLOBAL',
        kind: 'FACT',
        source: 'ASSISTANT',
        text: '别人的猫咪',
      },
    })

    // 字面搜「宠物」不命中「橘猫」，靠 Vectorize 补召回来；沉睡与别人的都被回表拦掉。
    index.answer([othersMem.id, sleeping.id, myCat.id])
    const found = await searchAssistantMemories(me.id, {
      scope: ASSISTANT_MEMORY_SCOPE_IDS.cards,
      characterCardId: card.id,
      query: '宠物',
    })
    expect(found.map((m) => m.id)).toEqual([myCat.id])
  })
})
