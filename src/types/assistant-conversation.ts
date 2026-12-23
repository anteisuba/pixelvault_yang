import { z } from 'zod'

import { ASSISTANT_MEDIA_LIMITS } from '@/constants/assistant'
import {
  ASSISTANT_LORA_PICK_LIMITS,
  ASSISTANT_PROTOCOL_DOMAIN_IDS,
  type AssistantProtocolDomain,
} from '@/constants/assistant-protocol'
import { AssistantMediaReferenceSchema } from '@/types/assistant-media'
import { AssistantWorkspaceKeySchema } from '@/types/assistant-workspace'
import { AssistantOperatorRoundSummarySchema } from '@/types/assistant-operator'
import {
  AssistantLoraPickSchema,
  AssistantPromptBlockSchema,
  AssistantSetupBlockSchema,
} from '@/types/assistant-protocol'
import { LoraCandidateSchema } from '@/types/lora-candidate'
import {
  StudioOperatorHistoryEntrySchema,
  StudioOperatorPendingSchema,
} from '@/types/studio-operator-history'

/**
 * 一段对话归谁 —— **每个域一个槽**（A1，owner 2026-08-08 拍板「四档」）。
 *
 * ⚠ 改之前只有 `STUDIO` / `NODE_CANVAS` 两档：画布确实是隔离的（还额外按
 * `projectId` 分槽），但**图片 Studio / 视频 Studio / LoRA 三处全挤在 `STUDIO`
 * 这一个值里**——历史列表混着，而且 `use-prompt-assistant` 的模块级单例让切页面
 * 连内存里的对话都是同一份。两层都要分，只改一层等于没改。
 */
export const ASSISTANT_SURFACE_IDS = {
  imageStudio: 'IMAGE_STUDIO',
  videoStudio: 'VIDEO_STUDIO',
  lora: 'LORA',
  nodeCanvas: 'NODE_CANVAS',
  /** 卡片助手（第五张脸）：会话单独一份，只在角色页里看得到（owner 09-26）。 */
  cards: 'CARDS',
  /** 首页（第 9f 步）：还没开台就开口的那段对话记在这里；开过的台记在 `domainMark`。 */
  home: 'HOME',
} as const

export const ASSISTANT_SURFACES = [
  ASSISTANT_SURFACE_IDS.imageStudio,
  ASSISTANT_SURFACE_IDS.videoStudio,
  ASSISTANT_SURFACE_IDS.lora,
  ASSISTANT_SURFACE_IDS.nodeCanvas,
  ASSISTANT_SURFACE_IDS.cards,
  ASSISTANT_SURFACE_IDS.home,
] as const
export type AssistantSurfaceId = (typeof ASSISTANT_SURFACES)[number]

export const AssistantSurfaceSchema = z.enum(ASSISTANT_SURFACES)

/**
 * 对话域 → 存储槽。写成 `Record<AssistantProtocolDomain, …>`：协议那边加一个域而
 * 这里没跟上，编译期就红，不会安静地把新域的对话倒进旧槽。
 */
export const ASSISTANT_SURFACE_BY_DOMAIN: Record<
  AssistantProtocolDomain,
  AssistantSurfaceId
> = {
  [ASSISTANT_PROTOCOL_DOMAIN_IDS.image]: ASSISTANT_SURFACE_IDS.imageStudio,
  [ASSISTANT_PROTOCOL_DOMAIN_IDS.video]: ASSISTANT_SURFACE_IDS.videoStudio,
  [ASSISTANT_PROTOCOL_DOMAIN_IDS.lora]: ASSISTANT_SURFACE_IDS.lora,
  [ASSISTANT_PROTOCOL_DOMAIN_IDS.canvas]: ASSISTANT_SURFACE_IDS.nodeCanvas,
  [ASSISTANT_PROTOCOL_DOMAIN_IDS.cards]: ASSISTANT_SURFACE_IDS.cards,
  [ASSISTANT_PROTOCOL_DOMAIN_IDS.home]: ASSISTANT_SURFACE_IDS.home,
}

/**
 * Canvas / studio assistant persistence. Conversation is not product-capped —
 * values below are hard DoS guards only (must stay ≥ node-assistant request
 * limits so a successful turn never fails on the next upsert).
 */
