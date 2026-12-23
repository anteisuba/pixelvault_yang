import type { Edge, Node } from '@xyflow/react'
import { z } from 'zod'

import { H3_MODES } from '@/lib/h3-latents'
import { VideoLoraStackSchema } from '@/types/video-lora'
import { AI_ADAPTER_TYPES, type ProviderConfig } from '@/constants/providers'
import {
  NODE_STUDIO_CANVAS_APPEARANCE_FITS,
  NODE_STUDIO_CHARACTER_IMAGE_LORAS,
  NODE_STUDIO_CHARACTER_IMAGE_MODES,
  NODE_STUDIO_CHARACTER_IMAGE_REFERENCES,
  NODE_STUDIO_GENERATE_COMPOSER,
  NODE_STUDIO_AGENT_MODES,
  NODE_STUDIO_PROJECTS,
  NODE_STUDIO_IMAGE_OUTPUT_SOURCES,
  NODE_STUDIO_REFERENCE_ROLES,
  NODE_STUDIO_REFERENCE_SOURCES,
  NODE_STUDIO_VOICE_CLIP_SOURCES,
  NODE_STUDIO_VOICE_PROFILE_SOURCES,
  NODE_STUDIO_WORKFLOW_STORAGE,
  NODE_V4_CARD,
  NODE_V4_OUTPUT_VERSION,
  NODE_V4_PROMPT_MAX_LENGTH,
} from '@/constants/node-studio'
import { IMAGE_SIZES } from '@/constants/config'
import {
  NODE_EDGE_VIAS,
  NODE_SLOT_OUTPUT_IDS,
  NODE_SLOT_OUTPUTS,
  NODE_SLOT_TEXT_ROLES,
  NODE_SLOTS,
} from '@/constants/node-slots'
import {
  NODE_GENERATION_SOURCES,
  NODE_GENERATION_STATUSES,
  NODE_IMAGE_ROLES,
  NODE_REVIEW_STATES,
  NODE_WORKFLOW_FIELDS,
  NODE_MEDIA_KINDS,
  NODE_STATUSES,
  NODE_TYPES,
  NODE_MEDIA_KIND_IDS,
  NODE_V4_AUDIO_SUBTYPES,
  NODE_V4_IMAGE_SUBTYPES,
  NODE_V4_SOURCE_TRUST_LEVELS,
  NODE_V4_TEXT_SUBTYPES,
  NODE_V4_VIDEO_SUBTYPE_IDS,
  type NodeWorkflowNodeType,
} from '@/constants/node-types'
import { NODE_SCRIPT_SHOT_STATES } from '@/constants/node-script'
import { AUDIO_CLIP_SOURCE_KINDS } from '@/constants/audio-options'
import {
  EDIT_ASPECTS,
  EDIT_ASPECT_DEFAULT,
  EDIT_CLIP_SPEED_DEFAULT,
  EDIT_CLIP_GAIN_MAX,
  EDIT_CLIP_GAIN_MIN,
  EDIT_CLIP_SPEED_MAX,
  EDIT_CLIP_SPEED_MIN,
  EDIT_PROJECT_NAME_MAX_LENGTH,
  EDIT_RESOLUTIONS,
  EDIT_RESOLUTION_DEFAULT,
  EDIT_TEXT_ANCHORS_TUPLE,
  EDIT_TEXT_ANCHOR_DEFAULT,
  EDIT_TEXT_FADE_DEFAULT,
  EDIT_TEXT_FADE_MAX_SEC,
  EDIT_TEXT_MAX_LENGTH,
  EDIT_TEXT_SIZES_TUPLE,
  EDIT_TEXT_SIZE_DEFAULT,
  EDIT_TEXT_TONES_TUPLE,
  EDIT_TEXT_TONE_DEFAULT,
  EDIT_TRACK_MAX_CLIPS,
  EDIT_TRANSITIONS,
  EDIT_TRANSITION_SEC_MAX,
  EDIT_TRANSITION_SEC_MIN,
  EDIT_TRANSITION_IDS,
} from '@/constants/edit-desk'
import { VIDEO_RESOLUTIONS } from '@/constants/video-options'
import { IMAGE_PROMPT_TEMPLATE_IDS } from '@/constants/image-prompt-templates'
import { VIDEO_NODE_MODES } from '@/constants/video-node-modes'
import { SCRIPT_PLANNER_PROVIDERS } from '@/constants/script-breakdown'
import { SCRIPT_DOC_DEPTHS, SCRIPT_DOC_STAGES } from '@/constants/script-doc'
import {
  SHOT_SIZES,
  SHOT_SPEC_LIMITS,
  SHOTLIST_OPTIONAL_COLUMNS,
} from '@/constants/shot-spec'
import {
  ScriptBreakdownPlannerSchema,
  ScriptBreakdownResultSchema,
} from '@/types/script-breakdown'
import {
  SeedancePromptPlanResultSchema,
  SeedancePromptTimelineItemSchema,
} from '@/types/seedance-prompt-plan'
import { ScriptDocSchema, ScriptRefSchema } from '@/types/script-doc'
import { ReadyCanvasImageEditCapabilityIdSchema } from '@/types/canvas-image-edit'
import { CharacterImagePickSchema } from '@/types/character-image-pick'
import {
  NovelAiCharacterDraftSchema,
  NovelAiPreciseReferenceKindSchema,
  NovelAiSceneTextDraftsSchema,
} from '@/types/novelai'
import { CHARACTER_CARD } from '@/constants/cards/character-card'

/**
 * 提示词里 @ 了角色库里的哪几位、每位这一镜**带哪几张**（画布用角色 ④ 第 2 片，
 * owner 09-28）。键 = 角色 id。⭐ 在不在场看正文里有没有 `@她`；这张表只记勾了哪几张，
 * 没勾过的角色带主图 1 张。⛔ 不建边、不进槽。
 */
const NodeV4CharacterPicksSchema = z
  .record(
    z.string().trim().min(1).max(160),
    z
      .array(CharacterImagePickSchema)
      .min(1)
      .max(CHARACTER_CARD.MAX_REFERENCE_SLOTS),
  )
  .optional()
  .catch(undefined)

export const NodeStatusSchema = z.enum(NODE_STATUSES)

export const NodeWorkflowNodeTypeSchema = z.enum(NODE_TYPES)

export const NodeWorkflowGenerationStatusSchema = z.enum(
  NODE_GENERATION_STATUSES,
)

export const NodeWorkflowMediaKindSchema = z.enum(NODE_MEDIA_KINDS)

export const NodeReviewStateSchema = z.enum(NODE_REVIEW_STATES)

export const NodeGenerationSourceSchema = z.enum(NODE_GENERATION_SOURCES)

/**
 * 一张图的审核记录（包 4）。挂在节点的 `mediaReview` 里、**按 URL 键控**。
 *
 * 打回时保留的三样（§5-W3「打回载荷」）：`reason` 是打回理由，`promptPatch` 是
 * 「改词再来」时用户给的增补，`reviewedAt` 是谁什么时候看的时间戳。三样都可选 ——
 * 「通过」不需要理由，只有打回才填。
 */
export const NodeMediaReviewSchema = z.object({
  state: NodeReviewStateSchema,
  reason: z.string().trim().min(1).max(600).optional(),
  promptPatch: z
    .string()
    .trim()
    .min(1)
    .max(NODE_V4_PROMPT_MAX_LENGTH)
    .optional(),
  reviewedAt: z.string().trim().min(1).max(40).optional(),
  /**
   * 进入待审队列的时间（包 6 §4.1）—— **审阅推进的排序依据**。
   *
   * 队列要「按投影 / 生成顺序」推进，而那个顺序跨节点无处可取：节点数组顺序是
   * 创建顺序（会被拖动、删除、重排打乱），一个节点内部的 `mediaReview` 插入顺序
   * 又只在该节点内成立。所以顺序记在被排的东西自己身上。
   *
   * 可选：存量记录没有这一项，排序时视为最早（先审老的）。
   */
  markedAt: z.string().trim().min(1).max(40).optional(),
})

export const NodeWorkflowFieldSchema = z.enum(NODE_WORKFLOW_FIELDS)

export const NodeWorkflowModelSelectionSchema = z.object({
  optionId: z.string().trim().min(1).max(240),
  modelId: z.string().trim().min(1).max(200),
  // Any adapter (not the narrower API-key-eligible subset) — canvas nodes
  // can select a RUNNER-backed model exactly like any other, they just
  // never carry a user apiKeyId for it (see apiKeyId below, optional).
  adapterType: z.nativeEnum(AI_ADAPTER_TYPES),
  providerConfig: z.object({
    label: z.string().trim().min(1).max(120),
    baseUrl: z.string().trim().min(1).max(500),
  }),
  apiKeyId: z.string().trim().min(1).max(160).optional(),
})

export const NodeWorkflowCharacterReferenceSchema = z.object({
  characterId: z.string().trim().min(1).max(160),
  name: z.string().trim().min(1).max(160),
  visualSeed: z.string().trim().min(1).max(2000),
})

export const NodeWorkflowAudioClipRoleSchema = z.enum([
  'speech',
  'voice-profile',
  'sfx',
  'music',
  'ambience',
])

/** Finished, playable audio. Kept separate from Voice Profile donor audio. */
export const NodeWorkflowAudioClipSchema = z.object({
  url: z.string().trim().min(1).max(4000),
  generationId: z.string().trim().min(1).max(160).optional(),
  role: NodeWorkflowAudioClipRoleSchema.default('speech'),
  durationSeconds: z.number().nonnegative().max(3600).optional(),
})

export const NodeWorkflowReferenceRoleSchema = z.enum(
  NODE_STUDIO_REFERENCE_ROLES,
)

export const NodeWorkflowReferenceSourceSchema = z.enum(
  NODE_STUDIO_REFERENCE_SOURCES,
)

export const NodeWorkflowImageOutputSourceSchema = z.enum(
  NODE_STUDIO_IMAGE_OUTPUT_SOURCES,
)

export const NodeWorkflowCharacterImageModeSchema = z.enum(
  NODE_STUDIO_CHARACTER_IMAGE_MODES,
)

export const NodeWorkflowReferenceAssetSchema = z.object({
  id: z.string().trim().min(1).max(160),
  url: z.string().trim().min(1).max(4000),
  role: NodeWorkflowReferenceRoleSchema.default(
    NODE_STUDIO_CHARACTER_IMAGE_REFERENCES.defaultRole,
  ),
  weight: z
    .number()
    .min(NODE_STUDIO_CHARACTER_IMAGE_REFERENCES.minWeight)
    .max(NODE_STUDIO_CHARACTER_IMAGE_REFERENCES.maxWeight)
    .default(NODE_STUDIO_CHARACTER_IMAGE_REFERENCES.defaultWeight),
  source: NodeWorkflowReferenceSourceSchema,
  sourceId: z.string().trim().min(1).max(160).optional(),
  name: z.string().trim().min(1).max(160).optional(),
  /**
   * S5d ③ 分类系统 — user-typed label when `role === 'custom'`
   * (`NODE_STUDIO_REFERENCE_ROLE_CUSTOM_ID`). Backward-compatible additive
   * field: absent on every pre-S5d saved reference, which keeps its preset
   * `role` untouched.
   */
  customLabel: z.string().trim().min(1).max(80).optional(),
  /**
   * V-2 主图（docs/references/pages/canvas-video-card.md）: marks this entry
   * as the ONE image a character/background card sends to a downstream
   * Seedance video reference (or a shot's own image-to-image harvest) — the
   * card can collect several referenceAssets for organizing/swapping, but
   * only the ★-starred one actually rides `image_urls`. At most one entry
   * per card should carry `true`; `getNodePrimaryMediaUrl`
   * (`lib/node-workflow-graph.ts`) takes the first if more than one somehow
   * does. Additive/optional — absent on every reference saved before V-2,
   * which keeps resolving to the card's `mediaUrl` (unchanged behavior, see
   * `getNodePrimaryMediaUrl`'s fallback chain).
   */
  isPrimary: z.boolean().optional(),
  /**
   * R3-6 出场组（canvas-relationship-v3-2026-07 §3.0a）: marks this entry as
   * ALSO riding a downstream harvest alongside the card's ★ primary — a
   * collector (character/background) can curate several images that all
   * "appear" together (a consistency-preserving multi-angle set), not just
   * the one primary. `getNodeStageMediaUrls` (`lib/node-workflow-graph.ts`)
   * expands `[primary, ...onStage entries]` in array order. Additive/optional
   * and absent on every reference saved before R3-6, which keeps resolving to
   * `[primary]` only — zero behavior change for every existing project.
   */
  onStage: z.boolean().optional(),
})

