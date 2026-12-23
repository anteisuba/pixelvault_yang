/**
 * 线程 ↔ 可读历史的**纯函数层**（P4-B）。
 *
 * 三个方向，一个都不许多带东西：
 *  ① `toOperatorHistory`      线程条目 → 可读痕迹（**丢掉一切可操作态**）
 *  ② `toStoredOperatorMessages` / `fromStoredOperatorMessages`  痕迹 ↔ 库里的 messages
 *  ③ `historyToOperatorMessages` / `historyToPriorSteps`  痕迹 → 下一轮请求的语境
 *
 * ⭐ ① 的出口类型（`StudioOperatorHistoryEntry`）在结构上装不下 `inverse` /
 * `payload` / `primed`，所以「可操作态不复活」不是这里的自觉，是编译器的结论。
 * 详见 `types/studio-operator-history.ts` 的头注。
 *
 * ⚠ 写成纯函数而不是 hook 里的内联逻辑：这一层的每一条断言（零 base64、零
 * inverse、`running` 不落库、撤销痕迹留而按钮不留）都要能在单测里逐条钉住。
 */

import type { ReferenceVisualProfile } from '@/types/assistant-reference-analysis'
import { describeVideoLoras } from '@/lib/video-lora'
import { ASSISTANT_MENTION_LIMITS } from '@/constants/assistant-mention'
import {
  WEB_VIDEO_PLATFORM_IDS,
  WEB_VIDEO_PLATFORM_NAMES,
} from '@/constants/web-video'
import { describeMentionNote } from '@/lib/assistant-mention'
import type { AssistantMention } from '@/types/assistant-mention'
import {
  ASSISTANT_OPERATOR_CONFIRM_KIND_IDS,
  ASSISTANT_OPERATOR_DOMAINS,
  ASSISTANT_OPERATOR_STEP_STATUS_IDS,
  ASSISTANT_OPERATOR_TOOL_IDS,
  ASSISTANT_OPERATOR_TOOLS,
  ASSISTANT_OPERATOR_LIMITS as LIMITS,
  ASSISTANT_OPERATOR_THOUGHT_LIMITS,
  ASSISTANT_PLAN_CARD_LIMITS as PLAN_LIMITS,
  type AssistantOperatorDomain,
  type AssistantOperatorTool,
} from '@/constants/assistant-operator'
import {
  STUDIO_OPERATOR_CONFIRM_STATUS_IDS,
  STUDIO_OPERATOR_HISTORY,
} from '@/constants/studio-assistant-operator'
import {
  ASSISTANT_CONVERSATION_LIMITS,
  type AssistantConversationMessageStored,
} from '@/types/assistant-conversation'
import type {
  AssistantLoraParameters,
  AssistantOperatorCharacterProfileField,
  AssistantOperatorMessage,
  AssistantOperatorPriorStep,
  AssistantOperatorStep,
} from '@/types/assistant-operator'
import type {
  StudioOperatorConfirmPrompt,
  StudioOperatorQuestionPrompt,
  StudioOperatorThreadEntry,
} from '@/types/studio-assistant-operator'
import {
  describeSilentTurn,
  type SilentTurnStep,
} from '@/lib/studio-operator-silent-turn'
import {
  StudioOperatorHistoryEntrySchema,
  type StudioOperatorHistoryEntry,
  type StudioOperatorHistoryStep,
  type StudioOperatorPending,
} from '@/types/studio-operator-history'
import type { AssistantWebFind } from '@/types/assistant-web-finds'
import { webImageToFind, webVideoToFind } from '@/lib/assistant-web-finds'
import {
  operatorFindKey,
  type OperatorFindRef,
} from '@/lib/studio-operator-timeline'

/**
 * 一条日志展开后的那行详情（查询词 / 命中数 / 写进去的值……）。
 *
 * ⚠ **日志条与历史序列化共用这一份**：抄成两份的下场是刷新前后同一步的详情
 * 不一样，而那种不一致没有任何人会去查。
 */
export function describeLoraParameters(
  parameters: AssistantLoraParameters,
): string {
  const labels: Record<keyof AssistantLoraParameters, string> = {
    steps: 'Steps',
    guidanceScale: 'CFG',
    runnerSeed: 'Seed',
    runnerWidth: 'W',
    runnerHeight: 'H',
    runnerSampler: 'Sampler',
    runnerScheduler: 'Scheduler',
  }
  return Object.entries(parameters)
    .map(
      ([key, value]) =>
        `${labels[key as keyof AssistantLoraParameters]} ${value ?? '—'}`,
    )
    .join(' · ')
}