export const ASSISTANT_CONVERSATION_LIMITS = {
  maxMessages: 500,
  maxContentLength: 100_000,
  titleMaxLength: 80,
  /** Soft window for non-canvas surfaces that still replay a short history. */
  replayWindow: 12,
} as const

export const AssistantConversationMessageSchema = z.object({
  id: z.string().trim().min(1).max(160).optional(),
  role: z.enum(['user', 'assistant']),
  content: z
    .string()
    .trim()
    .min(1)
    .max(ASSISTANT_CONVERSATION_LIMITS.maxContentLength),
  createdAt: z.string().datetime().optional(),
  mediaReferences: z
    .array(AssistantMediaReferenceSchema)
    .max(ASSISTANT_MEDIA_LIMITS.maxReferences)
    .optional(),
  /**
   * 档 3 交付的提示词载荷（`[[prompt]]` 块）。
   *
   * ⚠ **它持久化，而 `ask` / `next` 故意不持久化** —— 这两类东西不同性质：
   * 反问选项和收敛按钮是**那一轮的交互态**，恢复历史时重新点亮它们，点下去只会
   * 把一句过期的答复发出去；而提示词是**交付物**，三轮前写的那版今天填进提示词框
   * 依然完全正确。判据和「复制」按钮一样——复制从来就是常驻的。
   *
   * 不存的代价 2026-08-20 真机见过：刷新一次，整段对话的「填入提示词 / 填入负面 /
   * 设为 16:9」三个按钮全消失，只剩复制。用户得自己从正文里手抄。
   */
  promptDraft: AssistantPromptBlockSchema.optional(),
  /** 工作台配置提案（`[[setup]]` 块）。持久化理由同 `promptDraft`：也是交付物。 */
  setup: AssistantSetupBlockSchema.optional(),
  /**
   * 这条回答背后那次检索的 `ResearchRun.id`。
   *
   * ⚠ **只存 id，不存证据本体**（§3.6 验收明写）。证据包动辄几十 KB，塞进
   * messages 会让每次会话读写都拖着它走，而且同一份证据会在历史里复制 N 份。
   * 加载会话时按需从 `ResearchRun` 水合，分享快照静态渲染（分享页不查库）。
   *
   * 持久化的判据和 `promptDraft` 一样是**交付物 vs 交互态**：三轮前那次检索的
   * 来源清单今天点开依然是那些来源，和「复制」按钮一个道理。
   */
  researchRunId: z.string().trim().min(1).max(120).optional(),
  /**
   * LoRA 推荐（`[[lora]]` 块）—— 模型给的那一半：挑了哪个 candidateId、为什么、
   * 建议多少权重。
   *
   * 持久化的判据与 `promptDraft` 一字不差：**交付物 vs 交互态**。推荐卡是交付物
   * ——三轮前推荐的那把 LoRA，今天点「导入并挂载」依然是对的那一把，和「复制」
   * 按钮一个道理。不存的代价是刷新一次整段推荐变成一句白话。
   */
  loraPicks: z
    .array(AssistantLoraPickSchema)
    .max(ASSISTANT_LORA_PICK_LIMITS.maxPicks)
    .optional(),
  /**
   * 这一轮**被挑中的**那几条候选本体 —— 卡面上的名字/作者/许可/触发词/导入载荷
   * 全在这里，模型输出里一个事实字段都没有。
   *
   * ⚠ **只存被挑中的（≤3），不存整轮候选（≤6）**：没被挑中的那几条在界面上不
   * 出现，存了只是让每条历史消息多背几 KB。与 `researchRunId` 那条「证据本体不
   * 进 messages」是同一个取舍，只是这里没有可以按 id 水合的库表 —— 候选是那一
   * 刻的上游快照，重搜一次拿到的不是同一份，所以本体必须跟着走。
   */
  loraCandidates: z
    .array(LoraCandidateSchema)
    .max(ASSISTANT_LORA_PICK_LIMITS.maxPicks)
    .optional(),
  /**
   * 操作员线程的那一条**可读痕迹**（P4-B）。
   *
   * ⭐ 判据仍是 `promptDraft` 那条**交付物 vs 交互态**，只是这里的答案更狠：
   * 操作员线程里能点的东西（撤销 / 还原这轮 / 联网候选的「选用」/ primed 的生成键）
   * **一个都不存**。它们不是交付物，是「对当前表单的控制权」，而重新加载之后表单
   * 早就不是当时那张 —— 画布那边的原话是「一条几分钟前针对另一张图的提案，重新
   * 加载后再点应用只会做错事」。恢复一段历史 = 恢复**对话可读性**，不恢复控制权。
   * 结构上的保证见 `types/studio-operator-history.ts` 的头注：那个类型里没有任何
   * 字段装得下 `inverse`。
   *
   * ⚠ `.catch(undefined)`：这一格是**只读装饰**。载荷哪天读不出来（旧版本写的、
   * 或者协议改过），该退化成一条纯文本消息，⛔ 不该让整条消息在 `sanitizeMessages`
   * 里被判非法丢掉 —— 那是「用户的历史凭空少一段」，比少一个图标坏得多。
   */
  operator: StudioOperatorHistoryEntrySchema.optional().catch(undefined),
  /**
   * 这条消息之后**还没决定的那一下**（owner 09-27 刷新丢卡）—— 只挂在最后一条上，
   * 判据见 `StudioOperatorPendingSchema`。⚠ 同上 `.catch(undefined)`：读不出来就当没有。
   */
  operatorPending: StudioOperatorPendingSchema.optional().catch(undefined),
  /**
   * **这段会话属于哪台图片工作台**（`image-natural` / `image-tags`）。
   *
   * ⭐ 只盖在**首条消息**上，由服务端在保存时盖（客户端不必给）：图片工作台分两台，
   * 而库里的 `surface` 只有一个 `IMAGE_STUDIO`。其余几个工作区都能从 `surface` +
   * `projectId` 直接推出来，所以不需要这一格。没有戳的图片会话（两台分开之前的
   * 历史）归自然语言台。
   * ⛔ 不为它加列、不写迁移（owner 规矩：不加 migration / 兼容层）。
   * ⚠ `.catch(undefined)`：读不出来就当没有戳，⛔ 不让一条坏值整段会话读不出来。
   */
  workspaceKey: AssistantWorkspaceKeySchema.optional().catch(undefined),
  /**
   * **这段会话是和哪张角色卡聊**（聊天模式，附录L）。缺席 = 工作会话。
   *
   * ⭐ 同 `workspaceKey`：只盖在**首条消息**上，由服务端按保存请求里的 `chatCharacterId` 盖；
   * ⛔ 不加列、不写迁移。模式跟会话走，同一段会话不切。
   * ⚠ `.catch(undefined)`：读不出来就当工作会话。
   */
  chatCharacterId: z.string().uuid().optional().catch(undefined),
})

