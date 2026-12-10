/**
 * 她在对话里说话（②c，聊天并回对话）—— 气泡节奏、念出来的语气标签、学说法。
 *
 * 原来跟着配音间的聊天（`/studio/audio`）走；10-26 聊天房间删了，留下的这几样对话还在用。
 */

/**
 * 像发消息一样（10-26「更像真人」F）：后一个气泡前「正在输入…」停一会儿，前一个越长停得越久（封顶）。
 * 10-26 用户定（样件 F）：500ms + 每字 70ms；封顶只防一行写成一大段时干等。
 */
export const CHAT_BUBBLE_PAUSE = {
  baseMs: 500,
  perCharMs: 70,
  maxMs: 4000,
} as const

/**
 * Fish Drama 3 认的成对标签：只改包在里面的那几个字（念出来的语气）。
 */
export const DRAMA_PAIRED_TAGS = [
  'whisper',
  'emphasis',
  'soft',
  'fast',
  'slow',
  'stress',
  'forceful',
] as const

/**
 * 学说法（F）：你在对话里每说这么多句，她从你最近的话里挑几个口头禅记到角色卡上；
 * 一次看最近多少句你的话、最多记几个、每句最多读多少字。
 */
export const CHAT_LEARN_PHRASES = {
  everyUserLines: 8,
  readUserLines: 30,
  maxNewPerRun: 4,
  lineMaxChars: 2_000,
} as const

/**
 * 配音台「语气」菜单（用户 10-27：情绪要齐）：Fish 官方标记表照抄，点一个就把 `[标记]` 插到光标处。
 * 表在 https://docs.fish.audio/developer-guide/core-features/emotions ；S2.1 / Drama 3 都认，
 * 写在句首管整句、句中管从那儿往后，音效后面要跟着那声的字（`[laughing] 哈哈`）。
 * `id` 是文案键，`tag` 是写进台词的那个词（⛔ 自造词，表里查不到的不放）。
 */
export const VOICE_CUE_GROUPS = [
  {
    id: 'emotion',
    cues: [
      'happy',
      'sad',
      'angry',
      'excited',
      'calm',
      'nervous',
      'confident',
      'surprised',
      'satisfied',
      'delighted',
      'scared',
      'worried',
      'upset',
      'frustrated',
      'depressed',
      'empathetic',
      'embarrassed',
      'disgusted',
      'moved',
      'proud',
      'relaxed',
      'grateful',
      'curious',
      'sarcastic',
    ].map((tag) => ({ id: tag, tag })),
  },
  {
    id: 'emotionMore',
    cues: [
      'disdainful',
      'unhappy',
      'anxious',
      'hysterical',
      'indifferent',
      'uncertain',
      'doubtful',
      'confused',
      'disappointed',
      'regretful',
      'guilty',
      'ashamed',
      'jealous',
      'envious',
      'hopeful',
      'optimistic',
      'pessimistic',
      'nostalgic',
      'lonely',
      'bored',
      'contemptuous',
      'sympathetic',
      'compassionate',
      'determined',
      'resigned',
    ].map((tag) => ({ id: tag, tag })),
  },
  {
    id: 'tone',
    cues: [
      { id: 'hurried', tag: 'in a hurry tone' },
      { id: 'shouting', tag: 'shouting' },
      { id: 'screaming', tag: 'screaming' },
      { id: 'whispering', tag: 'whispering' },
      { id: 'soft', tag: 'soft tone' },
      { id: 'emphasis', tag: 'emphasis' },
    ],
  },
  {
    id: 'sound',
    cues: [
      { id: 'laughing', tag: 'laughing' },
      { id: 'chuckling', tag: 'chuckling' },
      { id: 'sobbing', tag: 'sobbing' },
      { id: 'cryingLoudly', tag: 'crying loudly' },
      { id: 'sighing', tag: 'sighing' },
      { id: 'groaning', tag: 'groaning' },
      { id: 'panting', tag: 'panting' },
      { id: 'gasping', tag: 'gasping' },
      { id: 'yawning', tag: 'yawning' },
      { id: 'snoring', tag: 'snoring' },
      { id: 'clearThroat', tag: 'clear throat' },
    ],
  },
  {
    id: 'pause',
    cues: [
      { id: 'shortPause', tag: 'break' },
      { id: 'longPause', tag: 'long-break' },
    ],
  },
] as const satisfies readonly {
  id: string
  cues: readonly { id: string; tag: string }[]
}[]

/**
 * 她此刻的心情（10-31 owner「聊天加入这三层」）：回之前先想一步——这句话让她什么心情、怎么对你、回不回。
 * - 心情 ⛔ 给你看（owner「心情不能让用户看见」），存在卡的 `extensions` 里；
 * - 强度 0–3，按真实时间消：每 `fadeHours` 小时降一档（吵完马上回来还冷着，隔一晚基本好了）；
 * - 「不回」只在真不高兴（强度 ≥ `silentMinIntensity`）时作数，最多连着 `maxSilentRun` 次，再下一句至少回一两个字；
 * - 想这一步只看最近 `recentLines` 句、每句截 `lineChars` 字；超过 `timeoutMs` 就当没想，照常回。
 */
export const CHAT_MOOD = {
  extensionKey: 'pv.chatMood',
  maxIntensity: 3,
  fadeHours: 3,
  silentMinIntensity: 2,
  maxSilentRun: 2,
  recentLines: 12,
  lineChars: 300,
  traitChars: 300,
  moodChars: 20,
  noteChars: 120,
  queryChars: 160,
  promptChars: 12_000,
  /** 方案 B 切片 4：轻认知前哨硬超时 2.5s，超时优雅降级不卡主回复。 */
  timeoutMs: 2_500,
} as const

/** 回不回：正常回 / 只回一两个字 / 不回。 */
export const CHAT_REPLY_MODES = ['full', 'brief', 'none'] as const

/**
 * 方案 B 切片 4 轻认知前哨（System 1）判定的当轮意图态：
 * - `chat`：日常闲聊 / 情绪倾诉 / 互动拌嘴（L3 零表单噪音）
 * - `lookup`：查资料 / 翻作品 / 问事实或过往记录（不展开草稿表单）
 * - `craft`：明确生图 / 改提示词 / 调规格 / 换模型 / 开台
 * - `mixed`：边聊边带创作需求（保留角色情绪与对话感，同时展开草稿与审美记忆）
 */
export const ASSISTANT_TURN_INTENTS = [
  'chat',
  'lookup',
  'craft',
  'mixed',
] as const

export type AssistantTurnIntent = (typeof ASSISTANT_TURN_INTENTS)[number]