export function describeOperatorStepDetail(
  step: AssistantOperatorStep,
): string | null {
  if (step.status !== ASSISTANT_OPERATOR_STEP_STATUS_IDS.done) return null
  switch (step.tool) {
    case ASSISTANT_OPERATOR_TOOL_IDS.readState:
      return step.result?.digest ?? null
    case ASSISTANT_OPERATOR_TOOL_IDS.searchAssets: {
      const hits = step.result?.totalFound
      const listed = step.result?.assets.length ?? 0
      return [
        `"${step.payload.query}"`,
        hits === null || hits === undefined ? null : `· ${hits}`,
        `· ${listed}`,
      ]
        .filter(Boolean)
        .join(' ')
    }
    case ASSISTANT_OPERATOR_TOOL_IDS.listAssetFolders: {
      const folders = step.result?.folders ?? []
      return [`"${step.payload.query}"`, `· ${folders.length}`]
        .concat(
          folders.length > 0
            ? [`· ${folders.map((folder) => folder.path).join(', ')}`]
            : [],
        )
        .join(' ')
    }
    /** 对一下设定和外观（S14）—— 详情写**看了几张 · 对不上几处**。 */
    case ASSISTANT_OPERATOR_TOOL_IDS.checkCharacterLook:
      return step.result
        ? `${step.result.viewed} · ${step.result.conflicts.length}`
        : null
    case ASSISTANT_OPERATOR_TOOL_IDS.inspectAssetFolder:
      return [
        step.result?.folder.path,
        `· ${step.result?.inspectedImages ?? 0}/${step.result?.totalImages ?? 0}`,
        `· ${step.result?.batchCount ?? 0} batch(es)`,
        step.result?.truncated ? '· partial' : '· complete',
      ]
        .filter(Boolean)
        .join(' ')
    case ASSISTANT_OPERATOR_TOOL_IDS.searchWebImages: {
      // 详情里列**域名**：候选格子上只有图，看不出来自哪儿，而「这是从哪个站
      // 拿的」正是用户决定要不要收下它的依据。
      const domains = [
        ...new Set(
          (step.result?.images ?? []).map((image) => image.domain ?? 'web'),
        ),
      ]
      return [`"${step.payload.query}"`, `· ${step.result?.totalFound ?? 0}`]
        .concat(domains.length > 0 ? [`· ${domains.join(', ')}`] : [])
        .join(' ')
    }
    /**
     * 找视频（搜索期第二片）。详情列**平台**（另问了 B站就写出来）：卡片上有角标，
     * 折叠行上只有一句「找了 6 个」，而「是从哪几家找的」是用户判断要不要再搜的依据。
     */
    case ASSISTANT_OPERATOR_TOOL_IDS.searchWebVideos: {
      const platforms = [
        ...new Set(
          (step.result?.videos ?? []).map((video) =>
            video.platform === WEB_VIDEO_PLATFORM_IDS.other
              ? (video.domain ?? 'web')
              : WEB_VIDEO_PLATFORM_NAMES[video.platform],
          ),
        ),
      ]
      return [`"${step.payload.query}"`, `· ${step.result?.totalFound ?? 0}`]
        .concat(platforms.length > 0 ? [`· ${platforms.join(', ')}`] : [])
        .join(' ')
    }
    /**
     * 联网查文字（切片 3b）。详情列**出处**，与搜图那条列域名同一条论据：
     * 折叠行上只有一句「查了 3 条」，而用户要判断的是「它信的是哪几个站」。
     */
    case ASSISTANT_OPERATOR_TOOL_IDS.searchWeb: {
      const publishers = [
        ...new Set(
          (step.result?.results ?? []).map((entry) => entry.publisher ?? 'web'),
        ),
      ]
      return [`"${step.payload.query}"`, `· ${step.result?.totalFound ?? 0}`]
        .concat(publishers.length > 0 ? [`· ${publishers.join(', ')}`] : [])
        .join(' ')
    }
    /**
     * 有目标的检索（2026-09-06）。详情列**轮次 + 打了哪几组源 + 出处**：
     * 折叠行上只有一句「查了一次」，而用户要判断的是「它打了哪儿、信了谁」——
     * 与搜图列域名、`search_web` 列出处是同一条论据。
     */
    case ASSISTANT_OPERATOR_TOOL_IDS.research: {
      const publishers = [
        ...new Set((step.result?.evidence ?? []).map((item) => item.publisher)),
      ]
      return [
        `"${step.payload.goal}"`,
        `· round ${step.payload.round}`,
        `· ${step.payload.sources.join(', ')}`,
        `· ${step.result?.totalFound ?? 0}`,
      ]
        .concat(publishers.length > 0 ? [`· ${publishers.join(', ')}`] : [])
        .join(' ')
    }
    /**
     * 读正文（2026-09-06）。详情列**地址 + 带着什么问题去读的** ——
     * 「他读了哪一页」与「他找的是什么」是用户复核这一步的两件事。
     */
    case ASSISTANT_OPERATOR_TOOL_IDS.readUrl:
      return [
        step.payload.url,
        step.payload.focus ? `· ${step.payload.focus}` : null,
      ]
        .filter(Boolean)
        .join(' ')
    /**
     * 翻证据本（§7.3）—— 那一行写的是**编号**，⛔ 不是正文：正文有上千字，
     * 而日志条上那一行的工作是「他去翻了哪几条」。
     */
    case ASSISTANT_OPERATOR_TOOL_IDS.recallEvidence:
      return step.payload.refs.join(' ')
    case ASSISTANT_OPERATOR_TOOL_IDS.setPrompt:
    case ASSISTANT_OPERATOR_TOOL_IDS.setNegative:
      return `${step.payload.mode} · ${step.payload.value}`
    case ASSISTANT_OPERATOR_TOOL_IDS.setModel:
      return step.payload.modelLabel ?? step.payload.modelId
    case ASSISTANT_OPERATOR_TOOL_IDS.setSpecs:
      return `${step.payload.aspectRatio} · ${step.payload.resolution}`
    /**
     * ⚠ 三格里**只印有值的那些**：`null` 的那格是「这个模型不吃这个参数」，
     * 印成 `null · 16:9 · null` 只会让人以为助手把它清掉了。
     */
    case ASSISTANT_OPERATOR_TOOL_IDS.setVideoLoras:
      return describeVideoLoras(step.payload.items) || null
    case ASSISTANT_OPERATOR_TOOL_IDS.setVideoSpecs:
      return (
        [
          step.payload.durationSeconds === null
            ? null
            : `${step.payload.durationSeconds}s`,
          step.payload.aspectRatio,
          step.payload.resolution,
        ]
          .filter(Boolean)
          .join(' · ') || null
      )
    case ASSISTANT_OPERATOR_TOOL_IDS.setCount:
      return String(step.payload.count)
    /** 角色构图：每位写第一个标签（通常是角色名标签），一眼认得出是谁。 */
    case ASSISTANT_OPERATOR_TOOL_IDS.setTagCharacters:
      return (
        step.payload.layout?.characters
          .map((character) => character.prompt.split(',')[0]?.trim())
          .filter(Boolean)
          .join(' · ') || null
      )
    /** 画面文字：把字写出来（「招牌 CAFE」那一类，一眼认得出）。 */
    case ASSISTANT_OPERATOR_TOOL_IDS.setSceneTexts:
      return step.payload.items.map((item) => item.text).join(' · ') || null
    /** NovelAI 精确参考：写出角色/画风/服装种类与强度。 */
    case ASSISTANT_OPERATOR_TOOL_IDS.setPreciseReferences:
      return (
        step.payload.items
          .map((item) => `${item.kind} (${item.strength})`)
          .join(' · ') || null
      )
    /** 标签台提示词积木：写出启用的积木位置、名称与词项预览，方便在助手步骤展开里一眼看清画师串。 */
    case ASSISTANT_OPERATOR_TOOL_IDS.setPromptBlocks: {
      const active = step.payload.blocks.filter((block) => block.enabled)
      if (active.length === 0) {
        return step.payload.blocks.length > 0 ? 'all muted' : null
      }
      return (
        active
          .map((block) => {
            const title = block.name.trim() || block.id
            const prefix = block.position === 'prefix' ? '[前] ' : ''
            const itemsPreview = block.items.slice(0, 4).join(', ')
            return itemsPreview
              ? `${prefix}${title}: ${itemsPreview}`
              : `${prefix}${title}`
          })
          .filter(Boolean)
          .join(' · ') || null
      )
    }
    /** 专属 chip（进度表 21）：键与值都写出来 —— 一行只写值读不出它改的是哪颗。 */
    case ASSISTANT_OPERATOR_TOOL_IDS.setCapability:
      return `${step.payload.key} ${String(step.payload.value)}`
    case ASSISTANT_OPERATOR_TOOL_IDS.mountReference:
      return step.payload.label ?? step.payload.assetId
    /** 摘一张（进度表 21）：写槽名 —— 「清了首帧」与「摘了一张参考」不是一件事。 */
    case ASSISTANT_OPERATOR_TOOL_IDS.unmountReference:
      return step.payload.slot
    /** 归属写出来 —— `@AudioN` 那个 N 对不上谁，多角色对白就是一锅粥。 */
    case ASSISTANT_OPERATOR_TOOL_IDS.mountAudioReference:
      return [
        step.payload.label ?? step.payload.assetId,
        step.payload.ownerName,
      ]
        .filter(Boolean)
        .join(' · ')
    case ASSISTANT_OPERATOR_TOOL_IDS.setSound:
      return step.payload.enabled ? 'on' : 'off'
    case ASSISTANT_OPERATOR_TOOL_IDS.primeGenerate:
      return null
    /**
     * 请求发送（§6 花钱档）—— 详情是**卡上写的那三样**（模型 · N 张 · 规格）。
     * ⚠ 预估金额有意不进这一行：它在硬确认卡上，而那张卡是决定发生的地方；
     * 日志里再写一遍只会让「当时到底确认了多少」出现第二个说法。
     */
    case ASSISTANT_OPERATOR_TOOL_IDS.requestGeneration:
      return [
        step.payload.model.label,
        `${step.payload.count}`,
        step.payload.specs.aspectRatio,
        step.payload.specs.resolution,
        step.payload.specs.durationSeconds === null
          ? null
          : `${step.payload.specs.durationSeconds}s`,
      ]
        .filter(Boolean)
        .join(' · ')
    /**
     * ⚠ 看图那一条的详情就是评价本身，而评价长在**评价卡**上（拍板 6）——
     * 日志条只会拿到被拒的那一支，那一支根本走不到这里。
     * 这里返回 `null` 而不是攒一段摘要：攒了就是同一份内容的第二个说法。
     */
    case ASSISTANT_OPERATOR_TOOL_IDS.critiqueResult:
      return null
    case ASSISTANT_OPERATOR_TOOL_IDS.analyzeReferences:
      return step.result?.brief?.summary ?? null
    /** 详情写**源地址**：那是用户自己粘的那一串，他一眼认得出接的是不是这条。 */
    case ASSISTANT_OPERATOR_TOOL_IDS.importUserUrl:
      return step.payload.url
    /**
     * 找 LoRA（P4-C）。
     *
     * ⭐ 详情里印**每个源各回了几条**，而不是只印一个总数：两个上游里有一个挂了、
     * 还是两个都好好的但没命中，是两句不同的话（「空不是挂」）。总数掩盖掉的正是
     * 用户最该知道的那一半 —— 拍板 18 的「候选与放弃理由」在这一档就长这样。
     */
    case ASSISTANT_OPERATOR_TOOL_IDS.searchLoras: {
      const sources = (step.result?.sources ?? []).map(
        (source) => `${source.source} ${source.status}(${source.count})`,
      )
      return [`"${step.payload.query}"`, `· ${step.result?.totalFound ?? 0}`]
        .concat(sources.length > 0 ? [`· ${sources.join(', ')}`] : [])
        .join(' ')
    }
    /**
     * ⚠ 挂载详情**恒印三件事**：底模家族 / 兼容判定 / 默认权重。
     *
     * ⭐ 兼容那一行不是报警，是**留证**：跨族挂载在 `planMountLora` 就被拒了，
     * 走到日志的必然兼容 —— 正因为如此才要印，省掉之后日志里再也分不出
     * 「判过且通过」与「根本没判」。
     */
    case ASSISTANT_OPERATOR_TOOL_IDS.mountLora:
      return [
        step.payload.name,
        `· ${step.payload.family ?? 'unknown base'}`,
        `· ${step.payload.compatible ? 'fits' : 'does not fit'}`,
        `· ${step.payload.weight}`,
      ].join(' ')
    case ASSISTANT_OPERATOR_TOOL_IDS.unmountLora:
      return step.payload.name
    case ASSISTANT_OPERATOR_TOOL_IDS.setLoraParameters:
      return describeLoraParameters(step.payload)
    case ASSISTANT_OPERATOR_TOOL_IDS.setLoraWeight:
      return `${step.payload.name} · ${step.payload.weight}`
    /** 规则两条（§10）：读的显示条数，记的显示原文 —— 用户认的是那句话。 */
    case ASSISTANT_OPERATOR_TOOL_IDS.readProjectRules:
      return `${step.result?.rules.length ?? 0}`
    case ASSISTANT_OPERATOR_TOOL_IDS.addProjectRule:
      return step.payload.text
    /**
     * 上下文卡两条（K1）：列表显示张数，读全文显示**卡名** —— 用户认的是那个
     * 名字，不是 uuid。卡没找到时那一步的 `result` 是 null，显示空。
     */
    case ASSISTANT_OPERATOR_TOOL_IDS.listContextCards:
      return `${step.result?.cards.length ?? 0}`
    case ASSISTANT_OPERATOR_TOOL_IDS.readContextCard:
      return step.result?.name ?? ''
    /**
     * 提议一张卡（§8.1）—— 详情写**卡名**：这一步通常不出 step（它的产出是
     * 确认卡那一帧），但契约上它是一条读类工具，落进历史时该说得出提的是哪张卡。
     */
    case ASSISTANT_OPERATOR_TOOL_IDS.proposeContextCard:
      return step.payload.name
    /** 提议一份角色设定（卡片助手 C2）—— 详情写**提了几格**。 */
    case ASSISTANT_OPERATOR_TOOL_IDS.proposeCharacterProfile:
      return `${step.payload.fields.length}`
    /** 提议几张角色图（C3）—— 详情写**提了几张**。 */
    case ASSISTANT_OPERATOR_TOOL_IDS.proposeCharacterImages:
      return `${step.payload.images.length}`
    /** 摆一张搭配卡（§12）—— 卡头那一句就是它摆了什么。 */
    case ASSISTANT_OPERATOR_TOOL_IDS.planLoraSetup:
      return step.payload.question
    /** 在库页圈几把（§13）—— 详情写圈了哪几把，事后读得出它推的是谁。 */
    case ASSISTANT_OPERATOR_TOOL_IDS.showLoraPicks:
      return step.payload.picks.map((pick) => pick.name).join(' · ')
    /**
     * 标审核态（切片 Y）—— 详情写**理由**，⛔ 不写 assetId：那串 uuid 用户核对
     * 不了，而「为什么否掉」正是他事后要读的那一句。没给理由时不画详情行。
     */
    case ASSISTANT_OPERATOR_TOOL_IDS.setReviewState:
      return step.payload.reason ?? null
    /**
     * 素材库四条（§10）—— 详情写**这一步动了什么、动了几件**，⛔ 不写那一串
     * assetId：uuid 用户核对不了，而「它把 12 张收藏了」正是他事后要读的那句。
     * ⚠ 建夹子写**夹子名**（同上一条的理由：用户认的是名字，不是 id）。
     */
    case ASSISTANT_OPERATOR_TOOL_IDS.tagAsset:
      return `${step.payload.tags.join(', ')} · ${step.payload.assetIds.length}`
    case ASSISTANT_OPERATOR_TOOL_IDS.favoriteAsset:
      return `${step.payload.value ? '★' : '☆'} ${step.payload.assetIds.length}`
    case ASSISTANT_OPERATOR_TOOL_IDS.createFolder:
      return step.payload.name
    case ASSISTANT_OPERATOR_TOOL_IDS.addToFolder:
      return `${step.payload.targetFolderName} · ${step.payload.assetIds.length}`
    case ASSISTANT_OPERATOR_TOOL_IDS.libraryWrite:
      return step.payload.summary
    /**
     * 画布三条（进度表 22）—— 日志条右侧那半句。
     *
     * ⚠ 写的是 **op 名 + 节点 id**，⛔ 不是一句人话：这一行的作用是让用户在
     * 一串改动里认出「哪一条动的是哪个节点」，而节点的名字他自己在画布上看得见。
     * 逐条 op 的人话住在 `NODE_ASSISTANT_OP_V4_HINTS`（真值只有一份）。
     */
    case ASSISTANT_OPERATOR_TOOL_IDS.canvasApply:
      return step.payload.op
    case ASSISTANT_OPERATOR_TOOL_IDS.canvasBatch:
      return step.payload.ops.map((op) => op.op).join(' · ')
    case ASSISTANT_OPERATOR_TOOL_IDS.canvasPlanRerun:
      return step.result === null ? null : String(step.result.nodeIds.length)
    /** 看片（剪辑台 2b）—— 详情写**看的是哪段 · 看到几帧**。 */
    case ASSISTANT_OPERATOR_TOOL_IDS.canvasLookAt:
      return [
        step.payload.clipId ?? step.payload.nodeId,
        step.result
          ? `· ${step.result.viewed}/${step.result.viewed + step.result.missed}`
          : null,
      ]
        .filter(Boolean)
        .join(' ')
    case ASSISTANT_OPERATOR_TOOL_IDS.canvasGenerate:
      return step.payload.target
  }
}