export const NodeWorkflowLoraSelectionSchema = z.object({
  assetId: z.string().trim().min(1).max(160),
  styleCode: z.string().trim().max(160).optional(),
  name: z.string().trim().min(1).max(160),
  loraUrl: z.string().trim().url().max(500),
  triggerWord: z.string().trim().max(4000).optional(),
  type: z.enum(['subject', 'style']),
  baseModelFamily: z.string().trim().min(1).max(120),
  scale: z
    .number()
    .min(NODE_STUDIO_CHARACTER_IMAGE_LORAS.minScale)
    .max(NODE_STUDIO_CHARACTER_IMAGE_LORAS.maxScale)
    .default(NODE_STUDIO_CHARACTER_IMAGE_LORAS.defaultScale),
})

export const NodeWorkflowNodeDataSchema = z
  .object({
    prompt: z.string(),
    scene: z.string().optional(),
    action: z.string().optional(),
    camera: z.string().optional(),
    composition: z.string().optional(),
    location: z.string().optional(),
    mood: z.string().optional(),
    lighting: z.string().optional(),
    frameIntent: z.string().optional(),
    dialogue: z.string().optional(),
    voiceName: z.string().optional(),
    voiceProvider: z.string().optional(),
    voiceId: z.string().optional(),
    voiceCoverImage: z.string().trim().min(1).optional(),
    // Cover for the "my voice" (reference audio) source, kept separate from the
    // system-voice `voiceCoverImage` so switching sources doesn't clobber the
    // other's cover. Follows the picked audio asset's cover (set in the library).
    voiceReferenceCoverImage: z.string().trim().min(1).optional(),
    /**
     * 这个节点交付的那段参考语音 —— **唯一产物**。域定义见
     * `docs/references/pages/canvas-voice-card.md` §0.5。
     * 判「发不发得出去」一律走 `readVoiceUrlFromData`，别再自己写取值链。
     */
    voiceClipUrl: z.string().trim().min(1).optional(),
    voiceClipSource: z.enum(NODE_STUDIO_VOICE_CLIP_SOURCES).optional(),
    /**
     * @deprecated 已被 `voiceClipUrl` 取代（2026-08-10 字段收敛）。
     * ⛔ **不许从 schema 删**：水化是先 parse 再 migrate，删了它 parse 阶段就会把
     * 存量项目里的这段音频 strip 掉，迁移再也看不到 —— 用户的声音静默清零。
     * 只有 `node-workflow-migrate-voice-clip.ts` 读它。
     */
    voiceSampleUrl: z.string().trim().min(1).optional(),
    /**
     * 这条音色**属于哪个角色**（台账 X，owner 2026-08-29 拍板）。
     *
     * 只在音色**绕过角色卡、直接挂进视频节点**时才需要：走
     * `voice → character → video` 两跳的那条，角色名由角色卡自己给
     * （v3 收割层的音频 pass 1，已随 ③e 删除）。直挂的那条此前没有任何地方
     * 能说「这条属于谁」，于是送出预览里两条音频都写「旁白」，多角色对白片
     * 在 UI 上根本钉不到角色 —— 而这正是 Seedance 2.5 官方推荐的写法
     * （「Images 1-2 are Character 1 and correspond to Audio 1」）。
     *
     * ⛔ **不能复用 `characterName`**：那是显示名优先链的**第一顺位**
     * （`resolveNodeDisplayName`），写在音色节点上会把卡的名字从音色名劫持成
     * 角色名。归属和名字是两件事。
     *
     * 可选且无迁移：存量音色节点没有它 = 无归属，与改动前行为逐字相同。
     */
    audioOwnerName: z.string().trim().min(1).max(160).optional(),
    voiceStyle: z.string().optional(),
    voiceEmotion: z.string().optional(),
    voiceSpeed: z.number().min(0.5).max(2).optional(),
    voiceVolume: z.number().min(-20).max(20).optional(),
    voiceSource: z.enum(NODE_STUDIO_VOICE_PROFILE_SOURCES).optional(),
    /**
     * @deprecated 同上，已被 `voiceClipUrl` 取代。⛔ 同样不许从 schema 删。
     */
    voiceReferenceAudioUrl: z.string().trim().min(1).optional(),
    voiceReferenceAudioName: z.string().trim().min(1).max(160).optional(),
    voiceReferenceAudioMimeType: z.string().trim().min(1).max(120).optional(),
    /** Finished playable clip; never reuse Voice Profile reference audio here. */
    audioClip: NodeWorkflowAudioClipSchema.optional(),
    motion: z.string().optional(),
    duration: z.string().optional(),
    /**
     * 视频节点的**模式**（关键帧 / 多图参考 / 全能参考）。它决定三件事：节点长
     * 什么样、走哪个端点、模型选择器里出现谁。设计见
     * `docs/references/pages/canvas-video-card.md` §6.1–§6.5。
     *
     * ⚠ **可选，且不写 migration**。存量节点没有这个字段，读的时候从它当前的模型
     * 反推（`getNodeModeForModel`）—— 契约里的 `referenceMode` 与模式一一对应，所以
     * 反推是精确的，不是猜。默认成「关键帧」会让存量的 Reference 节点一打开就显示
     * 错档、并按不兼容清掉用户的模型。
     */
    videoMode: z.enum(VIDEO_NODE_MODES).optional(),
    // Retired `video.merge` nodes only: per-upstream-clip trim overrides,
    // keyed by upstream URL. Read once by `migrateRetireVideoMergeV4` to seed
    // the edit desk timeline; nothing writes it any more (S11 removed the fal
    // compose path — multi-clip rendering lives in `workers/render-video`).
    mergeSettings: z
      .object({
        clips: z
          .array(
            z.object({
              url: z.string().trim().min(1),
              startSec: z.number().min(0).max(600).optional(),
              endSec: z.number().min(0).max(600).optional(),
            }),
          )
          .max(9)
          .optional(),
      })
      .optional(),
    // Video output controls — mirror Studio's video panel. `passthrough()` on
    // this schema previously masked their absence; declaring them here makes
    // the contract explicit and lets the Inspector + Workbench rely on a real
    // type instead of `unknown`.
    resolution: z.enum(VIDEO_RESOLUTIONS).optional(),
    aspectRatio: z
      .enum(Object.keys(IMAGE_SIZES) as [string, ...string[]])
      .optional(),
    /**
     * 图片卡「画面」chip 的清晰度档（`node-canvas-v2.md` §3）——image-kind
     * 节点专用，与 `resolution`（VIDEO_RESOLUTIONS：480p/720p/…）是两个不同的
     * 值域，不能共用同一字段。与 `AdvancedParams.resolution`
     * （types/index.ts）同枚举，`handleGenerateMediaNode` 把它折进
     * advancedParams.resolution 再发往 studioGenerateAPI。
     */
    imageResolution: z
      .enum(NODE_STUDIO_GENERATE_COMPOSER.imageResolutionTiers)
      .optional(),
    negativePrompt: z.string().trim().min(1).max(1000).optional(),
    /** Reference id → name last inserted as an `@name` token into this video
     *  node's prompt (§7.2 ⑥ 改名漂移). Lets the composer detect when an
     *  upstream node was renamed after its token was already typed into the
     *  prompt text, so it can offer a "replace with the new name" affordance
     *  instead of silently leaving a stale @token in place. */
    insertedReferenceNames: z.record(z.string(), z.string()).optional(),
    generateAudio: z.boolean().optional(),
    seed: z.number().int().min(0).max(2147483647).optional(),
    /** 上次生成实际用的 seed（provider 回写）— 用于展示 +「锁定」回填 seed。 */
    lastSeed: z.number().int().min(0).max(2147483647).optional(),
    audioIntent: z.string().optional(),
    status: NodeStatusSchema.default('idle'),
    breakdown: ScriptBreakdownResultSchema.optional(),
    agentMode: z.enum(NODE_STUDIO_AGENT_MODES).optional(),
    seedancePromptPlan: SeedancePromptPlanResultSchema.optional(),
    // Read-only per-segment beats copied from the upstream agent's plan when
    // applied to this Seedance node, so the breakdown stays visible in the
    // Inspector instead of only living baked into finalPrompt.
    timeline: z.array(SeedancePromptTimelineItemSchema).optional(),
    plannerProvider: z.enum(SCRIPT_PLANNER_PROVIDERS).optional(),
    plannerApiKeyId: z.string().trim().min(1).max(160).optional(),
    plannerRouteOptionId: z.string().trim().min(1).max(240).optional(),
    plannerLabel: z.string().optional(),
    plannerModelId: z.string().optional(),
    planner: ScriptBreakdownPlannerSchema.optional(),
    model: NodeWorkflowModelSelectionSchema.optional(),
    /**
     * Role of a unified `image` node (node-consolidation step 2 / option B):
     * character / background / shot / frame. Drives field set, accent,
     * empty-state, and seedance-harvest treatment. Absent on non-image nodes
     * and on legacy per-type image nodes (until the role migration runs).
     */
    role: z.enum(NODE_IMAGE_ROLES).optional(),
    imageMode: NodeWorkflowCharacterImageModeSchema.optional(),
    imageSource: NodeWorkflowImageOutputSourceSchema.optional(),
    imageUrl: z.string().trim().min(1).optional(),
    mediaKind: NodeWorkflowMediaKindSchema.optional(),
    mediaUrl: z.string().trim().min(1).optional(),
    /** Intrinsic dimensions of persisted media, when the producing task
     *  reports them. Invalid legacy metadata degrades to undefined instead of
     *  rejecting the whole saved workflow. */
    mediaWidth: z.number().int().positive().optional().catch(undefined),
    mediaHeight: z.number().int().positive().optional().catch(undefined),
    /** Video poster frame — AI-generated videos get it from `Generation.thumbnailUrl`
     *  (§9.1); manually-uploaded reference videos get it from client-side capture
     *  (§9.2). Optional so nodes saved before this field existed stay valid. */
    videoThumbnailUrl: z.string().trim().min(1).optional(),
    mediaJobId: z.string().trim().min(1).max(200).optional(),
    /**
     * 谁发起了 `mediaJobId` 这一次生成（包 6 ①-bis）—— 决定结果**进不进待审
     * 队列**。
     *
     * ⚠ 为什么要**持久化**而不是只当运行时参数：生成超出前台轮询窗口会留在
     * `pending`，由 `use-node-generation-reconcile` 在重新聚焦甚至**刷新之后**
     * 回填。那时内存里的来源早没了，不落盘的话助手生成会静默逃过审核门（查不
     * 到 = 祖父条款 = 直接算通过）。
     *
     * 与 `mediaJobId` 同生共死：派发时一起写，落地（成功/失败）时一起清。
     */
    mediaJobSource: NodeGenerationSourceSchema.optional(),
    mediaLabel: z.string().trim().min(1).max(160).optional(),
    generationStatus: NodeWorkflowGenerationStatusSchema.optional(),
    generationError: z.string().optional(),
    generationId: z.string().trim().min(1).optional(),
    /** Generation-level lineage for composed/merged media outputs. */
    lineage: z
      .object({
        operation: z.enum(['generate', 'merge', 'compose']).optional(),
        sourceUrls: z
          .array(z.string().trim().min(1).max(4000))
          .max(9)
          .optional(),
      })
      .optional()
      .catch(undefined),
    sourceGenerationId: z.string().trim().min(1).max(160).optional(),
    sourceLabel: z.string().trim().min(1).max(160).optional(),
    /** Immediate canvas lineage for a non-destructive image edit result. */
    derivedFromNodeId: z
      .string()
      .trim()
      .min(1)
      .max(160)
      .optional()
      .catch(undefined),
    derivedFromGenerationId: z
      .string()
      .trim()
      .min(1)
      .max(160)
      .optional()
      .catch(undefined),
    editCapability:
      ReadyCanvasImageEditCapabilityIdSchema.optional().catch(undefined),
    characterName: z.string().trim().min(1).max(160).optional(),
    /** User-given name for a background node — mirrors characterName so the
     *  background can be referenced by name (e.g. @夜晚街道) in video prompts. */
    backgroundName: z.string().trim().min(1).max(160).optional(),
    /** User-given name for a shot node — mirrors character/background names so
     *  the shot can be referenced by name (e.g. @镜头1) in video prompts. */
    shotName: z.string().trim().min(1).max(160).optional(),
    character: NodeWorkflowCharacterReferenceSchema.optional(),
    /**
     * Library card binding — set when the character image node was hydrated
     * from a CharacterCardRecord. Separate from `character.characterId`
     * (which references breakdown drafts) so spawnFullWorkflow can keep
     * the two binding spaces distinct.
     */
    cardId: z.string().trim().min(1).max(160).optional(),
    referenceAssets: z.array(NodeWorkflowReferenceAssetSchema).optional(),
    loras: z.array(NodeWorkflowLoraSelectionSchema).optional(),
    /**
     * Idempotency tag stamped by the ScriptDoc projection
     * (`projectScriptDocToGraph`). Lets a re-projection update this node in
     * place instead of spawning a duplicate. Absent on hand-added nodes.
     */
    scriptRef: ScriptRefSchema.optional(),
    /**
     * @deprecated Compatibility-only parser field for pre-2026-07-30
     * projects. Runtime hydration removes it with
     * `migrateRetireFusedNodes`; current interactions must never write or
     * render from it. It remains parseable for one migration window so old
     * JSON cannot fail the whole workflow-state validation.
     */
    fusedIntoNodeId: z.string().trim().min(1).max(160).optional(),
    /**
     * S5d ③「图片=素材原子」: a LOOSE image node's own classification (set
     * after upload-first landing, §6.0 "图进来后可设 名字 + 分类"). Distinct
     * from a card's nested `referenceAssets[].role` — this is the node's OWN
     * category, carried over into that field's value if/when the node is
     * later fused into a card (`createReferenceAsset` reads it as a seed).
     * Optional/additive — absent on every node that predates S5d, including
     * legacy `frame`-role nodes (their keyframe-ness still comes from
     * `role==='frame'`, not this field — see `isKeyframeNode`).
     */
    imageCategory: NodeWorkflowReferenceRoleSchema.optional(),
    /** Custom label paired with `imageCategory === 'custom'` — mirrors
     *  `NodeWorkflowReferenceAssetSchema.customLabel`. */
    imageCategoryLabel: z.string().trim().min(1).max(80).optional(),
    /**
     * 审核记录（包 4 / §4.2 Q3）—— **URL → 审核态**，一张图一条。
     *
     * ⚠ **缺失即通过（祖父条款）**。这个字段在每一个本包上线之前保存的项目里
     * 都是 undefined，而且即使存在，也只会记录「被显式标过的那几张」。所以
     * `resolveMediaReviewState` 对查不到的 URL 一律返回 `approved` —— 反过来
     * 设计（查不到＝待审）会让**所有存量项目的所有图当场停止喂下游**，是一次
     * 全站回归。只有本包之后**助手**生成的结果才会被显式写成 `awaiting_review`。
     *
     * ⚠ 写不写这里，看的是 `mediaJobSource`（包 6 ①-bis，owner 2026-08-01）：
     * 只有**助手**发起的生成进待审。用户自己点的生成、上传的图、从素材库挑的图
     * 一律不写 —— 你亲手做的选择已经是一次确认了，再拦一道是仪式。
     * 【历史】包 4–5 期间这里对**所有**生成路径无条件写 `awaiting_review`，与本
     * 条注释的意图不符；包 6 片 1 修正，存量假待审不回填（审掉即可）。
     *
     * `.catch(undefined)` 与 `lineage` / `mediaWidth` 同一条安全带：一条记录坏掉
     * 时整个字段降级成 undefined（＝全部按通过），而不是让整份工作流状态解析失败。
     * ⚠ C3c-③a 起读端不再兜空，整份 parse 失败 = 显式报错（422），安全带仍然值得
     * 留着：一条坏记录不该让整个项目读不出来。
     */
    mediaReview: z
      .record(z.string(), NodeMediaReviewSchema)
      .optional()
      .catch(undefined),
  })
  .passthrough()

