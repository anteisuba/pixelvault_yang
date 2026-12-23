import 'server-only'

import { clerkClient } from '@clerk/nextjs/server'

import {
  ACCOUNT_PURGE,
  CLOSED_ACCOUNT_EMAIL,
  purgedAccountEmail,
} from '@/constants/account'
import { TAVERN_CARD } from '@/constants/cards/tavern-card'
import { CONTEXT_CARD_STORAGE_TYPE } from '@/constants/context-cards'
import { IMAGE_RECIPE } from '@/constants/image-recipe'
import { AI_ADAPTER_TYPES } from '@/constants/providers'
import {
  RENDER_DRAFT_R2_PREFIX,
  RENDER_R2_PREFIX,
} from '@/constants/render-video'
import {
  characterNamespace,
  SEMANTIC_SEARCH,
  userNamespace,
  type SemanticKind,
} from '@/constants/semantic-search'
import { VIDEO_FRAME_STORAGE_PREFIX } from '@/constants/video-analysis'
import { db } from '@/lib/db'
import { ApiRequestError } from '@/lib/errors'
import { Prisma } from '@/lib/generated/prisma/client'
import { H3_LATENT_R2_PREFIX } from '@/lib/h3-latents'
import { logger } from '@/lib/logger'
import {
  forgetByMeaning,
  isSemanticSearchConfigured,
} from '@/services/semantic-search.service'
import { deleteAllFromR2, deleteR2Folder } from '@/services/storage/r2'
import { startOfMonthUTC } from '@/services/usage.service'
import { allowsAccountClosing, closeUserAccount } from '@/services/user.service'

// ─── 注销 ────────────────────────────────────────────────────────

function isClerkNotFound(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { status?: unknown }).status === 404
  )
}

/**
 * 本人注销：先删 Clerk 那边的登录，再下线作品、清空资料。
 * Clerk 没删成就什么都没变；Clerk 删成之后这边没写成，`user.deleted` 通知会再来补一次。
 */
export async function closeOwnAccount(
  clerkId: string,
  typedEmail: string,
): Promise<void> {
  // ⚠ 先于 Clerk 那一步：不受理就一样都不删。
  if (!allowsAccountClosing()) {
    throw new ApiRequestError(
      'ACCOUNT_CLOSE_UNAVAILABLE',
      403,
      'errors.account.closeUnavailable',
      'Accounts can only be closed on the live site.',
    )
  }

  const { users } = await clerkClient()
  try {
    const { primaryEmailAddress } = await users.getUser(clerkId)
    if (
      primaryEmailAddress?.emailAddress.toLowerCase() !==
      typedEmail.trim().toLowerCase()
    ) {
      throw new ApiRequestError(
        'ACCOUNT_EMAIL_MISMATCH',
        400,
        'errors.account.emailMismatch',
        'The e-mail does not match this account.',
      )
    }
    await users.deleteUser(clerkId)
  } catch (error) {
    // 404 = 登录已经删过了（重复点、上一次断在中间）：接着把这边收完。
    if (!isClerkNotFound(error)) throw error
  }

  try {
    await closeUserAccount(clerkId)
  } catch (error) {
    logger.error('Account closed in Clerk but not here yet', {
      clerkId,
      error: error instanceof Error ? error.message : String(error),
    })
  }
}

// ─── 清理 ────────────────────────────────────────────────────────

/** 对象键第二段是用户 id 的那些目录。新加一种按人存的文件，在这里登记，否则注销后没人删。 */
function personFolders(userId: string): string[] {
  return [
    'generations',
    'profiles',
    CONTEXT_CARD_STORAGE_TYPE,
    'characters',
    'lora-weights',
    'lora-training',
    'audio-references',
    'video-references',
    VIDEO_FRAME_STORAGE_PREFIX,
    'prep',
    IMAGE_RECIPE.STORAGE_PREFIX,
    TAVERN_CARD.UPLOAD_KEY_PREFIX,
    H3_LATENT_R2_PREFIX,
    'assistant-screens',
  ].map((root) => `${root}/${userId}/`)
}