export type AssistantConversationMessageStored = z.infer<
  typeof AssistantConversationMessageSchema
>

export const UpsertAssistantConversationRequestSchema = z.object({
  id: z.string().uuid().optional(),
  workspaceKey: AssistantWorkspaceKeySchema,
  surface: AssistantSurfaceSchema,
  projectId: z.string().trim().min(1).max(160).optional().nullable(),
  messages: z
    .array(AssistantConversationMessageSchema)
    .max(ASSISTANT_CONVERSATION_LIMITS.maxMessages),
  /** 聊天会话绑的角色卡（附录L）；服务端盖到首条消息上。缺席 = 工作会话。 */
  chatCharacterId: z.string().uuid().optional(),
})

export type UpsertAssistantConversationRequest = z.infer<
  typeof UpsertAssistantConversationRequestSchema
>

/** 翻页书签 `<更新时间>_<编号>` = 上一页最后那一段；时间会并列，所以带上编号。 */
const AssistantConversationCursorSchema = z
  .string()
  .transform((value) => {
    const [updatedAt = '', id = ''] = value.split('_')
    return { updatedAt, id }
  })
  .pipe(z.object({ updatedAt: z.coerce.date<string>(), id: z.string().uuid() }))

/** 会话不按台分（第 9d 步）：列的是这个人全部的会话，⛔ 不按工作区圈。 */
export const ListAssistantConversationsQuerySchema = z.object({
  operatorOnly: z.boolean().optional(),
  limit: z.coerce.number().int().min(1).max(50).optional(),
  /** 只搜标题。 */
  q: z
    .string()
    .trim()
    .max(ASSISTANT_CONVERSATION_LIMITS.titleMaxLength)
    .optional(),
  cursor: AssistantConversationCursorSchema.optional(),
})