export const NodeWorkflowPositionSchema = z.object({
  x: z.number(),
  y: z.number(),
})

export const NodeWorkflowNodeSchema = z
  .object({
    id: z.string().min(1),
    type: NodeWorkflowNodeTypeSchema,
    position: NodeWorkflowPositionSchema,
    data: NodeWorkflowNodeDataSchema,
    selected: z.boolean().optional(),
    dragging: z.boolean().optional(),
    /**
     * 容器字段，画布对齐三梁之一——框节点类型随 UI 落地，这里只铺数据层：
     * 这个节点被哪个框节点收纳（框本身也是一个普通 node，id 相同的
     * 命名空间）。纯加法、可选：存量节点没有它 = 未入框，与改动前行为逐字
     * 相同。⚠ 本次不加新 NODE_TYPE_ID，框类型不在这次的范围内。
     */
    parentId: z.string().optional(),
    /** 该节点（多为框节点）当前是否折叠。同上，纯加法、可选。 */
    collapsed: z.boolean().optional(),
  })
  .passthrough()

/**
 * R3-6b §3 每镜覆写（canvas-relationship-v3-2026-07 §3.0a/§7 R3-6b）: additive
 * edge-level data. `stageOverrideUrls`, when present, REPLACES the source
 * collector's own `onStage` curation for THIS ONE `收集器→视频` edge — "每镜"
 * because a different edge from the same collector (a different downstream
 * video) keeps resolving its own override, or the card default when it has
 * none. `.catch(undefined)` degrades a malformed persisted value instead of
 * failing the whole-state parse (same seatbelt pattern as `lineage` /
 * `mediaWidth` above). Absent on every edge saved before R3-6b, and on every
 * non-collector-source edge — `getNodeStageMediaUrls` / the harvest functions
 * that read it via `getEdgeStageOverrideUrls` fall back to the card's own
 * onStage set whenever it's missing, so zero drift for existing projects.
 */
export const NodeWorkflowEdgeDataSchema = z
  .object({
    stageOverrideUrls: z
      .array(z.string().trim().min(1).max(4000))
      .max(9)
      .optional(),
    /**
     * 这条边的来路（spec §8.2）。今天只有 `mention` 一档：正文里的 `@` 建的边
     * 打这个标，于是「退格删 @ 即断槽」只断它自己建的那些，⛔ 不碰手拖 / 手连
     * 进来的边。缺席 = 其余三条路建的边（拖入 / 连线 / 助手 op），三者之间不需要
     * 区分行为，所以不给它们各编一个值。
     */
    via: z.enum(NODE_EDGE_VIAS).optional(),
  })
  .passthrough()

export const NodeWorkflowEdgeSchema = z
  .object({
    id: z.string().min(1),
    source: z.string().min(1),
    target: z.string().min(1),
    sourceHandle: z.string().nullable().optional(),
    targetHandle: z.string().nullable().optional(),
    data: NodeWorkflowEdgeDataSchema.optional().catch(undefined),
  })
  .passthrough()

// 2026-08-08：`VideoDefaultModelSchema`（项目级默认视频型号 + 跨镜头漂移徽标）整条
// 删除。管道齐全但**没有写入口** —— `setDefaultVideoModel` 从来不在
// 已删的 v3 动作总线类型里，没有任何组件能写它，于是它恒为 undefined、
// 徽标从不点亮、autospawn 永远走硬编码兜底。注释里说的「topbar chip」不存在。
// owner 拍板删（cleanup §9.10）：留着无人消费的管道，正是这一轮清掉的那套 brand
// switcher 的成因 —— 下一个会话会以为它在跑。要做时按新分类重建。

export const CanvasAppearanceImageSchema = z.object({
  url: z.httpUrl().max(4000),
  sourceGenerationId: z.string().trim().min(1).max(160).optional(),
  fit: z.enum(NODE_STUDIO_CANVAS_APPEARANCE_FITS),
  opacity: z.number().min(0.1).max(1),
})

export const CanvasAppearanceSchema = z.object({
  backgroundColor: z.string().regex(/^#[0-9A-Fa-f]{6}$/),
  image: CanvasAppearanceImageSchema.optional(),
})

export type CanvasAppearance = z.infer<typeof CanvasAppearanceSchema>

export const NodeWorkflowStateDataSchema = z.object({
  nodes: z.array(NodeWorkflowNodeSchema),
  edges: z.array(NodeWorkflowEdgeSchema),
  /**
   * The assistant's ScriptDoc fact model, persisted alongside the graph so
   * "chat → outline → spawn" survives reloads. `.catch(undefined)` is a
   * seatbelt: a malformed persisted doc degrades to undefined instead of
   * failing the whole-state parse — which the server's `readPersistedState`
   * now reports as an explicit 422 (it no longer coerces to an EMPTY state,
   * C3c-③a), so the seatbelt keeps one bad doc from blocking the whole read.
   */
  scriptDoc: ScriptDocSchema.optional().catch(undefined),
  /**
   * Project-level canvas wallpaper. As with ScriptDoc, malformed appearance
   * data degrades to undefined instead of rejecting and emptying the graph.
   * Untouched projects omit this field and resolve UI defaults at render time.
   */
  canvasAppearance: CanvasAppearanceSchema.optional().catch(undefined),
  /**
   * Right-rail workspace UI state — drafting stage, depth preset, and the
   * manual-edit lock keys — persisted so they survive a reload. Each `.catch`
   * to the seatbelt default; a malformed value degrades instead of wiping state.
   */
  scriptDocStage: z.enum(SCRIPT_DOC_STAGES).optional().catch(undefined),
  scriptDocDepth: z.enum(SCRIPT_DOC_DEPTHS).optional().catch(undefined),
  scriptDocLocks: z.array(z.string()).optional().catch(undefined),
  /**
   * 分镜静帧开关 (包 3 / Q5「默认开 · 项目级可关」). `undefined` = 默认开, so
   * every project that predates this field keeps the default without a
   * migration. Only an explicit `false` stops the projection from spawning new
   * stills — and even then the ones already on the canvas are preserved (see
   * `projectScriptDocToGraph`'s `shotStills` option).
   */
  scriptDocShotStills: z.boolean().optional().catch(undefined),
})

export const NodeWorkflowStateSchema = NodeWorkflowStateDataSchema.extend({
  version: z.literal(NODE_STUDIO_WORKFLOW_STORAGE.legacyVersion),
})

export const NodeWorkflowLegacyV2StorageSchema = z.object({
  version: z.literal(NODE_STUDIO_WORKFLOW_STORAGE.legacyVersionV2),
  currentProjectId: z
    .string()
    .trim()
    .min(1)
    .max(NODE_STUDIO_PROJECTS.idMaxLength),
  projects: z.array(
    z.object({
      id: z.string().trim().min(1).max(NODE_STUDIO_PROJECTS.idMaxLength),
      name: z.string().trim().min(1).max(NODE_STUDIO_PROJECTS.nameMaxLength),
      createdAt: z
        .string()
        .trim()
        .min(1)
        .max(NODE_STUDIO_PROJECTS.timestampMaxLength),
      updatedAt: z
        .string()
        .trim()
        .min(1)
        .max(NODE_STUDIO_PROJECTS.timestampMaxLength),
      state: NodeWorkflowStateDataSchema,
    }),
  ),
})

export const NodeWorkflowProjectSchema = z.object({
  id: z.string().trim().min(1).max(NODE_STUDIO_PROJECTS.idMaxLength),
  name: z.string().trim().min(1).max(NODE_STUDIO_PROJECTS.nameMaxLength),
  createdAt: z
    .string()
    .trim()
    .min(1)
    .max(NODE_STUDIO_PROJECTS.timestampMaxLength),
  updatedAt: z
    .string()
    .trim()
    .min(1)
    .max(NODE_STUDIO_PROJECTS.timestampMaxLength),
  state: NodeWorkflowStateDataSchema,
})

export const NodeWorkflowStorageSchema = z
  .object({
    version: z.literal(NODE_STUDIO_WORKFLOW_STORAGE.version),
    // Clerk user id of whoever wrote this snapshot. Required so a stale
    // localStorage row from a previous account on the same browser is
    // rejected on read instead of being silently rendered (and worse,
    // migrated up to the new account's server rows). Treat any snapshot
    // whose ownerClerkId doesn't match the current session as untrusted.
    ownerClerkId: z.string().trim().min(1).max(160),
    currentProjectId: z
      .string()
      .trim()
      .min(1)
      .max(NODE_STUDIO_PROJECTS.idMaxLength),
    projects: z.array(NodeWorkflowProjectSchema).min(1),
  })
  .superRefine((storage, context) => {
    const hasCurrentProject = storage.projects.some(
      (project) => project.id === storage.currentProjectId,
    )

    if (!hasCurrentProject) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Current project is missing from storage projects.',
        path: ['currentProjectId'],
      })
    }
  })

