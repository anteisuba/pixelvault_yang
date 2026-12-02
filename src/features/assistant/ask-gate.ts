import { ASSISTANT_NEXT_TOOL_IDS } from '@/features/assistant/constants'

/**
 * **创作者点名要你先问 → 这一轮只许查、看、问**（owner 2026-11-16 拍 D）。
 *
 * 2026-11-15 真机：「开反问卡，目前完全没修我想要改的地方」—— 模型照旧 look → edit → generate，
 * 一张反问卡都没弹。提示词从来不是闸：这里在服务端拦，模型这一轮调 edit / generate / open 一律拒，
 * 拒的理由告诉它改用 ask。
 *
 * ⚠ 只认创作者**这一句**（附件 / @ 那几行先剥掉：卡名里带「反问」不算）。
 * ⚠ 「别反问了」「不用问我」是相反的意思，先排除。
 */
const ASK_REQUEST =
  /反问|问我|先问|问清楚|问一下我|ask me|ask first|ask before|質問して|先に聞いて/i

const ASK_DECLINED =
  /(别|不用|不要|无需|不必|甭|别再)(再)?(反问|问我|问了|问)|don'?t ask|no (more )?questions|聞かないで|質問しないで/i

/**
 * 答反问卡那一句里复述的题面（`StudioOperator…answerText` 三语）—— 题面是助手写的，⛔ 不算创作者的话，
 * 否则一道写着「要不要先问清楚」的题会让下一轮又被闸成只许问。
 */
const ANSWERED_QUESTION_CLAUSE =
  /（针对问题「[\s\S]*」）|\(for the question "[\s\S]*"\)|（質問「[\s\S]*」への回答）/g

