/**
 * L2a 真库：账号的三件事 —— 注销、每日清理、导出我的数据。
 * 只假边界：Clerk 后台、R2 的真 I/O、语义索引的网络。核库里剩什么行、桶里剩什么文件、导出文件里有什么。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))
const clerk = vi.hoisted(() => ({
  /** clerkId → 登录邮箱；删掉 = Clerk 那边没有这个人了。 */
  users: new Map<string, string>(),
  deleteFails: false,
}))
vi.mock('@clerk/nextjs/server', () => {
  const find = (id: string) => {
    const email = clerk.users.get(id)
    if (!email) throw Object.assign(new Error('Not Found'), { status: 404 })
    return email
  }
  return {
    clerkClient: async () => ({
      users: {
        getUser: async (id: string) => ({
          primaryEmailAddress: { emailAddress: find(id) },
        }),
        deleteUser: async (id: string) => {
          find(id)
          if (clerk.deleteFails) {
            throw Object.assign(new Error('Clerk is down'), { status: 503 })
          }
          clerk.users.delete(id)
        },
      },
    }),
  }
})
vi.mock('@/services/storage/r2', async (importOriginal) =>
  (await import('@/test/int/fake-r2')).fakeR2Module(await importOriginal()),
)

import {
  ACCOUNT_EXPORT,
  closedAccountEmail,
  purgedAccountEmail,
} from '@/constants/account'
import { AI_ADAPTER_TYPES } from '@/constants/providers'
import {
  characterNamespace,
  SEMANTIC_SEARCH,
  userNamespace,
} from '@/constants/semantic-search'
import { db } from '@/lib/db'
import { exportAccountData, SECTIONS } from '@/services/account-export.service'
import {
  closeOwnAccount,
  purgeClosedAccounts,
} from '@/services/account.service'
import { storeByMeaning } from '@/services/semantic-search.service'
import { deleteR2Folder } from '@/services/storage/r2'
import { closeUserAccount } from '@/services/user.service'
import { fakeSemanticIndex } from '@/test/fake-semantic-index'
import { createTestUser, resetDatabase, seedAssistantKey } from '@/test/int/db'
import { fakeBucket } from '@/test/int/fake-r2'
import { seedGeneration } from '@/test/int/seed-generation'

const TWO_DAYS_MS = 2 * 24 * 60 * 60 * 1000

