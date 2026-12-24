import 'server-only'

import { createHash, randomBytes } from 'node:crypto'

import { Prisma, type AssistantSurface } from '@/lib/generated/prisma/client'

import { deriveAssistantConversationTitle } from '@/lib/assistant-conversation-title'
import { sameConversationContent } from '@/features/assistant/conversation-content'
import { scheduleAssistantConversationTitle } from '@/features/assistant/services/assistant-conversation-title.service'
import {
  assistantWorkspaceFromKey,
  assistantWorkspaceKeyOfRow,
  assistantWorkspaceSurface,
} from '@/lib/assistant-workspace'
import { db } from '@/lib/db'
import { ApiRequestError } from '@/lib/errors'
import { ensureUser } from '@/services/user.service'
import { ASSISTANT_ROUND_SUMMARY_LIMITS } from '@/constants/assistant-operator'
import { CARD_EXTENSIONS } from '@/constants/cards/character-card'
import { logger } from '@/lib/logger'
import {
  ASSISTANT_CONVERSATION_LIMITS,
  AssistantConversationMessageSchema,
  AssistantConversationRoundSchema,
  type AssistantConversationDetail,
  type AssistantConversationRoundStored,
  type AssistantConversationMessageStored,
  type AssistantConversationPage,
  type AssistantConversationRecord,
  type AssistantConversationSummary,
  type AssistantConversationShare,
  ASSISTANT_SURFACE_IDS,
  type AssistantSurfaceId,
  SharedAssistantConversationMessageSchema,
  type SharedAssistantConversationRecord,
  type ListAssistantConversationsQuery,
  type GetAssistantConversationQuery,
  type UpsertAssistantConversationRequest,
} from '@/types/assistant-conversation'

const ASSISTANT_SHARE_TTL_MS = 30 * 24 * 60 * 60 * 1000

export async function assertAssistantWorkspaceAccess(
  userId: string,
  workspaceKey: string,
): Promise<{
  workspaceKey: string
  surface: AssistantSurfaceId
  projectId: string | null
}> {
  const workspace = assistantWorkspaceFromKey(workspaceKey)
  if (!workspace) {
    throw new ApiRequestError(
      'ASSISTANT_WORKSPACE_INVALID',
      400,
      'errors.assistantConversation.notFound',
      'Invalid assistant workspace',
    )
  }
  const projectId = workspace.projectId ?? null
  if (projectId) {
    const project = await db.nodeWorkflowProject.findFirst({
      where: { id: projectId, userId, isDeleted: false },
      select: { id: true },
    })
    if (!project) {
      throw new ApiRequestError(
        'ASSISTANT_WORKSPACE_NOT_FOUND',
        404,
        'errors.assistantConversation.notFound',
        'Assistant workspace not found',
      )
    }
  }
  return {
    workspaceKey,
    surface: assistantWorkspaceSurface(workspace.workspace),
    projectId,
  }
}

/**
 * 归他的那一行的 id；`lock` 时顺手锁行（结账那条事务用）。
 *
 * ⭐ 会话不按台分（第 9d 步，owner 10-23）：一段对话可以从图片台聊到视频台、画布，
 *   所以只认「是不是他的」，⛔ 不再按工作区圈。工作区本身归不归他（画布项目）仍由
 *   `assertAssistantWorkspaceAccess` 按这一轮所在的台核。
 */
export async function findOwnConversation(
  client: Pick<Prisma.TransactionClient, '$queryRaw'>,
  args: { id: string; userId: string; lock?: boolean },
): Promise<string | null> {
  const rows = await client.$queryRaw<{ id: string }[]>(Prisma.sql`
    SELECT "id" FROM "AssistantConversation"
    WHERE "id" = ${args.id} AND "userId" = ${args.userId}
    ${args.lock ? Prisma.sql`FOR UPDATE` : Prisma.empty}
  `)
  return rows[0]?.id ?? null
}

export async function assertAssistantConversationWorkspaceAccess(
  userId: string,
  conversationId: string,
  workspaceKey: string,
): Promise<void> {
  await assertAssistantWorkspaceAccess(userId, workspaceKey)
  const id = await findOwnConversation(db, { id: conversationId, userId })
  if (!id) {
    throw new ApiRequestError(
      'ASSISTANT_CONVERSATION_NOT_FOUND',
      404,
      'errors.assistantConversation.notFound',
      'Conversation not found',
    )
  }
}