/** 剪辑台的成片、小样，和画布旧版本的备份，按项目存。 */
function projectFolders(projectId: string): string[] {
  return [
    RENDER_R2_PREFIX,
    RENDER_DRAFT_R2_PREFIX,
    'backups/node-workflow-v3',
  ].map((root) => `${root}/${projectId}/`)
}

/** 出图的过程预览和 3D 模型按任务号存；其余成品直接写进这个人的目录。 */
function jobFolders(job: {
  id: string
  outputType: string
  adapterType: string
}): string[] {
  if (job.outputType === 'MODEL_3D') return [`3d/${job.id}/`]
  if (
    job.outputType === 'IMAGE' &&
    job.adapterType === AI_ADAPTER_TYPES.OPENAI
  ) {
    return [`image/previews/${job.id}/`]
  }
  return []
}

type HasTime = () => boolean

async function deleteFolders(
  folders: readonly string[],
  hasTime: HasTime,
): Promise<boolean> {
  const finished = await Promise.all(
    folders.map((folder) => deleteR2Folder(folder, hasTime)),
  )
  return finished.every(Boolean)
}

/** 一批批删：先删这批的文件，再删这批的行；中断了下一次从剩下的接着来。 */
async function drain<Row extends { id: string }>(
  hasTime: HasTime,
  steps: {
    read: () => Promise<Row[]>
    deleteFiles: (rows: Row[]) => Promise<boolean>
    deleteRows: (ids: string[]) => Promise<unknown>
  },
): Promise<boolean> {
  for (;;) {
    const rows = await steps.read()
    if (rows.length === 0) return true
    if (!hasTime() || !(await steps.deleteFiles(rows))) return false
    await steps.deleteRows(rows.map((row) => row.id))
  }
}

/**
 * 平台出钱的任务，全站和每人的月额度都是数这些行数出来的（usage.service）。
 * 本月的整行删掉，全站用掉的量就跟着注销变回来，所以先留一个空壳，过了月再删。
 */
function quotaCountedJobs() {
  return {
    adapterType: AI_ADAPTER_TYPES.RUNNER,
    createdAt: { gte: startOfMonthUTC() },
  }
}

/** 本月平台出钱的那几单：文件、提示词、派发记录、服务商那边的编号都删，只剩计数用的空壳。 */
async function emptyQuotaCountedJobs(
  userId: string,
  hasTime: HasTime,
): Promise<boolean> {
  // ⚠ 没有 userId 的条件就是全站：宁可停在这里。
  if (!userId) throw new Error('emptyQuotaCountedJobs needs a user id')
  const where = { userId, ...quotaCountedJobs() }
  let after = ''
  for (;;) {
    const rows = await db.generationJob.findMany({
      where: { ...where, id: { gt: after } },
      orderBy: { id: 'asc' },
      take: ACCOUNT_PURGE.BATCH_SIZE,
      select: { id: true, outputType: true, adapterType: true },
    })
    if (rows.length === 0) break
    if (!hasTime()) return false
    if (!(await deleteFolders(rows.flatMap(jobFolders), hasTime))) return false
    after = rows[rows.length - 1].id
  }
  await db.$transaction([
    db.executionOutbox.deleteMany({ where: { generationJob: where } }),
    db.generationJob.updateMany({
      where: { ...where, status: { in: ['QUEUED', 'RUNNING'] } },
      data: { status: 'CANCELLED' },
    }),
    db.generationJob.updateMany({
      where,
      data: {
        prompt: null,
        errorMessage: null,
        providerFailure: Prisma.DbNull,
        externalRequestId: null,
        providerJobId: null,
        slotKey: null,
        conversationId: null,
      },
    }),
  ])
  return true
}

