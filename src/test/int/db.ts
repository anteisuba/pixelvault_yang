import { randomUUID } from 'node:crypto'

import { AI_ADAPTER_TYPES } from '@/constants/providers'
import { encryptApiKey } from '@/lib/crypto'
import { db } from '@/lib/db'

/**
 * 真库测试（L2a）用的小工具。真库测试串行跑（vitest.config.ts 的 int 组），
 * 每例开头 `resetDatabase()` 清空所有业务表，互不串数据。
 *
 * ⚠ 上一例不等的写库（如 `recordAssistantTurn`）这时可能还没写完：它占着自己那张表、等 `User`，
 * TRUNCATE 占着 `User`、等它那张表，两边互等就是死锁。所以每次最多等 100ms，拿不齐锁就全放掉
 * （内层块回滚）让对方先写完，再从头来；5 秒还拿不到才报错。
 */
export async function resetDatabase(): Promise<void> {
  const rows = await db.$queryRawUnsafe<{ tablename: string }[]>(
    "SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'",
  )
  if (rows.length === 0) return
  const tables = rows.map((row) => `"public"."${row.tablename}"`).join(', ')
  await db.$executeRawUnsafe(`
    DO $$
    BEGIN
      SET LOCAL lock_timeout = '100ms';
      FOR attempt IN 1..50 LOOP
        BEGIN
          TRUNCATE ${tables} RESTART IDENTITY CASCADE;
          RETURN;
        EXCEPTION WHEN lock_not_available THEN
          NULL;
        END;
      END LOOP;
      RAISE EXCEPTION 'resetDatabase: another connection kept its locks for 5 seconds';
    END $$`)
}

/**
 * 建一个资料齐全的用户：`ensureUser` 见到资料齐全的行直接返回，不去问 Clerk。
 */
export async function createTestUser(overrides: { clerkId?: string } = {}) {
  const tag = randomUUID().slice(0, 8)
  return db.user.create({
    data: {
      clerkId: overrides.clerkId ?? `clerk_${tag}`,
      email: `${tag}@example.test`,
      username: `user_${tag}`,
      displayName: `User ${tag}`,
    },
  })
}

/**
 * 给用户配一把助手那一家的 key（真加密、真入库）：`resolveAssistantRoute` 走真路径。
 * 密钥是假的，⛔ 用例里不许真去调模型（LLM 调用照旧在边界上替掉）。
 */
export async function seedAssistantKey(
  userId: string,
  adapterType: AI_ADAPTER_TYPES = AI_ADAPTER_TYPES.DEEPSEEK,
) {
  return db.userApiKey.create({
    data: {
      userId,
      adapterType,
      modelId: adapterType,
      providerConfig: {},
      label: `test ${adapterType}`,
      encryptedKey: encryptApiKey('sk-test-not-a-real-key'),
    },
  })
}
