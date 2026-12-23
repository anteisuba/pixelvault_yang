import pg from 'pg'
import { vi } from 'vitest'

/**
 * 记下 `run` 期间真正发给库的 SQL。只核表大了才疼的事：有没有 LIMIT、数没数全表、
 * 多问了几次；⛔ 拿来比对整句写法。
 */
export async function recordSql<T>(
  run: () => Promise<T>,
): Promise<{ result: T; sql: string[] }> {
  const query = vi.spyOn(pg.Client.prototype, 'query')
  try {
    const result = await run()
    const sql = query.mock.calls.map(([config]) =>
      typeof config === 'string' ? config : (config as { text: string }).text,
    )
    return { result, sql }
  } finally {
    query.mockRestore()
  }
}