export type NodeWorkflowStatus = z.infer<typeof NodeStatusSchema>
export type NodeWorkflowGenerationStatus = z.infer<
  typeof NodeWorkflowGenerationStatusSchema
>
export type NodeWorkflowMediaKind = z.infer<typeof NodeWorkflowMediaKindSchema>
export type NodeMediaReview = z.infer<typeof NodeMediaReviewSchema>
export type NodeWorkflowField = z.infer<typeof NodeWorkflowFieldSchema>
export type NodeWorkflowModelSelection = z.infer<
  typeof NodeWorkflowModelSelectionSchema
>
export type NodeWorkflowCharacterImageMode = z.infer<
  typeof NodeWorkflowCharacterImageModeSchema
>
export type NodeWorkflowCharacterReference = z.infer<
  typeof NodeWorkflowCharacterReferenceSchema
>
export type NodeWorkflowReferenceRole = z.infer<
  typeof NodeWorkflowReferenceRoleSchema
>
export type NodeWorkflowReferenceSource = z.infer<
  typeof NodeWorkflowReferenceSourceSchema
>
export type NodeWorkflowImageOutputSource = z.infer<
  typeof NodeWorkflowImageOutputSourceSchema
>
export type NodeWorkflowReferenceAsset = z.infer<
  typeof NodeWorkflowReferenceAssetSchema
>
export type NodeWorkflowEdgeData = z.infer<typeof NodeWorkflowEdgeDataSchema> &
  Record<string, unknown>
export type NodeWorkflowLoraSelection = z.infer<
  typeof NodeWorkflowLoraSelectionSchema
>
export interface NodeWorkflowModelOption extends NodeWorkflowModelSelection {
  requestCount: number
  sourceType: 'workspace' | 'saved'
  keyLabel?: string
  maskedKey?: string
  /**
   * Set when the option's provider already has an active key, so it is runnable
   * without a key row bound to this exact model id. See `withProviderKeyCoverage`.
   */
  providerKeyId?: string
}
export type NodeWorkflowModelOptionsByType = Partial<
  Record<NodeWorkflowNodeType, NodeWorkflowModelOption[]>
>
export type NodeWorkflowModelProviderConfig = ProviderConfig
export type NodeWorkflowNodeData = z.infer<typeof NodeWorkflowNodeDataSchema> &
  Record<string, unknown>
export type NodeWorkflowStateSnapshot = z.infer<typeof NodeWorkflowStateSchema>
export type NodeWorkflowState = z.infer<typeof NodeWorkflowStateDataSchema>
export type NodeWorkflowProject = z.infer<typeof NodeWorkflowProjectSchema>
export type NodeWorkflowStorageSnapshot = z.infer<
  typeof NodeWorkflowStorageSchema
>
export interface NodeWorkflowProjectSummary {
  id: string
  name: string
  createdAt: string
  updatedAt: string
  nodeCount: number
}
export type NodeWorkflowNode = Node<NodeWorkflowNodeData, NodeWorkflowNodeType>
/**
 * v3 边。
 *
 * ⚠ C3a 加的那个**可选** `slot` 随 ③e 删了：它存在的全部理由是让 v3 收割层能
 * 「边上写了就听边的」，而收割层本身已经不在了（画布已原子翻转，v4 边的 `slot`
 * 是必填）。读端 schema 本身保留——30 个 v3 项目还没回填。
 */
export type NodeWorkflowEdge = Edge<Record<string, unknown>>

/* ═════════════════════════════════════════════════════════════════════════
 * v4 数据模型（第三期 · 画布 C1，`docs/references/pages/node-canvas-v2.md` §14.1）
 *
 * ── 与上面 v3 的关系：并行存在，不是兼容层 ──────────────────────────────
 * v3 的 `NodeWorkflowNodeDataSchema` 是一个扁平 `passthrough()` 大对象，80+ 字段
 * 共存，`voice*` / `merge*` / `image*` 挤在一起，谁属于谁只能靠注释——`passthrough`
 * 正是字段能随手长出来的原因，也是死字段的温床。v4 用 `discriminatedUnion('kind')`
 * 取代它。
 *
 * ⚠ **两份 schema 同时活着是迁移顺序，不是留垫片**（Engineering Principles 1 不冲突）：
 * `NodeWorkflowStateSchema.nodes` 是 `z.array()` **无逐项 `.catch()`**，先删 v3 再迁移
 * = 存量项目整份 parse 失败 → 读端报错、项目打不开（C3c-③a 之前更糟：兜成空状态、
 * 静默无报错、下一次防抖写入把空状态持久化，不可恢复）。
 * TODO(C3)：`scripts/migrate-node-workflow-v4.ts` 一次性回填跑完并逐项目验证
 * （节点数 / 边数 / legacy type 零残留）之后，删除本文件上半部的 v3 schema、
 * `NODE_TYPES` 12 个 legacy 值与两条读路径垫片，v4 成为唯一形状。
 * ═════════════════════════════════════════════════════════════════════════ */

export const NodeSlotIdSchema = z.enum(NODE_SLOTS)
export const NodeSlotOutputSchema = z.enum(NODE_SLOT_OUTPUTS)

/**
 * 溯源七字段（§1.2）。同时喂候选网格卡的三字段与「能不能继续作生成输入」的判断。
 */
export const NodeV4SourceRefSchema = z.object({
  /** 这条素材说的是谁（角色名 / 主体名）。 */
  subjectName: z.string().trim().min(1).max(160).optional(),
  url: z.string().trim().min(1).max(4000).optional(),
  publisher: z.string().trim().min(1).max(160).optional(),
  /** 原片时间码，自由格式（`00:12:31` / `12m31s`），不解析。 */
  timecode: z.string().trim().min(1).max(40).optional(),
  usage: z.string().trim().min(1).max(400).optional(),
  trustLevel: z.enum(NODE_V4_SOURCE_TRUST_LEVELS).optional(),
  /** 允不允许把它继续当生成输入（版权 / 合规判断的落点）。 */
  reusableAsInput: z.boolean().optional(),
})

/**
 * 槽内一个版本（§1.4）。**每个版本仍然是一条真边**——`versions` 不复制素材，
 * 只记「哪条边在这个槽里排第几」。
 */
export const NodeV4SlotVersionSchema = z.object({
  /** versionId，稳定：改名 / 换序 / 翻版都不变。 */
  id: z.string().trim().min(1).max(160),
  /**
   * 这条文本在这个槽里**当什么用**（C1 契约修正 2）。只对 `text` 槽有意义——
   * 角色是边的属性不是节点身份：同一份文本可以在 A 镜当剧本、在 B 镜当风格约束。
   *
   * 缺席 = `script`（`NODE_SLOT_TEXT_ROLE_FALLBACK`）。⛔ 不给非文本槽编默认值，
   * 那会让「角色只对文本槽有意义」这条事实在两处各写各的。
   */
  role: z.enum(NODE_SLOT_TEXT_ROLES).optional(),
  edgeId: z.string().trim().min(1).max(160),
  sourceNodeId: z.string().trim().min(1).max(160),
  /** 停用：画叉、压暗，且**不可设为当前**。 */
  blocked: z.boolean().default(false),
  /** 例「首帧动作不自然」——直接进拒绝理由与规则薄卡。 */
  blockedReason: z.string().trim().min(1).max(400).optional(),
  addedAt: z.string().trim().min(1).max(40),
})

/**
 * 一个槽的绑定：`{ versions, cur }`（§1.4 owner 拍板「画-1」）。
 *
 * ⚠ **版本是槽的属性，不是节点的身份**：同一张图可以同时是 S02 的首帧第 5 版和
 * S03 的构图参考；版本若写进节点身份，复用就退化成复制，且 N 个候选节点各占一行
 * 快照，24 镜下上下文直接爆掉——轮播只报一行。
 */
export const NodeV4SlotBindingSchema = z.object({
  slot: NodeSlotIdSchema,
  /** 有序，追加在尾。 */
  versions: z.array(NodeV4SlotVersionSchema).max(64),
  /** 当前版 versionId；空槽为 null。⛔ `cur` 为空且该槽必填 → 生成前置校验失败，不静默用第一版。 */
  cur: z.string().trim().min(1).max(160).nullable(),
})

/** 生成档位。与 v3 散在 data 顶层的那五个字段同值域，只是收进一个对象。 */
/**
 * 「这份素材本身长什么样」——尺寸 / 体积 / 封面 / 来源角标。
 *
 * ⚠ 从 `NodeV4MediaMetaShape` 里**拆出来**（S3b）只为一件事：产出版本要记住
 * 自己那一版的这四项，而它不该顺带记「在飞 job」与「整张卡的版本表」。
 * ⛔ 两处各列一遍就是两份会漂的清单。
 */
const NodeV4MediaFactsShape = {
  /** 视频 poster。AI 视频取 `Generation.thumbnailUrl`，手传参考视频取客户端抓帧。 */
  videoThumbnailUrl: z
    .string()
    .trim()
    .min(1)
    .max(4000)
    .optional()
    .catch(undefined),
  /** 素材字节数 —— 参考视频台座的「文件大小」读它。 */
  sizeBytes: z.number().int().min(0).optional().catch(undefined),
  /** 媒体固有像素尺寸。卡宽按真实比例算与 W×H 读数都读它。 */
  mediaWidth: z.number().int().positive().optional().catch(undefined),
  mediaHeight: z.number().int().positive().optional().catch(undefined),
  /**
   * 「已有图 / 生成图」角标。⛔ 不新造词表 —— 与 v3 同一个
   * `NodeWorkflowImageOutputSourceSchema`（`existing` / `generated`）。
   */
  imageSource: NodeWorkflowImageOutputSourceSchema.optional().catch(undefined),
  klingDraftExpiresAt: z.iso.datetime().optional(),
  /** MiniMax H3 Runner latent metadata (per-version; enables Pass 2 1080p refine). */
  h3Latents: z
    .object({
      mode: z.enum(H3_MODES),
      checkpointId: z.string().trim().min(1),
      pass1Key: z.string().trim().min(1).optional(),
      pass2Key: z.string().trim().min(1).optional(),
      width: z.number().positive().optional(),
      height: z.number().positive().optional(),
      pass1Width: z.number().positive().optional(),
      pass1Height: z.number().positive().optional(),
      pass2Width: z.number().positive().optional(),
      pass2Height: z.number().positive().optional(),
      frames: z.number().positive().optional(),
      expiresAt: z.string().trim().min(1),
    })
    .optional()
    .catch(undefined),
}

/**
 * 画布图片卡在 NovelAI 型号下对某条上游图片连线的路由与微调配置（按 `sourceNodeId` 键控）：
 * - `mode: 'base'` = 底图轨（img2img / inpaint，最多 1 张）
 * - `mode: 'precise'` = NovelAI 精确参考轨（`director_reference_*`，每张 +5 Anlas）
 * 缺席时一律回落为 `base`，确保存量老画布项目永不静默切换为精确参考扣费。
 */
export const NodeV4NovelAiRefOverrideSchema = z.object({
  mode: z.enum(['base', 'precise']),
  kind: NovelAiPreciseReferenceKindSchema.optional(),
  strength: z.number().min(0).max(5).optional(),
  fidelity: z.number().min(0).max(1).optional(),
  preferSameOutfit: z.boolean().optional(),
})

export type NodeV4NovelAiRefOverride = z.infer<
  typeof NodeV4NovelAiRefOverrideSchema
>

