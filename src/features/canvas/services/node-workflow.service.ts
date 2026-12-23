import 'server-only'

import type { NodeWorkflowProject } from '@/lib/generated/prisma/client'
import { Prisma } from '@/lib/generated/prisma/client'

import { db } from '@/lib/db'
import { logger } from '@/lib/logger'
import { ensureUser } from '@/services/user.service'
import { NODE_STUDIO_PROJECTS } from '@/constants/node-studio'
import {
  NodeWorkflowStateDataSchema,
  NodeWorkflowStateV4Schema,
  type CreateNodeWorkflowProjectRequest,
  type NodeWorkflowReadState,
  type NodeWorkflowProjectRecord,
  type NodeWorkflowProjectSummary,
  type NodeWorkflowProjectVersion,
  type UpdateNodeWorkflowProjectRequest,
} from '@/types/node-workflow'

type NodeWorkflowStateData = NodeWorkflowReadState

/**
 * Prisma's Json column type is `InputJsonValue` which requires an index
 * signature on every object. Our Zod-typed shape doesn't have one (it has
 * named fields). Casting through `unknown` is the canonical workaround
 * Prisma docs recommend for "I trust this is JSON-serializable" payloads.
 */
function toPrismaJson(state: NodeWorkflowStateData): Prisma.InputJsonValue {
  return state as unknown as Prisma.InputJsonValue
}

/**
 * ⚠ C3c-③c 起是 **v4** 的空图：新建项目落库的第一份 state 也必须带 `version: 4`，
 * 否则它一出生就是 v3，下一次打开还要再走一遍备份 + 升级。
 */
const EMPTY_STATE: NodeWorkflowStateData = {
  version: 4,
  nodes: [],
  edges: [],
}

/**
 * Cap on projects per user. Hitting this cap means "your account has lots
 * of stale projects you should clean up first" — we don't auto-prune.
 */
const MAX_PROJECTS_PER_USER = 50

export class NodeWorkflowProjectLimitError extends Error {
  constructor() {
    super('Maximum number of Node Studio projects reached')
    this.name = 'NodeWorkflowProjectLimitError'
  }
}

export class NodeWorkflowProjectNotFoundError extends Error {
  constructor(projectId: string) {
    super(`Node workflow project ${projectId} not found`)
    this.name = 'NodeWorkflowProjectNotFoundError'
  }
}

/** 保存时带的版本号对不上：别处已经改过这张画布（路由映射成 409）。 */
export class NodeWorkflowProjectConflictError extends Error {
  constructor(projectId: string) {
    super(`Node workflow project ${projectId} was changed elsewhere`)
    this.name = 'NodeWorkflowProjectConflictError'
  }
}

/**
 * 读端坏数据。⛔ 故意不兜空：兜空 = 用户下一次打开就看见空画布，而防抖写入紧接着
 * 把那份空图存回去。报错可见比静默清空好一万倍（node-canvas-v2 §14.2）。
 */
export class NodeWorkflowStateCorruptError extends Error {
  readonly projectId: string
  readonly detail: string

  constructor(projectId: string, detail: string) {
    super(`Node workflow project ${projectId} has an unreadable state`)
    this.name = 'NodeWorkflowStateCorruptError'
    this.projectId = projectId
    this.detail = detail
  }
}

/**
 * 读端判据（§9.2 第 4 条的反转）：
 *
 * - `null` / 未初始化 → `EMPTY_STATE`（**只有**这一种情况给空图）
 * - `version === 4` → `NodeWorkflowStateV4Schema.parse`，失败抛
 *   `NodeWorkflowStateCorruptError`
 * - 其余（无 version / v3）→ 过 v3 schema **只做校验**，随后把库里那份**原样**
 *   透传回去；判 v3/v4 与升级都归客户端的 `upgradeNodeWorkflowStateToV4`，
 *   服务端不代劳、也不重写字段
 *
 * ⛔ 任何一条路径都不把 parse 失败翻译成空状态。
 */
function readPersistedState(
  projectId: string,
  value: unknown,
): NodeWorkflowStateData {
  if (value === null || value === undefined) {
    return EMPTY_STATE
  }

  const version =
    typeof value === 'object' && value !== null
      ? (value as { version?: unknown }).version
      : undefined

  if (version === 4) {
    const parsed = NodeWorkflowStateV4Schema.safeParse(value)
    if (!parsed.success) {
      logger.error('[node-workflow] v4 state failed to parse on read', {
        projectId,
        error: parsed.error.message,
      })
      throw new NodeWorkflowStateCorruptError(projectId, parsed.error.message)
    }
    return parsed.data
  }

  const parsed = NodeWorkflowStateDataSchema.safeParse(value)
  if (!parsed.success) {
    logger.error('[node-workflow] legacy state failed to parse on read', {
      projectId,
      error: parsed.error.message,
    })
    throw new NodeWorkflowStateCorruptError(projectId, parsed.error.message)
  }
  // 原样透传：v3 只是被校验了一遍，字段不删不补，交给客户端升级。
  return value as NodeWorkflowStateData
}

