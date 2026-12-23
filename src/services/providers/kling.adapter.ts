import 'server-only'

import { AI_PROVIDER_ENDPOINTS } from '@/constants/config'
import { AI_ADAPTER_TYPES } from '@/constants/providers'
import { safeFetch } from '@/lib/url-guard'
import type { ProviderAdapter } from './types'

/** POST /tasks 是游标查询。只验证响应码，不保存作品内容。 */
export const klingAdapter = {
  adapterType: AI_ADAPTER_TYPES.KLING,
  async healthCheck({ apiKey, timeoutMs }) {
    const start = Date.now()
    try {
      const response = await safeFetch(AI_PROVIDER_ENDPOINTS.KLING + '/tasks', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + apiKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          start_time: String(start - 60_000),
          end_time: String(start),
          limit: 1,
          cursor: '',
        }),
        signal: AbortSignal.timeout(timeoutMs),
      })
      const payload = await response.json().catch(() => null)
      const latencyMs = Date.now() - start
      return response.ok && payload?.code === 0
        ? { status: 'available', latencyMs }
        : {
            status: 'unavailable',
            latencyMs,
            error:
              'Kling HTTP ' +
              response.status +
              (typeof payload?.code === 'number'
                ? ' (' + payload.code + ')'
                : ''),
          }
    } catch {
      return {
        status: 'unavailable',
        latencyMs: Date.now() - start,
        error: 'Kling API unavailable',
      }
    }
  },
} satisfies ProviderAdapter