/** 锁定续拍时选中的作品，不跟着来源卡当前版本变化。潜变量由服务端按作品鉴权。 */
export const NodeH3ContinuationSchema = z.object({
  sourceNodeId: z.string().trim().min(1),
  generationId: z.string().trim().min(1),
  expiresAt: z.string().trim().min(1),
})

const NodeV4GenerationParamsShape = z.object({
  h3Continuation: NodeH3ContinuationSchema.optional(),
  klingPromptMode: z.enum(['director', 'precision']).optional(),
  aspectRatio: z.string().trim().min(1).max(20).optional(),
  resolution: z.string().trim().min(1).max(20).optional(),
  duration: z.string().trim().min(1).max(20).optional(),
  generateAudio: z.boolean().optional(),
  seed: z.number().int().optional(),
  /**
   * 图片画质档（S3b）。值域是**模型能力表**的 `qualityOptions`（OpenAI 家
   * `auto|low|medium|high[|xhigh|max]`），⛔ 这里不 `z.enum` —— 档位跟着模型走，
   * 写死在 schema 上等于每加一个模型就要改一次落库形状。收窄在
   * `imageQualityOptions()`（弹层禁用不支持的档）与服务端的 `AdvancedParamsSchema`。
   */
  quality: z.string().trim().min(1).max(20).optional(),
  /**
   * 一次发几张（S3b）。本仓 **1 请求 = 1 张**，所以它同时是请求数 ——
   * 档位查 `IMAGE_BATCH_COUNTS`，⛔ 不在这里抄一份 `[1,2,4]`。
   */
  count: z.number().int().min(1).max(8).optional(),
  /**
   * `/` 模板（§3）：发送时把你写的那一句接进模板全文，张数按模板钉死，宫格模板出完
   * 自动切开。⚠ 只影响**发出去的那一份**，⛔ 不改你写的提示词。
   */
  promptTemplate: z.enum(IMAGE_PROMPT_TEMPLATE_IDS).optional().catch(undefined),
  /**
   * 「先搜再画」（B 定稿 2026-10-07）：跟这张卡存，和比例、清晰度一样 —— 重跑老卡
   * 照样会搜。只对支持的型号发（`supportsSearchGrounding`）；来源与搜索建议
   * ⛔ 不进卡（出图当下只在内存里，见 `use-node-search-grounding`）。
   */
  searchGrounding: z.boolean().optional(),
  /**
   * 「专属」chip 的其余几项（owner 2026-10-08：与图片台同一颗 chip）——背景、输入
   * 保真、CFG……键与 `AdvancedParams` 同名。值域跟着模型能力表走，⛔ 这里不收窄；
   * 发出去之前逐项过服务端 `AdvancedParamsSchema`。⚠ 画质仍住上面的 `quality`。
   */
  advanced: z
    .record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
    .optional(),
  /** NovelAI 多角色构图草稿（支持编辑态空提示词，发送时经 `sanitizeCanvasNovelAiLayout` 收敛）。 */
  novelAiLayout: NovelAiCharacterDraftSchema.optional().catch(undefined),
  /** NovelAI 画面文字草稿（招牌 / 标题 / 封面等，发送时过滤空行）。 */
  novelAiSceneTexts: NovelAiSceneTextDraftsSchema.optional().catch(undefined),
  /** NovelAI 上游图片连线的分轨与微调配置（键 = 上游节点 id）。 */
  novelAiRefConfig: z
    .record(z.string().trim().min(1).max(160), NodeV4NovelAiRefOverrideSchema)
    .optional()
    .catch(undefined),
  /** 是否允许正文 `@角色卡` 造型图在 NovelAI 型号下注入精确参考（默认关，防静默烧 Anlas）。 */
  novelAiCardPreciseRef: z.boolean().optional().catch(undefined),
  /** LoRAs attached to LoRA-capable video nodes (e.g. MiniMax H3 Runner). */
  loras: VideoLoraStackSchema.optional().catch(undefined),
})

/**
 * 存量卡上的九宫格开关（`storyboardGrid: true`，§3 `/` 模板之前）读成 `grid3`。
 * 开关本身随 schema 剥掉 —— 下一次落库就是新形状。
 */
export const NodeV4GenerationParamsSchema = z.preprocess((value) => {
  if (
    typeof value === 'object' &&
    value !== null &&
    'storyboardGrid' in value &&
    value.storyboardGrid === true &&
    !('promptTemplate' in value)
  )
    return { ...value, promptTemplate: 'grid3' }
  return value
}, NodeV4GenerationParamsShape)

/**
 * 一个**产出版本**（S3b，spec §1.8「版本 = 卡下一排小点」）。
 *
 * ⚠ 与 `NodeV4SlotVersion` 是两件事，别混：那个是**入口槽**的版本（「这个槽当前
 * 用哪条边」），这个是**这张卡自己交付过的产物**（「这张卡生成过几张图」）。
 * 在这之前节点身上只有一个 `url`，于是重新生成一次就把上一版**原地覆盖**掉了 ——
 * 版本点唯一的读侧 `imageVersions()` 因此永远只能返回一条。
 */
export const NodeV4OutputVersionSchema = z.object({
  /** 稳定 id。⚠ 切版本靠**下标**（`cur`），这个 id 只用来去重与拆版本。 */
  id: z.string().trim().min(1).max(160),
  url: z.string().trim().min(1).max(4000),
  generationId: z.string().trim().min(1).max(200).optional(),
  /** 落这一版时的在飞 job（终态后仍留着，用于反查这一版是哪一单跑出来的）。 */
  mediaJobId: z.string().trim().min(1).max(200).optional(),
  createdAt: z.string().trim().min(1).max(40),
  /** 这一版自己的尺寸 / 体积 / 封面（`NodeV4MediaMetaShape` 的子集）。 */
  meta: z.object(NodeV4MediaFactsShape).optional(),
  /** 出这一版时用的提示词与模型 —— 切回旧版时「当时写的是什么」才答得上来。 */
  prompt: z.string().max(NODE_V4_PROMPT_MAX_LENGTH).optional(),
  model: NodeWorkflowModelSelectionSchema.optional(),
  /**
   * 这一版**从哪来**（S5c，spec §4）。⚠ 只有「不是本卡生成出来的」那几条路会写
   * 它：声音库直接落进来的原声、素材库选的、上传的。`label` 是给人读的一行字
   * （画板 ⋯ 菜单「来自声音库 · 平台样本 · 莫宁」），⛔ 不做任何分支逻辑。
   */
  source: z
    .object({
      kind: z.enum(AUDIO_CLIP_SOURCE_KINDS),
      label: z.string().trim().min(1).max(200),
      /**
       * 声音库里那副嗓子（平台样本 / 收藏「用这段」）。卡上靠它现查封面
       * （`use-voice-cover`）—— ⛔ 不存封面地址（op 载荷不许有 URL）。
       */
      voiceId: z.string().trim().min(1).max(160).optional(),
    })
    .optional(),
})

/**
 * 一张卡的产出版本表。形状与 `NodeV4SlotBinding` 对齐（`{ versions, cur }`），
 * **差别只在 `cur` 是下标不是 id**：产出版本是有序的一排小点，←→ 切的就是下标，
 * 而槽版本要跨改名 / 换序稳定，所以那边认 id。
 *
 * ⛔ 顶层 `url` 不删：它是**派生镜像**，由 `applyOutputSelection` 一处写。全仓已有
 * 十几个读 `data.url` 的地方（载荷装配、迁移、缩略图），让它们各自改读 outputs
 * 等于把一条读路径复制十几份。
 */
export const NodeV4OutputsSchema = z.object({
  versions: z
    .array(NodeV4OutputVersionSchema)
    .max(NODE_V4_OUTPUT_VERSION.maxVersions),
  /** 当前版下标。⚠ 越界的值由 `readOutputIndex` 钳回来，⛔ 不在这里 refine。 */
  cur: z.number().int().min(0),
})

export const NodeGenerationFailureSchema = z.object({
  error: z.string().optional(),
  errorCode: z.string().optional(),
  i18nKey: z.string().optional(),
})
export type NodeGenerationFailure = z.infer<typeof NodeGenerationFailureSchema>

/**
 * 媒体元数据（上传 / 生成回填链，C3c-① A）。
 *
 * ⚠ **一处定义、三类共用**（image / audio / video）。上传路由回填的是**一份
 * patch**（`/api/node-workflow/upload-reference-video` 返回 url + 尺寸 + 大小 +
 * poster），按 kind 各写一份形状就等于让同一份 patch 分裂成三种写法，
 * 而 `videoThumbnailUrl` 只对视频有值、`mediaWidth/Height` 只对有画面的素材有值
 * 这件事由**有没有值**表达，⛔ 不由「schema 里有没有这个字段」表达。
 *
 * ⚠ 全部 `.catch(undefined)`：与 v3 的 `mediaWidth` 同一条安全带 —— 一条坏掉的
 * 元数据不该让整份 state 读不出来（v4 的读路径不再兜空状态，parse 失败=整个项目
 * 打不开）。
 */
const NodeV4MediaMetaShape = {
  generationFailure: NodeGenerationFailureSchema.optional().catch(undefined),
  ...NodeV4MediaFactsShape,
  /**
   * 这张卡交付过的**产出版本表**（S3b，spec §1.8）。缺席 = 还没有版本表，读侧
   * （`readOutputVersions`）把顶层 `url` 当作 versions[0] —— 存量项目因此不必回填
   * 就能显示一颗版本点。
   */
  outputs: NodeV4OutputsSchema.optional().catch(undefined),
  /**
   * 在飞生成的 job id（③e 生成回填）。
   *
   * ⚠ **必须持久化**：前台轮询窗口关掉、或用户刷新页面时，worker 仍在服务端跑完。
   * 这个字段就是刷新之后「还有一单在飞」的唯一证据 —— 内存里的那份随刷新没了。
   * 落成终态（成功回填 url / 失败）时清空，⛔ 不留着当历史：留着会让下一次
   * 回填 pass 反复去查一个早就结束的 job。
   */
  mediaJobId: z.string().trim().min(1).max(200).optional().catch(undefined),
  /**
   * 一次出多张时**同时在飞**的那几单（图片卡并行出图，spec §3 A1）。
   *
   * 与 `mediaJobId` 分开存的理由：单枪的写法是整字段覆盖（`mediaJobId: x` /
   * `undefined`），几单同时回来时互相盖掉，刷新之后只剩最后一单找得回来。这一列
   * 只经 `addBatchJob` / `settleBatchJob` 两个补丁键在**最新的 data** 上增删
   * （`applyNodeMediaPatch`），⛔ 调用方自己算好整列再写。
   * 持久化理由同 `mediaJobId`；一单落地就从列里摘掉。
   */
  mediaBatchJobIds: z
    .array(z.string().trim().min(1).max(200))
    .max(8)
    .optional()
    .catch(undefined),
  /** 回填进来的那条 `Generation` 记录 id —— 素材库 / 审阅按它反查。 */
  generationId: z.string().trim().min(1).max(200).optional().catch(undefined),
}

/**
 * 四类节点共有的部分。
 *
 * ⛔ 这里**没有** `collapsed` / `parentId`：§1.3 选了「视频节点即镜头 + lane 布局」
 * 而不是容器节点，两个零消费者的桩随 v4 删除（§9.3）。镜头带是布局层按 `shotNo`
 * 派生的分组，不是数据。
 */
const NodeV4BaseShape = {
  /**
   * 稳定名（§4.2）。`S02·首帧` 式，**创建即持久化**——任何路径新建节点（手动、
   * 右键、助手 `add_node`、派生）都在同一次状态提交里写它。
   *
   * ⚠ 这条取代 v3 的七字段显示名优先链（`characterName` / `backgroundName` /
   * `shotName` / `voiceName` / `mediaLabel` / `sourceLabel` / `character.name`）与
   * `buildFallbackNodeNames` 的「显示时才编号」——那套的序号按传入列表顺序算，
   * 增删节点就重新编号，于是 `@参考视频2` 会静默指向另一个节点。
   * 改名不改 id：边、op、快照一律用 `id`。
   */
  name: z.string().trim().min(1).max(160),
  /** 用户显式改过名；即使改成另一种默认名外形，生成回填也不能再覆盖。 */
  nameEdited: z.boolean().optional(),
  status: NodeStatusSchema.default('idle'),
  /** 镜号（1 起）。空 = 未归镜的散节点，落在镜头带下方的自由区。 */
  shotNo: z.number().int().min(1).max(999).optional(),
  note: z.string().trim().min(1).max(2000).optional(),
  createdAt: z.string().trim().min(1).max(40),
  /**
   * 这个节点各具名槽的当前绑定（§1.4）。挂在**目标节点**上：边是事实，binding 是
   * 「这个槽当前用哪条边」的指针。空槽可以不出现在这张表里。
   */
  slots: z.partialRecord(NodeSlotIdSchema, NodeV4SlotBindingSchema).optional(),
}

