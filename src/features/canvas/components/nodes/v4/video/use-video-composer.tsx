'use client'

/**
 * 视频卡的**编排件**（参考轨 + 提示词草稿 + 参数 chip + 模型 chip + 发送）——
 * 桌面卡（`VideoNodeV4`）与手机镜头带的底部抽屉（`mobile/MobileNodeSheet`）
 * 共用**这一份**。
 *
 * ⚠ 存在理由（S12）：手机抽屉要的正是桌面提示词栏那一栏的内容。把它在两处各写
 * 一遍，就会出现「桌面挂参考走 `attachToRail`（新建卡 + 连槽，一条撤销），手机上
 * 走另一条」这类语义漂移 —— 而参考轨就是连线，两条路径写出来的图必须一模一样。
 *
 * ── 边界 ────────────────────────────────────────────────────────────────
 * 只管**编排**：轨、草稿、参数、模型、发送。⛔ 不管卡的长相（封面 / 悬停播 /
 * 工具条 / 画中框 / 快速看 / 右键菜单）——那些是各自形态的事。轨那一半单独住在
 * `use-video-rail-binding`（手机列表卡只要它，⛔ 不为一屏几十张卡各算一遍模型表）。
 */

import { useEffect, useMemo, useReducer, useRef, useState } from 'react'
import { useTranslations } from 'next-intl'
import { toast } from 'sonner'
import type { ReactNode } from 'react'

import { PROGRESS_TICK_MS } from '@/constants/generation-progress'
import { AI_MODELS, getModelById, isH3RunnerModel } from '@/constants/models'
import { NODE_ASSISTANT_OP_V4_IDS } from '@/constants/node-assistant-ops'
import { NODE_SLOT_IDS } from '@/constants/node-slots'
import { NODE_MEDIA_KIND_IDS } from '@/constants/node-types'
import { H3QuotaBadge } from '@/components/business/studio-shared/video/H3QuotaBadge'
import { KlingModeChip } from '@/components/business/studio-shared/video/KlingModeChip'
import { VideoLoraChip } from '@/components/business/studio-shared/video/VideoLoraChip'
import { canFinishKlingDraft } from '@/lib/kling-draft'
import { isH3Pass1Refinable } from '@/lib/h3-latents'
import { isH3ContinuationActive } from '@/lib/node-h3-continuation'
import { H3ContinuationRow } from './H3ContinuationRow'
import {
  resolveNodeVideoSendModelId,
  useNodeMediaGenerationV4,
} from '@/features/canvas/hooks/use-node-media-generation-v4'
import { cancelGenerationsAPI, checkVideoStatusAPI } from '@/lib/api-client'
import type { NodeCharacterMention } from '@/lib/node-character-mentions'
import { getGenerationErrorMessage } from '@/lib/api-error-message'
import { getTranslatedModelLabel } from '@/lib/model-options'
import { readOutputIndex, readOutputVersions } from '@/lib/node-output-versions'
import { shouldRetakeAsNewCard } from '@/lib/node-retake'
import { buildV4VideoPayload, readSlotSources } from '@/lib/node-slot-payload'
import { pickDefaultModelOption } from '@/lib/pick-default-model-option'
import {
  nextPromptDraft,
  sameVideoRailOrder,
  videoRailMentionLabels,
  VIDEO_RAIL_GROUP_IDS,
  VIDEO_RAIL_GROUPS,
  type VideoRailEntry,
  type VideoRailGroupId,
} from '@/lib/video-node-rail'
import { videoRailCounts } from '@/lib/video-node-rail'
import type { MentionCandidate } from '@/components/ui/mention-input'
import type {
  NodeV4,
  NodeV4VideoData,
  NodeWorkflowModelSelection,
} from '@/types/node-workflow'

import {
  NodeModelChip,
  renderPromptMentions,
  type MentionChipMedia,
  type MentionPickerOption,
} from '../chrome'
import { useNodeCharacterMentions } from '../character/use-node-character-mentions'
import { useNodeV4Canvas } from '../NodeV4Context'
import { forkRetake } from '../retake-autostart'
import { buildMentionCandidates, buildMentionTokens } from '../NodeV4Mentions'
import { toStudioModelOption } from '../image/image-node-model'
import { NodeKeySetupDialog, useNodeKeyGate } from '../use-node-key-gate'
import { VideoAudioToggle } from './VideoAudioToggle'
import type { VideoSlotCandidate } from './VideoNodeMenus'
import { VideoFrameChip } from './VideoFrameChip'
import {
  useVideoRailBinding,
  type VideoRailBinding,
} from './use-video-rail-binding'
import {
  describeVideoSendAdjust,
  videoCostEstimate,
  videoEffectiveParams,
  videoSupportsGeneratedAudio,
  videoVersions,
} from './video-node-model'

