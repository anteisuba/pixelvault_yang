import { RATE_LIMIT_CONFIGS } from '@/constants/config'
import { createApiDownloadRoute } from '@/lib/api-route-factory'
import { exportAccountData } from '@/services/account-export.service'

/** 导出我的数据：一个边读库边发的 JSON 文件。 */
export const GET = createApiDownloadRoute({
  routeName: 'GET /api/account/export',
  rateLimit: RATE_LIMIT_CONFIGS.accountExport,
  handler: exportAccountData,
})
