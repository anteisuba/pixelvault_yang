import 'server-only'

import { AI_PROVIDER_ENDPOINTS } from '@/constants/config'
import { AI_ADAPTER_TYPES } from '@/constants/providers'
import { safeFetch } from '@/lib/url-guard'

import type {
  ProviderAdapter,
  HealthCheckInput,
} from '@/services/providers/types'

/**
 * Sand AI (MAGI-2) official direct BYOK video adapter.
 *
 * Uses Sand AI's Ark-compatible async video API:
 *   POST   {base}/contents/generations/tasks       → { id }
 *   GET    {base}/contents/generations/tasks/{id}  → { status, content: { video_url } }
 *   DELETE {base}/contents/generations/tasks/{id}  (cancel while queued)
 *
 * Auth: `Authorization: Bearer <SAND_API_KEY>`.
 * Actual submission & polling run inside the Cloudflare Execution Worker
 * (`workers/execution/src/providers/sand-ai/`), enforcing >=10s poll spacing
 * for Sand AI's 20 req / 60s GET ceiling and omitting `watermark` (HTTP 400).
 */
export const sandAiAdapter: ProviderAdapter = {
  adapterType: AI_ADAPTER_TYPES.SAND_AI,

  async healthCheck({ apiKey, baseUrl, timeoutMs }: HealthCheckInput) {
    const start = Date.now()
    // Sand AI exposes no lightweight "list models" route on the Ark-compatible
    // prefix, so probe task retrieval with a non-existent id: 401/403 proves
    // invalid credentials, while 404/400 means authentication succeeded.
    const root = (baseUrl || AI_PROVIDER_ENDPOINTS.SAND_AI).replace(/\/$/, '')
    const url = `${root}/contents/generations/tasks/healthcheck-probe`

    try {
      const response = await safeFetch(url, {
        method: 'GET',
        headers: { Authorization: `Bearer ${apiKey}` },
        signal: AbortSignal.timeout(timeoutMs),
      })

      const latencyMs = Date.now() - start
      if (
        response.status === 401 ||
        response.status === 403 ||
        response.status >= 500
      ) {
        return {
          status: 'unavailable' as const,
          latencyMs,
          error: `HTTP ${response.status}`,
        }
      }
      return { status: 'available' as const, latencyMs }
    } catch (err) {
      return {
        status: 'unavailable' as const,
        latencyMs: Date.now() - start,
        error: err instanceof Error ? err.message : 'Unknown error',
      }
    }
  },
}
