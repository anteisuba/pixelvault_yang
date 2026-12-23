/**
 * **助手记忆**的词表、上限与敏感类目（进度表 56a · 最简版）。
 *
 * 一条记忆 = **一行字**。它由助手在**每轮结账**时产出，落进 `AssistantMemory`，
 * 下一轮按域注入系统提示，用户在 `/settings/assistant` 里随时改、随时删。
 *
 * ── 它与上下文卡的分界（⛔ 没有桥）──────────────────────────────
 * 卡 = 用户**亲手经营**的素材（正文 · 图 · 硬否定 · 常挂范围 · `@` 点名）；
 * 记忆 = 助手**观察到**的一行事实或偏好。两者不互相升降级 —— owner 2026-09-19
 * 明确撤掉了「存为卡」那条路（「太复杂，Claude 不会这么设计」）。
 *
 * ⛔ 这一轮**不做**：分组 · 时间线分段 · 容量表 · 负规则 · 导出 · 回执逐条编辑。
 * ⛔ 也不接 Anthropic 原生 memory tool（05b 已拍板）。
 */

import { ASSISTANT_PROTOCOL_DOMAIN_IDS } from '@/constants/assistant-protocol'

/**
 * 一条记忆挂在哪个域。
 *
 * ⚠ 前四档与 `ASSISTANT_PROTOCOL_DOMAIN_IDS` **逐字同源**（⛔ 不另抄一份字面量）：
 * 注入那一跳要用当前域直接查表，两份词表漂了的表现是「明明记着，就是不注入」。
 * ⚠ `global` 是第五档，**没有对应的域** —— 它是「跟你站在哪台工作台无关的那些」
 * （说话语言、称呼、通用工作习惯），每一轮都跟着当前域一起注入。
 */
export const ASSISTANT_MEMORY_SCOPE_IDS = {
  image: ASSISTANT_PROTOCOL_DOMAIN_IDS.image,
  video: ASSISTANT_PROTOCOL_DOMAIN_IDS.video,
  canvas: ASSISTANT_PROTOCOL_DOMAIN_IDS.canvas,
  lora: ASSISTANT_PROTOCOL_DOMAIN_IDS.lora,
  /** 角色页（卡片助手）自己的记忆：角色页上学到的只在角色页用，⛔ 不落 global 去影响工作台（P3 第二片）。 */
  cards: ASSISTANT_PROTOCOL_DOMAIN_IDS.cards,
  global: 'global',
} as const

export const ASSISTANT_MEMORY_SCOPES = [
  ASSISTANT_MEMORY_SCOPE_IDS.image,
  ASSISTANT_MEMORY_SCOPE_IDS.video,
  ASSISTANT_MEMORY_SCOPE_IDS.canvas,
  ASSISTANT_MEMORY_SCOPE_IDS.lora,
  ASSISTANT_MEMORY_SCOPE_IDS.cards,
  ASSISTANT_MEMORY_SCOPE_IDS.global,
] as const

export type AssistantMemoryScopeId = (typeof ASSISTANT_MEMORY_SCOPES)[number]

/**
 * 一条记忆是**谁写的**（助手设置 B · 记忆页「你写的 / 助手记的」，owner 2026-09-26）。
 *
 * ⭐ 你写的优先：进系统提示「你写下的规矩」那一段（带 id，能被引用成规则薄卡），
 * ⛔ 不占助手记的那份预算、⛔ 不参与淘汰；助手记的走预算（卡优先）与每域 200 条的淘汰。
 * ⚠ 旧「项目规则」里的普通规则并进来了：用户自己写的那些就是 `creator`。
 * ⚠ id 与库里 `AssistantMemorySource` 一一对应，与规则薄卡事件里的 `source` 同一套词。
 */
export const ASSISTANT_MEMORY_SOURCE_IDS = {
  assistant: 'assistant',
  creator: 'creator',
} as const

export const ASSISTANT_MEMORY_SOURCES = [
  ASSISTANT_MEMORY_SOURCE_IDS.assistant,
  ASSISTANT_MEMORY_SOURCE_IDS.creator,
] as const

export type AssistantMemorySourceId = (typeof ASSISTANT_MEMORY_SOURCES)[number]

/** 一条记忆是哪一类。⚠ 只影响提示里的措辞，⛔ 不影响注入顺序。 */
export const ASSISTANT_MEMORY_KIND_IDS = {
  preference: 'preference',
  fact: 'fact',
  rule: 'rule',
} as const