export interface VideoComposerOptions {
  readonly id: string
  readonly videoData: NodeV4VideoData
  /** 卡上显示的名字（镜头带带 `S02·` 前缀）——上传时当备注写。 */
  readonly displayName: string
  /** 宿主自己写价钱（手机抽屉的标题行，读 `costEstimate`）时传，模型药丸不再写单价。 */
  readonly hideUnitPrice?: boolean
}

/**
 * 按下发送之后这一枪的结局（剪辑台就地重拍读它，v2 第 4 片 4b）。
 * - `done`：新的一版落到了卡上，`url` 是它的地址；
 * - `failed`：卡上钉了失败原因（`failureMessage`）；
 * - `pending`：轮询窗口关了、单子还在服务端跑 —— 回填那一路稍后把结果落到卡上；
 * - `notSent`：根本没发出去，或这一枪作废了（发送前校验拦下 / 取消 / 被下一枪顶掉）。
 */
export type VideoSubmitOutcome =
  | { readonly status: 'done'; readonly url: string }
  | { readonly status: 'failed' }
  | { readonly status: 'pending' }
  | { readonly status: 'notSent' }

export interface VideoSubmitOptions {
  /**
   * 画布卡上的发送 / 重生成（§1 第 18 条「重生成 = 新卡」）：本卡已有片子时右边长一张
   * 同镜号同条件的新卡、由它自己发。⚠ 只有画布卡传 —— 剪辑台重拍栏与手机抽屉照旧在
   * 本卡上叠一版（剪辑台的段靠「这张卡的第几版」记账，换卡它就跟丢了）。
   */
  readonly asNewCard?: boolean
  /** 这一枪用的模型（含线路）：新卡起跑时由旧卡交过来，盖过本卡的默认。 */
  readonly model?: NodeWorkflowModelSelection
  /** 刚在 `QuickSetupDialog` 里配好 key —— 渲染闭包里的 `missingKey` 还没刷新。 */
  readonly keyVerified?: boolean
  /** Pass 2 1080p refine parent generation ID (lands as a new version on the same card). */
  readonly h3RefineParentGenerationId?: string
  readonly klingDraftGenerationId?: string
}

export interface VideoComposer extends Omit<
  VideoRailBinding,
  'items' | 'candidatesOf' | 'capacity'
> {
  readonly failureMessage: string | undefined
  readonly generating: boolean
  readonly elapsed: number
  readonly draft: string
  setDraft(next: string): void
  readonly currentPrompt: string
  /** 发出这一枪。`null` = 没发（草稿空 / 正在生成 / 交给了新卡）。 */
  submitPrompt(options?: VideoSubmitOptions): Promise<VideoSubmitOutcome> | null
  cancelGeneration(): void

  readonly railItems: VideoRailBinding['items']
  readonly railCandidatesOf: VideoRailBinding['candidatesOf']
  /** 提示词栏 `+` 菜单里「画布上的卡」那一组（桌面卡与剪辑台重拍栏同一份）。 */
  readonly canvasCandidates: readonly VideoSlotCandidate[]

  readonly paramsChip: ReactNode
  readonly modelControls: ReactNode
  readonly modelChip: ReactNode
  readonly continuationRow: ReactNode
  /** True when the active video version is a Pass 1 H3 draft eligible for 1080p refine. */
  readonly canRefineH3: boolean
  readonly canFinishKling: boolean
  /** Finish an H3 or Kling draft as a new 1080p version on this card. */
  finishVideo(): Promise<VideoSubmitOutcome> | null
  /**
   * 提示词栏 chip 与发送钮之间那颗声音开关（D2 ④ 定案点 6）。⚠ 这条端点发不出
   * `generateAudio` 时是 `null` —— 宿主照原样传给 `trailing`，那一格连同两条竖线
   * 一起不渲染。
   */
  readonly audioToggle: ReactNode
  readonly mentionOptions: readonly MentionPickerOption[]
  /** 正文里 @ 了的角色（画布用角色 ④ 第 2 片）—— 宿主挂在参考轨旁边。 */
  readonly characterMentions: readonly NodeCharacterMention[]
  /** 角色勾图的名额：模型收几张参考图（`null` = 没公布上限）、轨上已挂几张。 */
  readonly characterRail: {
    readonly capacity: number | null
    readonly usedImages: number
  }
  renderPromptValue(value: string): ReactNode

  readonly versions: readonly string[]
  readonly versionIndex: number
  selectVersion(index: number): void
  readonly currentSourceLabel: string | undefined

  readonly posterUrl: string | undefined
  readonly modelLabel: string | undefined
  readonly effectiveModel: NodeWorkflowModelSelection | undefined
  readonly effectiveParams: ReturnType<typeof videoEffectiveParams>
  /** 这一下的总价（USD）；写不出一个数时 `null`（没价目的档、H3 自建走算力格）。 */
  readonly costEstimate: number | null
  /** 挂 / 摘参考让档被吸走时的一行说明（卡上提示词栏顶上）；没变就 `undefined`。 */
  readonly sendAdjustNote: string | undefined
  /** 缺 key 闸（与图 / 声音卡同一份 `use-node-key-gate`）：宿主拿来写发送键。 */
  readonly missingKey: boolean
  openKeySetup(): void
}