async function resolveConversationWorkspace(
  userId: string,
  input: {
    workspaceKey: string
    surface?: AssistantSurfaceId
    projectId?: string | null
  },
) {
  const workspace = await assertAssistantWorkspaceAccess(
    userId,
    input.workspaceKey,
  )
  if (
    (input.surface !== undefined && input.surface !== workspace.surface) ||
    (input.projectId !== undefined && input.projectId !== workspace.projectId)
  ) {
    throw new ApiRequestError(
      'ASSISTANT_WORKSPACE_MISMATCH',
      400,
      'errors.assistantConversation.notFound',
      'Assistant workspace does not match its surface or project',
    )
  }
  return workspace
}

function hashShareToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex')
}

/**
 * 新建会话时派生的那个标题。
 *
 * ⚠ 规则整条住在 `lib/assistant-conversation-title.ts`（owner 2026-09-20 真机
 * 第 4 条）：先剥参考图提及、再取首句、最后按视觉宽度封顶。⛔ 这里不再自己
 * 按 `titleMaxLength` 切 —— 那一版把「@图1 @图2 @图3 这几张图的画风…」原样存了
 * 进去。⚠ 面板那两处（头部胶囊 · 历史行）渲染时走的是**同一个函数**，所以
 * 存量行不需要迁移。
 */
function titleFromMessages(
  messages: AssistantConversationMessageStored[],
): string | null {
  const firstUser = messages.find((message) => message.role === 'user')
  return deriveAssistantConversationTitle(firstUser?.content)
}

function sanitizeMessages(
  messages: AssistantConversationMessageStored[],
): AssistantConversationMessageStored[] {
  return messages
    .map((message) => {
      const parsed = AssistantConversationMessageSchema.safeParse(message)
      if (!parsed.success) return null
      // Strip accidental data-url / base64 bodies from persistence.
      if (parsed.data.content.startsWith('data:')) return null
      return parsed.data
    })
    .filter((message): message is AssistantConversationMessageStored =>
      Boolean(message),
    )
    .slice(-ASSISTANT_CONVERSATION_LIMITS.maxMessages)
}

/**
 * 结论记录那一列（§7.2）。
 *
 * ⚠ **逐条 safeParse，坏的那条丢掉**，⛔ 不整列作废 —— 判据与消息上的 `operator`
 * 那一格逐字同源：少一条结账记录是小事，整段会话读不出来是大事。
 * ⚠ 只留最近 `maxRoundsPerConversation` 条：更旧的那些没有任何读者（注入只带
 * 最近 8 轮，§7.6），留着只会让每次读写会话都拖着它们走。
 */
function sanitizeRounds(rounds: unknown): AssistantConversationRoundStored[] {
  if (!Array.isArray(rounds)) return []
  return rounds
    .map((round) => {
      const parsed = AssistantConversationRoundSchema.safeParse(round)
      return parsed.success ? parsed.data : null
    })
    .filter((round): round is AssistantConversationRoundStored =>
      Boolean(round),
    )
    .slice(-ASSISTANT_ROUND_SUMMARY_LIMITS.maxRoundsPerConversation)
}

/**
 * 保存时把工作区盖在首条消息上（只图片台需要，见 `conversationScopeSql`）。
 * ⚠ 盖在**截断之后**的首条上：会话超长被从头截掉时，戳跟着新的首条走；其余消息
 * 一律不带，⛔ 不让这个标记在每条消息上各存一份。
 */
function stampWorkspace(
  messages: AssistantConversationMessageStored[],
  workspace: { workspaceKey: string; surface: AssistantSurfaceId },
): AssistantConversationMessageStored[] {
  if (workspace.surface !== ASSISTANT_SURFACE_IDS.imageStudio) return messages
  return messages.map((message, index) => {
    const { workspaceKey: _previous, ...rest } = message
    void _previous
    return index === 0
      ? { ...rest, workspaceKey: workspace.workspaceKey }
      : rest
  })
}

