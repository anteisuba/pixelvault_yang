import 'server-only'

import { createHash } from 'node:crypto'

import { db } from '@/lib/db'

/** 同一个账号的同一次点击永远算出同一个任务 id；换个账号带同样的编号也撞不到别人的任务。 */
function submitJobId(
  clerkId: string,
  clientRequestId: string,
  attempt: number,
): string {
  const hex = createHash('sha256')
    .update(`${clerkId}:${clientRequestId}:${attempt}`)
    .digest('hex')
  // 摆成 UUID v8（自定义内容）的样子，和库里其它任务 id 同形。
  const variant = ((parseInt(hex[16]!, 16) & 0x3) | 0x8).toString(16)
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `8${hex.slice(13, 16)}`,
    `${variant}${hex.slice(17, 20)}`,
    hex.slice(20, 32),
  ].join('-')
}

const findOwnJob = (clerkId: string, id: string) =>
  db.generationJob.findFirst({
    where: { id, user: { clerkId } },
    select: { id: true, status: true },
  })

const isOver = (status: string) => status === 'FAILED' || status === 'CANCELLED'

/**
 * 同一次点击只建一个任务：断线、超时后重发，或两次请求同时到，都交回已经建好的那个，⛔ 再付一次钱。
 * 上次那个已经失败 / 被停掉才真的重来（换一个 id），所以「重试」不会只把旧失败又念一遍。
 */
export async function submitOnce<T extends { jobId: string }>(
  clerkId: string,
  clientRequestId: string | undefined,
  submit: (jobId?: string) => Promise<T>,
): Promise<T | { jobId: string; requestId: string }> {
  if (!clientRequestId) return submit()

  let attempt = 0
  let jobId = submitJobId(clerkId, clientRequestId, attempt)
  let existing = await findOwnJob(clerkId, jobId)
  while (existing && isOver(existing.status)) {
    attempt += 1
    jobId = submitJobId(clerkId, clientRequestId, attempt)
    existing = await findOwnJob(clerkId, jobId)
  }
  if (existing) return { jobId, requestId: jobId }

  try {
    return await submit(jobId)
  } catch (error) {
    // 另一次同样的请求抢先建好了（撞主键，或被它占了并发名额）：跟它走。自己建的已被判失败，照抛。
    const winner = await findOwnJob(clerkId, jobId).catch(() => null)
    if (winner && !isOver(winner.status)) return { jobId, requestId: jobId }
    throw error
  }
}