/**
 * 上下文卡确认卡上那一下的**题面**（§3.4 落账规则，2026-09-12 真机 bug）。
 *
 * ⭐ 卡名写在句子里：这句话要去的地方是三轮之后的一段对话，那里没有那张确认卡，
 * 只有这一句 —— 「用户对哪张卡表过态」必须自包含。
 */
export function describeContextCardProposalText(cardName: string): string {
  return `提议记住上下文卡「${cardName.trim()}」`
}

/**
 * 「存这张卡」/「不用」那一行的**自包含正文**。
 *
 * ⭐ 判据与问题卡答复那一句（`use-assistant-operator.ts` 的 `describeAnswerText`）同源：从前那一下只落一行「已存上下
 * 文卡 X」，那一行不进 `messages` —— 于是模型看到的是一条从未被回应的「记一下」，
 * 每开一条流就重提同一张卡（真机：用户问别的事，回回先被拦一张「记住这张卡？」）。
 */
export function describeContextCardDecisionText(
  cardName: string,
  label: string,
): string {
  const named = cardName.trim()
  const picked = label.trim()
  return named
    ? `已选择「${picked}」（针对${describeContextCardProposalText(named)}）`
    : `已选择「${picked}」`
}

/** 设定四格在**对话里**的叫法（写给模型读的自包含正文，与上下文卡那几句同一种写法）。 */
export const CHARACTER_PROFILE_FIELD_NAMES = {
  look: '外观',
  identity: '身份',
  behavior: '性格',
  speech: '说话方式',
  backstory: '经历',
  boundaries: '不会做的事',
  catchphrases: '口头禅',
  interests: '她在意的东西',
  scenario: '场景',
  opening: '开场白',
  examples: '对话示例',
} as const satisfies Record<AssistantOperatorCharacterProfileField, string>

