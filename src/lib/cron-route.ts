import 'server-only'

import { NextResponse } from 'next/server'

import type { CronJobName } from '@/constants/cron'
import { isValidBearerToken } from '@/lib/bearer-token'
import { recordCronRun, recordCronStart } from '@/lib/cron-heartbeat'
import { logger } from '@/lib/logger'
import { runWithRequestDeadline } from '@/lib/request-deadline'

interface CronRouteConfig<T> {
  name: CronJobName
  /** 与路由文件 `export const maxDuration` 同一个值（见 `lib/request-deadline.ts`）。 */
  maxDuration: number
  run: () => Promise<T>
}

/**
 * Vercel Cron 打的那条 GET：验 `Authorization: Bearer CRON_SECRET` → 记开跑 → 干活 →
 * 记结果。心跳收在这里，路由漏不掉。
 *
 * ⚠ 新路由还要加进 `vercel.json`、`constants/cron.ts` 与 `proxy.ts` 的公开表，
 * 清单见 docs/references/cicd.md「加 cron 前必须做的三件事」。
 */
export function createCronRoute<T>({
  name,
  maxDuration,
  run,
}: CronRouteConfig<T>): (request: Request) => Promise<NextResponse> {
  return async function GET(request) {
    const cronSecret = process.env.CRON_SECRET
    if (!cronSecret) {
      return NextResponse.json(
        { success: false, error: 'CRON_SECRET not configured' },
        { status: 503 },
      )
    }

    if (!isValidBearerToken(request.headers.get('authorization'), cronSecret)) {
      return NextResponse.json(
        { success: false, error: 'Invalid or missing token' },
        { status: 401 },
      )
    }

    const startedAt = Date.now()
    await recordCronStart(name)
    try {
      const data = await runWithRequestDeadline(maxDuration, run)
      await recordCronRun(name, {
        ok: true,
        durationMs: Date.now() - startedAt,
      })
      return NextResponse.json({ success: true, data })
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Cron run failed'
      logger.error('Cron run failed', { cron: name, error: message })
      await recordCronRun(name, {
        ok: false,
        detail: message,
        durationMs: Date.now() - startedAt,
      })
      return NextResponse.json(
        { success: false, error: message },
        { status: 500 },
      )
    }
  }
}
