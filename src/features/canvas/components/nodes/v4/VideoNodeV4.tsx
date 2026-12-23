'use client'

/**
 * 视频节点（v3 spec §5，画板 `VideoStates` / `VideoSelected` / `VideoPopover` /
 * `VideoExpanded` / `VideoQuickLook`）。
 *
 * 五态：**空卡**（16:9 虚线框 + 一句提示，⌘V / 拖入都落进这张卡）· **有片收起**
 * （卡即封面、右下角只有时长；悬停静音自动播 + 底部细进度线 + 右上声音键 + 左下播放暂停）·
 * **选中**（工具条 `续拍 · 抽帧 · 下载 · ⋯` 浮在卡上，版本点 + 已挂小 chip + 提示词栏
 * 浮在卡下）· **生成中**（边即进度 + 栏变灰可取消）· **展开**（画中框 720：播放器 +
 * 镜头说明 + 生成行 + 写作助手栏）。**双击 = 展开**；快速看片走空格与 ⋯ 菜单
 * （2026-09-10 owner 真机反馈第四条）。
 *
 * ── 四条纪律 ────────────────────────────────────────────────────────────
 * ① **壳全部来自 `chrome/`**：卡骨架 / 工具条 / 提示词栏 / chip 弹层 / 版本点 /
 *    边即进度 / 快速看 / 画中框。⛔ 这里不复制任何一件的形态。
 * ② **卡面不显示槽**（spec §5）：已挂的首帧 / 尾帧 / 语音只在提示词栏首行那排小
 *    chip 上出现。
 * ③ **语义写入走 op**（`onApplyOp` / `onApplyBatch`）；媒体回填走 `onSetMedia`
 *    （上传与生成都是用户的动作）。
 * ④ **抓帧走 `useVideoReferenceSlots`**：续拍要末帧、抽帧要当前画面，两条都在那个
 *    钩子里抓 + 走与手动上传同一条回填链，⛔ 组件里不另开一条写入通道。
 *
 * ⚠ 本片同时**退役 `video.merge` 的合成 UI**（spec §5「不做合成节点」）：九槽阵列与
 * 逐段裁剪面板删除，数据（`mergeSettings.clips`）留给 S8 迁成剪辑台的 `EditProject`
 * ——派生仍在 `src/lib/node-v4-merge.ts`，⛔ 别顺手删。
 */

import { Position } from '@xyflow/react'
import type { NodeProps } from '@xyflow/react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { useLocale, useTranslations } from 'next-intl'

import { useModelChannelGate } from '@/hooks/use-model-channel-gate'
import { useEffect, useRef, useState } from 'react'
import {
  Camera,
  Download,
  Eye,
  Maximize2,
  MoreHorizontal,
  Pause,
  Play,
  Scissors,
  Sparkles,
  StepForward,
  Trash2,
  Upload,
  ImageIcon,
  Volume2,
  VolumeX,
} from '@/components/icons'
import { toast } from 'sonner'

import { NODE_ASSISTANT_OP_V4_IDS } from '@/constants/node-assistant-ops'
import { DURATION } from '@/constants/motion'
import { getNodeV4Ports, NODE_SLOT_IDS } from '@/constants/node-slots'
import { cn } from '@/lib/utils'
import { NODE_SCRIPT_SHOT_STATE_IDS } from '@/constants/node-script'
import { NODE_V4_CARD } from '@/constants/node-studio'
import type { RenderPlan } from '@/constants/render-video'
import { VIDEO_RAIL_GROUP_IDS } from '@/lib/video-node-rail'
import {
  NODE_MEDIA_KIND_IDS,
  NODE_V4_IMAGE_SUBTYPE_IDS,
  NODE_V4_VIDEO_SUBTYPE_IDS,
} from '@/constants/node-types'
import { useVideoReferenceSlots } from '@/features/canvas/hooks/use-video-reference-slots'
import { useRecipeSlashOptions } from '@/features/canvas/hooks/use-recipe-slash-options'
import { getGeneratingStageKey } from '@/lib/generation-progress'
import { RenderPlanError } from '@/lib/edit-project'
import { mintCanvasId } from '@/lib/node-canvas-batch-v4'
import { buildVideoTrimPlan, type VideoTrimRange } from '@/lib/video-trim-plan'
import {
  formatShotDisplayName,
  renameStableNodeName,
} from '@/lib/node-display-name'
import { listLiveConnectableSlots } from '@/lib/node-slot-binding'
import type { NodeAssistantOpV4 } from '@/types/node-assistant-ops'
import type { NodeV4VideoData } from '@/types/node-workflow'

import {
  NodeChromeLayer,
  NodeCardShell,
  NodeFrameProgress,
  NodeMediaMissing,
  useMediaProblem,
  useNodeGenerationFinish,
  useNodeProgressNarrow,
  NodePromptBar,
  NodePromptDock,
  NodePromptDockTarget,
  NodeToolbar,
  QuickLook,
  VersionDots,
  isPromptDockOwner,
  type NodeCornerAction,
  type NodeToolbarGroup,
} from './chrome'
import { splitVersionOp, useNodeV4Canvas } from './NodeV4Context'
import { RetakeAutostartTrigger, revealRetakeCard } from './retake-autostart'
import { NodeV4ContextMenu } from './NodeV4ContextMenu'
import { triggerNodeV4Download } from './node-v4-download'
import { AudioTrimPanel } from './audio/AudioTrimPanel'
import { VideoFramePickPanel } from './video/VideoFramePickPanel'
import { VideoNodeFrame } from './video/VideoNodeFrame'
import { VideoAddMenuItems, VideoMoreMenuItems } from './video/VideoNodeMenus'
import { VideoPlayer } from './video/VideoPlayer'
import { VideoRefRail } from './video/VideoRefRail'
import { VideoScriptShotBadge } from './video/VideoScriptShotChips'
import {
  VideoTrimFilmstrip,
  videoTrimFrameUrls,
} from './video/VideoTrimFilmstrip'
import { useVideoComposer } from './video/use-video-composer'
import { useVideoContinue } from './video/use-video-continue'
import { useVideoTrimRender } from './video/use-video-trim-render'
import { ASSET_BATCH_REF } from './video/use-video-rail-binding'
import {
  formatVideoSeconds,
  formatVideoClock,
  videoCardHeight,
} from './video/video-node-model'
import { useNodeCanvasActions } from './NodeV4ActionsBridge'
import { CharacterMentionRail } from './character/CharacterMentionRail'