/**
 * 卡片助手设定提议卡那一下的**题面**（C2）—— 角色名写在句子里：这句话要去的地方是
 * 三轮之后的对话，那里没有那张卡（判据与 `describeContextCardProposalText` 同源）。
 */
export function describeCharacterProfileProposalText(name: string): string {
  return `提议把一份设定写进「${name.trim()}」`
}

/**
 * 「收下勾选的」/「不用」那一行的**自包含正文**：收了哪几格要说出来，模型下一轮才
 * 不会把同几格再提一遍。
 */
export function describeCharacterProfileDecisionText(
  name: string,
  keptFields: readonly (keyof typeof CHARACTER_PROFILE_FIELD_NAMES)[],
): string {
  const named = name.trim()
  if (keptFields.length === 0) return `没收这份设定（${named}）`
  return `已把${keptFields
    .map((field) => CHARACTER_PROFILE_FIELD_NAMES[field])
    .join('、')}写进「${named}」`
}

/** 卡片助手候选图卡那一下的**题面**（C3）—— 同设定提议卡，角色名写在句子里。 */
export function describeCharacterImagesProposalText(
  name: string,
  count: number,
): string {
  return `提议给「${name.trim()}」挂 ${count} 张图`
}

/** 「挂上勾选的」/「不用」那一行的**自包含正文**：挂上了几张要说出来。 */
export function describeCharacterImagesDecisionText(
  name: string,
  kept: number,
): string {
  const named = name.trim()
  return kept === 0
    ? `没挂这几张图（${named}）`
    : `已给「${named}」挂上 ${kept} 张图`
}

/** 「已写进 / 已挂上」那一行撤成之后的**自包含正文**：模型下一轮才知道那几格退回去了。 */
export function describeCardWriteUndoneText(name: string): string {
  return `已撤销：「${name.trim()}」刚收下的改动退回原样`
}

/**
 * 发送前把结构化答复裁进 schema 尺寸（题面 / 标签 / 条数）—— 历史里不管躺着
 * 什么旧值，都不能再让一整条请求被拒。⛔ 只裁不改语义。
 */
export function clampPlanAnswer<
  T extends {
    question?: string
    optionIds: readonly string[]
    optionLabels?: readonly string[]
  },
>(answer: T): T {
  const clip = (value: string, max: number) =>
    value.length > max ? `${value.slice(0, max - 1)}…` : value
  return {
    ...answer,
    optionIds: answer.optionIds.slice(0, PLAN_LIMITS.maxOptions),
    ...(answer.question !== undefined
      ? { question: clip(answer.question, PLAN_LIMITS.maxQuestionChars) }
      : {}),
    ...(answer.optionLabels
      ? {
          optionLabels: answer.optionLabels
            .slice(0, PLAN_LIMITS.maxOptions)
            .map((label) => clip(label, PLAN_LIMITS.maxOptionLabelChars)),
        }
      : {}),
  }
}

/** 搭配卡在**对话里**的身份 —— 「搭配卡「给你搭了一套」」。 */
export function describeLoraSetupProposalText(question: string): string {
  return `搭配卡「${question.trim()}」`
}

/**
 * 「应用这套搭配」/「先不用」那一行的**自包含正文**（lora-assistant §12）。
 *
 * ⭐ 判据与 `describeContextCardDecisionText` 同源：那一行不进 `messages` 的下场是
 * 模型读到一张从未被回应的卡，于是下一轮重提同一张（b9b6990a 的教训）。
 */