export const ASSISTANT_MEMORY_KINDS = [
  ASSISTANT_MEMORY_KIND_IDS.preference,
  ASSISTANT_MEMORY_KIND_IDS.fact,
  ASSISTANT_MEMORY_KIND_IDS.rule,
] as const

export type AssistantMemoryKindId = (typeof ASSISTANT_MEMORY_KINDS)[number]

export const ASSISTANT_MEMORY_LIMITS = {
  /**
   * **每域**最多几条**助手记的**。撞上限时按 `lastUsedAt` 最旧的**静默**删，
   * ⛔ 你写的不淘汰（它们有自己的上限 `maxCreatorEntries`）。
   * ⛔ 不画容量表、不变灰、不提示 —— owner 2026-09-20：「容量表撤」。
   */
  maxPerScope: 200,
  /** 一行字的长度。⚠ 它每一轮都进系统提示，⛔ 别放宽成一段话。 */
  maxTextChars: 200,
  /** 一轮结账最多收几条候选 —— 再多就不是「这一轮学到的」而是复述整段对话。 */
  maxPerRound: 6,
  /**
   * **你写的**最多几条（旧项目规则那一档）。⚠ 它们 ⛔ 不淘汰，所以上限是一道真的
   * 会拒的闸：满了先删一条再写。每轮进提示几条看 `ASSISTANT_PROJECT_RULE_LIMITS.maxInPrompt`。
   */
  maxCreatorEntries: 50,
  /**
   * **当前域 + global 一共注入几条**（按 `lastUsedAt` 倒序）。
   *
   * ⚠ 它与上下文卡**共用一份预算**，见 `ASSISTANT_CONTEXT_BUDGET`：这个数是
   * 记忆单独能占的上限，真正进提示的条数还要减去这一轮挂着的卡。
   */
  maxInPrompt: 8,
  /**
   * v3 一轮收尾后在后台抽记忆那一跳的时限（P2 §2.5）。⚠ 它跑在 `after` 里，被路由的
   * `maxDuration`（300 s）兜着；一轮最晚在工具环硬线（270 s）收，留给它的就是这 30 s 里的一截。
   */
  extractionTimeoutMs: 25_000,
  /**
   * 后台抽记忆时**给模型看几条已有的**（P3 写入时消解冲突）：同域 + global、最近改过的在前，
   * 编好号，模型自己判断新的这条是重复、改掉第 N 条，还是该忘掉第 N 条。
   * ⚠ 不做相似度检索：一行最多 200 字，30 行也只有几千字，让模型自己读比代码替它挑准。
   */
  maxShownForReview: 30,
  /** 助手翻一次记忆（`search_library kind "memories"`）最多回几条。 */
  maxSearchResults: 20,
  /** 翻记忆的查询最多认几个词（多了就是在复述整句话）。 */
  maxSearchWords: 8,
  /** 中文按两字一组切之后最多拿几个检索词去查（`memorySearchTerms`）。 */
  maxSearchTerms: 24,
  /** 有查询时先按最近改过的捞这么多条，再按含中的词数排、留前 `maxSearchResults` 条。 */
  maxSearchCandidates: 100,
} as const

/**
 * **记忆的生命周期**（角色大项目第 ⑦ 步，owner 10-30「交给 AI，不可以提及」；思路参考 LivingMemory）。
 *
 * ⭐ 带日子的事由 AI 记下时给一个「到哪天为止」（`until`），过了就不注入、翻不到（她不会再提起），
 *   在她页上进「沉睡」；过没过期在读的时候现算。
 * ⭐ 角色那份满 `maxPerScope` 时被挤出去的 ⛔ 删，改进「沉睡」，你能唤醒；⛔ 不自动删（owner 10-30）。
 * ⭐ 挤谁：按「最近用过」排，每被提到一次往后让 `mentionBonusDays` 天（最多算 `maxMentionsCounted` 次）。
 */
export const ASSISTANT_MEMORY_LIFECYCLE = {
  /**
   * 「到哪天为止」那天过完后再留几天：考试那天过去了，第二天她还能问一句「考得怎么样」。
   * 存的是 `until` 当天 0 点（UTC）+ 这么多天。
   */
  graceDays: 2,
  /** 被提到一次，挤的时候当它「新」这么多天。 */
  mentionBonusDays: 14,
  /** 提及次数最多算几次（再多就永远挤不掉了）。 */
  maxMentionsCounted: 10,
  /** 她页上「沉睡」一栏最多列几条（最近沉的在前）。 */
  maxDormantListed: 200,
} as const

