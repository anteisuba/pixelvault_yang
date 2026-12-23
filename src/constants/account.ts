/**
 * 注销后 `User` 那一行一直留着（账目要挂在它下面），邮箱换成占位，原邮箱可以重新注册：
 * - `closed-`：作品已下线、资料已清空，文件和记录等每日清理来删；
 * - `purged-`：文件和记录已经删干净，不再碰（本月平台出钱的任务留着不带内容的空壳，过了月删）。
 */
export const CLOSED_ACCOUNT_EMAIL = {
  CLOSED_PREFIX: 'closed-',
  PURGED_PREFIX: 'purged-',
  /** `.invalid` 是保留后缀，真邮箱不可能长这样。 */
  SUFFIX: '@closed.invalid',
} as const

export function closedAccountEmail(userId: string): string {
  return `${CLOSED_ACCOUNT_EMAIL.CLOSED_PREFIX}${userId}${CLOSED_ACCOUNT_EMAIL.SUFFIX}`
}

export function purgedAccountEmail(userId: string): string {
  return `${CLOSED_ACCOUNT_EMAIL.PURGED_PREFIX}${userId}${CLOSED_ACCOUNT_EMAIL.SUFFIX}`
}

/** 导出我的数据：一页读多少行。 */
export const ACCOUNT_EXPORT = {
  PAGE_SIZE: 200,
  /** 对话、画布、查资料的一行就可能几 MB，一次少读几行。 */
  LARGE_ROW_PAGE_SIZE: 10,
} as const

/** 每日清理注销的账号。 */
export const ACCOUNT_PURGE = {
  /** 注销满一天才删：那一刻还在跑的生成要先落地，不然落在清理之后就没人删了。 */
  DELAY_MS: 24 * 60 * 60 * 1000,
  MAX_ACCOUNTS_PER_RUN: 100,
  /** 作品、任务这类能到几万行的表，一批删多少行。 */
  BATCH_SIZE: 200,
  /** 到点就停，没删完的下一次接着删。 */
  BUDGET_MS: 30_000,
} as const