export function describeLoraSetupDecisionText(
  question: string,
  label: string,
): string {
  const asked = question.trim()
  const picked = label.trim()
  return asked
    ? `已选择「${picked}」（针对${describeLoraSetupProposalText(asked)}）`
    : `已选择「${picked}」`
}

/**
 * 这条地址进得了库吗 —— **只有 http(s)**。
 *
 * ⛔ `data:` 与 `blob:` 一律挡掉：前者是 base64 本体（schema 注释明令 messages
 * 里不许有），后者是本地对象地址，存进去下次加载必然是死链。
 * ⚠ 这里挡一道、`types/studio-operator-history.ts` 的 schema 再挡一道 ——
 * 不是重复：这里挡是为了让那张图**安静地不进历史**，schema 挡是为了让写错的
 * 载荷**吵闹地失败**。
 */
function isPersistableUrl(url: string | undefined): url is string {
  return typeof url === 'string' && /^https?:\/\//i.test(url)
}

/** 引用进历史：本地 `blob:` 地址留不住，去掉地址 / 缩略图但保留引用本身（名字与 id）。 */
function toPersistableMentions(
  mentions: readonly AssistantMention[],
): AssistantMention[] {
  return mentions
    .slice(0, ASSISTANT_MENTION_LIMITS.maxPerMessage)
    .map(({ url, thumb, ...rest }) => ({
      ...rest,
      label: truncate(rest.label, ASSISTANT_MENTION_LIMITS.maxLabelChars),
      ...(isPersistableUrl(url) ? { url } : {}),
      ...(isPersistableUrl(thumb) ? { thumb } : {}),
    }))
}

function truncate(value: string, max: number): string {
  return value.length <= max ? value : value.slice(0, max)
}

/**
 * 一条线程条目 → 一条可读痕迹。返回 `null` = 这一条不进历史。
 *
 * 不进历史的两类：
 *  · **`running` 的日志**：没跑完的那一帧不是历史，是当时的一个瞬间。
 *  · **空正文**：空气泡在历史里只是一行留白。
 */
export function toOperatorHistoryEntry(
  entry: StudioOperatorThreadEntry,
): StudioOperatorHistoryEntry | null {
  switch (entry.kind) {
    case 'user': {
      const text = entry.text.trim()
      if (!text) return null
      return {
        kind: 'user',
        id: entry.id,
        text: truncate(text, LIMITS.maxMessageChars),
        // ⚠ 只留还取得到的那些：本地 `blob:` 预览进不了历史（见 `isPersistableUrl`）。
        attachments: entry.attachments
          .filter((attachment) => isPersistableUrl(attachment.url))
          .slice(0, LIMITS.maxSnapshotReferences)
          .map((attachment) => ({
            id: attachment.id,
            label: truncate(attachment.label, LIMITS.maxLabelChars),
            kind: attachment.kind,
            url: attachment.url,
            ...(isPersistableUrl(attachment.thumbnailUrl)
              ? { thumbnailUrl: attachment.thumbnailUrl }
              : {}),
          })),
        ...(entry.mentions?.length
          ? { mentions: toPersistableMentions(entry.mentions) }
          : {}),
      }
    }
    case 'message': {
      const text = entry.text.trim()
      if (!text) return null
      const versions = entry.versions?.map((version) =>
        truncate(version, LIMITS.maxMessageChars),
      )
      return {
        kind: 'message',
        id: entry.id,
        text: truncate(text, LIMITS.maxMessageChars),
        // 聊天会话重新生成留下的各版（附录L 第二片）：只有一版就不存。
        ...(versions && versions.length > 1
          ? {
              versions,
              versionIndex: entry.versionIndex ?? versions.length - 1,
            }
          : {}),
        ...(entry.chat ? { chat: true as const } : {}),
        ...(entry.greeting ? { greeting: true as const } : {}),
        ...(entry.spoken ? { spoken: true as const } : {}),
        ...(entry.thoughts?.length
          ? {
              thoughts: entry.thoughts.slice(
                0,
                ASSISTANT_OPERATOR_THOUGHT_LIMITS.maxLinesPerCall,
              ),
              ...(entry.thoughtMs === undefined
                ? {}
                : { thoughtMs: Math.round(entry.thoughtMs) }),
            }
          : {}),
      }
    }
    case 'plan': {
      const steps = entry.steps
        .map((step) => step.trim())
        .filter(Boolean)
        .slice(0, LIMITS.maxPlanItems)
        .map((step) => truncate(step, LIMITS.maxPlanItemChars))
      if (steps.length === 0) return null
      return { kind: 'plan', id: entry.id, steps }
    }
    case 'step':
      return toOperatorHistoryStep(entry.id, entry.step, entry.undone)
    /**
     * 规则薄卡**不进历史**（切片 3a）。
     *
     * ⭐ 它引的是规则表里那条**活的**记录：用户可以在助手设置里删掉它。把原文抄进
     * 会话历史，刷新之后那张薄卡还挂在那儿说「依据项目规则：××」，而那条规则已经
     * 不存在了 —— 一条会说谎的痕迹比没有痕迹坏。要复看规则去规则列表，那才是它的家。
     */
    case 'rule':
      return null
    /**
     * 结果卡**不进历史**（v2 §6，commit #10）—— 与规则薄卡同一条判据。
     *
     * ⭐ 卡上那两颗按钮（再来一组 / 用它当参考）都是**活的操作**：前者要一份
     * 生成载荷才摆得出确认卡，后者要往此刻这台工作台上挂参考。刷新之后两者都
     * 没有落点，留下来的会是一张两颗钮都点不动的卡。
     * ⚠ 图不会因此丢：它们已经**入库**了，素材库与 `@` 选择器里照旧找得到 ——
     * 这正是「自动入库」这条决策让历史条目变得多余的地方。
     */
    case 'result':
      return null
    /**
     * 结论记录**不进 `messages`**（v2 §7.7，commit #13）—— 它住在同一行的
     * `rounds` 那一列（§7.4）。
     *
     * ⭐ 判据是「一件事只有一个家」：§7.7 的编辑要把改过的那条**原样写回那一列**
     * （下一轮注入读的就是那一列）。抄一份进 `messages` 的下场是改完之后库里有
     * 两个版本，而刷新之后面板读的是没改过的那一份。
     */
    case 'roundSummary':
      return null
    case 'system':
      return {
        kind: 'system',
        id: entry.id,
        code: entry.code,
        ...(entry.subject
          ? { subject: truncate(entry.subject, LIMITS.maxTitleChars) }
          : {}),
        ...(typeof entry.count === 'number' && entry.count >= 0
          ? { count: entry.count }
          : {}),
        /**
         * ⭐ 答题那一行**带着它的自包含正文进库**（§3.4 落账规则）：这一格不在
         * 的话，刷新之后模型又会把用户两轮前答过的题重问一遍。
         */
        ...(entry.userText?.trim()
          ? {
              userText: truncate(entry.userText.trim(), LIMITS.maxMessageChars),
            }
          : {}),
        ...(entry.answered ? { answered: entry.answered } : {}),
      }
    /**
     * ⚠ 线程里的 `domain` 是**自由字符串**（视图模型那边没收窄），而历史 schema
     * 是 enum。不认识的域整条丢掉 —— 存进去也只会在读回来时被 zod 判非法，
     * 区别只是丢在哪一头。
     */
    case 'domainMark':
      if (!isOperatorDomain(entry.domain)) return null
      return { kind: 'domainMark', id: entry.id, domain: entry.domain }
  }
}

