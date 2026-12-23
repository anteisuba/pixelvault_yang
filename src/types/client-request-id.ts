import { z } from 'zod'

/**
 * 提交生成时浏览器自带的一次性编号：同一次点击重发还是它，服务端据此只建一个任务
 * （`submit-idempotency.service`）。没带（MCP、老页面）就是普通提交。
 * 各提交 schema 有的带整体检查、不能 `.extend`，一律用 `.and(ClientRequestIdSchema)` 接上。
 */
export const ClientRequestIdSchema = z.object({
  clientRequestId: z.uuid().optional(),
})