export const NodeV4TextDataSchema = z.object({
  ...NodeV4BaseShape,
  kind: z.literal(NODE_MEDIA_KIND_IDS.text),
  subtype: z.enum(NODE_V4_TEXT_SUBTYPES),
  /** Markdown 正文（§2.4）。 */
  body: z.string().max(100_000),
  /**
   * 连进 `text` 槽时默认当什么用（C1 契约修正 2）。`script` 子型 → 剧本、
   * `rule` 子型 → 风格约束，两者由 `resolveTextSlotRole` 从子型推出来，这个字段
   * 只在用户/助手要覆盖时才写；连线时显式给的 `role` 仍然优先。
   */
  defaultRole: z.enum(NODE_SLOT_TEXT_ROLES).optional(),
  /**
   * 收起卡被拖成多高（spec §2，owner 2026-09-11）。缺席 = 默认 480
   * （`NODE_V4_CARD.textCollapsedHeight`）。值域就是拖拽的钳制区间，⛔ 不放宽：
   * 卡高是布局事实，越界的高会把镜头带的占地算错。
   */
  cardHeight: z
    .number()
    .int()
    .min(NODE_V4_CARD.textMinHeight)
    .max(NODE_V4_CARD.textMaxHeight)
    .optional()
    .catch(undefined),
  title: z.string().trim().min(1).max(160).optional(),
  source: z.string().trim().min(1).max(400).optional(),
  recordedAt: z.string().trim().min(1).max(40).optional(),
})

export const NodeV4ImageDataSchema = z.object({
  ...NodeV4BaseShape,
  ...NodeV4MediaMetaShape,
  kind: z.literal(NODE_MEDIA_KIND_IDS.image),
  subtype: z.enum(NODE_V4_IMAGE_SUBTYPES),
  url: z.string().trim().min(1).max(4000).optional(),
  model: NodeWorkflowModelSelectionSchema.optional(),
  prompt: z.string().max(NODE_V4_PROMPT_MAX_LENGTH).optional(),
  // ⚠ 图片卡**没有**顶层 `negativePrompt`：反向词只住 `params.advanced.negativePrompt`
  // （「专属」chip 读写、发送只读那里）。迁移也写进那里（`node-workflow-migrate-v4`）。
  params: NodeV4GenerationParamsSchema.optional(),
  sourceRef: NodeV4SourceRefSchema.optional(),
  /**
   * 该素材已判失败（§3.3 语义门）。连 `firstFrame` 被拒并给理由「该素材已判失败，
   * 不能作首帧」，与「已在槽里的停用版不能设为当前」是同一条规则的两个出口。
   */
  blocked: z.boolean().optional(),
  blockedReason: z.string().trim().min(1).max(400).optional(),
  /**
   * 九宫格切出来的一格（§3）：同一张宫格图切出的几张共用 `groupId`，`cell` 是第几格
   * （0 起，行优先）。画布左边那道浅括号按它把一组圈起来；⛔ 不连线。
   */
  storyboardCell: z
    .object({
      groupId: z.string().trim().min(1).max(80),
      cell: z.number().int().min(0).max(24),
    })
    .optional()
    .catch(undefined),
  characterName: z.string().trim().min(1).max(160).optional(),
  /**
   * 硬链到 `ContextCard`（C1 契约修正 3）。只对 `image.character` 有意义：这张角色
   * 图说的是**哪张角色卡**上的那个人。
   *
   * ⚠ 本片只加字段与形状，**不校验这张卡存不存在**——存在性是服务端 ownership 的
   * 事（K1 的表），在数据层查等于让纯 schema 依赖 DB。快照里只带卡名不带 id：id
   * 对模型无意义，还白占 token。
   */
  contextCardId: z.string().trim().min(1).max(160).optional(),
  /**
   * 绑角色库里的哪一位（画布用角色 ④，owner 09-27）。只对 `image.character` 有意义：
   * 这张卡**就是她**——卡面、图片页、文字页都现读角色库，画布只存这个 id。
   * ⛔ 不存她的图 / 设定的副本；删了就读不到，卡面换成「已从角色库删除」。
   */
  characterId: z.string().trim().min(1).max(160).optional(),
  characterPicks: NodeV4CharacterPicksSchema,
  /** 候选序号（`kf02-v5` 的 5）。⚠ 不是槽内版本——那个住在 `slots[].versions`。 */
  version: z.number().int().min(1).max(999).optional(),
  mediaReview: z.record(z.string(), NodeMediaReviewSchema).optional(),
})

export const NodeV4AudioDataSchema = z.object({
  ...NodeV4BaseShape,
  ...NodeV4MediaMetaShape,
  kind: z.literal(NODE_MEDIA_KIND_IDS.audio),
  subtype: z.enum(NODE_V4_AUDIO_SUBTYPES),
  /**
   * 这个节点交付的那段音频——**唯一产物**。v3 的 `voiceClipUrl` /
   * `voiceSampleUrl` / `voiceReferenceAudioUrl` 三条在迁移里合流到这里。
   */
  url: z.string().trim().min(1).max(4000).optional(),
  model: NodeWorkflowModelSelectionSchema.optional(),
  prompt: z.string().max(NODE_V4_PROMPT_MAX_LENGTH).optional(),
  /** 这条音色属于哪个角色（v3 的 `audioOwnerName`）。⛔ 与 `name` 是两件事。 */
  ownerName: z.string().trim().min(1).max(160).optional(),
  voiceProfile: z
    .object({
      provider: z.string().trim().min(1).max(80).optional(),
      voiceId: z.string().trim().min(1).max(160).optional(),
      /**
       * 这副嗓子叫什么（S5c）。⚠ **显示用的快照**，不是外键：`voiceId` 是一串
       * 哈希，而 chip 上必须读得出名字（画板写的是「莫宁」）。声音库整库有几万
       * 条，收起的 chip 不可能为了一个名字去拉一次库 —— 真机 2026-09-10 实拍到
       * chip 上显示 `2a1f238d…`。⛔ 不拿它当选中判据，判据永远是 `voiceId`。
       */
      voiceName: z.string().trim().min(1).max(200).optional(),
      style: z.string().trim().min(1).max(160).optional(),
      emotion: z.string().trim().min(1).max(160).optional(),
      speed: z.number().min(0.5).max(2).optional(),
      volume: z.number().min(-20).max(20).optional(),
    })
    .optional(),
  sourceRef: NodeV4SourceRefSchema.optional(),
  cleanupMethod: z.string().trim().min(1).max(80).optional(),
  durationSec: z.number().min(0).max(36_000).optional(),
})

/**
 * 镜头标签（C1 契约修正 1）——**稳定名就是它**。
 *
 * ⚠ 换序只动 `shotNo`，⛔ 不重写名字：`shotNo` 是显示序号，`S02` 只是前缀。
 * 在这之前稳定名是 `S02·首帧` 这样一整串，于是把 S02 拖到第 5 位就要重写 `name`，
 * 而 `@` 提及把字面文本存进了提示词——换一次序，用户写下的 `@S02·有人还在` 就
 * 指向了另一个镜头。标签与序号分家之后，换序不动任何名字。
 */
export const NodeV4ShotLabelSchema = z.string().trim().min(1).max(160)

/**
 * 这一镜与剧本卡的关系（进度表 24 · `project_script`）。
 *
 * ⚠ **投影是单向的**（§12）：剧本改了往图上推，图上改文本⛔ 不回写剧本。所以这里
 * 存的是「上一次投影写进来的是哪一段」而不是一份双向同步的指针。
 * ⚠ 重投影**不覆盖**节点上的内容：文案变了只把新文本摆在 `pendingText` 上并把
 * `state` 标成 `changed`。用户可能已经在这一镜上改过提示词、出过片 —— 直接盖掉
 * 等于用一次「同步」抹掉他的工作，而那件事看起来和「投影成功」一模一样。
 * ⛔ 与 v3 的 `scriptRef`（ScriptDoc 双向同步那套，只活在 v3 数据里）不是一回事，
 * 名字有意不同。
 */
export const NodeV4ScriptShotSchema = z.object({
  /** 哪张剧本卡投出来的。 */
  scriptNodeId: z.string().trim().min(1).max(160),
  /** 剧本里那一段的稳定键（`lib/node-script-shots.ts` 拆出来的）。diff 靠它配对。 */
  shotKey: z.string().trim().min(1).max(200),
  /**
   * 上一次同步进来的那段正文 —— diff 的左边。⚠ 与镜头的 `prompt` 装的是同一段
   * 字，所以用同一个落库护栏。
   */
  projectedText: z.string().max(NODE_V4_PROMPT_MAX_LENGTH),
  state: z.enum(NODE_SCRIPT_SHOT_STATES),
  /** `changed` 时剧本里的新正文。⛔ 只摆着，不落进 `prompt`。 */
  pendingText: z
    .string()
    .max(NODE_V4_PROMPT_MAX_LENGTH)
    .optional()
    .catch(undefined),
})

/** 一镜在参考片上的时间段（拉片 H4a）。 */
export const NodeV4ShotRefSchema = z.object({
  nodeId: z.string().trim().min(1).max(160),
  startSec: z.number().min(0).max(SHOT_SPEC_LIMITS.refMaxSeconds),
  endSec: z.number().min(0).max(SHOT_SPEC_LIMITS.refMaxSeconds),
})

export type NodeV4ShotRef = z.infer<typeof NodeV4ShotRefSchema>

/**
 * 镜头表的一行在镜头卡上的那几格（`p-canvas-shotlist`，`docs/design/canvas-shotlist.md`）。
 *
 * 「说明」列 = 卡的 `prompt`、「时长」列 = `params.duration`、「画面」列现读产物 ——
 * ⛔ 这里不再存第二份。景别 / 运镜 / 风格**发送时**才拼进提示词
 * （`lib/shot-spec-prompt.ts`），⛔ 不写进正文：正文仍是用户和助手写的那段话。
 * ⚠ 每格都 `.optional()`、整块 `.catch(undefined)`：存量镜头卡没有它，一格坏值也
 * 不能让整份项目读不出来。
 */
export const NodeV4ShotSpecSchema = z.object({
  size: z.enum(SHOT_SIZES).optional(),
  move: z.string().trim().min(1).max(SHOT_SPEC_LIMITS.moveMaxLength).optional(),
  /** 这一镜单独的风格；空 = 用全片风格（`state.shotlist.look`）。 */
  look: z.string().trim().min(1).max(SHOT_SPEC_LIMITS.lookMaxLength).optional(),
  /**
   * 时长是用户亲手定的（owner 11-01：给总时长让助手分配节奏，比每镜限死效果好）。
   * `true` = 助手重新分配时不动这一镜；缺席 = 可以分。
   */
  durationLocked: z.boolean().optional(),
  /**
   * 拉片（H4a）：这一镜借的是哪张参考片的哪一段。表里的参考帧按它现截
   * （`getVideoFrameUrl`），⛔ 不另存图；⛔ 也不会自动变成首帧 —— 只借结构不借画面。
   * 坏值单独丢掉，不连累同一块里的景别 / 运镜。
   */
  ref: NodeV4ShotRefSchema.optional().catch(undefined),
  /**
   * 拉片落下来、还没人动过的草稿行。改了这一行的任何一格就去掉（与那一格同批写，
   * 同一步撤销）。重拉同一段时只替换还是草稿的行，改过的行留着。
   */
  draft: z.boolean().optional(),
})

/**
 * 项目级的镜头表设置。缺席 = 没设过，表照常能用。
 * ⚠ 与 `edit` 同理 `.catch(undefined)`：坏掉的设置不该让整份项目打不开。
 */