/**
 * 换台那一句（第 9d 步：一段对话跨台）。模型据此知道前面的工具结果是在别的台上做的，
 * 这一轮能改的是现在这个台。
 */
export function describeDomainSwitch(domain: string): string {
  return `[Workspace event: the creator moved to the ${domain} workspace. Earlier tool results were on another workspace; work from the current snapshot.]`
}

function isOperatorDomain(value: string): value is AssistantOperatorDomain {
  return (ASSISTANT_OPERATOR_DOMAINS as readonly string[]).includes(value)
}

const ASSISTANT_OPERATOR_TOOL_SET: ReadonlySet<string> = new Set(
  ASSISTANT_OPERATOR_TOOLS,
)

/**
 * 日志条 → 只读痕迹。
 *
 * ⛔ **这个函数是「不复活」那条约束的落点**：它读 `step.payload` / `step.inverse`
 * 只为了攒一行给人看的字，返回值里一个字节的载荷都没有。
 * ⚠ 例外是联网找到的卡（`historyWebFindsOf`，11-19）：那是**结果**不是载荷，与回答正文同一级的交付物。
 */
function toOperatorHistoryStep(
  id: string,
  step: AssistantOperatorStep,
  undone: boolean,
): StudioOperatorHistoryEntry | null {
  // `running` 不落库 —— 见 `toOperatorHistoryEntry` 头注。
  if (step.status === ASSISTANT_OPERATOR_STEP_STATUS_IDS.running) return null

  const base = {
    kind: 'step' as const,
    id,
    tool: step.tool,
    title: truncate(step.title, LIMITS.maxTitleChars),
    ...(step.reason
      ? { reason: truncate(step.reason, LIMITS.maxReasonChars) }
      : {}),
    undone,
  }

  if (step.status === ASSISTANT_OPERATOR_STEP_STATUS_IDS.error) {
    return {
      ...base,
      status: 'error',
      rejectReason: step.error.reason,
      ...(step.error.detail
        ? { detail: truncate(step.error.detail, LIMITS.maxReasonChars) }
        : {}),
      ...(step.draft ? { draft: true } : {}),
    }
  }

  const detail = describeOperatorStepDetail(step)

  return {
    ...base,
    status: 'done',
    ...(detail ? { detail: truncate(detail, LIMITS.maxPromptChars) } : {}),
    ...(step.tool === ASSISTANT_OPERATOR_TOOL_IDS.analyzeReferences &&
    step.result
      ? { referenceAnalysis: step.result }
      : {}),
    ...(step.tool === ASSISTANT_OPERATOR_TOOL_IDS.setPrompt &&
    step.payload.tagCheck
      ? { tagCheck: step.payload.tagCheck }
      : {}),
    ...(step.tool === ASSISTANT_OPERATOR_TOOL_IDS.setPrompt &&
    step.payload.negativeFolded
      ? { negativeFolded: step.payload.negativeFolded }
      : {}),
    ...historyWebFindsOf(step),
  }
}

/**
 * 联网找图 / 找视频那一步找到的卡（11-19：刷新后卡片条整条消失）—— 存卡面那一份，载回来照样摆。
 * ⚠ 地址不是 http(s) 的那一张不存（库里零 `data:` / `blob:`）；缩略图 / 原页不合格只丢那一格。
 */
function historyWebFindsOf(
  step: AssistantOperatorStep,
): Pick<StudioOperatorHistoryStep, 'query' | 'webImages' | 'webVideos'> {
  if (step.status !== ASSISTANT_OPERATOR_STEP_STATUS_IDS.done) return {}
  const query = (text: string) => ({
    query: truncate(text.trim(), LIMITS.maxTitleChars),
  })
  if (step.tool === ASSISTANT_OPERATOR_TOOL_IDS.searchWebImages) {
    const images = (step.result?.images ?? [])
      .filter((image) => isPersistableUrl(image.imageUrl))
      .slice(0, LIMITS.maxWebImageResults)
      .map((image) => {
        const kept = { ...image }
        if (!isPersistableUrl(kept.thumbnailUrl)) delete kept.thumbnailUrl
        if (!isPersistableUrl(kept.pageUrl)) delete kept.pageUrl
        return kept
      })
    return images.length
      ? { ...query(step.payload.query), webImages: images }
      : {}
  }
  if (step.tool === ASSISTANT_OPERATOR_TOOL_IDS.searchWebVideos) {
    const videos = (step.result?.videos ?? [])
      .filter((video) => isPersistableUrl(video.url))
      .slice(0, LIMITS.maxWebVideoResults)
      .map((video) => {
        const kept = { ...video }
        if (!isPersistableUrl(kept.thumbnailUrl)) delete kept.thumbnailUrl
        return kept
      })
    return videos.length
      ? { ...query(step.payload.query), webVideos: videos }
      : {}
  }
  return {}
}

/** 历史里一步找到的卡在线程里的稳定键（`h:<位置>:<id>`，同面板给历史行的 key）。 */
export function historyFindEntryId(index: number, id: string): string {
  return `h:${index}:${id}`
}

/**
 * **载回来的历史里，找到的卡摆在哪段回答底下**（11-19）—— 与实时线程同一条判据（位置）：一轮里
 * 找图 / 找视频那几步，挂到它们之后这一轮第一段有字的回答上。这一轮没等到回答的不画（那一轮的过程
 * 行在历史里整组不画，卡也就没有落脚处）。
 * 另给出每段回答**认得的号**（这段之前找到过的，同号以后来的为准）：正文里的 `#n` 画成胶囊、圈卡。
 */