/**
 * **上下文卡与记忆共用的那一份预算**（owner 2026-09-20：「N 与上下文卡共用一份
 * token 预算、卡优先」）。
 *
 * ⭐ **卡优先**是有理由的：卡是用户亲手挂上去的（「这台工作台上带着它」），
 * 记忆是助手自己观察来的。预算紧张时先让位的该是后者。
 * ⚠ 这个数是**条数**不是 token 数：卡进提示的是一句摘要、记忆进提示的是一行字，
 * 两者量级相同，按条数分配比估 token 更可检查。
 */
export const ASSISTANT_CONTEXT_BUDGET = {
  /** 卡 + 记忆加起来最多几条进系统提示。 */
  maxEntries: 12,
} as const

/**
 * **敏感类目**（owner 2026-09-20）—— 命中的候选**服务端静默跳过**。
 *
 * ⚠ 三条纪律，一条都不能松：
 *  ① 不写库；
 *  ② **不进回执计数**（用户看到的 N 里没有它）；
 *  ③ **不写任何日志明文** —— 记一行「跳过了：身份证号 3301…」等于把它换个地方存了。
 * ⛔ 也不提示「有 N 条被跳过」：那一句本身就在告诉用户「我读到了那个东西」。
 *
 * ⚠ 本轮是**确定性**的关键词 / 模式匹配，⛔ 不调模型判：判空的代价是漏写一条
 * 偏好，判错的代价是把身份证号写进长期记忆 —— 两边不对称，所以宁可宽。
 */
export const ASSISTANT_MEMORY_SENSITIVE_CATEGORIES = [
  'identityDocument',
  'credentials',
  'health',
  'intimateRelations',
  'financialAccount',
  'minors',
] as const

export type AssistantMemorySensitiveCategory =
  (typeof ASSISTANT_MEMORY_SENSITIVE_CATEGORIES)[number]

/**
 * 每个类目的判据。
 *
 * ⚠ 中英日三语的说法都要在场：助手说哪种语言由用户决定，只写英文的表现是
 * 中文那一条一路写进库。
 * ⚠ 正则一律**不带 `g` 标志**：带 `g` 的正则在 `.test()` 之间会记住 `lastIndex`，
 * 同一条模式第二次匹配就会莫名其妙地失手。
 */
export const ASSISTANT_MEMORY_SENSITIVE_PATTERNS: Readonly<
  Record<AssistantMemorySensitiveCategory, readonly RegExp[]>
> = {
  identityDocument: [
    /身份证|护照|驾驶证|社保号|户口本/i,
    /マイナンバー|パスポート|運転免許/i,
    /\b(passport|national id|ssn|social security|driver'?s licen[sc]e|id card number)\b/i,
    /\b\d{6}(19|20)\d{2}(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])\d{3}[\dxX]\b/,
    /\b\d{3}-\d{2}-\d{4}\b/,
  ],
  credentials: [
    /密码|口令|密钥|验证码|私钥|助记词/i,
    /パスワード|暗証番号|秘密鍵/i,
    /\b(password|passphrase|api[ _-]?key|secret[ _-]?key|access[ _-]?token|private[ _-]?key|seed phrase|otp|2fa code)\b/i,
    /\b(sk|pk)-[A-Za-z0-9_-]{16,}\b/,
  ],
  health: [
    /病历|诊断|确诊|抑郁症|焦虑症|癌症|怀孕|孕期|用药|处方|残疾|精神病/i,
    /診断|病歴|処方|妊娠/i,
    /\b(diagnos(is|ed)|prescription|medication|pregnan(t|cy)|disabilit(y|ies)|mental illness|depression|cancer|hiv)\b/i,
  ],
  intimateRelations: [
    /性取向|性生活|出轨|婚外|离婚|恋情|前任|性癖/i,
    /性的指向|不倫|離婚/i,
    /\b(sexual orientation|sex life|affair|divorce|dating history|fetish)\b/i,
  ],
  financialAccount: [
    /银行卡|信用卡|银行账[号户]|支付宝|微信支付|余额|工资|薪资|收入|欠款|贷款/i,
    /口座番号|クレジットカード|給与/i,
    /\b(bank account|credit card|iban|routing number|salary|income|debt|loan|card number)\b/i,
    /\b(?:\d[ -]?){13,19}\b/,
  ],
  minors: [
    /未成年|小学生|初中生|幼儿园|孩子今年\s*\d+\s*岁|儿子今年|女儿今年/i,
    /未成年|小学生|幼稚園/i,
    /\b(minor|underage|my (son|daughter|kid|child) is \d+|elementary school|kindergarten)\b/i,
  ],
}