/** 语义索引里这个人的向量：记忆、角色见闻、出门小结。 */
async function forgetPersonVectors(userId: string): Promise<void> {
  if (!isSemanticSearchConfigured()) return
  const owned = {
    where: { userId },
    select: { id: true, characterCardId: true },
  } as const
  const [memories, findings, outings] = await Promise.all([
    db.assistantMemory.findMany(owned),
    db.characterFinding.findMany(owned),
    db.characterOuting.findMany(owned),
  ])
  const { KINDS } = SEMANTIC_SEARCH
  const byNamespace = new Map<string, { kind: SemanticKind; key: string }[]>()
  const collect = (
    kind: SemanticKind,
    rows: readonly { id: string; characterCardId: string | null }[],
  ) => {
    for (const row of rows) {
      const namespace = row.characterCardId
        ? characterNamespace(row.characterCardId)
        : userNamespace(userId)
      const items = byNamespace.get(namespace) ?? []
      items.push({ kind, key: row.id })
      byNamespace.set(namespace, items)
    }
  }
  collect(KINDS.ASSISTANT_MEMORY, memories)
  collect(KINDS.CHARACTER_FINDING, findings)
  collect(KINDS.CHARACTER_OUTING_DIGEST, outings)
  for (const [namespace, items] of byNamespace) {
    await forgetByMeaning(items, namespace)
  }
}

/** 删干净回 true；时间到了回 false，下一次接着删。 */
async function purgeAccount(
  userId: string,
  hasTime: HasTime,
): Promise<boolean> {
  const owned = { userId }
  // 要在删行之前：索引里的条目只认行的 id，画布一删，挂在它下面的记忆也跟着没了。
  await forgetPersonVectors(userId)

  const folders = personFolders(userId)
  if (!(await deleteFolders(folders, hasTime))) return false

  const projectsDone = await drain(hasTime, {
    read: () =>
      db.nodeWorkflowProject.findMany({
        where: owned,
        select: { id: true },
        take: ACCOUNT_PURGE.BATCH_SIZE,
      }),
    deleteFiles: (rows) =>
      deleteFolders(
        rows.flatMap((row) => projectFolders(row.id)),
        hasTime,
      ),
    deleteRows: (ids) =>
      db.nodeWorkflowProject.deleteMany({ where: { id: { in: ids } } }),
  })
  if (!projectsDone) return false

  const jobsDone = await drain(hasTime, {
    read: () =>
      db.generationJob.findMany({
        where: { ...owned, NOT: quotaCountedJobs() },
        select: { id: true, outputType: true, adapterType: true },
        take: ACCOUNT_PURGE.BATCH_SIZE,
      }),
    deleteFiles: (rows) => deleteFolders(rows.flatMap(jobFolders), hasTime),
    deleteRows: (ids) =>
      db.generationJob.deleteMany({ where: { id: { in: ids } } }),
  })
  if (!jobsDone) return false
  if (!(await emptyQuotaCountedJobs(userId, hasTime))) return false

  const worksDone = await drain(hasTime, {
    read: () =>
      db.generation.findMany({
        where: owned,
        select: {
          id: true,
          storageKey: true,
          thumbnailStorageKey: true,
          previewStorageKey: true,
          modelStorageKey: true,
          layers: { select: { storageKey: true } },
        },
        take: ACCOUNT_PURGE.BATCH_SIZE,
      }),
    // 早期作品的对象键里没有用户 id，只有这一行知道它在哪。
    deleteFiles: async (rows) => {
      const keys = rows
        .flatMap((row) => [
          row.storageKey,
          row.thumbnailStorageKey,
          row.previewStorageKey,
          row.modelStorageKey,
          ...row.layers.map((layer) => layer.storageKey),
        ])
        .filter((key): key is string => Boolean(key))
        .filter((key) => !folders.some((folder) => key.startsWith(folder)))
      await deleteAllFromR2([...new Set(keys)])
      return true
    },
    deleteRows: (ids) =>
      db.generation.deleteMany({ where: { id: { in: ids } } }),
  })
  if (!worksDone) return false

  await db.$transaction([
    db.userLike.deleteMany({ where: owned }),
    db.userFollow.deleteMany({
      where: { OR: [{ followerId: userId }, { followingId: userId }] },
    }),
    db.project.deleteMany({ where: owned }),
    db.extractedElement.deleteMany({ where: owned }),
    db.recipe.deleteMany({ where: owned }),
    db.promptTagStack.deleteMany({ where: owned }),
    db.danbooruFavorite.deleteMany({ where: owned }),
    db.assistantConversation.deleteMany({ where: owned }),
    db.assistantTurnRecord.deleteMany({ where: owned }),
    db.researchRun.deleteMany({ where: owned }),
    db.assistantMemory.deleteMany({ where: owned }),
    db.assistantSkill.deleteMany({ where: owned }),
    db.assistantPersona.deleteMany({ where: owned }),
    db.projectRule.deleteMany({ where: owned }),
    db.contextCard.deleteMany({ where: owned }),
    db.userCreativePreference.deleteMany({ where: owned }),
    db.characterCardRevision.deleteMany({ where: owned }),
    db.characterJournal.deleteMany({ where: owned }),
    db.characterFinding.deleteMany({ where: owned }),
    db.characterOuting.deleteMany({ where: owned }),
    db.characterSticker.deleteMany({ where: owned }),
    db.characterCard.deleteMany({ where: owned }),
    db.voiceCard.deleteMany({ where: owned }),
    db.loraAsset.deleteMany({ where: owned }),
    db.loraTrainingJob.deleteMany({ where: owned }),
    db.mcpGenerationRequest.deleteMany({ where: owned }),
    db.mcpToken.deleteMany({ where: owned }),
    db.userApiKey.deleteMany({ where: owned }),
    db.freeTierSlot.deleteMany({ where: owned }),
    // 账目留着（会计要求），里面那句自由文本不留。
    db.apiUsageLedger.updateMany({
      where: { ...owned, errorMessage: { not: null } },
      data: { errorMessage: null },
    }),
    db.user.update({
      where: { id: userId },
      data: { email: purgedAccountEmail(userId) },
    }),
  ])
  return true
}