export function collectHistoryAnswerWebFinds(
  history: readonly StudioOperatorHistoryEntry[],
): {
  byMessage: Map<number, number[]>
  refsByMessage: Map<number, ReadonlyMap<number, OperatorFindRef>>
  refs: OperatorFindRef[]
} {
  const byMessage = new Map<number, number[]>()
  const refsByMessage = new Map<number, ReadonlyMap<number, OperatorFindRef>>()
  const known = new Map<number, OperatorFindRef>()
  let pending: number[] = []
  history.forEach((entry, index) => {
    if (entry.kind === 'user' || (entry.kind === 'system' && entry.userText)) {
      pending = []
      return
    }
    if (entry.kind === 'step') {
      if (entry.status !== 'done') return
      const key = historyFindEntryId(index, entry.id)
      const found: OperatorFindRef[] = [
        ...(entry.webImages ?? []).flatMap((image) =>
          image.n
            ? [
                {
                  key: operatorFindKey(key, image.n),
                  n: image.n,
                  kind: 'image' as const,
                  label: image.title ?? image.domain ?? null,
                },
              ]
            : [],
        ),
        ...(entry.webVideos ?? []).flatMap((video) =>
          video.n
            ? [
                {
                  key: operatorFindKey(key, video.n),
                  n: video.n,
                  kind: 'video' as const,
                  label: video.title,
                },
              ]
            : [],
        ),
      ]
      for (const ref of found) {
        known.delete(ref.n)
        known.set(ref.n, ref)
      }
      if (entry.webImages?.length || entry.webVideos?.length)
        pending.push(index)
      return
    }
    if (entry.kind !== 'message' || !entry.text.trim()) return
    if (known.size > 0) refsByMessage.set(index, new Map(known))
    if (pending.length === 0) return
    byMessage.set(index, pending)
    pending = []
  })
  return { byMessage, refsByMessage, refs: [...known.values()] }
}

/**
 * 载回来的历史里找到过的东西（`#n`）—— 发新的一轮时与线程里的一起带过去（会话内有效，11-19）。
 * ⚠ 没编号的（旧记录）不算；被拒的那一步本来就没存卡。
 */
export function historyWebFinds(
  history: readonly StudioOperatorHistoryEntry[],
): AssistantWebFind[] {
  return history.flatMap((entry) => {
    if (entry.kind !== 'step' || entry.status !== 'done') return []
    return [
      ...(entry.webImages ?? []).flatMap((image) => {
        const find = webImageToFind(image)
        return find ? [find] : []
      }),
      ...(entry.webVideos ?? []).flatMap((video) => {
        const find = webVideoToFind(video)
        return find ? [find] : []
      }),
    ]
  })
}

export function readOperatorReferenceProfiles(
  entries: readonly StudioOperatorThreadEntry[],
  history: readonly StudioOperatorHistoryEntry[],
): ReferenceVisualProfile[] {
  const profiles = new Map<string, ReferenceVisualProfile>()
  for (const entry of [...history, ...toOperatorHistory(entries)]) {
    if (
      entry.kind !== 'step' ||
      entry.status !== 'done' ||
      !entry.referenceAnalysis
    )
      continue
    for (const profile of entry.referenceAnalysis.profiles) {
      profiles.delete(profile.url)
      profiles.set(profile.url, profile)
    }
  }
  return [...profiles.values()].slice(-LIMITS.maxSnapshotReferences)
}

export function toOperatorHistory(
  entries: readonly StudioOperatorThreadEntry[],
): StudioOperatorHistoryEntry[] {
  const history: StudioOperatorHistoryEntry[] = []
  for (const entry of entries) {
    const converted = toOperatorHistoryEntry(entry)
    if (converted) history.push(converted)
  }
  return history
}

/**
 * 痕迹 → 库里的 messages。
 *
 * ⚠ `content` 是**给不认识操作员协议的读者看的那一份**（分享页 / 旧面板 /
 * 服务端搜索）：日志条写标题，域标记写一行方括号。真正的渲染读的是 `operator`。
 * 写成空串不行 —— schema 要求 `min(1)`，整条会被 `sanitizeMessages` 丢掉。
 */
export function toStoredOperatorMessages(
  history: readonly StudioOperatorHistoryEntry[],
  /** 还没决定的那一下 —— 挂在最后一条上（见 `StudioOperatorPendingSchema`）。 */
  pending: StudioOperatorPending | null = null,
): AssistantConversationMessageStored[] {
  const kept = history.slice(-ASSISTANT_CONVERSATION_LIMITS.maxMessages)
  return kept.map((entry, index) => ({
    ...(pending && index === kept.length - 1
      ? { operatorPending: pending }
      : {}),
    id: truncate(entry.id, 160),
    /**
     * ⭐ 答题那一行**落成 `user`**（§3.4 落账规则）：它是用户说的话，而不是
     * 一条 UI 通报。落成 `assistant` 的下场是下一轮读回来时它站在助手那一边，
     * 「用户已经答过」这件事仍然没有人说得出口。
     */
    role:
      entry.kind === 'user' || (entry.kind === 'system' && entry.userText)
        ? ('user' as const)
        : ('assistant' as const),
    content: truncate(
      operatorEntryPlainText(entry),
      ASSISTANT_CONVERSATION_LIMITS.maxContentLength,
    ),
    operator: entry,
  }))
}

function operatorEntryPlainText(entry: StudioOperatorHistoryEntry): string {
  switch (entry.kind) {
    case 'user':
    case 'message':
      return entry.text
    case 'plan':
      return entry.steps.join(' · ')
    case 'step':
      return entry.title
    case 'system':
      // ⚠ 答题那一行的正文就是**那句自包含的话**：分享页 / 旧面板读到的是
      //   「已选择『半身』（针对问题『取多少身？』）」，而不是一个码。
      return (
        entry.userText ??
        `[${entry.code}${entry.subject ? `: ${entry.subject}` : ''}]`
      )
    case 'domainMark':
      return `[domain: ${entry.domain}]`
  }
}

/**
 * 库里的 messages → 痕迹。
 *
 * ⚠ 没有 `operator` 那格的消息**整条跳过**：那是旧助手写的纯对白，把它渲染进
 * 操作员线程只会得到一段没有出处的白文本。（哪条会话属于谁由 `operatorThread`
 * 在列表那一层就分好了，这里是第二道。）
 */
/**
 * 此刻面板上**还没决定的那一下**，能不能留过刷新（判据见 `StudioOperatorPendingSchema`）。
 * `null` = 没有、或者它是对当时表单的控制权（生成确认 / 覆盖三选 / 多步计划）。
 */
export function pendingFromOperatorState(
  question: StudioOperatorQuestionPrompt | null,
  confirm: StudioOperatorConfirmPrompt | null,
): StudioOperatorPending | null {
  if (question && !question.overwrite) {
    return {
      kind: 'question',
      questions: [...question.questions],
      ...(question.why ? { why: question.why } : {}),
    }
  }
  if (!confirm || confirm.status !== STUDIO_OPERATOR_CONFIRM_STATUS_IDS.idle)
    return null
  switch (confirm.kind) {
    case ASSISTANT_OPERATOR_CONFIRM_KIND_IDS.characterProfile:
      return { kind: confirm.kind, profile: confirm.profile }
    case ASSISTANT_OPERATOR_CONFIRM_KIND_IDS.characterImages:
      return { kind: confirm.kind, proposal: confirm.proposal }
    default:
      return null
  }
}

/** 载回时：只有**最后一条**消息上挂着的那一下还算没决定。 */
export function pendingFromStoredMessages(
  messages: readonly AssistantConversationMessageStored[],
): StudioOperatorPending | null {
  return messages.at(-1)?.operatorPending ?? null
}