export function VideoNodeV4({ id, data, selected }: NodeProps) {
  const t = useTranslations('StudioNode.v4')
  const tVideo = useTranslations('StudioNode.v4.video')
  const tShot = useTranslations('StudioNode.shotTable')
  const tStage = useTranslations('StudioV3')
  const tPicker = useTranslations('ModelPicker')
  // 这张卡自己的「未选渠道」闸（gateId = 节点 id，与卡上那颗 chip 同一对）。
  const channelGate = useModelChannelGate(NODE_MEDIA_KIND_IDS.video, id)
  const tCapture = useTranslations('VideoAnalysis')
  const tRender = useTranslations('StudioNode.editDesk.render')
  const locale = useLocale()
  const canvas = useNodeV4Canvas()
  const frames = useVideoReferenceSlots()
  const continueVideo = useVideoContinue(frames)
  /** ⋯「加入剪辑台」的出口（模式不是 op，见 `NodeV4ActionsBridge`）。 */
  const { openEditDesk } = useNodeCanvasActions()
  const videoData = data as unknown as NodeV4VideoData
  /**
   * 这一镜与剧本的关系（进度表 24）。⚠ 只有 `video.shot` 有 —— 参考片段与成片
   * 不由剧本投影产生。
   */
  const scriptShot =
    videoData.subtype === NODE_V4_VIDEO_SUBTYPE_IDS.shot
      ? videoData.scriptShot
      : undefined

  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null)
  const [quickLook, setQuickLook] = useState(false)
  const [hovering, setHovering] = useState(false)
  const [emptyDragging, setEmptyDragging] = useState(false)
  const dragDepthRef = useRef(0)
  const reduceMotion = useReducedMotion()
  // 源文件没了（素材库删了）/ 暂时读不到：换成灰底一句话，⛔ 不露裂图。
  const media = useMediaProblem(videoData.url)
  const [hoverProgress, setHoverProgress] = useState(0)
  const [renameRequest, setRenameRequest] = useState(0)
  /**
   * 从静帧那只 `<video>` 的元数据里读到的时长。
   *
   * ⚠ 手传进来的片子身上**没有** `durationSec`（上传补丁只回 url 与体积），而画板
   * 上「右下角只有时长」是有片卡唯一的读数。⛔ 不写 `0s` 顶上：那是一句假话。
   */
  const [probedDuration, setProbedDuration] = useState<number | null>(null)
  const [frameReady, setFrameReady] = useState(false)
  const frameVideoRef = useRef<HTMLVideoElement | null>(null)
  /**
   * 抽帧取的那一秒 = 这一版悬停播放最后停在哪儿（没放过 / 换了版 = 0，即封面那帧）。
   * ⚠ 悬停预览那只 `<video>` 在手挪去工具条时就卸了，所以位置得记下来，
   * ⛔ 不能在点键那一刻去读它。
   */
  const lastViewedRef = useRef<{ url: string; sec: number } | null>(null)
  /**
   * 用户在卡上按了暂停：预览那只 `<video>` 停在这一帧、手移开也不卸（owner
   * 2026-10-16「视频这边播放暂停的功能都没有」）。
   */
  const [pinned, setPinned] = useState(false)
  const [previewPlaying, setPreviewPlaying] = useState(false)
  /** 卡上预览出不出声（默认静音；点右上角的声音键切换，换卡前一直记着）。 */
  const [soundOn, setSoundOn] = useState(false)
  /**
   * 抽帧选帧（owner 2026-10-16「卡上拖选帧」）：`picking` 时卡上换成一只停住的
   * `<video>`，提示词栏换成选帧条，拖到哪一秒就抽哪一帧。
   */
  const [picking, setPicking] = useState(false)
  const [pickSec, setPickSec] = useState(0)
  const [pickPlaying, setPickPlaying] = useState(false)
  const pickVideoRef = useRef<HTMLVideoElement | null>(null)
  /**
   * 裁剪（node-canvas-v2 §4 shot，owner 2026-11-03）：卡上换成一只只放选区的
   * `<video>`，提示词栏换成裁剪条。确认后**服务端**渲出一张新的 `video.clip` 落在
   * 旁边、从原卡连线过去 —— 原卡一帧不动（⛔ 原地截短）。
   */
  const [trimming, setTrimming] = useState(false)
  const trimVideoRef = useRef<HTMLVideoElement | null>(null)
  /** 原片像素（裁剪那只 `<video>` 的元数据）—— 成片比例与清晰度跟它走。 */
  const trimSizeRef = useRef<{ width: number; height: number } | null>(null)
  const [previousShowChrome, setPreviousShowChrome] = useState(false)
  /** 画中框与快速看的来处（§1 第 12 条：从卡上长出来、缩回卡）。 */
  const cardRef = useRef<HTMLDivElement>(null)
  const promptInputRef = useRef<HTMLTextAreaElement>(null)
  const displayName =
    videoData.subtype === NODE_V4_VIDEO_SUBTYPE_IDS.shot
      ? formatShotDisplayName(videoData.label, videoData.shotNo)
      : videoData.name
  const editName =
    videoData.subtype === NODE_V4_VIDEO_SUBTYPE_IDS.shot
      ? videoData.label
      : videoData.name
  /**
   * 镜头卡右下角的「中景 · 推」（node-canvas-v2 §5，owner 11-03）：读 `shot.size` /
   * `shot.move`，与镜头表同一组字段；两格都空就不写。owner 11-05：没片也显示 ——
   * 先填景别运镜再出片时，正是没片的时候最需要看到这一镜怎么拍。
   */
  const shotSpecBadge =
    videoData.subtype === NODE_V4_VIDEO_SUBTYPE_IDS.shot
      ? [
          videoData.shot?.size ? tShot(`sizes.${videoData.shot.size}`) : null,
          videoData.shot?.move ?? null,
        ]
          .filter((part): part is string => Boolean(part))
          .join(' · ')
      : ''

  /**
   * 轨 / 草稿 / 参数 / 模型 / 发送 / 上传落卡 —— 与手机镜头带的底部抽屉共用
   * **同一份编排件**（`use-video-composer`）。⛔ 这里不再自己接一遍那条路径。
   */
  const {
    node,
    failureMessage,
    generating,
    elapsed,
    draft,
    setDraft,
    currentPrompt,
    submitPrompt,
    cancelGeneration,
    railProps,
    railItems,
    canvasCandidates,
    paramsChip,
    modelControls,
    modelChip,
    continuationRow,
    canRefineH3,
    canFinishKling,
    finishVideo,
    audioToggle,
    mentionOptions,
    characterMentions,
    characterRail,
    renderPromptValue,
    versions,
    versionIndex,
    selectVersion,
    currentSourceLabel,
    posterUrl,
    modelLabel,
    acceptsRefs,
    effectiveParams,
    runUpload,
    openFilePicker,
    openReferenceFilePicker,
    openLibrary,
    selfUploading,
    uploadProgress,
    backfillMedia,
    overlays,
    missingKey,
    openKeySetup,
    sendAdjustNote,
  } = useVideoComposer({
    id,
    videoData,
    displayName,
  })
  // 发送 / 重生成：本卡已有片子就长同镜号的新卡（§1 第 18 条）。失败重试仍补在本卡上。
  const submitAsNewCard = () => submitPrompt({ asNewCard: true })
  const frameKey = JSON.stringify([
    videoData.url ?? '',
    posterUrl ?? '',
    media.attempt,
  ])
  const [previousFrameKey, setPreviousFrameKey] = useState(frameKey)
  if (frameKey !== previousFrameKey) {
    setPreviousFrameKey(frameKey)
    setFrameReady(false)
    setPinned(false)
    setPicking(false)
    setTrimming(false)
  }

  /**
   * ⌘V 落进**这张卡**（spec §1.3「粘贴不做按钮」）。捕获阶段挂在 `window` 上并
   * `stopPropagation`：工作台那条粘贴路径是「在鼠标处新建一张卡」，选中态下两条都跑
   * 会同时落进这张卡又多出一张。选中的卡优先。
   */
  useEffect(() => {
    if (!selected || canvas.selectedNodeIds.length >= 2) return
    const onPaste = (event: ClipboardEvent) => {
      const file = Array.from(event.clipboardData?.files ?? []).find((item) =>
        item.type.startsWith('video/'),
      )
      if (!file) return
      event.preventDefault()
      event.stopPropagation()
      runUpload(file, null)
    }
    window.addEventListener('paste', onPaste, true)
    return () => window.removeEventListener('paste', onPaste, true)
  }, [selected, canvas.selectedNodeIds.length, runUpload])

  // 卡宽恒是收起宽度 —— 在提前返回之前取（hook 不能跟着 `node` 有无走）。
  const progressNarrow = useNodeProgressNarrow(NODE_V4_CARD.collapsedWidth)
  const genFinish = useNodeGenerationFinish({
    generating,
    failed: Boolean(failureMessage),
    mediaUrl: videoData.url,
  })
  const [railMountState, setRailMountState] = useState({
    count: railItems.length,
    animate: false,
  })
  if (railMountState.count !== railItems.length) {
    setRailMountState({
      count: railItems.length,
      animate: railMountState.count === 0 && railItems.length > 0,
    })
  }
  useEffect(() => {
    if (!railMountState.animate) return
    const timer = window.setTimeout(() => {
      setRailMountState((state) => ({ ...state, animate: false }))
    }, 0)
    return () => window.clearTimeout(timer)
  }, [railMountState.animate])

  // `/` = 「我的模板」里的视频模板：只落提示词，⛔ 换模型 / 套参数（owner 2026-10-15）。
  const recipeSlash = useRecipeSlashOptions('VIDEO')

  const trimRender = useVideoTrimRender({
    host: canvas.videoTrim,
    locale,
    onError: (message) => toast.error(message || tVideo('trim.failed')),
  })

  if (!node) return null

  const expanded = canvas.expandedNodeId === id
  const showChrome =
    Boolean(selected) &&
    canvas.selectedNodeIds.length < 2 &&
    canvas.expandedNodeId === null
  /** 底部停靠的提示词栏归不归这张卡（画中框开着时框里那张照样用它）。 */
  const ownsPromptDock = isPromptDockOwner({
    nodeId: id,
    selected: Boolean(selected),
    selectedCount: canvas.selectedNodeIds.length,
    expandedNodeId: canvas.expandedNodeId,
  })
  // 卡没选中 / 进了画中框：选帧条跟着收起，⛔ 留一只停住的 `<video>` 在卡上。
  if (showChrome !== previousShowChrome) {
    setPreviousShowChrome(showChrome)
    if (!showChrome) {
      setPicking(false)
      setTrimming(false)
    }
  }
  const width = NODE_V4_CARD.collapsedWidth
  const height = videoCardHeight(width)
  const durationSeconds =
    videoData.durationSec ??
    probedDuration ??
    Number(videoData.params?.duration) ??
    0
  /** 裁剪条要一个真的时长（⚠ `Number(undefined)` 是 NaN，`??` 拦不住它）。 */
  const trimDuration = Number.isFinite(durationSeconds) ? durationSeconds : 0
  const effectiveDuration = Number(effectiveParams.duration)
  const frameHeadline = [
    effectiveParams.aspectRatio,
    effectiveParams.resolution,
    Number.isFinite(effectiveDuration) && effectiveDuration > 0
      ? formatVideoSeconds(effectiveDuration)
      : null,
  ]
    .filter((part): part is string => Boolean(part))
    .join(' · ')

  const ports = getNodeV4Ports(node.data.kind, node.data.subtype)
  const dragSource = canvas.draggingFrom
    ? canvas.nodes.find((item) => item.id === canvas.draggingFrom)
    : undefined
  const litSlots = dragSource
    ? listLiveConnectableSlots(dragSource, node, canvas.edges, {
        nodes: canvas.nodes,
      })
    : []

  const renameNode = (next: string): boolean => {
    const taken = new Set(
      canvas.nodes
        .filter((item) => item.id !== id)
        .map((item) => item.data.name),
    )
    const result = renameStableNodeName(editName, next, taken)
    if (!result.ok) return false
    // 镜头节点的稳定名是 `label`；`name` 与它写同一个值，⛔ 只改一个会让两处显示对不上。
    void canvas.onApplyBatch(
      (videoData.subtype === NODE_V4_VIDEO_SUBTYPE_IDS.shot
        ? ([
            {
              op: NODE_ASSISTANT_OP_V4_IDS.setField,
              target: id,
              field: 'label',
              value: result.name,
            },
            {
              op: NODE_ASSISTANT_OP_V4_IDS.setField,
              target: id,
              field: 'name',
              value: result.name,
            },
          ] as const)
        : ([
            {
              op: NODE_ASSISTANT_OP_V4_IDS.setField,
              target: id,
              field: 'name',
              value: result.name,
            },
          ] as const)) as readonly NodeAssistantOpV4[],
    )
    return true
  }

  const reportCaptureFailure = (reasonKey: string) =>
    toast.error(tCapture(`captureReason.${reasonKey}` as never))

  /** 整镜续拍优先使用当前版 H3 潜变量，剪辑台仍按出点截取。 */
  const runContinue = async () => {
    if (!videoData.url) return
    await continueVideo({
      nodeId: id,
      source: videoData,
      subtype: videoData.subtype,
      url: videoData.url,
      displayName,
    })
  }

  /**
   * 抽帧：截当前画面 → 落成一张图片卡 → 连线**指回**这一段的参考槽。⚠ 没有
   * 参考槽的卡（退役的 `merge`）只落那张图、不连（⛔ 连一条不存在的入口 = 报错 + 孤卡）。
   */
  const runExtract = async (atSec: number): Promise<boolean> => {
    if (!videoData.url) return false
    const grabbed = await frames.captureFrameAt(
      videoData.url,
      atSec,
      displayName,
    )
    if (!grabbed.ok) {
      reportCaptureFailure(grabbed.reasonKey)
      return false
    }
    const position = canvas.onPlaceBeside(id, [
      {
        kind: NODE_MEDIA_KIND_IDS.image,
        subtype: NODE_V4_IMAGE_SUBTYPE_IDS.shot,
      },
    ])?.[0]
    const outcome = await canvas.onApplyBatch([
      {
        op: NODE_ASSISTANT_OP_V4_IDS.addNode,
        kind: NODE_MEDIA_KIND_IDS.image,
        subtype: NODE_V4_IMAGE_SUBTYPE_IDS.shot,
        ref: ASSET_BATCH_REF,
        ...(position ? { position } : {}),
      },
      ...(acceptsRefs
        ? ([
            {
              op: NODE_ASSISTANT_OP_V4_IDS.connect,
              source: ASSET_BATCH_REF,
              target: id,
              slot: NODE_SLOT_IDS.reference,
            },
          ] as const)
        : []),
    ])
    const created = outcome?.createdNodeIds?.[0]
    if (created) backfillMedia(created, { url: grabbed.url })
    return true
  }

  /** 进选帧：从用户眼下看到的那一帧起（预览正挂着读它，否则读这一版最后停下的位置）。 */
  const startPick = () => {
    const live = frameVideoRef.current
    const last = lastViewedRef.current
    const sec =
      live?.currentTime ?? (last && last.url === videoData.url ? last.sec : 0)
    live?.pause()
    setPickSec(sec)
    setPickPlaying(false)
    setPinned(false)
    setHovering(false)
    setTrimming(false)
    setPicking(true)
  }

  /** 进裁剪：停住悬停预览，与选帧互斥（提示词栏那一格只换得成一条）。 */
  const startTrim = () => {
    frameVideoRef.current?.pause()
    trimSizeRef.current = null
    setPinned(false)
    setHovering(false)
    setPicking(false)
    setTrimming(true)
  }

  /**
   * 确认裁剪：一段的时间线计划 → 渲染层（与剪辑台导出同一条）→ 服务端落 `video.clip`。
   * 落点由这里用 `placeBeside` 算好交上去（§7 摆放 A 只有一套算法）。提交成功就收起
   * 裁剪条，进度走卡边；失败条留着，入出点不丢。
   */
  const confirmTrim = async (range: VideoTrimRange) => {
    const host = canvas.videoTrim
    if (!host || !videoData.url) return
    trimVideoRef.current?.pause()
    const size = trimSizeRef.current
    let plan: RenderPlan
    try {
      plan = buildVideoTrimPlan(node, range, {
        projectId: host.projectId,
        name: t('audio.trim.derivedName', { name: displayName }),
        ...(size ? { width: size.width, height: size.height } : {}),
        mintId: mintCanvasId,
      })
    } catch (error) {
      toast.error(
        error instanceof RenderPlanError
          ? tRender(`planError.${error.code}`)
          : tVideo('trim.failed'),
      )
      return
    }
    const position = canvas.onPlaceBeside(id, [
      {
        kind: NODE_MEDIA_KIND_IDS.video,
        subtype: NODE_V4_VIDEO_SUBTYPE_IDS.clip,
      },
    ])?.[0]
    const submitted = await trimRender.submit(plan, {
      sourceName: displayName,
      ...(position ? { position } : {}),
    })
    if (submitted) setTrimming(false)
  }

  const seekPick = (sec: number) => {
    const video = pickVideoRef.current
    if (video) {
      video.pause()
      video.currentTime = sec
    }
    setPickSec(sec)
  }

  const togglePickPlay = () => {
    const video = pickVideoRef.current
    if (!video) return
    if (video.paused) void video.play().catch(() => {})
    else video.pause()
  }

  const confirmPick = async () => {
    pickVideoRef.current?.pause()
    // 读 `pickSec` 不读 `<video>.currentTime`：元数据还没到时后者还是 0。
    if (await runExtract(pickSec)) setPicking(false)
  }

  const togglePreviewPlay = () => {
    const video = frameVideoRef.current
    if (!video) return
    if (video.paused) {
      void video.play().catch(() => {})
      setPinned(false)
    } else {
      video.pause()
      setPinned(true)
    }
  }

  const toolbarGroups: readonly NodeToolbarGroup[] = [
    [
      {
        id: 'continue',
        // 主动作带字（§1 第 4 条 · 方向 B）：视频卡的第一件事是「续拍」。
        primary: true,
        label: tVideo('toolbar.continue'),
        icon: StepForward,
        disabled: !videoData.url || frames.grabbing !== null,
        onSelect: () => void runContinue(),
      },
      // 只对当前版本有效的草稿提供升清，生成新版本。
      ...(canFinishKling || canRefineH3
        ? [
            {
              id: 'refine',
              label: canFinishKling
                ? tVideo('toolbar.finishKling')
                : tVideo('toolbar.refine'),
              icon: Sparkles,
              disabled: generating || !videoData.url,
              onSelect: () => void finishVideo(),
            },
          ]
        : []),
      // 裁剪（§4 shot）：宿主没接落卡（预览 / 单测）就不摆 —— ⛔ 摆一颗确认了也落不下的键。
      ...(canvas.videoTrim
        ? [
            {
              id: 'trim',
              label: tVideo('toolbar.trim'),
              icon: Scissors,
              disabled:
                !videoData.url ||
                !(trimDuration > 0) ||
                Boolean(media.problem) ||
                trimRender.busy,
              active: trimming,
              onSelect: () => (trimming ? setTrimming(false) : startTrim()),
            },
          ]
        : []),
      {
        id: 'extract',
        label: tVideo('toolbar.extract'),
        // 抽帧 = 抓一帧画面；⛔ 不用剪刀（剪刀只留给「裁剪」）。
        icon: Camera,
        // 点一下进选帧（卡上停住 + 选帧条），再点一下退出。
        disabled: !videoData.url || frames.grabbing !== null,
        active: picking,
        onSelect: () => (picking ? setPicking(false) : startPick()),
      },
      {
        // 展开（画中框）。双击仍是快速看片，右键菜单里的「展开」保留 —— 三条路进的是
        // 同一个框。顺序按 §4 shot：续拍 · 裁剪 · 抽帧 · 展开 · ⋯。
        id: 'expand',
        label: tVideo('toolbar.expand'),
        icon: Maximize2,
        onSelect: () => canvas.onToggleExpanded(id),
      },
    ],
    [
      {
        id: 'more',
        label: tVideo('toolbar.more'),
        icon: MoreHorizontal,
        onSelect: () => {},
        menu: (
          <VideoMoreMenuItems
            {...(videoData.url
              ? { onQuickLook: () => setQuickLook(true) }
              : {})}
            onRename={() => setRenameRequest((count) => count + 1)}
            // 下载挪进 ⋯（§4 shot：工具条把位置让给「裁剪」）。
            {...(videoData.url
              ? {
                  onDownload: () =>
                    triggerNodeV4Download(videoData.url as string),
                }
              : {})}
            onDuplicate={() =>
              void canvas.onApplyOp({
                op: NODE_ASSISTANT_OP_V4_IDS.addNode,
                kind: NODE_MEDIA_KIND_IDS.video,
                subtype: videoData.subtype,
                ...(videoData.shotNo === undefined
                  ? {}
                  : { shotNo: videoData.shotNo }),
              })
            }
            onAddToEditDesk={() => openEditDesk([id])}
            addToEditDeskDisabled={!videoData.url}
            onSplitVersion={
              versions.length > 1
                ? () =>
                    void canvas.onApplyOp(
                      splitVersionOp(canvas, id, videoData, versionIndex),
                    )
                : undefined
            }
            {...(currentSourceLabel ? { sourceLabel: currentSourceLabel } : {})}
            onDelete={() =>
              void canvas.onApplyOp({
                op: NODE_ASSISTANT_OP_V4_IDS.delete,
                target: id,
              })
            }
          />
        ),
      },
    ],
  ]

  const cornerActions: readonly NodeCornerAction[] = [
    ...(videoData.url && !media.problem
      ? [
          {
            id: 'quickLook',
            label: tVideo('more.quickLook'),
            icon: Eye,
            onSelect: () => setQuickLook(true),
          },
          {
            id: 'expand',
            label: tVideo('toolbar.expand'),
            icon: Maximize2,
            onSelect: () => canvas.onToggleExpanded(id),
          },
        ]
      : []),
    ...(videoData.url
      ? [
          {
            id: 'download',
            label: t('toolbar.download'),
            icon: Download,
            onSelect: () => triggerNodeV4Download(videoData.url as string),
          },
        ]
      : []),
    {
      id: 'delete',
      label: tVideo('more.delete'),
      icon: Trash2,
      danger: true,
      onSelect: () =>
        void canvas.onApplyOp({
          op: NODE_ASSISTANT_OP_V4_IDS.delete,
          target: id,
        }),
    },
  ]

  // 失败就地说（加载态 A · owner「画布与工作台都就地说」）：线停住变灰，中间一句
  // 原因 +「重试」—— ⛔ 红框。草稿是空的就不给重试键（发不出去的键 = 死按钮）。
  // ⚠ 条件用这个布尔；带重试回调的那个对象只在传给进度层时现拼（回调读 ref，
  //   ⛔ 拿它当渲染期的判断条件）。
  const failed = Boolean(failureMessage && !selfUploading)
  const empty = !videoData.url && !generating && !selfUploading && !failed
  const hasLeadingReferences =
    acceptsRefs &&
    (railItems.length > 0 ||
      Boolean(railProps.pending?.length) ||
      characterMentions.length > 0)

  return (
    <div
      ref={cardRef}
      data-node-kind={NODE_MEDIA_KIND_IDS.video}
      data-node-subtype={videoData.subtype}
      data-generating={generating ? 'true' : 'false'}
      className="relative"
      onContextMenu={(event) => {
        event.preventDefault()
        setMenu({ x: event.clientX, y: event.clientY })
      }}
      onDragEnter={(event) => {
        if (!empty || !Array.from(event.dataTransfer.types).includes('Files'))
          return
        dragDepthRef.current += 1
        setEmptyDragging(true)
      }}
      onDragOver={(event) => {
        event.preventDefault()
        event.stopPropagation()
        event.dataTransfer.dropEffect = 'copy'
      }}
      onDragLeave={() => {
        dragDepthRef.current = Math.max(0, dragDepthRef.current - 1)
        if (dragDepthRef.current === 0) setEmptyDragging(false)
      }}
      onDrop={(event) => {
        dragDepthRef.current = 0
        setEmptyDragging(false)
        const file = Array.from(event.dataTransfer?.files ?? []).find(
          (item) =>
            item.type.startsWith('video/') ||
            item.type.startsWith('image/') ||
            item.type.startsWith('audio/'),
        )
        if (!file) return
        event.preventDefault()
        event.stopPropagation()
        // 画板（2026-09-10 定稿）：拖进来的东西**落进对应组** —— 图默认作
        // **参考**（⛔ 不再「第一张 = 首帧」：首 / 尾是图的角色，在轨上点图改），
        // 语音进语音组。拖一段**视频**进来仍是这张卡自己的成片（本片替换）。
        if (file.type.startsWith('image/')) {
          runUpload(file, VIDEO_RAIL_GROUP_IDS.image)
          return
        }
        if (file.type.startsWith('audio/')) {
          runUpload(file, VIDEO_RAIL_GROUP_IDS.voice)
          return
        }
        runUpload(file, null)
      }}
      // 画板 `VideoRefs.dc.html` 底注（2026-09-10 owner 真机反馈第四条）：
      // **双击卡片 = 展开**（与工具条第一键、右键菜单同一个框）；快速看片改走
      // 选中态的**空格**与 ⋯ 菜单里的「快速看」。⛔ 双击不再是快速看。
      onDoubleClick={() => {
        if (empty || !videoData.url || media.problem || expanded) return
        canvas.onToggleExpanded(id)
      }}
      tabIndex={-1}
      onKeyDown={(event) => {
        if (event.key !== ' ' || expanded) return
        // 栏里 / 框里打字的空格不是快捷键。
        if (event.target !== event.currentTarget) return
        event.preventDefault()
        if (videoData.url && !media.problem) setQuickLook(true)
      }}
    >
      <NodeChromeLayer show={showChrome && !empty} position={Position.Top}>
        <NodeToolbar
          groups={toolbarGroups}
          ariaLabel={tVideo('toolbar.label')}
        />
      </NodeChromeLayer>

      <NodeCardShell
        name={displayName}
        editName={editName}
        renameAriaLabel={t('renameNode')}
        onRename={renameNode}
        renameRequest={renameRequest}
        selected={Boolean(selected)}
        edgeBusy={
          generating ||
          selfUploading ||
          failed ||
          genFinish.holding ||
          trimRender.busy
        }
        edgeOverlay={
          generating || genFinish.completing || failed ? (
            <NodeFrameProgress
              elapsedSeconds={elapsed}
              stageLabel={tStage(
                `generatingOverlayStages.${getGeneratingStageKey(elapsed)}` as const,
              )}
              isCompleting={genFinish.completing}
              onEdgeRelease={genFinish.release}
              onCompleteAnimationDone={genFinish.finish}
              failure={
                failed
                  ? {
                      message: t('generateDesk.failed', {
                        reason: failureMessage ?? '',
                      }),
                      shortMessage: t('statuses.failed'),
                      retryLabel: tVideo('rail.retry'),
                      ...(draft.trim()
                        ? { onRetry: () => submitPrompt() }
                        : {}),
                    }
                  : null
              }
              hideStageLabel={progressNarrow}
            />
          ) : selfUploading ? (
            // 换本片的上传也走同一条边（owner 真机反馈第七条）——⛔ 不让卡在上传的那几秒里一动不动。
            <NodeFrameProgress
              elapsedSeconds={0}
              realProgress={uploadProgress}
              stageLabel={tVideo('rail.uploading', {
                name: displayName,
              })}
              hideStageLabel={progressNarrow}
            />
          ) : trimRender.busy ? (
            // 裁剪在渲染：原卡的边走渲染层回报的真实进度，新卡出来前卡不能一动不动。
            <NodeFrameProgress
              elapsedSeconds={0}
              realProgress={trimRender.percent}
              stageLabel={tVideo('trim.rendering')}
              hideStageLabel={progressNarrow}
            />
          ) : undefined
        }
        expanded={expanded}
        width={width}
        empty={empty}
        emptyDragging={empty && emptyDragging}
        emptyContent={
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2.5 text-center">
            <p className="text-2sm text-muted-foreground">
              {tVideo('emptyHint')}
            </p>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                data-node-empty-upload
                onClick={(event) => {
                  event.stopPropagation()
                  openFilePicker(null)
                }}
                className="nodrag nopan inline-flex h-7 items-center justify-center gap-1.25 rounded-full bg-surface-fill-hover px-2.75 text-2sm text-foreground transition-colors duration-fast ease-standard hover:tint-hover focus-visible:outline-none focus-visible:shadow-focus"
              >
                <Upload aria-hidden className="size-3.5" />
                {t('chrome.emptyUpload')}
              </button>
              <button
                type="button"
                data-node-empty-library
                onClick={(event) => {
                  event.stopPropagation()
                  openLibrary(null)
                }}
                className="nodrag nopan inline-flex h-7 items-center justify-center gap-1.25 rounded-full bg-surface-fill-hover px-2.75 text-2sm text-foreground transition-colors duration-fast ease-standard hover:tint-hover focus-visible:outline-none focus-visible:shadow-focus"
              >
                <ImageIcon aria-hidden className="size-3.5" />
                {t('chrome.emptyLibrary')}
              </button>
            </div>
            {shotSpecBadge ? (
              <span
                data-video-shot-spec
                title={shotSpecBadge}
                className="absolute right-2.5 bottom-2.25 max-w-48 truncate text-2xs leading-3.5 text-muted-foreground"
              >
                {shotSpecBadge}
              </span>
            ) : null}
          </div>
        }
        emptyHeight={height}
        surfaceClassName={cn(
          'overflow-hidden',
          // 剧本里那一段改了 → 卡描边转琥珀（画板 ③ 的 warning 描边）。
          scriptShot?.state === NODE_SCRIPT_SHOT_STATE_IDS.changed &&
            'ring-[1.5px] ring-status-warning',
        )}
        // 剧本里删掉的镜**标灰不删**：上面可能挂着已经生成的产物。
        className={cn(
          scriptShot?.state === NODE_SCRIPT_SHOT_STATE_IDS.dropped &&
            'opacity-50',
        )}
        {...(scriptShot
          ? { nameTrailing: <VideoScriptShotBadge state={scriptShot.state} /> }
          : {})}
        changed={canvas.changedNodeIds.includes(id)}
        cornerActions={cornerActions}
        portSpec={{
          kind: NODE_MEDIA_KIND_IDS.video,
          left: (ports?.inputs ?? []).map((spec) => ({
            id: spec.slot,
            ariaLabel: t(`slots.${spec.slot}`),
            lit: litSlots.includes(spec.slot),
          })),
          right: (ports?.outputs ?? []).map((output) => ({
            id: output,
            ariaLabel: t(`outputs.${output}`),
          })),
          dragging: Boolean(dragSource) && dragSource?.id !== id,
          // 出口「+」= 续拍（owner 11-05：视频只续拍，这批不放音频）。与工具条同一条路。
          grow: {
            disabled: !videoData.url || frames.grabbing !== null,
            choices: [
              {
                id: 'continue',
                label: tVideo('toolbar.continue'),
                onSelect: () => void runContinue(),
              },
            ],
          },
        }}
      >
        {failed && !videoData.url ? (
          // 失败就地说（加载态 A）：原因 +「重试」在卡边那一层，这里只占住卡的高度。
          <div
            data-video-surface="failed"
            className="relative"
            style={{ height }}
          />
        ) : videoData.url || generating || selfUploading ? (
          <div
            data-video-surface={videoData.url ? 'ready' : 'pending'}
            className="relative bg-surface-fill-hover"
            style={{ height }}
            onMouseEnter={() => {
              if (
                !videoData.url ||
                !frameReady ||
                generating ||
                media.problem ||
                picking ||
                trimming
              )
                return
              setHovering(true)
            }}
            onMouseLeave={() => {
              const playing = frameVideoRef.current
              if (playing && videoData.url) {
                lastViewedRef.current = {
                  url: videoData.url,
                  sec: playing.currentTime,
                }
              }
              setHovering(false)
              // 暂停着的那一帧留在卡上（`pinned`），进度线也跟着留。
              if (!pinned) setHoverProgress(0)
            }}
          >
            {/* 封面。⚠ 悬停时那只 `<video>` 盖在它上面 —— ⛔ 不换掉它：
                换掉会在视频首帧解码出来之前闪一下白。 */}
            {media.problem ? (
              <NodeMediaMissing
                kind="video"
                problem={media.problem}
                onRetry={media.retry}
                // 卡上不止一版：只拿掉读不出来的这一版，⛔ 连好的那几版一起删掉整张卡。
                scope={versions.length > 1 ? 'version' : 'card'}
                onRemove={() =>
                  void canvas.onApplyOp(
                    versions.length > 1
                      ? {
                          op: NODE_ASSISTANT_OP_V4_IDS.removeOutputVersion,
                          target: id,
                          index: versionIndex,
                        }
                      : { op: NODE_ASSISTANT_OP_V4_IDS.delete, target: id },
                  )
                }
                className="size-full"
              />
            ) : posterUrl ? (
              <motion.img
                key={frameKey}
                src={posterUrl}
                onError={media.onError}
                onLoad={() => setFrameReady(true)}
                initial={false}
                animate={{ opacity: frameReady ? 1 : 0 }}
                transition={{
                  duration: reduceMotion ? DURATION.fast : DURATION.base,
                  ease: 'linear',
                }}
                alt={displayName}
                draggable={false}
                className={cn(
                  'size-full rounded-node object-cover corner-squircle transition-[filter] duration-slow ease-standard motion-reduce:transition-none',
                  // 出图那一拍：线合拢之前新封面压在模糊底下，线淡出时模糊收掉。
                  genFinish.holding && 'motion-safe:blur-sm',
                )}
              />
            ) : videoData.url ? (
              // 没有落库封面时，静帧就是这段片子自己的第一帧 —— 一只
              // `preload="metadata"` 的 `<video>`。⛔ 不用 `<img src={视频}>`：
              // 那什么都画不出来（v3 缩略图空白的老根）。顺带把时长读回来。
              <motion.video
                key={frameKey}
                src={videoData.url}
                muted
                playsInline
                preload="metadata"
                aria-label={displayName}
                data-video-still
                onError={media.onError}
                onLoadedData={() => setFrameReady(true)}
                initial={false}
                animate={{ opacity: frameReady ? 1 : 0 }}
                transition={{
                  duration: reduceMotion ? DURATION.fast : DURATION.base,
                  ease: 'linear',
                }}
                className={cn(
                  'size-full rounded-node object-cover corner-squircle transition-[filter] duration-slow ease-standard motion-reduce:transition-none',
                  genFinish.holding && 'motion-safe:blur-sm',
                )}
                onLoadedMetadata={(event) => {
                  const value = event.currentTarget.duration
                  if (Number.isFinite(value) && value > 0) {
                    setProbedDuration(value)
                  }
                }}
              />
            ) : (
              <div className="size-full rounded-node bg-surface-sunken corner-squircle" />
            )}

            {(hovering || pinned) &&
            !picking &&
            !trimming &&
            frameReady &&
            videoData.url &&
            !media.problem ? (
              <>
                <video
                  ref={frameVideoRef}
                  src={videoData.url}
                  poster={posterUrl}
                  muted={!soundOn}
                  autoPlay
                  loop
                  playsInline
                  preload="metadata"
                  aria-label={displayName}
                  data-video-hover-preview
                  className="absolute inset-0 size-full rounded-node object-cover corner-squircle"
                  onPlay={() => setPreviewPlaying(true)}
                  onPause={() => setPreviewPlaying(false)}
                  onTimeUpdate={(event) => {
                    const element = event.currentTarget
                    setHoverProgress(
                      element.duration > 0
                        ? element.currentTime / element.duration
                        : 0,
                    )
                  }}
                />
                {/* 底部一条 2px 细进度线（画板 68 行）。 */}
                <div
                  data-video-hover-progress
                  className="absolute inset-x-0 bottom-0 h-0.5 bg-white/35"
                >
                  <div
                    className="h-full bg-white"
                    style={{ width: `${Math.round(hoverProgress * 100)}%` }}
                  />
                </div>
                {/* 左下播放 / 暂停（owner 2026-10-16）：停住的那一帧手移开也留着。 */}
                <button
                  type="button"
                  data-video-play-toggle
                  data-playing={previewPlaying ? 'true' : 'false'}
                  aria-label={t(
                    previewPlaying ? 'player.pause' : 'player.play',
                  )}
                  onClick={(event) => {
                    event.stopPropagation()
                    togglePreviewPlay()
                  }}
                  // 连点两下别被读成「双击 = 快速看」。
                  onDoubleClick={(event) => event.stopPropagation()}
                  className="nodrag nopan absolute bottom-2 left-2 flex size-6.5 items-center justify-center rounded-full surface-glass focus-visible:outline-none focus-visible:shadow-focus"
                >
                  {previewPlaying ? (
                    <Pause aria-hidden className="size-3.5" />
                  ) : (
                    <Play aria-hidden weight="fill" className="size-3.5" />
                  )}
                </button>
                {/* 右上声音键（owner 2026-10-16「声音播放也无法点击」）：默认静音，点一下出声。 */}
                <button
                  type="button"
                  data-video-sound-toggle
                  data-sound={soundOn ? 'on' : 'off'}
                  aria-label={t(soundOn ? 'player.mute' : 'player.unmute')}
                  aria-pressed={soundOn}
                  onClick={(event) => {
                    event.stopPropagation()
                    const next = !soundOn
                    const video = frameVideoRef.current
                    if (video) video.muted = !next
                    setSoundOn(next)
                  }}
                  onDoubleClick={(event) => event.stopPropagation()}
                  className="nodrag nopan absolute top-2 right-2 flex size-6.5 items-center justify-center rounded-full surface-glass focus-visible:outline-none focus-visible:shadow-focus"
                >
                  {soundOn ? (
                    <Volume2 aria-hidden className="size-3.5" />
                  ) : (
                    <VolumeX aria-hidden className="size-3.5" />
                  )}
                </button>
              </>
            ) : null}

            {videoData.url && !media.problem && !frameReady ? (
              <div
                aria-hidden
                data-video-first-frame-pending="true"
                className="pointer-events-none absolute inset-0 flex items-center justify-center"
              >
                <span className="flex size-8.5 items-center justify-center rounded-full bg-card/70 text-foreground/45">
                  <Play aria-hidden weight="fill" className="size-4" />
                </span>
              </div>
            ) : null}

            {/* 右下角只有时长（画板 65 行）。播放 / 暂停只在画面动起来时出现在左下。 */}
            {picking && videoData.url && !media.problem ? (
              <video
                ref={pickVideoRef}
                src={videoData.url}
                poster={posterUrl}
                muted
                playsInline
                preload="auto"
                aria-label={displayName}
                data-video-frame-pick
                className="absolute inset-0 size-full rounded-node object-cover corner-squircle"
                onLoadedMetadata={(event) => {
                  event.currentTarget.currentTime = pickSec
                }}
                onTimeUpdate={(event) => {
                  const element = event.currentTarget
                  if (!element.paused) setPickSec(element.currentTime)
                }}
                onPlay={() => setPickPlaying(true)}
                onPause={() => setPickPlaying(false)}
              />
            ) : null}

            {/* 裁剪：卡上这只只放选区（裁剪条拿它试听、停着时跟手柄那一帧）。出声 ——
                剪的时候要听得到对白从哪儿开始。 */}
            {trimming && videoData.url && !media.problem ? (
              <video
                ref={trimVideoRef}
                src={videoData.url}
                poster={posterUrl}
                playsInline
                preload="auto"
                aria-label={displayName}
                data-video-trim-preview
                className="absolute inset-0 size-full rounded-node object-cover corner-squircle"
                onLoadedMetadata={(event) => {
                  const element = event.currentTarget
                  if (element.videoWidth > 0 && element.videoHeight > 0) {
                    trimSizeRef.current = {
                      width: element.videoWidth,
                      height: element.videoHeight,
                    }
                  }
                  if (Number.isFinite(element.duration) && element.duration > 0)
                    setProbedDuration(element.duration)
                }}
              />
            ) : null}

            {videoData.url &&
            (durationSeconds > 0 || shotSpecBadge) &&
            !hovering &&
            !pinned &&
            !picking &&
            !trimming ? (
              <div className="absolute right-2.5 bottom-2.25 flex items-center gap-1">
                {shotSpecBadge ? (
                  <span
                    data-video-shot-spec
                    title={shotSpecBadge}
                    className="max-w-48 truncate bg-black/45 px-1.5 py-0.25 text-2xs leading-3.5 text-white"
                    style={{
                      borderRadius: 'calc(var(--radius-node-thumb) / 2)',
                    }}
                  >
                    {shotSpecBadge}
                  </span>
                ) : null}
                {durationSeconds > 0 ? (
                  <span
                    data-video-duration
                    className="bg-black/45 px-1.5 py-0.25 font-mono text-2xs leading-3.5 tabular-nums text-white"
                    style={{
                      borderRadius: 'calc(var(--radius-node-thumb) / 2)',
                    }}
                  >
                    {formatVideoClock(durationSeconds)}
                  </span>
                ) : null}
              </div>
            ) : null}

            {/* 重画 / 出图那一拍 / 失败：片留着，盖一层白纱（加载态 A）；线、原因与
                「重试」在卡边那一层。出图时白纱跟着线一起淡掉。 */}
            {videoData.url && (generating || genFinish.completing || failed) ? (
              <div
                aria-hidden
                className={cn(
                  'absolute inset-0 bg-background/60 transition-opacity duration-base ease-linear motion-reduce:transition-none',
                  genFinish.completing && !genFinish.holding && 'opacity-0',
                )}
              />
            ) : null}
          </div>
        ) : undefined}
      </NodeCardShell>

      <NodeChromeLayer show={showChrome} position={Position.Bottom}>
        <VersionDots
          count={versions.length}
          current={Math.min(versionIndex, versions.length - 1)}
          onSelect={selectVersion}
          ariaLabel={t('chrome.versions')}
          labelOf={(index) =>
            t('chrome.versionOf', {
              index: index + 1,
              total: versions.length,
            })
          }
        />
      </NodeChromeLayer>

      {/* 提示词栏（或换上来的裁剪条 / 选帧条）停在画布区底部正中（2026-11-21 定稿）。 */}
      <NodePromptDock show={ownsPromptDock}>
        {trimming && videoData.url && canvas.videoTrim ? (
          // 裁剪时**提示词栏换成裁剪条**（§4 shot：与音频裁剪同款，轨道画胶片）。
          <AudioTrimPanel
            url={videoData.url}
            durationSec={trimDuration}
            seed={videoData.url}
            busy={trimRender.busy}
            renderTrack={(tone) => (
              <VideoTrimFilmstrip
                frames={videoTrimFrameUrls(
                  videoData.url as string,
                  trimDuration,
                  posterUrl,
                )}
                tone={tone}
              />
            )}
            previewRef={trimVideoRef}
            onCancel={() => setTrimming(false)}
            onConfirm={(range) => void confirmTrim(range)}
          />
        ) : picking && videoData.url ? (
          // 选帧时**提示词栏换成选帧条**（与音频卡裁剪同一个做法），⛔ 不是又弹一层。
          <VideoFramePickPanel
            durationSec={durationSeconds}
            sec={pickSec}
            playing={pickPlaying}
            busy={frames.grabbing !== null}
            onSeek={seekPick}
            onTogglePlay={togglePickPlay}
            onCancel={() => setPicking(false)}
            onConfirm={() => void confirmPick()}
            className="w-full"
          />
        ) : (
          <NodePromptBar
            lead={
              <NodePromptDockTarget
                name={displayName}
                thumbnailUrl={posterUrl}
                onLocate={() => canvas.onFocusNode(id)}
              />
            }
            safeLeftPx={canvas.safeLeftPx}
            // 栏**内**首行：已挂的首帧 / 尾帧 / 语音（画板 `VideoSelected.dc.html`
            // 第 57 行 —— 那排 chip 与正文同一片玻璃，⛔ 不是栏上方另一条）。
            // 不收参考的卡不摆参考轨（判据查端口表，与图片卡 `image.reference` 同一条）。
            leadingRow={
              hasLeadingReferences ? (
                <>
                  {railItems.length > 0 || railProps.pending?.length ? (
                    <VideoRefRail
                      {...railProps}
                      animateOnMount={railMountState.animate}
                    />
                  ) : null}
                  <CharacterMentionRail
                    nodeId={id}
                    mentions={characterMentions}
                    capacity={characterRail.capacity}
                    usedImages={characterRail.usedImages}
                    disabled={generating}
                  />
                </>
              ) : null
            }
            // 挂 / 摘参考换了端点、档被吸走：chip 已写发出去的值，这一行说为什么变。
            slotRow={
              continuationRow ??
              (sendAdjustNote ? (
                <p
                  data-video-send-adjust
                  className="px-1 text-2xs text-muted-foreground"
                >
                  {sendAdjustNote}
                </p>
              ) : null)
            }
            value={draft}
            onValueChange={setDraft}
            onSubmit={submitAsNewCard}
            // 卡上已有片：这一枪就是「重新生成」（画中框页脚那颗已删，只剩这一颗）。
            {...(videoData.url
              ? { sendLabel: tVideo('frame.regenerate') }
              : {})}
            // 多渠道型号没选渠道 = 这一枪发不出去（D2 Q1：没有「自动」渠道）。
            // 按钮上写「先选渠道」，点了打开这张卡的选择器并定位到那一行。
            {...(channelGate.blocked
              ? {
                  blockedLabel: tPicker('pickChannel'),
                  onBlockedClick: channelGate.requestPick,
                }
              : missingKey
                ? {
                    // 缺 key：就地开 `QuickSetupDialog`（与图 / 声音卡同一份闸）。
                    blockedLabel: t('image.send.needsKeyLabel'),
                    onBlockedClick: openKeySetup,
                  }
                : {})}
            generating={generating}
            onCancel={cancelGeneration}
            placeholder={
              empty
                ? tVideo('emptyPromptPlaceholder')
                : tVideo('promptPlaceholder')
            }
            ariaLabel={tVideo('promptLabel')}
            // 素材横向滚动，正文与参数留在同一块编辑面。
            className="w-full"
            addMenu={
              <VideoAddMenuItems
                acceptsRefs={acceptsRefs}
                canvasCandidates={canvasCandidates}
                onPickSlotSource={railProps.onPickFromCanvas}
                onUpload={() =>
                  acceptsRefs ? openReferenceFilePicker() : openFilePicker(null)
                }
                onLibrary={() =>
                  acceptsRefs
                    ? railProps.onLibrary(VIDEO_RAIL_GROUP_IDS.image)
                    : openLibrary(null)
                }
              />
            }
            inputRef={promptInputRef}
            mentionOptions={mentionOptions}
            slashOptions={recipeSlash.options}
            onSlashSelect={(option) =>
              recipeSlash.pick(option.id)?.compiledPrompt
            }
            renderValue={renderPromptValue}
            chips={[paramsChip, modelControls, modelChip].filter(Boolean)}
            // chip 与发送钮之间那颗声音开关（画板「画布提示词栏 · 结果」）。
            // ⛔ 不当第三颗 chip：出不出声是这一枪的开关，不是规格。
            {...(audioToggle ? { trailing: audioToggle } : {})}
          />
        )}
      </NodePromptDock>

      {/* 隐藏的 file input 与素材库对话框都住在编排件里（`use-video-composer`）。 */}
      {overlays}

      <AnimatePresence>
        {expanded ? (
          <VideoNodeFrame
            key="frame"
            open
            origin={cardRef}
            onClose={() => canvas.onToggleExpanded(id)}
            nodeId={id}
            title={displayName}
            // 方向 A：模型只在底部停靠栏的 chip 里出现一次，顶栏读数不再写它。
            headline={frameHeadline}
            url={videoData.url}
            posterUrl={posterUrl}
            onExtractFrame={(video) => void runExtract(video.currentTime)}
            extracting={frames.grabbing !== null}
            onDownload={() =>
              videoData.url && triggerNodeV4Download(videoData.url)
            }
            failureMessage={failureMessage}
            body={draft}
            onSave={(body) => {
              if (body !== currentPrompt) canvas.onSetPrompt(id, body)
            }}
            onRegenerate={submitAsNewCard}
            regenerateDisabled={generating || draft.trim().length === 0}
            onUpload={() => openFilePicker(null)}
            onLibrary={() => openLibrary(null)}
            footerReadout={tVideo('frame.readout', {
              chars: draft.trim().length,
              slots: railItems.length,
            })}
            refRail={
              acceptsRefs ? (
                <div className="flex min-w-0 max-w-full items-start gap-2">
                  <VideoRefRail {...railProps} expanded />
                  <CharacterMentionRail
                    nodeId={id}
                    mentions={characterMentions}
                    capacity={characterRail.capacity}
                    usedImages={characterRail.usedImages}
                    disabled={generating}
                    expanded
                  />
                </div>
              ) : null
            }
            addMenu={
              acceptsRefs ? (
                <VideoAddMenuItems
                  acceptsRefs
                  canvasCandidates={canvasCandidates}
                  onPickSlotSource={railProps.onPickFromCanvas}
                  onUpload={openReferenceFilePicker}
                  onLibrary={() =>
                    railProps.onLibrary(VIDEO_RAIL_GROUP_IDS.image)
                  }
                />
              ) : undefined
            }
          />
        ) : null}
      </AnimatePresence>

      <AnimatePresence>
        {quickLook && videoData.url ? (
          <QuickLook
            key="quick-look"
            open
            origin={cardRef}
            onClose={() => setQuickLook(false)}
            ariaLabel={displayName}
            {...(versions.length > 1
              ? {
                  versionCount: versions.length,
                  versionIndex,
                  onVersionChange: selectVersion,
                }
              : {})}
            readout={[
              durationSeconds > 0 ? formatVideoSeconds(durationSeconds) : null,
              videoData.params?.resolution,
              modelLabel,
            ]
              .filter(Boolean)
              .join(' · ')}
            onDownload={() => triggerNodeV4Download(videoData.url as string)}
          >
            <VideoPlayer
              url={videoData.url}
              {...(posterUrl ? { posterUrl } : {})}
              title={displayName}
              className="w-175 max-w-full"
            />
          </QuickLook>
        ) : null}
      </AnimatePresence>

      <AnimatePresence>
        {menu ? (
          <NodeV4ContextMenu
            key="menu"
            node={node}
            x={menu.x}
            y={menu.y}
            {...(videoData.url ? { mediaUrl: videoData.url } : {})}
            onClose={() => setMenu(null)}
          />
        ) : null}
      </AnimatePresence>
      {/* 本卡是「重生成」长出来的那张：一挂上就亮出来，并用旧卡那一枪的模型自己发。 */}
      <RetakeAutostartTrigger
        nodeId={id}
        onStart={(payload) => {
          revealRetakeCard(canvas, id)
          void submitPrompt(payload.model ? { model: payload.model } : {})
        }}
      />
    </div>
  )
}