export const NodeWorkflowShotlistSchema = z.object({
  /** 全片风格：哪一镜的 `shot.look` 空着就用它。 */
  look: z.string().trim().min(1).max(SHOT_SPEC_LIMITS.lookMaxLength).optional(),
  /** 全片总时长（秒）：助手按剧情把它分给没锁时长的镜。 */
  totalDurationSec: z
    .number()
    .positive()
    .max(SHOT_SPEC_LIMITS.totalDurationMaxSeconds)
    .optional(),
  /** 用户关掉的可选列（owner 11-01：时长、角色 · 场景两列要能关）。 */
  hiddenColumns: z.array(z.enum(SHOTLIST_OPTIONAL_COLUMNS)).max(8).optional(),
  /**
   * 表在画布上的位置（owner 2026-11-06：项目级一张，不算第五类卡）。有 = 表坐在画布上。
   * 建 / 删走 `set_shotlist`（一步撤销）；拖动走图引擎 `moveShotTable`（拖动坐标例外，
   * 不进撤销栈）。⚠ 整份替换的写法（表头改风格 / 总时长）必须把它带上，否则表会跟着消失。
   */
  board: NodeWorkflowPositionSchema.optional(),
  /**
   * 全片素材（owner 2026-11-07 第 23 条）：拖到表上的画布卡 id。任何一镜在用的素材**不必**
   * 在这里——读时自动算进全片素材；这里只多记「拖进来了、还没人用」的那几张。
   * 卡被删后 id 留在这里也无害：读时按现存的卡过滤，下次写回顺手去掉（撤销删卡能原样回来）。
   */
  materials: z
    .array(z.string().trim().min(1).max(160))
    .max(SHOT_SPEC_LIMITS.filmMaterialsMax)
    .optional(),
})

const NodeV4VideoShape = {
  characterPicks: NodeV4CharacterPicksSchema,
  ...NodeV4BaseShape,
  ...NodeV4MediaMetaShape,
  kind: z.literal(NODE_MEDIA_KIND_IDS.video),
  url: z.string().trim().min(1).max(4000).optional(),
  model: NodeWorkflowModelSelectionSchema.optional(),
  prompt: z.string().max(NODE_V4_PROMPT_MAX_LENGTH).optional(),
  negativePrompt: z
    .string()
    .trim()
    .min(1)
    .max(NODE_V4_PROMPT_MAX_LENGTH)
    .optional(),
  videoMode: z.enum(VIDEO_NODE_MODES).optional(),
  params: NodeV4GenerationParamsSchema.optional(),
  mergeSettings: z
    .object({
      clips: z
        .array(
          z.object({
            url: z.string().trim().min(1).max(4000),
            startSec: z.number().min(0).max(600).optional(),
            endSec: z.number().min(0).max(600).optional(),
          }),
        )
        .max(9)
        .optional(),
    })
    .optional(),
  sourceRef: NodeV4SourceRefSchema.optional(),
  /** 参考片段的用途：接续 or 纯参考（`video.clip`）。 */
  clipRole: z.enum(['continuation', 'reference']).optional(),
  durationSec: z.number().min(0).max(36_000).optional(),
  mediaReview: z.record(z.string(), NodeMediaReviewSchema).optional(),
}

/**
 * 镜头。`label` **必填**——它是稳定名，`@` 名、快照行名、改名对象都是它。
 *
 * 创建时由用户 / 助手给（「有人还在」），缺省从提示词取前 8 字（`deriveShotLabel`）。
 * ⛔ 没有「先建了再补标签」这条路：无名镜头一旦落库，`@` 就只剩序号可指，而序号
 * 会随换序变——正是这条修正要修的洞。
 */
export const NodeV4VideoShotDataSchema = z.object({
  ...NodeV4VideoShape,
  subtype: z.literal(NODE_V4_VIDEO_SUBTYPE_IDS.shot),
  label: NodeV4ShotLabelSchema,
  /** 这一镜是哪张剧本卡投出来的（进度表 24）。缺席 = 手建的镜，重投影不碰它。 */
  scriptShot: NodeV4ScriptShotSchema.optional().catch(undefined),
  /** 镜头表的景别 / 运镜 / 风格（见 `NodeV4ShotSpecSchema`）。 */
  shot: NodeV4ShotSpecSchema.optional().catch(undefined),
})

/** 参考片段 / 成片。标签可选：它们不进镜头带，`@` 指的是节点名。 */
export const NodeV4VideoAuxDataSchema = z.object({
  ...NodeV4VideoShape,
  subtype: z.enum([
    NODE_V4_VIDEO_SUBTYPE_IDS.clip,
    NODE_V4_VIDEO_SUBTYPE_IDS.merge,
  ]),
  label: NodeV4ShotLabelSchema.optional(),
})

export const NodeV4VideoDataSchema = z.discriminatedUnion('subtype', [
  NodeV4VideoShotDataSchema,
  NodeV4VideoAuxDataSchema,
])

export const NodeV4DataSchema = z.discriminatedUnion('kind', [
  NodeV4TextDataSchema,
  NodeV4ImageDataSchema,
  NodeV4AudioDataSchema,
  NodeV4VideoDataSchema,
])

export const NodeV4Schema = z.object({
  id: z.string().min(1).max(160),
  position: NodeWorkflowPositionSchema,
  data: NodeV4DataSchema,
  selected: z.boolean().optional(),
  dragging: z.boolean().optional(),
})

/**
 * v4 边。与 v3 的关键差异：**必须带 `slot`**。没有槽的边在 v4 里不存在——
 * 「这条边是首帧还是参考」不再靠下游收割逻辑猜。
 */
export const NodeWorkflowEdgeV4Schema = z.object({
  id: z.string().min(1).max(160),
  source: z.string().min(1).max(160),
  /** 出口 handle。`tailFrame` = 接续镜（S02 末帧 → S03 首帧）。默认 `out`。 */
  sourceHandle: NodeSlotOutputSchema.default(NODE_SLOT_OUTPUT_IDS.out),
  target: z.string().min(1).max(160),
  slot: NodeSlotIdSchema,
  data: NodeWorkflowEdgeDataSchema.optional().catch(undefined),
})

/**
 * v4 整图。`version: 4` 是硬门：读到 `version !== 4` **直接抛错并阻止写入**
 * （§9.2 第 4 条），⛔ 不是兜成空状态——静默清空那条路在 v4 里彻底封死。
 *
 * ⚠ `nodes` 逐项**没有** `.catch()`，与 v3 同：一个坏节点应当让整份 parse 失败并
 * 被上游当成错误报出来，而不是悄悄少一个节点。区别在 v4 的读路径不再把 parse
 * 失败翻译成空状态。
 */
/* ─── 剪辑台 · `EditProject`（S8 · spec §6 / §8.5）───────────────────────── */

/**
 * 时间线上的一段。
 *
 * ⚠ **段永远记得来源节点**（spec §6）：`sourceNodeId` + `sourceVersionId` 不是
 * 冗余 —— 段播的就是 `sourceVersionId` 那一版（v2 第 4 片 4a），节点身上的是
 * **现在**那一版，两者不等段角就亮一个点（画布上换了版，没换进时间线）。
 * ⛔ 段里**不存 url**：url 是那一版的属性，存进段就等于把素材复制了一份，
 * 换版本 / 改名 / 重传之后段会指向一个谁都不再拥有的地址。
 */
/**
 * 挂件挂在哪（剪辑台 v2 第 1 片 · spec §6「磁性主线 + 挂件」）：主线（V 轨）上的
 * 哪一段 + 那一段**素材本地秒**的哪一帧（与 `EditClip.in` / `out` 同一把尺）。
 *
 * ⚠ 挂的是**帧**不是时间线秒：主线换序、裁剪、变速之后，挂件跟着那一帧走，位置由
 * `reflowAttachments` 重新算出来；那一帧被裁掉了就是「断挂」（不出声、不出字）。
 */
export const EditAttachmentSchema = z.object({
  clipId: z.string().trim().min(1).max(160),
  atSec: z.number().min(0).max(36_000),
})

export const EditClipSchema = z.object({
  id: z.string().trim().min(1).max(160),
  sourceNodeId: z.string().trim().min(1).max(160),
  /** 落段那一刻的产出版本 id。缺席 = 那张卡当时还没有版本表（存量素材）。 */
  sourceVersionId: z.string().trim().min(1).max(160).optional(),
  /** 入点 / 出点，**素材本地秒**（⛔ 不是时间线秒：换序不该改裁剪）。 */
  in: z.number().min(0).max(36_000),
  out: z.number().min(0).max(36_000),
  /**
   * 倍速。**档位词表是 `EDIT_CLIP_SPEEDS`**，这里只守区间 —— 与
   * `NodeV4GenerationParamsSchema.quality` 同一条论据：档位会随渲染层长，写死
   * 在落库形状上等于每加一档就改一次 schema。UI 只给词表里的三档。
   */
  speed: z
    .number()
    .min(EDIT_CLIP_SPEED_MIN)
    .max(EDIT_CLIP_SPEED_MAX)
    .default(EDIT_CLIP_SPEED_DEFAULT),
  /** 原声开关。⚠ 只对 V 轨有意义；A / M 轨的响度走 `gain`。 */
  muted: z.boolean().default(false),
  /** 段尾接下一段的转场。缺席 = `none`。 */
  transitionOut: z.enum(EDIT_TRANSITIONS).optional(),
  /** 转场多长（秒，5a）。缺席 = 默认档 `EDIT_TRANSITION_DEFAULT_SEC`。 */
  transitionSec: z
    .number()
    .min(EDIT_TRANSITION_SEC_MIN)
    .max(EDIT_TRANSITION_SEC_MAX)
    .optional(),
  /** 音量增益（0..2，1 = 原样）。 */
  gain: z.number().min(EDIT_CLIP_GAIN_MIN).max(EDIT_CLIP_GAIN_MAX).optional(),
  /**
   * 台词（A 轨）在时间线上的起点，时间线秒。⚠ 只对 A 轨有意义：V 轨是磁性主线、
   * M 轨铺底，两条都首尾相接。存的是**算好的位置**：挂着的台词每次写入都由
   * `reflowAttachments` 按挂点重算；缺席 = 存量（接在前一条台词后面）。
   */
  startSec: z.number().min(0).max(36_000).optional(),
  /** 挂在主线哪一段的哪一帧（只对 A 轨有意义）。缺席 = 主线还空着，自由摆放。 */
  attach: EditAttachmentSchema.optional(),
})

/**
 * T 轨上的一段字幕（S8d · spec §6「文字段」）。
 *
 * ⚠ 与 `EditClip` 是**两种形状**，理由写在 `EDIT_TEXT_TRACK_ID` 上：这一段不指向
 * 任何一张卡（内容就在它自己身上），也不参与磁吸。它**挂在主线某一段的某一帧上**
 * （`attach`，v2 第 1 片）：画面换序、裁剪时跟着那一帧走；`startSec` 是按挂点算好的
 * 时间线秒，主线还空着时才是自由摆放的位置。
 */
export const EditTextClipSchema = z.object({
  id: z.string().trim().min(1).max(160),
  text: z.string().min(1).max(EDIT_TEXT_MAX_LENGTH),
  /** 时间线秒（⛔ 不是素材本地秒：字幕没有素材）。 */
  startSec: z.number().min(0).max(36_000),
  durationSec: z.number().min(0).max(36_000),
  anchor: z.enum(EDIT_TEXT_ANCHORS_TUPLE).default(EDIT_TEXT_ANCHOR_DEFAULT),
  size: z.enum(EDIT_TEXT_SIZES_TUPLE).default(EDIT_TEXT_SIZE_DEFAULT),
  tone: z.enum(EDIT_TEXT_TONES_TUPLE).default(EDIT_TEXT_TONE_DEFAULT),
  /** 入出各淡多久。档位词表是 `EDIT_TEXT_FADES`，这里只守区间。 */
  fadeSec: z
    .number()
    .min(0)
    .max(EDIT_TEXT_FADE_MAX_SEC)
    .default(EDIT_TEXT_FADE_DEFAULT),
  /**
   * 挂在主线哪一段的哪一帧（v2 第 1 片）。有它时 `startSec` 是按挂点算好的位置；
   * ⚠ 与 `anchor`（字幕摆在画面九宫格哪一格）是两件事。
   */
  attach: EditAttachmentSchema.optional(),
})