export function fromStoredOperatorMessages(
  messages: readonly AssistantConversationMessageStored[],
): StudioOperatorHistoryEntry[] {
  const history: StudioOperatorHistoryEntry[] = []
  for (const message of messages) {
    if (!message.operator) continue
    const parsed = StudioOperatorHistoryEntrySchema.safeParse(message.operator)
    if (parsed.success) history.push(parsed.data)
  }
  // 存满了 = 开头被截掉过：那时排第一的是半路她的一句回复，⛔ 当开场白画。
  return messages.length < ASSISTANT_CONVERSATION_LIMITS.maxMessages
    ? withLeadingGreeting(history)
    : history
}

/**
 * 开场白的身份**按位置认**，不只认 `greeting` 那一格（11-18 真机：刷新后开场白少了两行动作 ——
 * 那一格没跟着回来，整段就被当成她自己的回复洗动作，80 字以内的 `*动作*` 被藏、长的漏网）。
 * 聊天会话里排在你第一句之前的那条她的话只可能是开场白（她不会没人说话就先回）：这条一律当开场白
 * 画，刷新前后逐字一致；标记丢过的旧会话也就此复原。⚠ 只在会话没被从头截掉时认（见调用处）。
 */
function withLeadingGreeting(
  history: StudioOperatorHistoryEntry[],
): StudioOperatorHistoryEntry[] {
  const first = history[0]
  if (first?.kind !== 'message' || !first.chat || first.greeting) return history
  return [{ ...first, greeting: true }, ...history.slice(1)]
}

/**
 * 载回来的历史里，哪些进**下一轮请求的对白**。
 *
 * ⭐ 不带它的下场是「用户看得见自己三分钟前说的话，助手却完全失忆」—— 刷新之后
 * 第一句话就要重新自我介绍。旧助手线（`use-assistant-conversation`）也是把历史
 * 原样带回上下文的，这里保持一致。
 * ⚠ 只取最后 `replayMessages` 条：显示是全部（用户要读得到），进上下文的每一条
 * 都是账单。
 */
export function historyToOperatorMessages(
  history: readonly StudioOperatorHistoryEntry[],
): AssistantOperatorMessage[] {
  const messages: AssistantOperatorMessage[] = []
  // 只动手不开口的那一轮补一行 —— 与 `buildMessages` 同一条判据（刷新前后模型读到的要一样）。
  // ⚠ 结果卡不落库，所以载回来的这一侧只数步、不数批。
  let replied = false
  let silentSteps: SilentTurnStep[] = []
  const flushSilentTurn = () => {
    const note = replied ? null : describeSilentTurn(silentSteps, 0)
    if (note) messages.push({ role: 'assistant', content: note })
    replied = false
    silentSteps = []
  }
  for (const entry of history) {
    if (entry.kind === 'user' || (entry.kind === 'system' && entry.userText)) {
      flushSilentTurn()
    }
    if (entry.kind === 'step' && ASSISTANT_OPERATOR_TOOL_SET.has(entry.tool)) {
      silentSteps.push({
        tool: entry.tool as AssistantOperatorTool,
        title: entry.title,
        undone: entry.undone,
      })
    } else if (entry.kind === 'message') {
      replied = true
    }
    if (entry.kind === 'user') {
      const attachmentNote =
        entry.attachments.length > 0
          ? // ⭐ 名字写在最前（切片 N1）：模型要用 `图_012` 指认这一张，而不是
            //   念一串它会抄错、用户也核对不了的地址。地址仍然带着 —— 视觉线
            //   与 `critique_result` 的目标匹配都还认它。
            `\n[attached: ${entry.attachments
              .map(
                (attachment) =>
                  `${attachment.label} (${attachment.kind}) ${attachment.url}`,
              )
              .join(', ')}]`
          : ''
      messages.push({
        role: 'user',
        content: `${entry.text}${attachmentNote}${describeMentionNote(entry.mentions ?? [])}`,
      })
    } else if (entry.kind === 'message') {
      // 只带正文：「我的想法」取自原生思考摘要（11-17），⛔ 再拼 `<thought>` 教模型手写。
      messages.push({ role: 'assistant', content: entry.text })
    } else if (entry.kind === 'system' && entry.userText) {
      /**
       * ⭐ 答过的题**回到对话里**（§3.4 落账规则）—— 与 `buildMessages` 逐字
       * 同一条判据：`planAnswers` 只跟着当次请求走，历史里的答案只有这一条路。
       */
      messages.push({
        role: 'user',
        content: entry.userText,
        ...(entry.answered ? { answered: entry.answered } : {}),
      })
    } else if (entry.kind === 'system' && entry.code === 'checkpointRestored') {
      messages.push({
        role: 'assistant',
        content:
          '[Workspace event: the creator restored a configuration checkpoint. Use the current form snapshot; earlier tool settings are historical.]',
      })
    } else if (entry.kind === 'domainMark') {
      messages.push({
        role: 'assistant',
        content: describeDomainSwitch(entry.domain),
      })
    }
  }
  flushSilentTurn()
  const kept = messages.slice(-STUDIO_OPERATOR_HISTORY.replayMessages)
  if (kept.length === messages.length) return kept
  /**
   * 截过就从截下来那段里你的第一句话起：开头的助手行只在它**真是对话开头**时才留 ——
   * 那是她卡上的开场白，服务端据此知道是她先开的口（`historyMessages`）。截在半中间的
   * 助手行留着会被当成开场。
   */
  const firstUser = kept.findIndex((message) => message.role === 'user')
  return firstUser < 0 ? [] : kept.slice(firstUser)
}

/**
 * 载回来的历史里，哪些进**下一轮的 `priorSteps`**。
 *
 * ⚠ 与 `use-assistant-operator.ts` 的 `buildPriorSteps` 同一条语义：被撤销的那些
 * 照样带上去且标 `error`，否则助手下一轮会把用户撤掉的改动又做一遍。
 * ⚠ 工具名不在当前词表里的整条丢掉：请求 schema 那边是 enum，混进一个历史遗留
 * 的工具名会让**整个请求**在 400 上失败 —— 一条装饰性的历史不值这个。
 */
export function historyToPriorSteps(
  history: readonly StudioOperatorHistoryEntry[],
): AssistantOperatorPriorStep[] {
  const steps: AssistantOperatorPriorStep[] = []
  for (const entry of history) {
    if (entry.kind === 'system' && entry.code === 'checkpointRestored')
      steps.length = 0
    if (entry.kind !== 'step') continue
    if (!ASSISTANT_OPERATOR_TOOL_SET.has(entry.tool)) continue
    const summary = entry.undone
      ? `The creator UNDID this — do not redo it. (${entry.title})`
      : entry.title
    steps.push({
      tool: entry.tool as AssistantOperatorTool,
      status: entry.undone
        ? ASSISTANT_OPERATOR_STEP_STATUS_IDS.error
        : entry.status,
      summary: truncate(summary, LIMITS.maxPriorStepSummaryChars),
    })
  }
  return steps
}