/** 剥掉客户端拼在句尾的 `[attached: …]` / `[mentioned: …]`，以及答卡时复述的题面。 */
function ownWords(text: string): string {
  return (text.split(/\n?\[(?:attached|mentioned)[:\s]/)[0] ?? '').replace(
    ANSWERED_QUESTION_CLAUSE,
    '',
  )
}

export function wantsAskOnlyTurn(latestUserText: string): boolean {
  const said = ownWords(latestUserText)
  return ASK_REQUEST.test(said) && !ASK_DECLINED.test(said)
}

const ASK_ONLY_TOOLS: ReadonlySet<string> = new Set([
  ASSISTANT_NEXT_TOOL_IDS.find,
  ASSISTANT_NEXT_TOOL_IDS.look,
  ASSISTANT_NEXT_TOOL_IDS.ask,
])

export const ASK_ONLY_TURN_REMINDER =
  'This turn the creator asked you to ASK them first. You may find and look, then you must end the turn with the ask tool: one question card about what exactly they want changed, options drawn from what you see. Do not edit the bench and do not generate this turn.'

export const ASK_ONLY_REFUSAL =
  'Refused: the creator asked you to ask them first this turn, so nothing on the bench changes and nothing is generated. Put your question on an ask card now (options from what you saw), and say in "message" how you currently read their request.'

/** 这一轮被点名先问时，这个工具准不准跑。 */
export function isAllowedInAskOnlyTurn(toolName: string): boolean {
  return ASK_ONLY_TOOLS.has(toolName)
}

/**
 * **创作者明说「先别改 / 不要改台面」→ 不动台面表单、不出图，但照常评审与记记忆**（2026-12-02 实测修）：
 * 此前 `先别改|先别动` 混在 `ASK_REQUEST` 里，导致「记住偏好 + 看一眼提示词先别改台面」被强行锁成弹反问卡并拒掉 `remember`。
 */
const NO_BENCH_EDIT_REQUEST =
  /(?:先|暂时|暂且)?(?:别|不要|别去|不用)(?:改|动)(?:台面|工作台|提示词|草稿)?(?=$|[\s，。,.!！？?；;、~～]|了|哦|啊|呢|吧)|不动工作台|不要动工作台|\b(?:don'?t|do not)\s+(?:edit|change|touch)\s+(?:the\s+)?(?:bench|form|prompt|draft)\b|(?:台面|ワークベンチ|プロンプト)(?:は|を)?(?:変えないで|いじらないで)/i

export function wantsNoBenchEditTurn(latestUserText: string): boolean {
  return NO_BENCH_EDIT_REQUEST.test(ownWords(latestUserText))
}

export const NO_BENCH_EDIT_TURN_REMINDER =
  'This turn the creator asked you NOT to edit the bench or generate. Answer, review, or advise directly in your reply (you may still find, look, or save a memory with remember if asked), and leave the bench form untouched.'

export const NO_BENCH_EDIT_REFUSAL =
  'Refused: the creator asked not to edit the bench or generate this turn. Leave the form untouched and give your review or answer directly (memory and library ops like remember are still allowed).'

/**
 * **创作者明说「先别出图」→ 这一轮不许调 generate**（11-17 真机）。
 *
 * 「把提示词换成…比例改成 16:9。先别出图，告诉我这样出一张要多少钱。」—— 模型改完照样调了
 * generate 弹确认卡（它看不到价钱，只能借确认卡报价）。没花钱，但违背了「先别」。同 ask 那一道：
 * 提示词从来不是闸，服务端拦 generate，理由里告诉它价钱在哪。
 *
 * ⚠ 只认「出图 / 生成」这件事本身被否定，且否定词紧挨着它、后面是句读或句尾：
 *   「不要生成文字」「别画眼镜」说的是画面内容，⛔ 不算。
 * ⚠ 只拦 generate：改台、查、问照常。
 */
const NO_GENERATE_REQUEST =
  /(?:先|暂时|暂且|还|也)?(?:别|不要|不用|先不|暂不|甭|不必)(?:急着|着急|马上)?(?:出图|生成|生图|出片|开跑|开始生成)(?=$|[\s，。,.!！？?；;、~～]|了|哦|啊|呢|吧)|\b(?:don'?t|do not|no need to|hold off on)\s+(?:generat\w*|render\w*)(?:\s+(?:it|yet|now|anything|this))*\s*(?=$|[.,!?;])|(?:まだ)?(?:生成|出力)(?:しないで|はまだ|は待って)/i

export function wantsNoGenerateTurn(latestUserText: string): boolean {
  return NO_GENERATE_REQUEST.test(ownWords(latestUserText))
}

export const NO_GENERATE_TURN_REMINDER =
  'This turn the creator said NOT to generate yet. Change the bench if they asked, answer their question (the price is on the board / in the edit result), and do not call generate.'

export const NO_GENERATE_REFUSAL =
  'Refused: the creator said not to generate yet, so no confirm card was shown and nothing was generated. Answer what they asked instead — if it was the price, it is in the Price line on the board and at the end of every edit result.'

/**
 * **网上找到的东西摆出来了 → 等创作者挑**（owner 11-06「摆出来就停」，11-18 改闸）。
 *
 * 原来靠下一步把 `toolChoice` 切成 `none`：Anthropic 文档写明换 `tool_choice` 会作废整段消息的缓存
 * （<https://platform.claude.com/docs/en/build-with-claude/prompt-caching>），每次找图都白付一遍历史。
 * 现在 `toolChoice` 一直 `auto`：结果文字里告诉它「已经摆在眼前、等她挑」，它还是调了工具，服务端拒
 * （同 `NO_GENERATE_REFUSAL` 那一道）。⛔ 换着词接着搜（11-06 真机一轮里连搜不停）。
 * ⚠ 只拦我们自己的工具；厂商自己跑的联网（`nativeTools`）拦不到。
 */
export const FINDS_SHOWN =
  'These are now in front of the creator as cards. Now wait for them to pick: in your next message say in a sentence or two which ones you would pick (by number) and why, judging only what you can actually see, and call no tools — they choose and hand the ones they want back to you.'

export const FINDS_SHOWN_REFUSAL =
  'Refused: the web finds are already in front of the creator, waiting for them to pick — nothing else runs this turn. Say in a sentence or two which ones you would pick (by number) and why; they hand the ones they want back to you.'

/** 上一步把找到的摆出来了：这一步还调工具就拒（返回拒的那句；可以跑 = null）。 */
export function findsShownRefusal(findsShown: boolean): string | null {
  return findsShown ? FINDS_SHOWN_REFUSAL : null
}