export function useVideoComposer({
  id,
  videoData,
  displayName,
  hideUnitPrice = false,
}: VideoComposerOptions): VideoComposer {
  const tNode = useTranslations('StudioNode.v4')
  const tErrors = useTranslations('Errors')
  const tCancel = useTranslations('GenerationCancel')
  const tVideo = useTranslations('StudioNode.v4.video')
  const tModels = useTranslations('Models')
  const canvas = useNodeV4Canvas()
  const generation = useNodeMediaGenerationV4()
  const pin = videoData.params?.h3Continuation
  const locked = isH3ContinuationActive(pin)
  const [, refreshExpiry] = useReducer((n: number) => n + 1, 0)
  useEffect(() => {
    if (!pin || !locked) return
    const timer = setTimeout(
      refreshExpiry,
      Math.max(0, Date.parse(pin.expiresAt) - Date.now()) + 1,
    )
    return () => clearTimeout(timer)
  }, [pin, locked])

  /* ── 画布上的 `@` 候选与胶囊（桌面卡 / 手机抽屉 / 剪辑台重拍栏同一份）──────── */
  const tokens = useMemo(
    () => buildMentionTokens(canvas.nodes, id),
    [canvas.nodes, id],
  )
  const candidates = useMemo(
    () =>
      buildMentionCandidates(canvas.nodes, id, (item) =>
        tNode(`mentionGroups.${item.data.kind}`),
      ),
    [canvas.nodes, id, tNode],
  )
  const mediaOf = useMemo(() => {
    const byName = new Map<
      string,
      {
        kind: 'image' | 'video' | 'audio' | 'text'
        thumbnailUrl?: string
        videoUrl?: string
      }
    >()
    for (const item of canvas.nodes) {
      const itemData = item.data
      if (itemData.kind === NODE_MEDIA_KIND_IDS.text) continue
      if (itemData.kind === NODE_MEDIA_KIND_IDS.audio) {
        byName.set(itemData.name, { kind: 'audio' })
        continue
      }
      // ⚠ 视频的 `url` 是 mp4：封面走 `videoThumbnailUrl`，片子只给第一帧兜底用。
      if (itemData.kind === NODE_MEDIA_KIND_IDS.video) {
        byName.set(itemData.name, {
          kind: 'video',
          ...(itemData.videoThumbnailUrl
            ? { thumbnailUrl: itemData.videoThumbnailUrl }
            : {}),
          ...(itemData.url ? { videoUrl: itemData.url } : {}),
        })
        continue
      }
      byName.set(itemData.name, {
        kind: 'image',
        ...(itemData.url ? { thumbnailUrl: itemData.url } : {}),
      })
    }
    return (name: string) => byName.get(name)
  }, [canvas.nodes])

  const [draft, setDraft] = useState(videoData.prompt ?? '')
  // 正文里的 @她（画布用角色 ④ 第 2 片）：跟着草稿走，出现在参考轨上。
  const characterMentions = useNodeCharacterMentions({
    prompt: draft,
    ...(videoData.characterPicks
      ? { characterPicks: videoData.characterPicks }
      : {}),
  })
  const [syncedPrompt, setSyncedPrompt] = useState(videoData.prompt ?? '')
  /** 上一次同步时的参考轨（`null` = 还没同步过）—— 轨变了草稿里的号跟着走。 */
  const [syncedRail, setSyncedRail] = useState<
    readonly VideoRailEntry[] | null
  >(null)
  const [startedAt, setStartedAt] = useState<number | null>(null)
  const [elapsed, setElapsed] = useState(0)
  const runRef = useRef(0)
  const jobRef = useRef(videoData.mediaJobId)
  const cancelRequestedRef = useRef(false)
  const cancellingRef = useRef(false)
  useEffect(() => {
    jobRef.current = videoData.mediaJobId
  }, [videoData.mediaJobId])

  const cancelGeneration = async () => {
    cancelRequestedRef.current = true
    const jobId = jobRef.current
    if (!jobId || cancellingRef.current) return
    cancellingRef.current = true
    const run = runRef.current
    let failure: NodeV4VideoData['generationFailure']
    try {
      const response = await cancelGenerationsAPI([jobId])
      if (run !== runRef.current || jobRef.current !== jobId) return
      if (!response.success || !response.data) throw new Error('cancelFailed')
      if (response.data.alreadyFinished.includes(jobId)) {
        const probe = await checkVideoStatusAPI(jobId)
        if (run !== runRef.current || jobRef.current !== jobId) return
        const data = probe.success ? probe.data : undefined
        if (data?.status === 'COMPLETED' && data.generation) {
          canvas.onSetMedia(id, {
            url: data.generation.url,
            generationId: data.generation.id,
            ...(data.generation.thumbnailUrl
              ? { videoThumbnailUrl: data.generation.thumbnailUrl }
              : {}),
          })
        } else if (data?.status === 'FAILED') {
          failure = {
            ...(data.error ? { error: data.error } : {}),
            ...(data.errorCode ? { errorCode: data.errorCode } : {}),
            ...(data.i18nKey ? { i18nKey: data.i18nKey } : {}),
          }
        } else if (data?.status !== 'CANCELLED') {
          throw new Error('cancelFailed')
        }
      } else if (!response.data.cancelled.includes(jobId)) {
        throw new Error('cancelFailed')
      }
      runRef.current += 1
      jobRef.current = undefined
      canvas.onSetMedia(id, {
        mediaJobId: undefined,
        generationFailure: failure,
      })
      setStartedAt(null)
    } catch {
      cancelRequestedRef.current = false
      toast.error(tCancel('cancelFailed'))
    } finally {
      cancellingRef.current = false
    }
  }

  const generating = Boolean(videoData.mediaJobId) || startedAt !== null
  const failureMessage =
    !generating &&
    (videoData.generationFailure || videoData.status === 'failed')
      ? getGenerationErrorMessage(
          tErrors,
          videoData.generationFailure ?? {},
          tErrors('generation.unknown'),
        )
      : undefined

  useEffect(() => {
    if (!generating) return
    const begin = startedAt ?? Date.now()
    const tick = () => setElapsed((Date.now() - begin) / 1000)
    tick()
    const timer = window.setInterval(tick, PROGRESS_TICK_MS)
    return () => window.clearInterval(timer)
  }, [generating, startedAt])

  const modelOptions = useMemo(
    () => canvas.modelOptionsByKind[NODE_MEDIA_KIND_IDS.video] ?? [],
    [canvas.modelOptionsByKind],
  )

  /**
   * 新卡即带的默认模型（spec §5「参数 chip 永不为空」）。**只派生不落库**：落库
   * 要走 `set_model` op，那会给「刚建好一张卡」平白多出一个撤销条目（⌘Z 变成
   * 「清掉模型」而不是「撤掉这张卡」）。真正写进节点的时机是用户按下生成那一下。
   */
  const defaultModel = useMemo<NodeWorkflowModelSelection | undefined>(() => {
    const picked = pickDefaultModelOption(modelOptions.map(toStudioModelOption))
    const source = picked
      ? modelOptions.find((item) => item.optionId === picked.optionId)
      : undefined
    if (!source) return undefined
    return {
      optionId: source.optionId,
      modelId: source.modelId,
      adapterType: source.adapterType,
      providerConfig: source.providerConfig,
      ...(source.apiKeyId ? { apiKeyId: source.apiKeyId } : {}),
    }
  }, [modelOptions])

  const effectiveModel = videoData.model ?? defaultModel
  // 缺 key 闸（Hard Rule 8）：点发送就地开 `QuickSetupDialog`，验证过才发。
  const keyGate = useNodeKeyGate({ modelOptions, effectiveModel })
  const modelId = effectiveModel?.modelId
  /**
   * 这一枪**真走的端点**：挂了参考项就是该型号的参考变体（与 `planV4Generation`
   * 同一个解析 `resolveNodeVideoSendModelId`）。chip 的档位表与读数都按它算 ——
   * 之前 chip 按卡上那条端点算、发送时按变体再吸一次，chip 上写 5s 实际发 4s。
   */
  const sendModelId = effectiveModel
    ? resolveNodeVideoSendModelId(
        effectiveModel,
        buildV4VideoPayload({
          nodeId: id,
          nodes: canvas.nodes,
          edges: canvas.edges,
        }),
        characterMentions.mentions.reduce(
          (total, mention) => total + mention.picks.length,
          0,
        ),
      )
    : undefined
  /** 生效的参数 = 存着的 + 这个端点的默认档（⛔ chip 上不留空）= 发出去的那份。 */
  const effectiveParams = videoEffectiveParams(videoData.params, sendModelId)
  /** 换了端点、档被吸走了：卡上一行说明（`describeVideoSendAdjust`）。 */
  const sendAdjust =
    sendModelId && sendModelId !== modelId
      ? describeVideoSendAdjust(
          videoEffectiveParams(videoData.params, modelId),
          effectiveParams,
        )
      : null
  const sendAdjustNote = sendAdjust
    ? tVideo('frame.sendAdjusted', { changes: sendAdjust })
    : undefined
  // 读数上写的是**型号名**，⛔ 不是落库的那串 id —— 与模型 chip 同一份译名表。
  const modelLabel = modelId
    ? getTranslatedModelLabel(tModels, modelId)
    : undefined

  const rail = useVideoRailBinding({
    id,
    displayName,
    model: effectiveModel,
    disabled: generating,
  })
  const node = rail.node

  const versions = videoVersions(videoData)
  const versionIndex = readOutputIndex(videoData)
  /**
   * 当前版的来源（⋯ 里那一行只读小字）。今天只有剪辑台导出的成片会写它。
   */
  const currentSourceLabel =
    readOutputVersions(videoData)[versionIndex]?.source?.label

  /* ── 参考轨派生（模式 / @ 序号 / 读数）───────────────────────────────── */
  const railItems = rail.items

  // 助手 `set_prompt` 落下来时草稿跟上 —— 渲染期同步，⛔ 不放 effect 里。
  // 参考轨变了（owner 09-28）：图引擎已把**已保存**的正文对过号，这里对的是还没
  // 发出去的草稿。已保存正文的变化**正好就是**这次对号时，只给草稿对号，⛔ 不整段
  // 盖掉用户正在打的字；别的来源（助手写词）照旧整段跟上。
  const currentPrompt = videoData.prompt ?? ''
  if (
    syncedPrompt !== currentPrompt ||
    syncedRail === null ||
    !sameVideoRailOrder(syncedRail, railItems)
  ) {
    const nextDraft = nextPromptDraft({
      draft,
      syncedPrompt,
      currentPrompt,
      syncedRail,
      rail: railItems,
    })
    if (nextDraft !== draft) setDraft(nextDraft)
    setSyncedPrompt(currentPrompt)
    setSyncedRail(railItems)
  }
  const railCounts = videoRailCounts(railItems)
  const railNames = railItems.flatMap((entry) => videoRailMentionLabels(entry))

  const mentionMediaOf = (name: string) => {
    const entry = railItems.find((item) =>
      videoRailMentionLabels(item).includes(name),
    )
    if (!entry) return mediaOf(name)
    if (entry.group === VIDEO_RAIL_GROUP_IDS.voice)
      return { kind: 'audio' as const }
    return {
      kind:
        entry.group === VIDEO_RAIL_GROUP_IDS.video
          ? ('video' as const)
          : ('image' as const),
      ...(entry.thumbnailUrl ? { thumbnailUrl: entry.thumbnailUrl } : {}),
    }
  }
  const mentionOptionMedia = (name: string): MentionChipMedia | undefined => {
    const found = mentionMediaOf(name)
    if (!found) return undefined
    if (found.kind === 'audio') return { kind: 'audio' }
    if (found.kind === 'text') return { kind: 'text' }
    return {
      kind: found.kind,
      ...(found.thumbnailUrl ? { thumbnailUrl: found.thumbnailUrl } : {}),
      ...('videoUrl' in found && typeof found.videoUrl === 'string'
        ? { videoUrl: found.videoUrl }
        : {}),
    }
  }

  /**
   * 轨上的序号项**也是引用物种**（`@图1`）：它们与画布上的卡拼成同一份候选。
   * ⚠ 候选里每一项**只出当前界面语言那一个写法**（`图1` / `画像1` / `image1` 三
   * 个串解析时都认，但列表里摆三份等于同一项出现三次）。
   */
  const railCandidates: MentionCandidate[] = railItems.map((entry) => ({
    id: `rail:${entry.edgeId}`,
    name: `${tVideo(`rail.group.${entry.group}`)}${entry.index}`,
    groupLabel: tVideo('rail.mentionGroup'),
    group: 'rail',
    ...(entry.thumbnailUrl ? { thumbnailUrl: entry.thumbnailUrl } : {}),
  }))
  const nodeCandidates = [...railCandidates, ...candidates]
  const mentionOptions: MentionPickerOption[] = [
    ...nodeCandidates.map((candidate) => {
      const media = mentionOptionMedia(candidate.name)
      return {
        id: candidate.id,
        name: candidate.name,
        groupLabel: candidate.groupLabel ?? tVideo('rail.mentionGroup'),
        ...(media ? { media } : {}),
      }
    }),
    ...characterMentions.options,
  ]

  const renderPromptValue = (value: string): ReactNode =>
    renderPromptMentions(value, {
      names: [
        ...railNames,
        ...tokens.map((token) => token.name),
        ...characterMentions.names,
      ],
      // `@图2` 这类序号项在栏里也带缩略 —— 与轨、与画中框同一份。
      mediaOf: mentionOptionMedia,
    })

  // poster 两级：落库的封面 → 首帧槽的源图。⛔ 不拿成片 url 当 poster：
  // `<img src={视频}>` 什么都画不出来（那是 v3 缩略图空白的老根）。
  const firstFrameSource = node
    ? readSlotSources(
        node,
        NODE_SLOT_IDS.firstFrame,
        canvas.edges,
        canvas.nodes,
      )[0]
    : undefined
  const posterUrl =
    videoData.videoThumbnailUrl ??
    (firstFrameSource?.node.data.kind === NODE_MEDIA_KIND_IDS.image
      ? firstFrameSource.node.data.url
      : undefined)

  const selectVersion = (index: number) =>
    void canvas.onApplyOp({
      op: NODE_ASSISTANT_OP_V4_IDS.setOutputVersion,
      target: id,
      index,
    })

  const setParams = (patch: Partial<NonNullable<NodeV4VideoData['params']>>) =>
    canvas.onSetParams(id, { ...videoData.params, ...patch })

  const submitPrompt = (
    options: VideoSubmitOptions = {},
  ): Promise<VideoSubmitOutcome> | null => {
    const finishing = Boolean(
      options.h3RefineParentGenerationId || options.klingDraftGenerationId,
    )
    const promptText = finishing ? draft.trim() || currentPrompt.trim() : draft
    if (promptText.trim().length === 0 || generating) return null
    if (keyGate.missingKey && !options.keyVerified) {
      keyGate.openKeySetup()
      return null
    }
    const sendModel = options.model ?? effectiveModel
    if (
      !finishing &&
      options.asNewCard &&
      shouldRetakeAsNewCard(
        canvas.readGraph().nodes.find((item) => item.id === id),
      )
    ) {
      // 旧卡原样不动：没落库的正文改动跟着新卡走，旧卡草稿退回它自己那份。
      void forkRetake(canvas, id, draft, sendModel ? { model: sendModel } : {})
      setDraft(currentPrompt)
      return null
    }
    if (!finishing && draft !== currentPrompt) {
      canvas.onSetPrompt(id, draft)
    }
    // 默认模型 / 默认档到这一刻才落库：用户按了生成，它就是**用户的**选择了。
    if (sendModel && (options.model || !videoData.model))
      canvas.onSetModel(id, sendModel)
    if (
      !finishing &&
      (!videoData.params ||
        videoData.params.duration !== effectiveParams.duration ||
        videoData.params.resolution !== effectiveParams.resolution ||
        videoData.params.aspectRatio !== effectiveParams.aspectRatio ||
        videoData.params.generateAudio !== effectiveParams.generateAudio)
    ) {
      canvas.onSetParams(id, effectiveParams)
    }
    // ⚠ 这一枪读的图是**打过补丁的**那份：上面两次写是异步落库，这一帧的
    // `canvas.nodes` 还是旧的，照它发出去就会少掉模型（发不出）与默认档。
    // 连线读 op 之后的图（`readGraph`）：发送前的 `set_prompt` 刚把新写的 @ 落成连线。
    const graph = canvas.readGraph()
    const nodes = graph.nodes.map((item) =>
      item.id === id
        ? ({
            ...item,
            data: {
              ...item.data,
              ...(sendModel ? { model: sendModel } : {}),
              params: finishing
                ? { ...effectiveParams, resolution: '1080p' }
                : effectiveParams,
            },
          } as NodeV4)
        : item,
    )
    const run = ++runRef.current
    jobRef.current = undefined
    cancelRequestedRef.current = false
    setStartedAt(Date.now())
    return generation
      .generateNode(
        id,
        { nodes, edges: graph.edges, shotlist: graph.shotlist },
        {
          prompt: promptText,
          ...(options.klingDraftGenerationId
            ? { klingDraftGenerationId: options.klingDraftGenerationId }
            : {}),
          ...(options.h3RefineParentGenerationId
            ? {
                h3RefineParentGenerationId: options.h3RefineParentGenerationId,
              }
            : {}),
          onJobCreated: (jobId) => {
            if (run !== runRef.current) return
            jobRef.current = jobId
            canvas.onSetMedia(id, { mediaJobId: jobId })
            if (cancelRequestedRef.current) void cancelGeneration()
          },
          onEach: (result) => {
            if (run !== runRef.current) return
            if (!result.success) {
              if (!result.pending) {
                const failure = {
                  error: result.error,
                  ...(result.errorCode ? { errorCode: result.errorCode } : {}),
                  ...(result.i18nKey ? { i18nKey: result.i18nKey } : {}),
                }
                canvas.onSetMedia(id, {
                  mediaJobId: undefined,
                  generationFailure: failure,
                })
                toast.error(
                  getGenerationErrorMessage(
                    tErrors,
                    failure,
                    tErrors('generation.unknown'),
                  ),
                )
              }
              return
            }
            canvas.onSetMedia(id, {
              url: result.mediaUrl,
              generationId: result.generation.id,
              mediaJobId: undefined,
              ...(result.thumbnailUrl
                ? { videoThumbnailUrl: result.thumbnailUrl }
                : {}),
              ...(result.generation.klingDraftExpiresAt
                ? { klingDraftExpiresAt: result.generation.klingDraftExpiresAt }
                : {}),
              ...(result.generation.h3Latents
                ? { h3Latents: result.generation.h3Latents }
                : {}),
            })
          },
        },
      )
      .then((result): VideoSubmitOutcome => {
        if (run !== runRef.current) return { status: 'notSent' }
        if (result.success) return { status: 'done', url: result.mediaUrl }
        if (result.error === 'noPlan') {
          canvas.onSetMedia(id, {
            mediaJobId: undefined,
            // 三张卡同一句（`generateDesk.noModel`）。
            generationFailure: { error: tNode('generateDesk.noModel') },
          })
          return { status: 'failed' }
        }
        if (result.error === 'blocked') return { status: 'notSent' }
        if ('cancelled' in result && result.cancelled) {
          return { status: 'notSent' }
        }
        if ('pending' in result && result.pending) return { status: 'pending' }
        return { status: 'failed' }
      })
      .finally(() => {
        if (run === runRef.current) setStartedAt(null)
      })
  }

  /** `+` 菜单里「画布上的卡」那一组：每组按名额标「已挂 / 满了 / 这一路不收」。 */
  const canvasCandidates: readonly VideoSlotCandidate[] = rail.acceptsRefs
    ? VIDEO_RAIL_GROUPS.flatMap((group) => {
        const limit =
          group === VIDEO_RAIL_GROUP_IDS.image
            ? rail.railProps.capacity.images
            : group === VIDEO_RAIL_GROUP_IDS.video
              ? rail.railProps.capacity.videos
              : rail.railProps.capacity.voices
        const occupied =
          railItems.filter((item) => item.group === group).length +
          (rail.railProps.pending?.filter(
            (item) => item.group === group && !item.error,
          ).length ?? 0)
        return rail.candidatesOf(group).map((candidate) => {
          const attached = railItems.some(
            (item) => item.sourceNodeId === candidate.id,
          )
          const blockedReason =
            !attached &&
            rail.railProps.referenceUnavailable &&
            group !== VIDEO_RAIL_GROUP_IDS.image
              ? tVideo('rail.referenceUnavailable')
              : !attached && limit !== null && occupied >= limit
                ? tVideo('rail.full', { limit })
                : undefined
          return {
            ...candidate,
            group,
            attached,
            ...(blockedReason ? { blockedReason } : {}),
          }
        })
      })
    : []

  const railReadoutGroups = (
    [
      VIDEO_RAIL_GROUP_IDS.image,
      VIDEO_RAIL_GROUP_IDS.video,
      VIDEO_RAIL_GROUP_IDS.voice,
    ] as const
  ).map((group: VideoRailGroupId) => ({
    label: tVideo(`rail.group.${group}`),
    current:
      group === VIDEO_RAIL_GROUP_IDS.image
        ? railCounts.image
        : group === VIDEO_RAIL_GROUP_IDS.video
          ? railCounts.video
          : railCounts.voice,
    limit:
      group === VIDEO_RAIL_GROUP_IDS.image
        ? rail.capacity.images
        : group === VIDEO_RAIL_GROUP_IDS.video
          ? rail.capacity.videos
          : rail.capacity.voices,
  }))

  const paramsChip = (
    <VideoFrameChip
      key="frame"
      params={effectiveParams}
      locked={locked}
      // 档位表跟**这一枪真走的端点**（参考变体与关键帧端点的档不一样）。
      modelId={sendModelId}
      readoutGroups={railReadoutGroups}
      {...(rail.capacity.referenceUnavailable
        ? { referenceNote: tVideo('rail.referenceUnavailable') }
        : {})}
      disabled={generating}
      onDurationChange={(duration) => setParams({ duration })}
      onAspectRatioChange={(aspectRatio) => setParams({ aspectRatio })}
      onResolutionChange={(resolution) => setParams({ resolution })}
    />
  )

  /**
   * 声音开关 —— ⛔ 不进 chip 也不进规格弹层：chip 答「下一版长什么样」，出不出声
   * 是这一枪的开关（画板「声音开关保留图标不进 chip」）。
   */
  const audioToggle = videoSupportsGeneratedAudio(sendModelId) ? (
    <VideoAudioToggle
      value={Boolean(effectiveParams.generateAudio)}
      disabled={generating}
      onChange={(generateAudio) => setParams({ generateAudio })}
    />
  ) : null

  const isH3Video = isH3RunnerModel(sendModelId ?? '')
  const supportsLora = getModelById(sendModelId ?? '')?.supportsLora === true
  const modelControls =
    sendModelId === AI_MODELS.KLING_45_PREVIEW ? (
      <KlingModeChip
        key="kling-mode"
        compact
        mode={videoData.params?.klingPromptMode}
        disabled={generating}
        onChange={(klingPromptMode) => setParams({ klingPromptMode })}
      />
    ) : supportsLora || isH3Video ? (
      <span key="lora" className="inline-flex items-center gap-1">
        {supportsLora ? (
          <VideoLoraChip
            draft={effectiveParams.resolution === '480p'}
            compact
            popoverSide="top"
            loras={videoData.params?.loras ?? []}
            disabled={generating}
            onChange={(nextLoras) =>
              setParams({ loras: nextLoras.length > 0 ? nextLoras : undefined })
            }
          />
        ) : null}
        {isH3Video ? (
          <H3QuotaBadge
            compact
            resolution={effectiveParams.resolution}
            duration={effectiveParams.duration}
          />
        ) : null}
      </span>
    ) : null

  const canRefineH3 = Boolean(
    videoData.generationId && isH3Pass1Refinable(videoData.h3Latents),
  )

  const canFinishKling =
    !!videoData.generationId &&
    sendModelId === AI_MODELS.KLING_45_PREVIEW &&
    canFinishKlingDraft(videoData.klingDraftExpiresAt)
  const finishVideo = (): Promise<VideoSubmitOutcome> | null => {
    if (canFinishKling && videoData.generationId)
      return submitPrompt({
        asNewCard: false,
        klingDraftGenerationId: videoData.generationId,
      })
    if (!canRefineH3 || !videoData.generationId) return null
    return submitPrompt({
      asNewCard: false,
      h3RefineParentGenerationId: videoData.generationId,
    })
  }

  const modelChip = (
    <NodeModelChip
      key="model"
      nodeId={id}
      kind={NODE_MEDIA_KIND_IDS.video}
      value={effectiveModel?.optionId ?? null}
      disabled={generating || locked}
      triggerEmptyLabel={tVideo('model.title')}
      hideUnitPrice={hideUnitPrice}
    />
  )

  return {
    node,
    failureMessage,
    generating,
    elapsed,
    draft,
    setDraft,
    currentPrompt,
    submitPrompt,
    cancelGeneration: () => void cancelGeneration(),
    railProps: rail.railProps,
    railItems,
    railCandidatesOf: rail.candidatesOf,
    canvasCandidates,
    paramsChip,
    modelControls,
    modelChip,
    continuationRow: pin ? (
      <H3ContinuationRow
        id={id}
        pin={pin}
        locked={locked}
        disabled={generating}
      />
    ) : null,
    canRefineH3,
    canFinishKling,
    finishVideo,
    audioToggle,
    mentionOptions,
    characterMentions: characterMentions.mentions,
    characterRail: {
      capacity: rail.capacity.images,
      usedImages: railCounts.referenceImages,
    },
    renderPromptValue,
    versions,
    versionIndex,
    selectVersion,
    currentSourceLabel,
    posterUrl,
    modelLabel,
    effectiveModel,
    effectiveParams,
    costEstimate: isH3Video
      ? null
      : videoCostEstimate(sendModelId, effectiveParams),
    acceptsRefs: rail.acceptsRefs,
    runUpload: rail.runUpload,
    openFilePicker: rail.openFilePicker,
    openReferenceFilePicker: rail.openReferenceFilePicker,
    openLibrary: rail.openLibrary,
    selfUploading: rail.selfUploading,
    uploadProgress: rail.uploadProgress,
    backfillMedia: rail.backfillMedia,
    overlays: (
      <>
        {rail.overlays}
        <NodeKeySetupDialog
          gate={keyGate}
          onVerified={(model) =>
            void submitPrompt({
              keyVerified: true,
              ...(model ? { model } : {}),
            })
          }
        />
      </>
    ),
    sendAdjustNote,
    missingKey: keyGate.missingKey,
    openKeySetup: keyGate.openKeySetup,
  }
}