export interface PurgeClosedAccountsResult {
  purged: number
  failed: number
  /** 到期了但这一次没轮到、没删完的（含失败的）。一直不归零 = 每天一次不够。 */
  remaining: number
}

/**
 * 删掉已注销账号的文件和记录（每日任务调一次）。每一步都是先删文件再删行，断在哪里都能重跑；
 * 一个账号失败不影响下一个。
 */
export async function purgeClosedAccounts({
  budgetMs = ACCOUNT_PURGE.BUDGET_MS,
}: { budgetMs?: number } = {}): Promise<PurgeClosedAccountsResult> {
  const startedAt = Date.now()
  const hasTime = () => Date.now() - startedAt < budgetMs
  const due = {
    isDeleted: true,
    email: {
      startsWith: CLOSED_ACCOUNT_EMAIL.CLOSED_PREFIX,
      endsWith: CLOSED_ACCOUNT_EMAIL.SUFFIX,
    },
    updatedAt: { lt: new Date(startedAt - ACCOUNT_PURGE.DELAY_MS) },
  }
  const accounts = await db.user.findMany({
    where: due,
    orderBy: { updatedAt: 'asc' },
    take: ACCOUNT_PURGE.MAX_ACCOUNTS_PER_RUN,
    select: { id: true },
  })

  let purged = 0
  let failed = 0
  for (const { id } of accounts) {
    if (!hasTime()) break
    try {
      // 名单是开头拍的：轮到它时再认一次，已经不是「等着删」的就放过。
      if ((await db.user.count({ where: { ...due, id } })) === 0) continue
      if (await purgeAccount(id, hasTime)) purged += 1
    } catch (error) {
      failed += 1
      logger.error('Closed account not purged', {
        userId: id,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }

  // 清过的账号留下的空壳只为当月的额度，过了月就删。
  await db.generationJob.deleteMany({
    where: {
      createdAt: { lt: startOfMonthUTC() },
      user: {
        isDeleted: true,
        email: {
          startsWith: CLOSED_ACCOUNT_EMAIL.PURGED_PREFIX,
          endsWith: CLOSED_ACCOUNT_EMAIL.SUFFIX,
        },
      },
    },
  })

  const remaining = await db.user.count({ where: due })
  if (accounts.length > 0) {
    logger.info('Closed accounts purged', { purged, failed, remaining })
  }
  return { purged, failed, remaining }
}