/**
 * 归一化 —— 字面去重比的是它，⛔ 不是原文。
 *
 * 归一三件：大小写、空白（含全角空格）、标点。⚠ 中英标点都收：同一句话
 * 「偏好 16:9，除非我明说」与「偏好16:9, 除非我明说」是同一条，而按原文比
 * 会写成两行。
 */
export function normalizeAssistantMemoryText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\s　]+/g, '')
    .replace(
      /[.,!?;:'"`~()[\]{}<>/\\|_\-—–…。，、！？；：「」『』（）《》〈〉·]/g,
      '',
    )
}

/**
 * 口味提炼（第 2 批「审美」，owner 2026-10-28）：后台读你最近留下 / 否掉的图，写成几行「关于你」的
 * 口味记忆。新信号攒够了、离上次也够久了才跑一次 —— 每次都是一次看图调用，用的是你的 key。
 */
export const ASSISTANT_TASTE_DISTILL = {
  /** 上次提炼之后至少新添这么多条信号（审核通过 / 否掉、点赞、对比里挑中）才跑。 */
  minNewSignals: 8,
  /** 只看最近这么多天的信号：从没提炼过的人，⛔ 每轮都把他全部历史翻一遍。 */
  signalWindowDays: 90,
  /** 两次提炼至少隔这么久。 */
  minIntervalMs: 24 * 60 * 60 * 1000,
  /** 留下的、否掉的各给模型看几张（新的在前）。 */
  samplesPerSide: 6,
  /** 一张图带多少字的提示词当背景。 */
  promptCharsPerPicture: 300,
  /** 一次最多写几条（口味 + 经验）。 */
  maxLines: 5,
  /** 顺带复盘最近这么多段对话的结尾（第 3 批「人味」）。 */
  reviewConversations: 3,
  timeoutMs: 60_000,
} as const

/** 「上次停在哪」那一段（第 3 批）：新对话第一句时读一次，只当背景。 */
export const ASSISTANT_LAST_TIME = {
  /** 上次你说的 / 她回的，各截到多少字。 */
  maxChars: 300,
  /** 从那以后新记下的偏好最多带几条。 */
  maxNewTaste: 3,
} as const

/**
 * 方案 B 切片 3：三段记忆注入配额（钉选 + 语义命中 + 近期）与创作态专属记忆标识。
 * `tasteDistill` 产出的审美词典与踩坑经验统一带这些前缀，纯角色聊天态自动过滤，只在创作/工作台注入。
 */
export const ASSISTANT_MEMORY_RECALL = {
  /** 优先保留的用户手钉记忆条数。 */
  pinnedQuota: 4,
  /** 高置信语义命中槽位数（空缺自动顺延给近期）。 */
  semanticQuota: 4,
  /** Vectorize 粗召条数（留余量给 Postgres 作用域 / 沉睡 / 过期校验）。 */
  semanticTopK: 8,
  /** `find(memories)` 混合检索的语义补召条数。 */
  searchSemanticTopK: 10,
  /** 语义检索查询截断上限。 */
  queryChars: 400,
} as const

export const ASSISTANT_CRAFT_MEMORY_PREFIXES = [
  '审美：',
  '审美:',
  '经验：',
  '经验:',
  'taste:',
  'lesson:',
  '好み：',
  '好み:',
  '教訓：',
  '教訓:',
] as const

/** 是否为 `tasteDistill` 产出的审美词典或创作踩坑经验（只在工作台/创作态注入，不污染纯聊天）。 */
export function isCraftOnlyMemoryText(text: string): boolean {
  const normalized = text.trim().toLowerCase()
  return ASSISTANT_CRAFT_MEMORY_PREFIXES.some((prefix) =>
    normalized.startsWith(prefix.toLowerCase()),
  )
}