beforeEach(async () => {
  await resetDatabase()
  fakeBucket.reset()
  clerk.users.clear()
  clerk.deleteFails = false
  vi.stubEnv('VERCEL_ENV', 'production')
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

/** 每张按人存的表给这个人放一行，桶里每种目录放一个文件。 */
async function seedPerson(name: string) {
  const user = await createTestUser({ clerkId: `clerk_${name}` })
  clerk.users.set(user.clerkId, `${name}@Example.test`)
  const userId = user.id
  const owned = { userId }

  const work = await seedGeneration(userId, {
    isPublic: true,
    prompt: `${name} 的猫`,
    seed: BigInt('9007199254740993'),
    url: `https://cdn.test/generations/${userId}/image/work.png`,
    storageKey: `generations/${userId}/image/work.png`,
    recipe: { size: '1024x1024', apiKeyId: `key-of-${name}` },
    snapshot: { executionCallback: { runId: 'secret-run' } },
  })
  // 2026-03 以前的作品：对象键里没有用户 id，参数只有快照。
  await seedGeneration(userId, {
    storageKey: `generations/image/${name}-early.png`,
    snapshot: { size: '512x512', providerJobId: 'provider-internal-id' },
  })
  const job = (outputType: 'IMAGE' | 'MODEL_3D', adapterType: string) =>
    db.generationJob.create({
      data: {
        ...owned,
        outputType,
        adapterType,
        provider: adapterType,
        modelId: 'model',
        providerJobId: 'provider-internal-id',
      },
    })
  const imageJob = await job('IMAGE', AI_ADAPTER_TYPES.OPENAI)
  const modelJob = await job('MODEL_3D', AI_ADAPTER_TYPES.FAL)
  await db.executionOutbox.create({
    data: { generationJobId: imageJob.id, kind: 'dispatch', payload: {} },
  })
  await db.apiUsageLedger.create({
    data: {
      ...owned,
      generationId: work.id,
      generationJobId: imageJob.id,
      adapterType: AI_ADAPTER_TYPES.OPENAI,
      provider: 'openai',
      modelId: 'model',
      errorMessage: 'it said something about the prompt',
    },
  })
  await db.freeTierSlot.create({ data: { ...owned, date: '2026-12-23' } })

  const folder = await db.project.create({ data: { ...owned, name: '合集' } })
  await db.projectItem.create({
    data: { projectId: folder.id, generationId: work.id },
  })
  const canvas = await db.nodeWorkflowProject.create({
    data: { ...owned, name: '画布', state: { version: 4 } },
  })
  await db.extractedElement.create({
    data: {
      ...owned,
      sourceImageUrl: work.url,
      extractedUrl: 'https://cdn.test/cutout.png',
      extractedStorageKey: `generations/${userId}/image/cutout.png`,
      name: '耳朵',
      prompt: 'ears',
      provider: 'fal',
      modelId: 'sam',
    },
  })

  const card = await db.characterCard.create({
    data: {
      ...owned,
      name: '小雪',
      looks: { create: { label: '校服', isDefault: true } },
    },
  })
  const ofCard = { ...owned, characterCardId: card.id }
  await db.characterCardRevision.create({
    data: {
      ...ofCard,
      source: 'CHAT',
      fields: ['persona'],
      before: {},
      after: {},
    },
  })
  await db.characterJournal.create({ data: { ...ofCard, text: '今天下雨' } })
  const finding = await db.characterFinding.create({
    data: {
      ...ofCard,
      source: 'web',
      url: 'https://e.test',
      title: 't',
      note: 'n',
    },
  })
  const outing = await db.characterOuting.create({
    data: { ...ofCard, status: 'done', model: 'm', budgetPoints: 1 },
  })
  await db.characterSticker.create({
    data: {
      ...ofCard,
      storageKey: `characters/${userId}/sticker.png`,
      url: 'https://cdn.test/sticker.png',
      whenToUse: '开心',
    },
  })

  await db.voiceCard.create({
    data: { ...owned, name: '旁白', voiceId: 'fish-internal-id' },
  })
  const training = await db.loraTrainingJob.create({
    data: { ...owned, name: '小雪', triggerWord: 'xiaoxue' },
  })
  await db.loraAsset.create({
    data: {
      ...owned,
      name: '小雪',
      styleCode: `pv-${name}`,
      triggerWord: 'xiaoxue',
      loraUrl: `https://cdn.test/lora-weights/${userId}/a.safetensors`,
      storageKey: `lora-weights/${userId}/a.safetensors`,
      trainingJobId: training.id,
      isPublic: true,
    },
  })

  await db.recipe.create({
    data: { ...owned, compiledPrompt: 'a cat', modelId: 'm', provider: 'p' },
  })
  await db.promptTagStack.create({ data: { ...owned, positive: ['1girl'] } })
  await db.danbooruFavorite.create({
    data: { ...owned, kind: 'artist', name: 'someone', count: 1 },
  })
  const conversation = await db.assistantConversation.create({
    data: {
      ...owned,
      surface: 'HOME',
      messages: [{ role: 'user', content: '画一只猫' }],
      shares: { create: { tokenHash: `share-hash-of-${name}` } },
    },
  })
  await db.assistantTurnRecord.create({
    data: {
      ...owned,
      turnId: 'turn',
      hops: 1,
      outcome: 'done',
      workspaceKey: 'home',
      domain: 'image',
      adapterType: 'openai',
      modelId: 'm',
      systemPromptHash: 'hash',
      promptVersion: '1',
      input: {},
      transcript: ['per-turn work record'],
      sizeBytes: 1,
    },
  })
  await db.researchRun.create({
    data: {
      ...owned,
      surface: 'HOME',
      goal: 'g',
      query: 'q',
      status: 'done',
      grounded: true,
      evidence: [],
      perSource: [],
    },
  })
  const memory = (data: { projectId?: string; characterCardId?: string }) =>
    db.assistantMemory.create({
      data: {
        ...owned,
        scope: 'GLOBAL',
        kind: 'PREFERENCE',
        text: '喜欢暖色',
        ...data,
      },
    })
  const memories = [
    await memory({}),
    // 挂在画布下面的：画布一删它就跟着没了，索引里的那一份要先忘掉。
    await memory({ projectId: canvas.id }),
    await memory({ characterCardId: card.id }),
  ]
  await db.assistantPersona.create({ data: { ...owned, name: '阿土' } })
  await db.assistantSkill.create({
    data: { ...owned, name: '分镜', description: 'd', body: 'b' },
  })
  await db.projectRule.create({
    data: { ...owned, text: 'e.test', source: 'CREATOR', kind: 'SOURCE_DENY' },
  })
  await db.contextCard.create({
    data: { ...owned, kind: 'STYLE', name: '赛璐璐', summary: 's', body: 'b' },
  })
  await db.userCreativePreference.create({
    data: { ...owned, favoriteStyles: ['cel'] },
  })
  await seedAssistantKey(userId)
  const token = await db.mcpToken.create({
    data: {
      ...owned,
      name: 't',
      tokenHash: `token-hash-of-${name}`,
      last4: '0000',
    },
  })
  await db.mcpGenerationRequest.create({
    data: {
      ...owned,
      tokenId: token.id,
      kind: 'image',
      request: {},
      summary: '一张猫',
      expiresAt: new Date(),
    },
  })

  const files = [
    `generations/${userId}/image/work.png`,
    `generations/image/${name}-early.png`,
    `profiles/${userId}/avatar.png`,
    `characters/${userId}/sticker.png`,
    `lora-weights/${userId}/a.safetensors`,
    `lora-training/${userId}/1.png`,
    `audio-references/${userId}/voice.mp3`,
    `video-references/${userId}/clip.mp4`,
    `assistant-screens/${userId}/sheet.png`,
    `renders/${canvas.id}/cut.mp4`,
    `renders/drafts/${canvas.id}/draft.mp4`,
    `backups/node-workflow-v3/${canvas.id}/old.json`,
    `3d/${modelJob.id}/model.glb`,
    `image/previews/${imageJob.id}/1.png`,
  ]
  for (const key of files) fakeBucket.objects.set(key, Buffer.from('x'))

  return {
    user,
    work,
    folder,
    card,
    finding,
    outing,
    conversation,
    memories,
    files,
  }
}

/** 这个人在哪些表里还有行（表名 → 行数），看库里每张带 `userId` 的表。 */
async function rowsLeft(userId: string): Promise<Record<string, number>> {
  const tables = await db.$queryRaw<{ table_name: string }[]>`
    SELECT table_name FROM information_schema.columns
    WHERE table_schema = 'public' AND column_name = 'userId'
    ORDER BY table_name`
  const left: Record<string, number> = {}
  for (const { table_name } of tables) {
    const [row] = await db.$queryRawUnsafe<{ count: number }[]>(
      `SELECT count(*)::int AS count FROM "${table_name}" WHERE "userId" = $1`,
      userId,
    )
    if (row.count > 0) left[table_name] = row.count
  }
  return left
}

/** 注销，再把时间拨到两天前（清理只碰注销满一天的）。 */
async function closeTwoDaysAgo(user: { id: string; clerkId: string }) {
  await closeUserAccount(user.clerkId)
  await db.user.update({
    where: { id: user.id },
    data: { updatedAt: new Date(Date.now() - TWO_DAYS_MS) },
  })
}

const userRow = (id: string) => db.user.findUniqueOrThrow({ where: { id } })

describe('closeOwnAccount', () => {
  it('邮箱照着输对（不分大小写）：登录删掉、作品下线、分享的对话打不开', async () => {
    const me = await seedPerson('me')

    await closeOwnAccount(me.user.clerkId, ' ME@example.TEST ')

    expect(clerk.users.has(me.user.clerkId)).toBe(false)
    expect(await userRow(me.user.id)).toMatchObject({
      isDeleted: true,
      email: closedAccountEmail(me.user.id),
    })
    expect(
      await db.generation.count({
        where: { userId: me.user.id, isPublic: true },
      }),
    ).toBe(0)
    expect(await db.assistantConversationShare.count()).toBe(0)
  })

  it.each(['', 'preview'])(
    '不在正式站（VERCEL_ENV=%j）：不受理，Clerk 那边的登录也不删',
    async (vercelEnv) => {
      vi.stubEnv('VERCEL_ENV', vercelEnv)
      const me = await seedPerson('me')

      await expect(
        closeOwnAccount(me.user.clerkId, 'me@example.test'),
      ).rejects.toMatchObject({
        errorCode: 'ACCOUNT_CLOSE_UNAVAILABLE',
        httpStatus: 403,
      })

      expect(clerk.users.has(me.user.clerkId)).toBe(true)
      expect(await userRow(me.user.id)).toMatchObject({
        isDeleted: false,
        email: me.user.email,
      })
    },
  )

  it('邮箱对不上：什么都没动', async () => {
    const me = await seedPerson('me')

    await expect(
      closeOwnAccount(me.user.clerkId, 'someone@example.test'),
    ).rejects.toMatchObject({
      errorCode: 'ACCOUNT_EMAIL_MISMATCH',
      httpStatus: 400,
    })

    expect(clerk.users.has(me.user.clerkId)).toBe(true)
    expect((await userRow(me.user.id)).isDeleted).toBe(false)
  })

  it('Clerk 没删成：什么都没动，可以再来一次', async () => {
    const me = await seedPerson('me')
    clerk.deleteFails = true
    await expect(
      closeOwnAccount(me.user.clerkId, 'me@example.test'),
    ).rejects.toThrow('Clerk is down')
    expect((await userRow(me.user.id)).isDeleted).toBe(false)

    clerk.deleteFails = false
    await closeOwnAccount(me.user.clerkId, 'me@example.test')
    expect((await userRow(me.user.id)).isDeleted).toBe(true)
  })

  it('上一次断在中间、Clerk 那边已经没有这个人：接着收完', async () => {
    const me = await seedPerson('me')
    clerk.users.delete(me.user.clerkId)

    await closeOwnAccount(me.user.clerkId, 'me@example.test')

    expect((await userRow(me.user.id)).isDeleted).toBe(true)
  })
})

describe('purgeClosedAccounts', () => {
  it('⭐ 文件和每张表里的行都没了，只留空壳用户行和账目；别人的一样不少', async () => {
    const me = await seedPerson('me')
    const other = await seedPerson('other')
    await db.userLike.create({
      data: { userId: other.user.id, generationId: me.work.id },
    })
    await db.userLike.create({
      data: { userId: me.user.id, generationId: other.work.id },
    })
    await db.userFollow.createMany({
      data: [
        { followerId: me.user.id, followingId: other.user.id },
        { followerId: other.user.id, followingId: me.user.id },
      ],
    })
    // 种子得盖住每张带 userId 的表，下面「一行不剩」才算数。
    const seeded = await rowsLeft(me.user.id)
    const tables = await db.$queryRaw<{ table_name: string }[]>`
      SELECT table_name FROM information_schema.columns
      WHERE table_schema = 'public' AND column_name = 'userId'`
    expect(Object.keys(seeded).sort()).toEqual(
      tables.map((table) => table.table_name).sort(),
    )
    const othersBefore = await rowsLeft(other.user.id)

    await closeTwoDaysAgo(me.user)
    expect(await purgeClosedAccounts()).toEqual({
      purged: 1,
      failed: 0,
      remaining: 0,
    })

    expect(await rowsLeft(me.user.id)).toEqual({ ApiUsageLedger: 1 })
    expect(
      await db.apiUsageLedger.findFirstOrThrow({
        where: { userId: me.user.id },
      }),
    ).toMatchObject({ errorMessage: null, generationId: null })
    expect(await userRow(me.user.id)).toMatchObject({
      email: purgedAccountEmail(me.user.id),
      isDeleted: true,
      username: null,
      displayName: null,
    })
    expect(await db.userFollow.count()).toBe(0)

    expect([...fakeBucket.objects.keys()].sort()).toEqual(
      [...other.files].sort(),
    )
    // 少的只有「给我的作品点的那个赞」。
    expect(await rowsLeft(other.user.id)).toEqual({
      ...othersBefore,
      UserLike: undefined,
    })
  })

  it('本月平台出钱的任务：内容删掉、行留空壳，全站额度不跟着注销变回来；过了月再删', async () => {
    const me = await seedPerson('me')
    const LONG_AGO = new Date(Date.UTC(2020, 0, 15))
    const runnerJob = (createdAt: Date) =>
      db.generationJob.create({
        data: {
          userId: me.user.id,
          outputType: 'IMAGE',
          adapterType: AI_ADAPTER_TYPES.RUNNER,
          provider: 'runner',
          modelId: 'model',
          status: 'RUNNING',
          prompt: 'me 的猫',
          providerJobId: 'provider-internal-id',
          providerFailure: { raw: 'it said something about the prompt' },
          createdAt,
          executionOutboxes: {
            create: { kind: 'dispatch', payload: { prompt: 'me 的猫' } },
          },
        },
      })
    const thisMonth = await runnerJob(new Date())
    await runnerJob(LONG_AGO)
    const mine = { where: { userId: me.user.id } }

    await closeTwoDaysAgo(me.user)
    await purgeClosedAccounts()

    // 月额度数的就是这一行（adapterType + createdAt），别的都清了。
    expect(await db.generationJob.findMany(mine)).toMatchObject([
      {
        id: thisMonth.id,
        adapterType: AI_ADAPTER_TYPES.RUNNER,
        createdAt: thisMonth.createdAt,
        status: 'CANCELLED',
        prompt: null,
        providerJobId: null,
        providerFailure: null,
      },
    ])
    expect(
      await db.executionOutbox.count({ where: { generationJob: mine.where } }),
    ).toBe(0)

    await db.generationJob.update({
      where: { id: thisMonth.id },
      data: { createdAt: LONG_AGO },
    })
    await purgeClosedAccounts()

    expect(await db.generationJob.count(mine)).toBe(0)
  })

  it('语义索引里也忘掉：全局、画布、角色的记忆，见闻和出门小结', async () => {
    const index = fakeSemanticIndex()
    const me = await seedPerson('me')
    const card = characterNamespace(me.card.id)
    const { KINDS } = SEMANTIC_SEARCH
    const [global, onCanvas, ofCard] = me.memories
    const item = (kind: string, id: string) => ({
      kind: kind as (typeof KINDS)[keyof typeof KINDS],
      key: id,
      text: 'x',
    })
    await storeByMeaning(
      [global, onCanvas].map((row) => item(KINDS.ASSISTANT_MEMORY, row.id)),
      userNamespace(me.user.id),
    )
    await storeByMeaning(
      [
        item(KINDS.ASSISTANT_MEMORY, ofCard.id),
        item(KINDS.CHARACTER_FINDING, me.finding.id),
        item(KINDS.CHARACTER_OUTING_DIGEST, me.outing.id),
      ],
      card,
    )
    expect(Object.keys(index.entries(card))).toHaveLength(3)

    await closeTwoDaysAgo(me.user)
    await purgeClosedAccounts()

    expect(index.entries(card)).toEqual({})
    expect(index.entries(userNamespace(me.user.id))).toEqual({})
  })

  it('没注销的、注销不满一天的、已经清过的，都不碰', async () => {
    const active = await seedPerson('active')
    const fresh = await seedPerson('fresh')
    await closeUserAccount(fresh.user.clerkId)

    expect(await purgeClosedAccounts()).toEqual({
      purged: 0,
      failed: 0,
      remaining: 0,
    })
    expect(fakeBucket.objects.size).toBe(
      active.files.length + fresh.files.length,
    )
    expect(await db.generation.count()).toBe(4)
  })

  it('轮到它时已经不是「等着删」：放过，一样都不删', async () => {
    const first = await seedPerson('first')
    const second = await seedPerson('second')
    await closeTwoDaysAgo(first.user)
    await closeTwoDaysAgo(second.user)
    // 先注销的先清：删 first 的第一个目录时，second 的行被改回了正常。
    vi.mocked(deleteR2Folder).mockImplementationOnce(async (prefix) => {
      await db.user.update({
        where: { id: second.user.id },
        data: { isDeleted: false, email: 'second@example.test' },
      })
      for (const key of [...fakeBucket.objects.keys()]) {
        if (key.startsWith(prefix)) fakeBucket.objects.delete(key)
      }
      return true
    })

    expect(await purgeClosedAccounts()).toEqual({
      purged: 1,
      failed: 0,
      remaining: 0,
    })
    expect(
      await db.generation.count({ where: { userId: second.user.id } }),
    ).toBe(2)
    expect(fakeBucket.objects.size).toBe(second.files.length)
  })

  it('一个人的文件删不掉：他的行都留着等下一次，别人照清；下一次就清掉', async () => {
    const stuck = await seedPerson('stuck')
    const next = await seedPerson('next')
    await closeTwoDaysAgo(stuck.user)
    await closeTwoDaysAgo(next.user)
    // 先注销的先清，所以第一次删目录是 stuck 的。
    vi.mocked(deleteR2Folder).mockRejectedValueOnce(new Error('R2 is down'))

    expect(await purgeClosedAccounts()).toEqual({
      purged: 1,
      failed: 1,
      remaining: 1,
    })
    expect(await userRow(stuck.user.id)).toMatchObject({
      email: closedAccountEmail(stuck.user.id),
    })
    expect(
      await db.generation.count({ where: { userId: stuck.user.id } }),
    ).toBe(2)

    expect(await purgeClosedAccounts()).toEqual({
      purged: 1,
      failed: 0,
      remaining: 0,
    })
    expect(await rowsLeft(stuck.user.id)).toEqual({ ApiUsageLedger: 1 })
    expect(fakeBucket.objects.size).toBe(0)
  })

  it('时间不够就停，报出还剩几个', async () => {
    const me = await seedPerson('me')
    await closeTwoDaysAgo(me.user)

    expect(await purgeClosedAccounts({ budgetMs: 0 })).toEqual({
      purged: 0,
      failed: 0,
      remaining: 1,
    })
    expect(fakeBucket.objects.size).toBe(me.files.length)
  })

  it('迟到的重复注销通知：清过的号不会变回「等着删」', async () => {
    const me = await seedPerson('me')
    await closeTwoDaysAgo(me.user)
    await purgeClosedAccounts()

    await closeUserAccount(me.user.clerkId)

    expect((await userRow(me.user.id)).email).toBe(
      purgedAccountEmail(me.user.id),
    )
  })
})

describe('exportAccountData', () => {
  async function exported(clerkId: string) {
    const { body } = await exportAccountData(clerkId)
    const text = await new Response(body).text()
    return {
      text,
      data: JSON.parse(text) as Record<string, Record<string, unknown>[]> & {
        profile: Record<string, unknown>
      },
    }
  }

  it('⭐ 每一节都有自己的东西；钥匙、令牌、存储路径、服务商编号、助手工作过程不在里面', async () => {
    const me = await seedPerson('me')
    const other = await seedPerson('other')
    await db.userLike.create({
      data: { userId: me.user.id, generationId: other.work.id },
    })
    await db.userFollow.create({
      data: { followerId: me.user.id, followingId: other.user.id },
    })
    const key = await db.userApiKey.findFirstOrThrow({
      where: { userId: me.user.id },
    })

    const { text, data } = await exported(me.user.clerkId)

    expect(data.profile).toMatchObject({
      email: me.user.email,
      username: me.user.username,
      assistantPersona: { name: '阿土' },
      promptTagStack: { positive: ['1girl'] },
    })
    for (const section of Object.keys(SECTIONS)) {
      expect(data[section], section).not.toHaveLength(0)
    }
    expect(data.works).toHaveLength(2)
    expect(data.works.find((work) => work.id === me.work.id)).toMatchObject({
      prompt: 'me 的猫',
      url: me.work.url,
      isPublic: true,
      seed: '9007199254740993',
      settings: { size: '1024x1024' },
      folders: [{ projectId: me.folder.id }],
    })
    expect(data.works.find((work) => work.id !== me.work.id)).toMatchObject({
      settings: { size: '512x512' },
    })
    expect(data.following).toMatchObject([
      { following: { username: other.user.username } },
    ])

    for (const secret of [
      key.encryptedKey,
      'key-of-me',
      'token-hash-of-me',
      'share-hash-of-me',
      'provider-internal-id',
      'fish-internal-id',
      'secret-run',
      'per-turn work record',
      'storageKey',
      `generations/image/me-early.png`,
      'other 的猫',
    ]) {
      expect(text, secret).not.toContain(secret)
    }
  })

  it('一页装不下：接着往后翻，一条不漏、不重', async () => {
    const me = await createTestUser()
    const count = ACCOUNT_EXPORT.PAGE_SIZE * 2 + 1
    await db.assistantMemory.createMany({
      data: Array.from({ length: count }, (_, index) => ({
        userId: me.id,
        scope: 'GLOBAL' as const,
        kind: 'FACT' as const,
        text: `memory ${index}`,
      })),
    })

    const { data } = await exported(me.clerkId)

    expect(new Set(data.memories.map((memory) => memory.text)).size).toBe(count)
    expect(data.memories).toHaveLength(count)
    expect(data.works).toEqual([])
  })

  it('读到一半库出错：流断掉，⛔ 给一个看着完整的文件', async () => {
    const me = await createTestUser()
    const read = vi
      .spyOn(SECTIONS.usage, 'read')
      .mockRejectedValue(new Error('connection lost'))

    const { body } = await exportAccountData(me.clerkId)

    await expect(new Response(body).text()).rejects.toThrow('connection lost')
    read.mockRestore()
  })
})