export type ListAssistantConversationsQuery = z.infer<
  typeof ListAssistantConversationsQuerySchema
>

/** 按 id 取他自己的一段（第 9d 步：不按工作区圈）；没给 id = 他最近的一段。 */
export const GetAssistantConversationQuerySchema = z.object({
  id: z.string().uuid().optional(),
  operatorOnly: z.boolean().optional(),
})

export type GetAssistantConversationQuery = z.infer<
  typeof GetAssistantConversationQuerySchema
>

/**
 * 落在 `AssistantConversation.rounds` 那一列里的东西（v2 §7.2 / §7.4）。
 *
 * ⚠ 形状**直接复用协议那一份**（`AssistantOperatorRoundSummarySchema`），⛔ 不另
 * 写一份「存储版」：两边但凡差一个字段，就会出现「发给客户端的那条」与「存下来的
 * 那条」不是同一件事 —— 而 §7.7 的编辑要把改过的那条原样写回这一列。
 * ⚠ 读出来时**逐条 `safeParse`、读不出来的那条丢掉**（服务端 `sanitizeRounds`），
 * 判据与消息上的 `operator` 那一格逐字同源：这一列是只读装饰，某一条读不出来
 * （旧版本写的 / 协议改过）⛔ 不该让整段会话读不出来。
 */
export const AssistantConversationRoundSchema =
  AssistantOperatorRoundSummarySchema

export type AssistantConversationRoundStored = z.infer<
  typeof AssistantConversationRoundSchema
>

export interface AssistantConversationRecord {
  id: string
  workspaceKey: string | null
  surface: AssistantSurfaceId
  projectId: string | null
  title: string | null
  /** 聊天会话绑的角色卡（首条消息上的戳）；工作会话是 `null`。 */
  chatCharacterId: string | null
  messages: AssistantConversationMessageStored[]
  /** 每轮结账的结论记录（§7.2）。⚠ 读不出来的条目按丢弃处理，⛔ 不作废整段会话。 */
  rounds: AssistantConversationRoundStored[]
  createdAt: string
  updatedAt: string
}

export interface AssistantConversationSummary {
  id: string
  workspaceKey: string | null
  surface: AssistantSurfaceId
  projectId: string | null
  title: string | null
  updatedAt: string
  messageCount: number
  /**
   * 聊天会话绑的角色（附录L）：会话菜单按它分组。卡删了 `name` 读不到时 `null` 整格 ——
   * 照工作会话列（服务端那一轮也照工作模式答）。⚠ 可选：老测试里现造的 summary 不必给。
   */
  /** `userRole`：你在她故事里是谁（卡上 `pv.chatUserRole`，没写 = 空串）。 */
  chatCharacter?: { id: string; name: string; userRole: string } | null
  /**
   * 这条会话是**操作员线程**（P4-B），不是旧助手那种纯对白。
   *
   * ⚠ 存在的理由是两套助手**共用同一个 surface**：音频工作台的旧助手（域回落到
   * `image`）与图片工作台的操作员，写进去的都是 `IMAGE_STUDIO`。不分开的表现是
   * 操作员的会话菜单里混着一串点开只有白文本的旧对话 —— 而「点不动的历史比没有
   * 历史更糟」这句话，P2 那颗壳的注释里已经写过一次。
   * ⚠ 可选：老客户端 / 测试里现造的 summary 不必给这个键。
   */
  operatorThread?: boolean
  /**
   * 这段对话最后开着的台（第 9f 步 9f-3「台跟着对话走」）：台的地址；null = 没开台。
   * ⚠ 可选：老测试里现造的 summary 不必给。
   */
  bench?: string | null
}

/** 会话列表的一页；`nextCursor` 原样递回来就是下一页，`null` = 没有更多了。 */
export interface AssistantConversationPage {
  items: AssistantConversationSummary[]
  nextCursor: string | null
}