export const EditProjectTracksSchema = z.object({
  video: z.array(EditClipSchema).max(EDIT_TRACK_MAX_CLIPS),
  audio: z.array(EditClipSchema).max(EDIT_TRACK_MAX_CLIPS),
  music: z.array(EditClipSchema).max(EDIT_TRACK_MAX_CLIPS),
  /**
   * 字幕轨（S8d）。⚠ `.default([])` 是**存量**的门：S8d 之前落的时间线里没有这一
   * 项，少了默认值它们会整份 parse 失败 —— 那等于一次发版让所有人的时间线打不开。
   */
  text: z.array(EditTextClipSchema).max(EDIT_TRACK_MAX_CLIPS).default([]),
})

export const EditProjectSettingsSchema = z.object({
  aspect: z.enum(EDIT_ASPECTS).default(EDIT_ASPECT_DEFAULT),
  resolution: z.enum(EDIT_RESOLUTIONS).default(EDIT_RESOLUTION_DEFAULT),
})

/**
 * 一个项目的**唯一**一条时间线（spec §8.5）。落在画布项目 state 的 `edit` 字段
 * 里 —— 剪辑台是画布的全屏模式，它的数据自然住在同一份项目里。
 *
 * ⛔ 不做「一个项目多条时间线」：`video.merge` 退役换来的正是「成片只有一条」，
 * 多条会把「哪一条是成片」这个问题原样搬回来。
 */
export const EditProjectSchema = z.object({
  name: z.string().trim().min(1).max(EDIT_PROJECT_NAME_MAX_LENGTH),
  tracks: EditProjectTracksSchema,
  settings: EditProjectSettingsSchema,
})

export type EditAttachment = z.infer<typeof EditAttachmentSchema>
export type EditClip = z.infer<typeof EditClipSchema>
export type EditTextClip = z.infer<typeof EditTextClipSchema>
export type EditProjectTracks = z.infer<typeof EditProjectTracksSchema>
export type EditProjectSettings = z.infer<typeof EditProjectSettingsSchema>
export type EditProject = z.infer<typeof EditProjectSchema>

/** 转场缺席时的读值 —— ⛔ 读侧一处，别在组件里各写一个 `?? 'none'`。 */
export const EDIT_CLIP_TRANSITION_FALLBACK = EDIT_TRANSITION_IDS.none

export const NodeWorkflowStateV4Schema = z.object({
  version: z.literal(4),
  nodes: z.array(NodeV4Schema),
  edges: z.array(NodeWorkflowEdgeV4Schema),
  /*
   * ⛔ 没有 `scriptDoc*`：旧剧本笺的事实模型与它的四个 UI 状态 2026-11-01 删
   * （`p-canvas-shotlist`）。存量 v4 项目里那几个键读时被 zod 剥掉、下次保存即消失
   * —— 入口 10-22 已删，它们早就是没人读的副本。
   */
  canvasAppearance: CanvasAppearanceSchema.optional().catch(undefined),
  /** 镜头表的项目级设置（全片风格 / 总时长 / 关掉的列）。 */
  shotlist: NodeWorkflowShotlistSchema.optional().catch(undefined),
  /**
   * 剪辑台的时间线（S8）。缺席 = 这个项目还没进过剪辑台。
   *
   * ⚠ `.catch(undefined)` 与它周围几个一致：一条坏掉的时间线不该让整份 state 读
   * 不出来（v4 的读路径不再兜空状态，parse 失败 = 整个项目打不开）。
   */
  edit: EditProjectSchema.optional().catch(undefined),
})

export type NodeV4SourceRef = z.infer<typeof NodeV4SourceRefSchema>
export type NodeV4SlotVersion = z.infer<typeof NodeV4SlotVersionSchema>
export type NodeV4SlotBinding = z.infer<typeof NodeV4SlotBindingSchema>
export type NodeV4GenerationParams = z.infer<
  typeof NodeV4GenerationParamsSchema
>
export type NodeV4OutputVersion = z.infer<typeof NodeV4OutputVersionSchema>
export type NodeV4Outputs = z.infer<typeof NodeV4OutputsSchema>
export type NodeV4TextData = z.infer<typeof NodeV4TextDataSchema>
export type NodeV4ImageData = z.infer<typeof NodeV4ImageDataSchema>
export type NodeV4AudioData = z.infer<typeof NodeV4AudioDataSchema>
export type NodeV4ScriptShot = z.infer<typeof NodeV4ScriptShotSchema>
export type NodeV4ShotSpec = z.infer<typeof NodeV4ShotSpecSchema>
export type NodeWorkflowShotlist = z.infer<typeof NodeWorkflowShotlistSchema>
export type NodeV4VideoShotData = z.infer<typeof NodeV4VideoShotDataSchema>
export type NodeV4VideoAuxData = z.infer<typeof NodeV4VideoAuxDataSchema>
export type NodeV4VideoData = z.infer<typeof NodeV4VideoDataSchema>
export type NodeV4Data = z.infer<typeof NodeV4DataSchema>
export type NodeV4 = z.infer<typeof NodeV4Schema>
export type NodeWorkflowEdgeV4 = z.infer<typeof NodeWorkflowEdgeV4Schema>
export type NodeWorkflowStateV4 = z.infer<typeof NodeWorkflowStateV4Schema>

// ─── API contracts for the Prisma-backed NodeWorkflowProject ─────────────

/**
 * 读端记录里的 state。**读**仍然可能是 v3：升级是客户端逐项目做的（备份成功才
 * 升），没轮到的项目原样躺在库里，服务端不代劳。v4 在前——`version === 4` 的图
 * 必须走 v4 分支，坏掉的 v4 会被 v3 分支拒绝（顶层 `version` 不允许）而不是
 * 降级成 v3。
 *
 * ⚠ 迁移顺序：③d 回填跑完、库里没有 v3 之后，这个 union 连同整份 v3 schema 一起删。
 */
/**
 * v4 的本地暂存快照（C3c-③c）。与上面那份 v3 快照**同一个 key、同一个 version
 * 字面量**，只有 `projects[].state` 是 v4 —— 读端先试这一份，不中再试 v3 那份
 * 并在内存里升级。⛔ 不 bump storage version：bump 等于把所有人的本地缓存判死，
 * 而服务端才是事实源，本地缓存只需要能被认出来。
 *
 * ⚠ 定义在这里（而不是 store hook 里）是因为 `NodeWorkflowStateV4Schema` 与
 * v3 的 `NodeWorkflowProjectSchema` 都在本文件，拆开放会长出第二份项目形状。
 */
export const NodeWorkflowProjectV4Schema = NodeWorkflowProjectSchema.extend({
  state: NodeWorkflowStateV4Schema,
})

export const NodeWorkflowStorageV4Schema = z.object({
  version: z.literal(NODE_STUDIO_WORKFLOW_STORAGE.version),
  ownerClerkId: z.string().trim().min(1).max(160),
  currentProjectId: z
    .string()
    .trim()
    .min(1)
    .max(NODE_STUDIO_PROJECTS.idMaxLength),
  projects: z.array(NodeWorkflowProjectV4Schema).min(1),
})

export type NodeWorkflowProjectV4 = z.infer<typeof NodeWorkflowProjectV4Schema>
export type NodeWorkflowStorageV4Snapshot = z.infer<
  typeof NodeWorkflowStorageV4Schema
>

export const NodeWorkflowReadStateSchema = z.union([
  NodeWorkflowStateV4Schema,
  NodeWorkflowStateDataSchema.extend({
    version: z.undefined().optional(),
  }),
])

/**
 * **写端**持久化 state 的判据（node-canvas-v2 §14.2）。
 *
 * ⛔ C3c-③c 起只收 v4：客户端已经全量写 v4，再留一条 v3 写入分支就是给「版本
 * 判据被静默抹平」留后门。v3 payload 在路由层直接 400。
 */
export const NodeWorkflowPersistedStateSchema = NodeWorkflowStateV4Schema

export type NodeWorkflowReadState = z.infer<typeof NodeWorkflowReadStateSchema>
export type NodeWorkflowPersistedState = z.infer<
  typeof NodeWorkflowPersistedStateSchema
>

/**
 * Server-side record shape — what API routes return to the client.
 * Mirrors the `NodeWorkflowProject` Prisma model 1:1 except `state` is
 * the validated persisted-state shape (JSON in DB → typed here before
 * crossing the network boundary). v3 和 v4 都可能出现在这里：升级是客户端
 * 逐项目做的，服务端不代劳。
 */
export const NodeWorkflowProjectRecordSchema = z.object({
  id: z.string().trim().min(1),
  userId: z.string().trim().min(1),
  name: z.string().trim().min(1).max(NODE_STUDIO_PROJECTS.nameMaxLength),
  state: NodeWorkflowReadStateSchema,
  lastActiveAt: z.string().trim().min(1),
  createdAt: z.string().trim().min(1),
  updatedAt: z.string().trim().min(1),
})

export const CreateNodeWorkflowProjectRequestSchema = z.object({
  name: z.string().trim().min(1).max(NODE_STUDIO_PROJECTS.nameMaxLength),
  state: NodeWorkflowPersistedStateSchema.optional(),
})

export const UpdateNodeWorkflowProjectRequestSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1)
    .max(NODE_STUDIO_PROJECTS.nameMaxLength)
    .optional(),
  state: NodeWorkflowPersistedStateSchema.optional(),
  /**
   * 「这个空 state 是用户自己删空的，不是事故」。
   *
   * `state` 是整体替换，没有 merge —— 一份空的 state 上来就会把库里那份好副本
   * 抹平。服务端因此默认拒绝「空覆盖非空」（见 `updateNodeWorkflowProject`），
   * 而**用户真的把画布删空**是合法操作，得有一条显式的放行路径，就是这个字段。
   *
   * 只有 `useNodeWorkflow` 亲眼看见「本项目从有节点变成零节点」时才置 true；
   * 客户端拿不准那份 state 是不是真的（比如服务端 list 失败后回落到
   * localStorage 的那一份）时一律不带这个标记。
   */
  allowEmptyState: z.boolean().optional(),
  /**
   * 这个标签页**上一次看到的服务端版本**（服务端回的 `updatedAt` 原样带回来）。
   *
   * 保存冲突保护（owner 2026-09-28）：`updatedAt` 只在写 `state` 时变，所以它就是
   * 画布内容的版本号。带了且对不上 = 别处（另一个标签页 / 另一台设备）已经改过，
   * 这一份是旧的 → 409，⛔ 不静默覆盖。不带 = 旧客户端，照旧整份覆盖。
   */
  baseUpdatedAt: z.string().datetime().optional(),
})

export type NodeWorkflowProjectRecord = z.infer<
  typeof NodeWorkflowProjectRecordSchema
>
/** 写完一次之后的内容版本号（服务端的 `updatedAt`，下一次写当 `baseUpdatedAt` 带回来）。 */
export type NodeWorkflowProjectVersion = Pick<
  NodeWorkflowProjectRecord,
  'updatedAt'
>
export type CreateNodeWorkflowProjectRequest = z.infer<
  typeof CreateNodeWorkflowProjectRequestSchema
>
export type UpdateNodeWorkflowProjectRequest = z.infer<
  typeof UpdateNodeWorkflowProjectRequestSchema
>

/**
 * v3 备份（node-canvas-v2 §14.2 · owner 拍板「画-3」）。
 *
 * 逐项目惰性升级的顺序纪律：**备份成功才允许写 v4**。备份失败 → 不升级、不写、
 * 报错可见。⛔ 没有「先写了再补备份」这条路。
 */
export const NodeWorkflowV3BackupRequestSchema = z.object({
  /** 幂等提示：同一次升级重试时带上，服务端仍按时间戳新建 key（不覆盖旧备份）。 */
  reason: z.string().trim().min(1).max(200).optional(),
})

export const NodeWorkflowV3BackupResultSchema = z.object({
  key: z.string(),
  url: z.string(),
  /** 备份下来的 v3 图规模——用来和升级后的 v4 对账。 */
  nodeCount: z.number().int().min(0),
  edgeCount: z.number().int().min(0),
})

export type NodeWorkflowV3BackupRequest = z.infer<
  typeof NodeWorkflowV3BackupRequestSchema
>
export type NodeWorkflowV3BackupResult = z.infer<
  typeof NodeWorkflowV3BackupResultSchema
>