/**
 * 「这份画布有几个节点」，在库里数：一份 `state` 可以有几 MB，⛔ 为一个数把它读回来。
 * 故意宽容：它不是校验点（那是 `readPersistedState`），读不懂的算 0 个。
 */
export const NODE_COUNT_SQL = Prisma.sql`
  CASE WHEN jsonb_typeof("state"->'nodes') = 'array'
       THEN jsonb_array_length("state"->'nodes')
       ELSE 0 END`

function toRecord(row: NodeWorkflowProject): NodeWorkflowProjectRecord {
  return {
    id: row.id,
    userId: row.userId,
    name: row.name,
    state: readPersistedState(row.id, row.state),
    lastActiveAt: row.lastActiveAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

/** 最近打开的在前；`limit` 为 null = 全部。 */
async function readProjectSummaries(
  userId: string,
  limit: number | null,
): Promise<NodeWorkflowProjectSummary[]> {
  const rows = await db.$queryRaw<
    {
      id: string
      name: string
      createdAt: Date
      updatedAt: Date
      nodeCount: number
    }[]
  >`
    SELECT "id", "name", "createdAt", "updatedAt", ${NODE_COUNT_SQL} AS "nodeCount"
      FROM "NodeWorkflowProject"
     WHERE "userId" = ${userId} AND "isDeleted" = false
     ORDER BY "lastActiveAt" DESC
     LIMIT ${limit}::int
  `
  return rows.map((row) => ({
    ...row,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }))
}

/**
 * All service entry points take the Clerk id (the same string that comes
 * from `auth().userId` in API routes). Each function ensures the user
 * exists in our DB before touching workflow rows — matches voice-card
 * service style so routes can stay 1-liners.
 *
 * 全部画布的名单，⛔ 不带 `state`：打开哪一块再按 id 取哪一块（`getNodeWorkflowProject`）。
 * 所以一份读不出来的画布只影响打开它的那一下，不连累整张名单。
 */
export async function listNodeWorkflowProjectsForUser(
  clerkId: string,
): Promise<NodeWorkflowProjectSummary[]> {
  const user = await ensureUser(clerkId)
  return readProjectSummaries(user.id, null)
}

/** 最近打开过的几块画布（角色页「用她 ▾ → 放进画布」）。 */
export async function listRecentNodeWorkflowProjectsForUser(
  clerkId: string,
): Promise<NodeWorkflowProjectSummary[]> {
  const user = await ensureUser(clerkId)
  return readProjectSummaries(user.id, NODE_STUDIO_PROJECTS.recentLimit)
}

export async function getNodeWorkflowProject(
  clerkId: string,
  projectId: string,
): Promise<NodeWorkflowProjectRecord | null> {
  const user = await ensureUser(clerkId)
  const row = await db.nodeWorkflowProject.findFirst({
    where: { id: projectId, userId: user.id, isDeleted: false },
  })
  return row ? toRecord(row) : null
}

export async function createNodeWorkflowProject(
  clerkId: string,
  input: CreateNodeWorkflowProjectRequest,
): Promise<NodeWorkflowProjectRecord> {
  const user = await ensureUser(clerkId)
  const existingCount = await db.nodeWorkflowProject.count({
    where: { userId: user.id, isDeleted: false },
  })
  if (existingCount >= MAX_PROJECTS_PER_USER) {
    throw new NodeWorkflowProjectLimitError()
  }

  // 写端判据：`input.state` 已经过 `NodeWorkflowPersistedStateSchema` —— C3c-③c
  // 起它**只剩 v4**，v3 payload 在路由层就是 400，⛔ 不兜空、不降级。

  const row = await db.nodeWorkflowProject.create({
    data: {
      userId: user.id,
      name: input.name,
      state: toPrismaJson(input.state ?? EMPTY_STATE),
    },
  })
  return toRecord(row)
}

/**
 * 改名 / 写 state。只回写完之后的版本号：画布每停手几秒存一次，⛔ 把整份 state 读出来、
 * 再原样发回去。
 */
export async function updateNodeWorkflowProject(
  clerkId: string,
  projectId: string,
  input: UpdateNodeWorkflowProjectRequest,
): Promise<NodeWorkflowProjectVersion> {
  const user = await ensureUser(clerkId)
  const existing = await db.nodeWorkflowProject.findFirst({
    where: { id: projectId, userId: user.id, isDeleted: false },
    select: { updatedAt: true },
  })
  if (!existing) {
    throw new NodeWorkflowProjectNotFoundError(projectId)
  }

  // ── 空覆盖闸 ────────────────────────────────────────────────────────────
  // `state` 是**整体替换**（没有 merge、没有 patch），所以一份空的 state 上来
  // 就足以把库里那份好副本抹平。客户端不一定知道自己手里那份是不是真的——
  // 服务端 list 请求失败后它会回落到 localStorage 的旧快照，而那份可能陈旧、
  // 可能只是浏览器刚清过站点数据后的空壳。
  //
  // 所以这里只认一种「空」：客户端明确说「是用户自己删空的」
  // （`allowEmptyState`，由 `useNodeWorkflow` 在亲眼看见「有节点 → 零节点」
  // 时带上来）。画布**没有**一键清空入口，清空只能一个个删节点，那条路全部
  // 经过客户端的记账点，所以合法清空不会被这条闸挡住。
  //
  // 没有这个标记的空 state 一律当成事故：**只跳过 state 这一个字段**，
  // name / lastActiveAt 照常写。故意不抛错——被拦下来意味着用户的数据是
  // 安全的，把它报成「保存失败」反而是假警报；真正需要看见它的是我们，
  // 所以走 logger.error。
  let refusesEmptyOverwrite = false
  if (input.state?.nodes.length === 0 && input.allowEmptyState !== true) {
    const [persisted] = await db.$queryRaw<{ nodeCount: number }[]>`
      SELECT ${NODE_COUNT_SQL} AS "nodeCount"
        FROM "NodeWorkflowProject" WHERE "id" = ${projectId}
    `
    refusesEmptyOverwrite = (persisted?.nodeCount ?? 0) > 0
    if (refusesEmptyOverwrite) {
      logger.error('[node-workflow] refused an empty-state overwrite', {
        projectId,
        existingNodeCount: persisted?.nodeCount,
        incomingNodeCount: 0,
        incomingEdgeCount: input.state.edges.length,
      })
    }
  }

  // ── 版本号（保存冲突保护，owner 2026-09-28）─────────────────────────────
  // `updatedAt` 是这张画布**内容**的版本号：只有这里写 state 时它才变，改名 /
  // 打开项目都显式保持原值（下面与 `touchNodeWorkflowProject`）。客户端带上它上
  // 次看到的版本，条件写在同一条 UPDATE 的 where 里 —— 读到写之间被别处改了也拦
  // 得住（对不上 = P2025）。⛔ 不静默覆盖别的标签页 / 设备刚存的内容。
  const writesState = input.state !== undefined && !refusesEmptyOverwrite
  const guarded = writesState && input.baseUpdatedAt !== undefined
  try {
    const row = await db.nodeWorkflowProject.update({
      where: guarded
        ? { id: projectId, updatedAt: new Date(input.baseUpdatedAt!) }
        : { id: projectId },
      data: {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(writesState && input.state
          ? { state: toPrismaJson(input.state) }
          : { updatedAt: existing.updatedAt }),
        lastActiveAt: new Date(),
      },
      select: { updatedAt: true },
    })
    return { updatedAt: row.updatedAt.toISOString() }
  } catch (error) {
    if (
      guarded &&
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === 'P2025'
    ) {
      throw new NodeWorkflowProjectConflictError(projectId)
    }
    throw error
  }
}

export async function deleteNodeWorkflowProject(
  clerkId: string,
  projectId: string,
): Promise<void> {
  const user = await ensureUser(clerkId)
  // Soft delete — same pattern as Project so we can audit/restore later if
  // a user complains. Cron-prune is a separate concern (TODO).
  const { count } = await db.nodeWorkflowProject.updateMany({
    where: { id: projectId, userId: user.id, isDeleted: false },
    data: { isDeleted: true },
  })
  if (count === 0) {
    throw new NodeWorkflowProjectNotFoundError(projectId)
  }
}

/**
 * Bump lastActiveAt to "now" without touching state. Called when the user
 * switches to a different project — that project should become the
 * default-open one on next session.
 */
export async function touchNodeWorkflowProject(
  clerkId: string,
  projectId: string,
): Promise<void> {
  const user = await ensureUser(clerkId)
  // ⚠ 走原生 SQL，⛔ 碰 `updatedAt`：它是内容版本号（见 `updateNodeWorkflowProject`），
  // 另一台设备只是打开了这个项目，不能让这边下一次保存被判成冲突。
  const touched = await db.$executeRaw`
    UPDATE "NodeWorkflowProject" SET "lastActiveAt" = ${new Date()}
     WHERE "id" = ${projectId} AND "userId" = ${user.id} AND "isDeleted" = false
  `
  if (touched === 0) {
    throw new NodeWorkflowProjectNotFoundError(projectId)
  }
}