/** 读一段：比存下来的多一格「和谁聊」——名字要查角色卡，存的那一下用不上。 */
export interface AssistantConversationDetail extends AssistantConversationRecord {
  chatCharacter: NonNullable<
    AssistantConversationSummary['chatCharacter']
  > | null
}

export interface AssistantConversationShare {
  token: string
  expiresAt: string
}

/**
 * 分享页画得出来的那几格。⛔ 直接用存下来的那条消息：草稿、台面设置、过程记录、角色编号
 * 都是对话主人自己的，不随链接给出去；新加的字段默认也不带。
 */
export const SharedAssistantConversationMessageSchema =
  AssistantConversationMessageSchema.pick({
    id: true,
    role: true,
    content: true,
    createdAt: true,
  }).extend({
    mediaReferences: z
      .array(AssistantMediaReferenceSchema.omit({ nodeId: true, source: true }))
      .optional(),
  })

export type SharedAssistantConversationMessage = z.infer<
  typeof SharedAssistantConversationMessageSchema
>

export interface SharedAssistantConversationRecord {
  id: string
  surface: AssistantSurfaceId
  title: string | null
  messages: SharedAssistantConversationMessage[]
  createdAt: string
  updatedAt: string
}

/**
 * **就地改一条结论记录**（v2 §7.7，commit #13）—— `PATCH /api/assistant/conversation`。
 *
 * ⭐ 只收三栏文字 + 钉住那一列：`evidenceRefs` 是服务端按证据本分配的编号，`createdAt` /
 * `roundIndex` 是它的身份 —— 让客户端改这几样，等于让它把一条记录指向别的证据、
 * 或者顶掉另一轮。⛔ 别为「顺手也能改证据」放宽。
 * ⚠ `editedByUser` **不收**：它是服务端写的事实（「这一条被人改过」），收上来就
 * 意味着客户端可以把改过的那条重新标成模型写的，而 §7.2 的纪律正是不许它被
 * 悄悄盖回去。
 * ⚠ 三栏的长度与条数**与协议那一份逐字同源**（`ROUND_LIMITS`）：放宽这里等于
 * 让用户写一条下一轮注入不进系统提示的记录。
 */
export const UpdateAssistantConversationRoundRequestSchema = z.object({
  id: z.string().uuid(),
  workspaceKey: AssistantWorkspaceKeySchema,
  roundIndex: z.number().int().nonnegative(),
  facts: AssistantConversationRoundSchema.shape.facts.optional(),
  decisions: AssistantConversationRoundSchema.shape.decisions.optional(),
  todos: AssistantConversationRoundSchema.shape.todos.optional(),
  /**
   * **钉住 / 取消钉住**（2026-09-12 实测第三组 B）—— 客户端把这一轮钉住的那几条
   * 整列发上来（⛔ 不做「加一条 / 减一条」的增量口：两个面板同时钉的时候，增量
   * 口要在服务端合并，而合并规则会与客户端那份各算各的）。
   * ⚠ 它与三栏文字**各自可缺席**：钉住不是一次就地编辑，所以只带这一列的 PATCH
   * ⛔ 不该把记录标成 `editedByUser`（那个标记的含义是「下一轮注入用户这一版」）。
   */
  pinnedEvidence: AssistantConversationRoundSchema.shape.pinnedEvidence,
})

export type UpdateAssistantConversationRoundRequest = z.infer<
  typeof UpdateAssistantConversationRoundRequestSchema
>

/**
 * 记下这段对话最后开着的台（9f-3）：`/studio/<台>[/<页>]`；null = 收起了台。只认台的地址，
 * ⛔ 存任意字符串（点列表时要拿它当跳转地址）。
 */
export const SetAssistantConversationBenchRequestSchema = z.object({
  bench: z
    .string()
    .max(80)
    .regex(/^\/studio\/[a-z0-9-]+(?:\/[a-z0-9-]+)*$/)
    .nullable(),
})

export const RenameAssistantConversationRequestSchema = z.object({
  title: z
    .string()
    .trim()
    .min(1)
    .max(ASSISTANT_CONVERSATION_LIMITS.titleMaxLength),
})