/**
 * 聊天会话的戳（附录L）：盖在首条消息上，别的消息上的一律去掉。⛔ 不信消息里自带的那一格 ——
 * 只认保存请求顶上的 `chatCharacterId`。
 */
function stampChatCharacter(
  messages: AssistantConversationMessageStored[],
  chatCharacterId: string | undefined,
): AssistantConversationMessageStored[] {
  return messages.map((message, index) => {
    const { chatCharacterId: _previous, ...rest } = message
    void _previous
    return index === 0 && chatCharacterId ? { ...rest, chatCharacterId } : rest
  })
}

function toRecord(row: {
  id: string
  surface: AssistantSurface
  projectId: string | null
  title: string | null
  messages: Prisma.JsonValue
  rounds?: Prisma.JsonValue
  createdAt: Date
  updatedAt: Date
}): AssistantConversationRecord {
  const messages = Array.isArray(row.messages)
    ? sanitizeMessages(row.messages as AssistantConversationMessageStored[])
    : []
  const workspaceKey = assistantWorkspaceKeyOfRow({
    surface: row.surface as AssistantSurfaceId,
    projectId: row.projectId,
    stamp: messages[0]?.workspaceKey,
  })

  return {
    id: row.id,
    workspaceKey,
    surface: row.surface as AssistantSurfaceId,
    projectId: row.projectId,
    title: row.title,
    chatCharacterId: messages[0]?.chatCharacterId ?? null,
    messages,
    rounds: sanitizeRounds(row.rounds),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

export async function upsertAssistantConversation(
  clerkId: string,
  input: UpsertAssistantConversationRequest,
): Promise<AssistantConversationRecord> {
  const user = await ensureUser(clerkId)
  const workspace = await resolveConversationWorkspace(user.id, input)
  const sanitized = sanitizeMessages(input.messages)

  if (input.id) {
    const existing = await db.assistantConversation.findFirst({
      where: { id: input.id, userId: user.id },
      select: {
        id: true,
        surface: true,
        projectId: true,
        messages: true,
        updatedAt: true,
      },
    })
    if (!existing) {
      throw new ApiRequestError(
        'ASSISTANT_CONVERSATION_NOT_FOUND',
        404,
        'errors.assistantConversation.notFound',
        'Conversation not found',
      )
    }
    /**
     * ⭐ 戳照这一行**起始**的那个台盖（第 9d 步）：对话后来聊到别的台，⛔ 不改它归哪儿 ——
     *   历史下拉上「从哪儿开始的」读的就是它；中途去过哪些台记在 `domainMark` 里。
     */
    const home = {
      surface: existing.surface as AssistantSurfaceId,
      workspaceKey:
        assistantWorkspaceKeyOfRow({
          surface: existing.surface as AssistantSurfaceId,
          projectId: existing.projectId,
          stamp: Array.isArray(existing.messages)
            ? (existing.messages[0] as { workspaceKey?: unknown } | undefined)
                ?.workspaceKey
            : undefined,
        }) ?? workspace.workspaceKey,
    }
    const stamp = (messages: AssistantConversationMessageStored[]) =>
      stampChatCharacter(stampWorkspace(messages, home), input.chatCharacterId)
    const messages = stamp(sanitized)
    const stored = stamp(
      Array.isArray(existing.messages)
        ? sanitizeMessages(
            existing.messages as AssistantConversationMessageStored[],
          )
        : [],
    )
    const updated = await db.assistantConversation.update({
      where: { id: existing.id, userId: user.id },
      data: {
        messages: messages as unknown as Prisma.InputJsonValue,
        // 只换了台：换台细线照存，日期写回原来那个（不写 = `@updatedAt` 改成现在，这段跳到最上面）。
        ...(sameConversationContent(stored, messages)
          ? { updatedAt: existing.updatedAt }
          : {}),
      },
    })
    return toRecord(updated)
  }

  const messages = stampChatCharacter(
    stampWorkspace(sanitized, workspace),
    input.chatCharacterId,
  )
  const title = titleFromMessages(messages)

  const created = await db.assistantConversation.create({
    data: {
      userId: user.id,
      surface: workspace.surface,
      projectId: workspace.projectId,
      title,
      messages: messages as unknown as Prisma.InputJsonValue,
    },
  })
  // 先挂截第一句的那一版，后台再按内容起一个（owner 2026-10-27「AI 自动起标题」）。
  scheduleAssistantConversationTitle({
    userId: user.id,
    conversationId: created.id,
    autoTitle: title,
    messages,
  })
  return toRecord(created)
}

/** 卡上「你在她故事里是谁」那一格的键 —— 常量写进 SQL 字面量，⛔ 不是用户输入。 */
const CHAT_USER_ROLE_KEY_SQL = Prisma.raw(
  `'${CARD_EXTENSIONS.KEYS.chatUserRole}'`,
)

/** 和谁聊：首条消息上的戳，名字读角色卡（卡删了就读不到）。 */
const CHAT_CHARACTER_COLUMNS_SQL = Prisma.sql`
  "messages"->0->>'chatCharacterId' AS "chatCharacterId",
  (
    SELECT card."name" FROM "CharacterCard" card
    WHERE card."id" = "AssistantConversation"."messages"->0->>'chatCharacterId'
      AND card."userId" = "AssistantConversation"."userId"
      AND card."isDeleted" = false
  ) AS "chatCharacterName",
  (
    SELECT card."extensions"->>${CHAT_USER_ROLE_KEY_SQL} FROM "CharacterCard" card
    WHERE card."id" = "AssistantConversation"."messages"->0->>'chatCharacterId'
      AND card."userId" = "AssistantConversation"."userId"
      AND card."isDeleted" = false
  ) AS "chatCharacterRole"`

interface ChatCharacterColumns {
  chatCharacterId: string | null
  chatCharacterName: string | null
  chatCharacterRole: string | null
}

/** 卡读不到名字 = 当工作会话。 */
function toChatCharacter(
  row: ChatCharacterColumns,
): AssistantConversationDetail['chatCharacter'] {
  return row.chatCharacterId && row.chatCharacterName
    ? {
        id: row.chatCharacterId,
        name: row.chatCharacterName,
        userRole: row.chatCharacterRole?.trim() ?? '',
      }
    : null
}

export async function listAssistantConversations(
  clerkId: string,
  args: ListAssistantConversationsQuery,
): Promise<AssistantConversationPage> {
  const user = await ensureUser(clerkId)
  const limit = args.limit ?? 20
  const operatorPayload = Prisma.sql`COALESCE("messages"->0->'operator' <> 'null'::jsonb, false)`
  // `%` `_` `\` 是 LIKE 的通配符：照字面搜。
  const titleLike = args.q && `%${args.q.replace(/[\\%_]/g, '\\$&')}%`
  const rows = await db.$queryRaw<
    (Omit<
      AssistantConversationSummary,
      'updatedAt' | 'workspaceKey' | 'chatCharacter'
    > &
      ChatCharacterColumns & {
        updatedAt: Date
        stamp: unknown
      })[]
  >(Prisma.sql`
    SELECT "id", "surface", "projectId", "title", "updatedAt", "bench",
      "messages"->0->>'workspaceKey' AS "stamp",
      CASE WHEN jsonb_typeof("messages") = 'array' THEN jsonb_array_length("messages") ELSE 0 END AS "messageCount",
      ${operatorPayload} AS "operatorThread",
      ${CHAT_CHARACTER_COLUMNS_SQL}
    FROM "AssistantConversation"
    WHERE "userId" = ${user.id}
      ${args.operatorOnly !== undefined ? Prisma.sql`AND ${operatorPayload} = ${args.operatorOnly}` : Prisma.empty}
      ${titleLike ? Prisma.sql`AND "title" ILIKE ${titleLike}` : Prisma.empty}
      ${args.cursor ? Prisma.sql`AND ("updatedAt", "id") < (${args.cursor.updatedAt}, ${args.cursor.id})` : Prisma.empty}
    ORDER BY "updatedAt" DESC, "id" DESC
    LIMIT ${limit + 1}
  `)
  const items = rows
    .slice(0, limit)
    .map(
      ({
        stamp,
        updatedAt,
        chatCharacterId,
        chatCharacterName,
        chatCharacterRole,
        ...row
      }) => ({
        ...row,
        chatCharacter: toChatCharacter({
          chatCharacterId,
          chatCharacterName,
          chatCharacterRole,
        }),
        workspaceKey: assistantWorkspaceKeyOfRow({
          surface: row.surface,
          projectId: row.projectId,
          stamp,
        }),
        updatedAt: updatedAt.toISOString(),
      }),
    )
  const last = items.at(-1)
  return {
    items,
    nextCursor:
      last && rows.length > limit ? `${last.updatedAt}_${last.id}` : null,
  }
}

export async function deleteAssistantConversation(
  clerkId: string,
  id: string,
): Promise<boolean> {
  const user = await ensureUser(clerkId)
  const result = await db.assistantConversation.deleteMany({
    where: { id, userId: user.id },
  })
  return result.count > 0
}

export async function getAssistantConversation(
  clerkId: string,
  args: GetAssistantConversationQuery,
): Promise<AssistantConversationDetail | null> {
  const user = await ensureUser(clerkId)
  const [row] = await db.$queryRaw<
    (Parameters<typeof toRecord>[0] & ChatCharacterColumns)[]
  >(Prisma.sql`
    SELECT "id", "surface", "projectId", "title", "messages", "rounds", "createdAt", "updatedAt",
      ${CHAT_CHARACTER_COLUMNS_SQL}
    FROM "AssistantConversation"
    WHERE "userId" = ${user.id}
      ${args.id ? Prisma.sql`AND "id" = ${args.id}` : Prisma.empty}
      ${args.operatorOnly !== undefined ? Prisma.sql`AND COALESCE("messages"->0->'operator' <> 'null'::jsonb, false) = ${args.operatorOnly}` : Prisma.empty}
    ORDER BY "updatedAt" DESC
    LIMIT 1
  `)
  return row ? { ...toRecord(row), chatCharacter: toChatCharacter(row) } : null
}

export async function createAssistantConversationShare(
  clerkId: string,
  conversationId: string,
): Promise<AssistantConversationShare> {
  const user = await ensureUser(clerkId)
  const conversation = await db.assistantConversation.findFirst({
    where: { id: conversationId, userId: user.id },
    select: { id: true },
  })
  if (!conversation) {
    throw new ApiRequestError(
      'ASSISTANT_CONVERSATION_NOT_FOUND',
      404,
      'errors.assistantConversation.notFound',
      'Conversation not found',
    )
  }

  const token = randomBytes(32).toString('base64url')
  const expiresAt = new Date(Date.now() + ASSISTANT_SHARE_TTL_MS)

  await db.assistantConversationShare.updateMany({
    where: { conversationId: conversation.id, revokedAt: null },
    data: { revokedAt: new Date() },
  })
  await db.assistantConversationShare.create({
    data: {
      conversationId: conversation.id,
      tokenHash: hashShareToken(token),
      expiresAt,
    },
  })

  return { token, expiresAt: expiresAt.toISOString() }
}

export async function getSharedAssistantConversation(
  token: string,
): Promise<SharedAssistantConversationRecord | null> {
  const share = await db.assistantConversationShare.findUnique({
    where: { tokenHash: hashShareToken(token) },
    include: { conversation: true },
  })
  if (
    !share ||
    share.revokedAt ||
    !share.expiresAt ||
    share.expiresAt <= new Date()
  ) {
    return null
  }

  const record = toRecord(share.conversation)
  return {
    id: record.id,
    surface: record.surface,
    title: record.title,
    messages: record.messages.map((message) =>
      SharedAssistantConversationMessageSchema.parse(message),
    ),
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  }
}

export async function renameAssistantConversation(
  clerkId: string,
  id: string,
  input: { title: string },
): Promise<{ title: string } | null> {
  const user = await ensureUser(clerkId)
  const row = await db.assistantConversation.findFirst({
    where: { id, userId: user.id },
    select: { messages: true, surface: true, projectId: true },
  })
  if (!row) return null
  const stamp = Array.isArray(row.messages)
    ? (row.messages[0] as { workspaceKey?: unknown } | undefined)?.workspaceKey
    : undefined
  // 归不到任何工作区的那一行（没有项目号的画布会话）不改。
  if (
    assistantWorkspaceKeyOfRow({
      surface: row.surface as AssistantSurfaceId,
      projectId: row.projectId,
      stamp,
    }) === null
  ) {
    return null
  }
  await db.assistantConversation.update({
    where: { id, userId: user.id },
    data: { title: input.title },
  })
  return { title: input.title }
}

/**
 * 记下这段对话最后开着的台（第 9f 步 9f-3）。⚠ 走原生 SQL：`updatedAt` 是列表的排序键，
 * 换个台不算「用过这段对话」，⛔ 让它跳到最上面。
 */
export async function setAssistantConversationBench(
  clerkId: string,
  id: string,
  input: { bench: string | null },
): Promise<{ bench: string | null } | null> {
  const user = await ensureUser(clerkId)
  const updated = await db.$executeRaw`
    UPDATE "AssistantConversation" SET "bench" = ${input.bench}
    WHERE "id" = ${id} AND "userId" = ${user.id}
  `
  return updated > 0 ? { bench: input.bench } : null
}

async function readLockedConversationRounds(
  tx: Prisma.TransactionClient,
  args: { id: string; userId: string },
) {
  const lockedId = await findOwnConversation(tx, {
    ...args,
    lock: true,
  })
  if (!lockedId) return null
  return tx.assistantConversation.findUnique({
    where: { id: lockedId },
    select: { id: true, rounds: true },
  })
}

/**
 * **每轮结账**把一条结论记录追加进这段会话（v2 §7.2 / §7.5）。
 *
 * ⭐ 这是服务端**唯一**一条往会话里写非消息内容的路，owner 2026-09-09 定：
 * 「服务端零会话态」管的是**运行中的一轮不许留痕**（打断即转向的前提），
 * 而结账是一轮**已经结束**之后写下的事实 —— 两件事不冲突。
 *
 * ⚠ 三条纪律：
 *  ① **所有权服务端核**：`userId` 不匹配就当没这段会话（返回 null），
 *     ⛔ 不抛错 —— 调用方是流里的收尾那一步，抛错会把 `done` 一起带走。
 *  ② **`roundIndex` 由服务端定**（追加位置就是它），⛔ 不收客户端给的号：
 *     两个客户端并发时收上来的号会撞。
 *  ③ **一轮只写一条**：一轮里被问题卡停过几次都不算新的一轮。⚠ 结账不只发生在
 *     `done` 那一刻 —— **以卡结束的轮次在 `stopped` 之前也结账**（a1563804，
 *     §7.5 第 5 条）：用户点完确认卡 / 问题卡 / 上下文卡不再新开一轮，不结账
 *     那一轮在时间线上就没有结论块。调用方负责一轮只调一次。
 *
 * @returns 写下去的那条（带服务端定的 `roundIndex`）；会话不存在 / 不归他时 null。
 */
export async function appendAssistantConversationRound(
  clerkId: string,
  conversationId: string,
  round: Omit<AssistantConversationRoundStored, 'roundIndex'>,
  workspaceKey: string,
): Promise<AssistantConversationRoundStored | null> {
  const user = await ensureUser(clerkId)
  await assertAssistantWorkspaceAccess(user.id, workspaceKey)
  const stored = await db.$transaction(
    async (tx) => {
      const existing = await readLockedConversationRounds(tx, {
        id: conversationId,
        userId: user.id,
      })
      if (!existing) return null

      const rounds = sanitizeRounds(existing.rounds)
      const stored: AssistantConversationRoundStored = {
        ...round,
        roundIndex:
          rounds.reduce(
            (maximum, entry) => Math.max(maximum, entry.roundIndex),
            -1,
          ) + 1,
      }
      const next = [...rounds, stored].slice(
        -ASSISTANT_ROUND_SUMMARY_LIMITS.maxRoundsPerConversation,
      )
      await tx.assistantConversation.update({
        where: { id: existing.id },
        data: { rounds: next as unknown as Prisma.InputJsonValue },
      })
      return stored
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
  )
  if (stored) {
    logger.info('assistant round summary stored', {
      conversationId,
      roundIndex: stored.roundIndex,
      evidenceRefs: stored.evidenceRefs.length,
    })
  }
  return stored
}

/**
 * **用户就地改过的那一条写回去**（v2 §7.7，commit #13）。
 *
 * ⭐ 三条纪律，逐条对应一种走样：
 *  ① 只覆盖**带上来的那几栏**，`roundIndex` / `createdAt` / `evidenceRefs` 原样
 *     留着 —— 它们是这条记录的身份与出处，改了就指不回证据本；
 *  ② 带了三栏文字才置 `editedByUser: true` —— 下一轮注入的必须是用户这一版，而
 *     §7.2 写明它 ⛔ 不许被下一次结账悄悄覆盖回模型写的版本。
 *     ⚠ **只钉住 / 取消钉住的那一次不置**（实测第三组 B）：钉住动的是「这一句
 *     还留不留在眼前」，⛔ 不是把模型写的那三栏认领成用户写的；
 *  ③ **按 `roundIndex` 认，不按数组下标**：这一列会从最旧的那头截
 *     （`maxRoundsPerConversation`），下标会整体左移而编号不会。
 *
 * @returns 改完的那条；会话不存在 / 不归他 / 没有这一号时 `null`（调用方回 404）。
 */
export async function updateAssistantConversationRound(
  clerkId: string,
  conversationId: string,
  roundIndex: number,
  columns: Partial<
    Pick<
      AssistantConversationRoundStored,
      'facts' | 'decisions' | 'todos' | 'pinnedEvidence'
    >
  >,
  workspaceKey: string,
): Promise<AssistantConversationRoundStored | null> {
  const user = await ensureUser(clerkId)
  await assertAssistantWorkspaceAccess(user.id, workspaceKey)
  const updated = await db.$transaction(
    async (tx) => {
      const existing = await readLockedConversationRounds(tx, {
        id: conversationId,
        userId: user.id,
      })
      if (!existing) return null

      const rounds = sanitizeRounds(existing.rounds)
      const target = rounds.find((round) => round.roundIndex === roundIndex)
      if (!target) return null
      const editedColumns =
        columns.facts !== undefined ||
        columns.decisions !== undefined ||
        columns.todos !== undefined
      const updated: AssistantConversationRoundStored = {
        ...target,
        ...(columns.facts !== undefined ? { facts: columns.facts } : {}),
        ...(columns.decisions !== undefined
          ? { decisions: columns.decisions }
          : {}),
        ...(columns.todos !== undefined ? { todos: columns.todos } : {}),
        ...(columns.pinnedEvidence !== undefined
          ? { pinnedEvidence: columns.pinnedEvidence }
          : {}),
        ...(editedColumns ? { editedByUser: true } : {}),
      }
      const next = rounds.map((round) =>
        round.roundIndex === roundIndex ? updated : round,
      )
      await tx.assistantConversation.update({
        where: { id: existing.id },
        data: { rounds: next as unknown as Prisma.InputJsonValue },
      })
      return updated
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
  )
  if (updated) {
    logger.info('assistant round summary edited', {
      conversationId,
      roundIndex,
    })
  }
  return updated
}

/**
 * **下一轮注入要读的那几条结论记录**（v2 §7.6，commit #12）。
 *
 * ⚠ 收的是 **DB `userId`** 而不是 `clerkId`（与同文件其余几条不同，有意的）：
 * 调用方是工具环开跑前那一批并行读，它手上已经有 `ensureUser` 回来的那一行 ——
 * 为了签名整齐再 upsert 一次用户，是给每一轮多加一次写库。
 * ⚠ 所有权照旧**服务端核**：`userId` 不匹配就当没这段会话（返回空），
 * ⛔ 不抛错 —— 注入不到跨轮记忆是「这一轮少知道点事」，不是这一轮跑不了。
 * ⚠ 读**最近**几条（`rounds` 是追加序），⛔ 不读整列：更旧的那些没有读者。
 */
export async function listAssistantConversationRounds(
  userId: string,
  conversationId: string,
  args: { limit: number; workspaceKey: string },
): Promise<AssistantConversationRoundStored[]> {
  await assertAssistantWorkspaceAccess(userId, args.workspaceKey)
  const id = await findOwnConversation(db, { id: conversationId, userId })
  if (!id) return []
  const row = await db.assistantConversation.findUnique({
    where: { id },
    select: { rounds: true },
  })
  return row ? sanitizeRounds(row.rounds).slice(-args.limit) : []
}
