/**
 * Vercel Cron 的可见性常量。
 *
 * 名字在这里定死一次：cron 路由按它写心跳、`/api/health/crons` 按它读心跳、
 * `cron-monitor.yml` 按它报警。任何一侧另拼字符串，表现都是「这条 cron 从来
 * 没上报过」——会被当成故障报出来，而不是安静地失配。
 */
export const CRON_JOBS = {
  /** 每 5 分钟：卡死的任务判失败、没送到的派发补发、欠下的预览图补做。 */
  EXECUTION_RECONCILE: 'execution-reconcile',
  /** 每日清理：没人取的搜索来源、过期的助手过程记录。 */
  EXECUTION_SWEEP: 'execution-sweep',
  /**
   * Cloudflare 上 Civitai 索引的每日同步（`workers/civitai-index`）。它不是
   * Vercel Cron、心跳也不在 Upstash：健康端点直接问索引的 `/status`。
   */
  CIVITAI_INDEX_SYNC: 'civitai-index-sync',
} as const

export type CronJobName = (typeof CRON_JOBS)[keyof typeof CRON_JOBS]

/**
 * 监控面覆盖的全集，必须与 `vercel.json` 的 `crons` 一一对应。
 *
 * ⚠ 加 cron 时这里漏了 = 那条 cron 不在监控里，且**没有任何东西会提醒你**
 * ——和它压根没跑一样安静。加 cron 的完整清单见 `docs/references/cicd.md`
 * 「加 cron 前必须做的三件事」，本条是第三件。
 */
export const CRON_JOB_NAMES: readonly CronJobName[] = [
  CRON_JOBS.EXECUTION_RECONCILE,
  CRON_JOBS.EXECUTION_SWEEP,
]

export const CRON_HEARTBEAT = {
  KEY_PREFIX: 'pv:cron-heartbeat',

  /**
   * 26 小时——每日任务的心跳超过这个岁数判定为「漏跑了」。
   *
   * 两次成功运行正常隔 24 小时，留两小时余量：不会被触发时刻的漂移误报，又能在
   * 漏掉**一次**运行时当天就报出来，而不是等到漏了两次。
   */
  MAX_AGE_MS: 26 * 60 * 60 * 1000,

  /** 不是每日一次的单独定。每 5 分钟那条：一趟最长 5 分钟，20 分钟没消息 = 至少连漏两次。 */
  MAX_AGE_MS_BY_JOB: {
    [CRON_JOBS.EXECUTION_RECONCILE]: 20 * 60 * 1000,
  } as Partial<Record<CronJobName, number>>,

  /**
   * 心跳在 Redis 里的存活时间。
   *
   * ⚠ 必须**远大于** `MAX_AGE_MS`：否则「过期太久」会先塌缩成「key 不存在」，
   * 报警里就丢掉了「上一次成功是什么时候、报的什么错」这两条最有用的信息，
   * 只剩一句「没有记录」。7 天覆盖得住一次无人值守的长假。
   */
  TTL_SECONDS: 7 * 24 * 60 * 60,
} as const
