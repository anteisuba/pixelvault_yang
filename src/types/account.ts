import { z } from 'zod'

/** 注销要把登录邮箱照着输一遍，服务端再核一次（不分大小写）。 */
export const CloseAccountRequestSchema = z.object({
  email: z.string().trim().min(1).max(320),
})
export type CloseAccountRequest = z.infer<typeof CloseAccountRequestSchema>
