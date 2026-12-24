'use client'

/**
 * 手机端**节点抽屉**（node-canvas-v2 §7.x，画板 `MobileCanvas.dc.html` 方向 A）。
 *
 * 拖手柄 · 半屏 / 全屏两档 · 顶行「名字 + 版本读数」，底下就是这一类卡**桌面提示
 * 词栏的内容**：参考轨 / 提示词 / 参数 chip / 模型 chip / 生成键。
 *
 * ── 一条纪律 ────────────────────────────────────────────────────────────
 * **不复制桌面的编排逻辑**：视频走 `useVideoComposer`（与桌面卡同一份），图片 /
 * 音频走 `useNodeGenerateDraft` + `NodeModelChip`，文本直接摆 `TextAssistantBar`。
 * 参数弹层与模型弹层在触屏紧凑态由 `ResponsivePopover` 自动变成 sheet ——
 * ⛔ 这里不写第二条手机分支。
 */

import { useState } from 'react'
import { AnimatePresence } from 'motion/react'
import { useTranslations } from 'next-intl'
import { Drawer as DrawerPrimitive } from 'vaul'

import { supportsSearchGrounding } from '@/constants/models'
import { formatUnitPriceAmount } from '@/constants/models/unit-prices'
import { NODE_MEDIA_KIND_IDS } from '@/constants/node-types'
import { NODE_MOBILE_RAIL } from '@/constants/node-studio'
import { AI_ADAPTER_TYPES } from '@/constants/providers'
import { chooseVoiceOps, renameForVoiceOps } from '@/lib/audio-node-name'
import {
  collectCanvasImageReferenceNodes,
  countCanvasNovelAiCardPreciseRefs,
  resolveCanvasNovelAiReferences,
} from '@/lib/canvas-novelai'
import { imageSubmitCount } from '@/lib/image-prompt-templates'
import { formatShotDisplayName } from '@/lib/node-display-name'
import { readOutputIndex, readOutputVersions } from '@/lib/node-output-versions'
import { hasPendingMediaJob } from '@/lib/node-media-patch'
import { useUnitPriceText } from '@/hooks/use-unit-price-text'
import type {
  NodeV4,
  NodeV4AudioData,
  NodeV4ImageData,
  NodeV4TextData,
  NodeV4VideoData,
  NodeWorkflowModelSelection,
} from '@/types/node-workflow'

import { AudioVoiceChip } from '../nodes/v4/audio/AudioVoiceChip'
import {
  NodeModelChip,
  NodePromptBar,
  VersionDots,
  useNodeGenerateDraft,
} from '../nodes/v4/chrome'
import {
  VoiceLibraryPanel,
  type VoiceLibraryClip,
} from '../voice-library/VoiceLibraryPanel'
import { CharacterMentionRail } from '../nodes/v4/character/CharacterMentionRail'
import { ImageAdvancedChip } from '../nodes/v4/image/ImageAdvancedChip'
import { ImageFrameChip } from '../nodes/v4/image/ImageFrameChip'
import {
  ImageNovelAiChip,
  buildImageRailNovelAiModes,
} from '../nodes/v4/image/ImageNovelAiChip'
import { ImageSearchGroundingMenuItem } from '../nodes/v4/image/ImageNodeMenus'
import {
  imageCostEstimate,
  imageNodeAcceptsReferences,
} from '../nodes/v4/image/image-node-model'
import { ImageRefRail } from '../nodes/v4/image/ImageRefRail'
import { useImagePromptMentions } from '../nodes/v4/image/use-image-prompt-mentions'
import { useImageRefBinding } from '../nodes/v4/image/use-image-ref-binding'
import { TextAssistantBar } from '../nodes/v4/text/TextAssistantBar'
import { useNodeV4Canvas } from '../nodes/v4/NodeV4Context'
import { useVideoComposer } from '../nodes/v4/video/use-video-composer'
import { VideoRefRail } from '../nodes/v4/video/VideoRefRail'
import { NODE_ASSISTANT_OP_V4_IDS } from '@/constants/node-assistant-ops'
import { NODE_STUDIO_IMAGE_OUTPUT_SOURCE_IDS } from '@/constants/node-studio'
import { SearchGroundingRail } from '@/components/business/studio-shared/search-grounding/SearchGroundingRail'
import { SearchGroundingSlot } from '@/components/business/studio-shared/search-grounding/SearchGroundingSlot'
import { Textarea } from '@/components/ui/textarea'
import { useNodeSearchGrounding } from '@/features/canvas/hooks/use-node-search-grounding'
import { isShotNode } from './mobile-rail-model'

export interface MobileNodeSheetProps {
  /** `null` = 收起。 */
  readonly node: NodeV4 | null
  onClose(): void
}

function VideoSheetBody({ node }: { readonly node: NodeV4 }) {
  const t = useTranslations('StudioNode.v4')
  const tVideo = useTranslations('StudioNode.v4.video')
  const data = node.data as NodeV4VideoData
  const displayName = isShotNode(node)
    ? formatShotDisplayName(data.label ?? data.name, data.shotNo)
    : data.name

  const composer = useVideoComposer({
    id: node.id,
    videoData: data,
    displayName,
    hideUnitPrice: true,
  })
  const price = useSheetPrice(composer.effectiveModel, composer.costEstimate)

  return (
    <div className="flex flex-col gap-3">
      <SheetHeadline
        name={displayName}
        versionIndex={composer.versionIndex}
        versionCount={composer.versions.length}
        price={price}
      />
      {composer.failureMessage && (
        <p
          role="alert"
          className="rounded-xl border border-status-risk/30 bg-status-risk-surface p-4 text-sm leading-relaxed break-words"
        >
          {t('generateDesk.failed', { reason: composer.failureMessage })}
        </p>
      )}
      {composer.versions.length > 1 ? (
        <VersionDots
          count={composer.versions.length}
          current={Math.min(
            composer.versionIndex,
            composer.versions.length - 1,
          )}
          onSelect={composer.selectVersion}
          ariaLabel={t('chrome.versions')}
          labelOf={(index) =>
            t('chrome.versionOf', {
              index: index + 1,
              total: composer.versions.length,
            })
          }
        />
      ) : null}
      <NodePromptBar
        // 不收参考的卡不摆参考条（与桌面卡同一条判据）。
        leadingRow={
          composer.acceptsRefs ? (
            <div className="flex min-w-0 max-w-full items-start gap-2">
              <VideoRefRail {...composer.railProps} />
              {/* 镜头里 @她：她挂在参考条上，点她从底部升起勾图抽屉（画布用角色 ④ 第 4 片）。 */}
              <CharacterMentionRail
                nodeId={node.id}
                mentions={composer.characterMentions}
                capacity={composer.characterRail.capacity}
                usedImages={composer.characterRail.usedImages}
                disabled={composer.generating}
              />
            </div>
          ) : null
        }
        slotRow={composer.continuationRow}
        value={composer.draft}
        onValueChange={composer.setDraft}
        onSubmit={composer.submitPrompt}
        generating={composer.generating}
        onCancel={composer.cancelGeneration}
        placeholder={tVideo('promptPlaceholder')}
        ariaLabel={tVideo('promptLabel')}
        className="w-full"
        mentionOptions={composer.mentionOptions}
        renderValue={composer.renderPromptValue}
        chips={[
          composer.paramsChip,
          composer.modelControls,
          composer.modelChip,
        ].filter(Boolean)}
      />
      {composer.overlays}
    </div>
  )
}

function ImageSheetBody({ node }: { readonly node: NodeV4 }) {
  const t = useTranslations('StudioNode.v4')
  const tImage = useTranslations('StudioNode.v4.image')
  const tSearch = useTranslations('SearchGrounding')
  const canvas = useNodeV4Canvas()
  const data = node.data as NodeV4ImageData
  // 「先搜再画」跟卡存；手机抽屉里「+」只挂这一项开关（B 定稿）。
  const searchAvailable = Boolean(
    data.model?.modelId && supportsSearchGrounding(data.model.modelId),
  )
  const searchOn = searchAvailable && data.params?.searchGrounding === true
  const searchState = useNodeSearchGrounding(node.id)
  const setSearch = (on: boolean) =>
    canvas.onSetParams(node.id, { ...data.params, searchGrounding: on })
  const draft = useNodeGenerateDraft({
    id: node.id,
    prompt: data.prompt,
    pending: hasPendingMediaJob(data),
    buildMediaPatch: (result) => ({
      url: result.mediaUrl,
      generationId: result.generation.id,
      imageSource: NODE_STUDIO_IMAGE_OUTPUT_SOURCE_IDS.generated,
    }),
  })
  const price = useSheetPrice(
    data.model,
    imageCostEstimate(data.model?.modelId, {
      quality: data.params?.quality,
      count: imageSubmitCount(data.params ?? {}),
      aspectRatio: data.params?.aspectRatio,
      resolution: data.params?.resolution,
    }),
  )
  const versions = readOutputVersions(data)
  const versionIndex = readOutputIndex(data)
  // 参考条与 @ 候选：与桌面图片卡同一份（参考图 · 角色库里的她 · 画布上的图）。
  const acceptsRefs = imageNodeAcceptsReferences(data.subtype)
  const refs = useImageRefBinding({
    id: node.id,
    displayName: data.name,
    model: data.model,
    disabled: hasPendingMediaJob(data),
  })
  const mentions = useImagePromptMentions({
    id: node.id,
    draft: draft.draft,
    setDraft: draft.setDraft,
    imageData: data,
    refs,
    acceptsRefs,
  })
  const isNovelAi = data.model?.adapterType === AI_ADAPTER_TYPES.NOVELAI
  const compiledNovelAiRefs = isNovelAi
    ? resolveCanvasNovelAiReferences({
        sources: collectCanvasImageReferenceNodes(
          node,
          canvas.edges,
          canvas.nodes,
        ),
        refConfig: data.params?.novelAiRefConfig,
        modelId: data.model?.modelId,
      })
    : null
  const novelAiCardPreciseCount = isNovelAi
    ? countCanvasNovelAiCardPreciseRefs(
        mentions.characterMentions,
        data.params?.novelAiCardPreciseRef === true,
        data.model?.modelId,
      )
    : 0
  const novelAiPreciseCount =
    (compiledNovelAiRefs?.preciseCount ?? 0) + novelAiCardPreciseCount
  const hasBaseReferenceImage = isNovelAi
    ? (compiledNovelAiRefs?.baseUrls.length ?? 0) > 0
    : refs.railProps.items.length > 0
  const novelAiRailModes =
    isNovelAi && compiledNovelAiRefs && compiledNovelAiRefs.entries.length > 0
      ? buildImageRailNovelAiModes({
          modelId: data.model?.modelId,
          params: data.params,
          entries: compiledNovelAiRefs.entries,
          onParamsChange: (next) => canvas.onSetParams(node.id, next),
          labels: {
            menuLabel: tImage('novelAi.refs.menuLabel'),
            base: tImage('novelAi.refs.modeBase'),
            precisePrefix: tImage('novelAi.refs.precisePrefix'),
            badgeByKind: {
              character: tImage('novelAi.refs.shortKinds.character'),
              style: tImage('novelAi.refs.shortKinds.style'),
              'character&style': tImage(
                'novelAi.refs.shortKinds.character&style',
              ),
              outfit: tImage('novelAi.refs.shortKinds.outfit'),
            },
            kindLabel: {
              character: tImage('novelAi.refs.kinds.character'),
              style: tImage('novelAi.refs.kinds.style'),
              'character&style': tImage('novelAi.refs.kinds.character&style'),
              outfit: tImage('novelAi.refs.kinds.outfit'),
            },
          },
        })
      : undefined

  return (
    <div className="flex flex-col gap-3">
      <SheetHeadline
        name={data.name}
        versionIndex={versionIndex}
        versionCount={versions.length}
        price={price}
      />
      {versions.length > 1 ? (
        <VersionDots
          count={versions.length}
          current={Math.min(versionIndex, versions.length - 1)}
          onSelect={(index) =>
            void canvas.onApplyOp({
              op: NODE_ASSISTANT_OP_V4_IDS.setOutputVersion,
              target: node.id,
              index,
            })
          }
          ariaLabel={t('chrome.versions')}
          labelOf={(index) =>
            t('chrome.versionOf', { index: index + 1, total: versions.length })
          }
        />
      ) : null}
      {/* 「先搜再画」的资料条：出图当下在抽屉里、提示词栏上方（列表行只有缩略）。 */}
      <SearchGroundingRail state={searchState} layout="strip" />
      <NodePromptBar
        value={draft.draft}
        onValueChange={draft.setDraft}
        onSubmit={draft.submitPrompt}
        generating={draft.generating}
        onCancel={draft.cancel}
        placeholder={tImage('promptPlaceholder')}
        ariaLabel={tImage('promptLabel')}
        className="w-full"
        {...(searchAvailable
          ? {
              addMenu: (
                <ImageSearchGroundingMenuItem
                  checked={searchOn}
                  onChange={setSearch}
                />
              ),
              slotRow: (
                <SearchGroundingSlot
                  open={searchOn}
                  description={tSearch('slotCard')}
                  searching={searchState?.phase === 'searching'}
                  disabled={draft.generating}
                  onTurnOff={() => setSearch(false)}
                />
              ),
            }
          : {})}
        leadingRow={
          acceptsRefs ? (
            <div className="flex min-w-0 max-w-full items-start gap-2">
              <ImageRefRail
                {...refs.railProps}
                novelAiModes={novelAiRailModes}
              />
              <CharacterMentionRail
                nodeId={node.id}
                mentions={mentions.characterMentions}
                capacity={refs.railProps.capacity}
                usedImages={refs.railProps.items.length}
                disabled={draft.generating}
              />
            </div>
          ) : null
        }
        mentionOptions={mentions.mentionOptions}
        renderValue={mentions.renderValue}
        {...(mentions.textareaProps
          ? { textareaProps: mentions.textareaProps }
          : {})}
        chips={[
          <ImageFrameChip
            key="frame"
            aspectRatio={data.params?.aspectRatio}
            modelId={data.model?.modelId}
            model={data.model}
            quality={data.params?.quality}
            resolution={data.params?.resolution}
            count={data.params?.count}
            novelAiWidth={
              typeof data.params?.advanced?.novelAiWidth === 'number'
                ? data.params.advanced.novelAiWidth
                : undefined
            }
            novelAiHeight={
              typeof data.params?.advanced?.novelAiHeight === 'number'
                ? data.params.advanced.novelAiHeight
                : undefined
            }
            steps={
              typeof data.params?.advanced?.steps === 'number'
                ? data.params.advanced.steps
                : undefined
            }
            hasReferenceImage={hasBaseReferenceImage}
            preciseReferenceCount={novelAiPreciseCount}
            disabled={draft.generating}
            onAspectRatioChange={(aspectRatio) => {
              const nextAdvanced = data.params?.advanced
                ? { ...data.params.advanced }
                : undefined
              if (nextAdvanced) {
                delete nextAdvanced.novelAiWidth
                delete nextAdvanced.novelAiHeight
              }
              canvas.onSetParams(node.id, {
                ...data.params,
                aspectRatio,
                ...(nextAdvanced ? { advanced: nextAdvanced } : {}),
              })
            }}
            onResolutionChange={(resolution) =>
              canvas.onSetParams(node.id, { ...data.params, resolution })
            }
            onCountChange={(count) =>
              canvas.onSetParams(node.id, { ...data.params, count })
            }
            onNovelAiDimensionsChange={({ width, height, aspectRatio }) =>
              canvas.onSetParams(node.id, {
                ...data.params,
                aspectRatio,
                advanced: {
                  ...data.params?.advanced,
                  novelAiWidth: width,
                  novelAiHeight: height,
                },
              })
            }
          />,
          ...(isNovelAi
            ? [
                <ImageNovelAiChip
                  key="novelai"
                  model={data.model}
                  params={data.params}
                  refEntries={compiledNovelAiRefs?.entries ?? []}
                  cardMentionCount={mentions.characterMentions.length}
                  cardPreciseCount={novelAiCardPreciseCount}
                  onParamsChange={(next) => canvas.onSetParams(node.id, next)}
                  disabled={draft.generating}
                />,
              ]
            : []),
          <ImageAdvancedChip
            key="advanced"
            model={data.model}
            params={data.params}
            onParamsChange={(next) => canvas.onSetParams(node.id, next)}
            hasReferenceImage={hasBaseReferenceImage}
            disabled={draft.generating}
          />,
          <NodeModelChip
            key="model"
            nodeId={node.id}
            kind={NODE_MEDIA_KIND_IDS.image}
            value={data.model?.optionId ?? null}
            disabled={draft.generating}
            hideUnitPrice
          />,
        ]}
      />
      {acceptsRefs ? refs.overlays : null}
    </div>
  )
}

function AudioSheetBody({ node }: { readonly node: NodeV4 }) {
  const tAudio = useTranslations('StudioNode.v4.audio')
  const canvas = useNodeV4Canvas()
  const data = node.data as NodeV4AudioData
  const [voiceLibrary, setVoiceLibrary] = useState(false)
  const draft = useNodeGenerateDraft({
    id: node.id,
    prompt: data.prompt,
    pending: hasPendingMediaJob(data),
  })
  // 配音按字数计价，字还在写就没有总价：标题行写单价。
  const price = useSheetPrice(data.model, null)
  const versions = readOutputVersions(data)
  const versionIndex = readOutputIndex(data)

  const patchProfile = (patch: NonNullable<NodeV4AudioData['voiceProfile']>) =>
    void canvas.onApplyOp({
      op: NODE_ASSISTANT_OP_V4_IDS.setVoiceProfile,
      target: node.id,
      profile: patch,
    })

  return (
    <div className="flex flex-col gap-3">
      <SheetHeadline
        name={data.name}
        versionIndex={versionIndex}
        versionCount={versions.length}
        price={price}
      />
      <NodePromptBar
        value={draft.draft}
        onValueChange={draft.setDraft}
        onSubmit={draft.submitPrompt}
        generating={draft.generating}
        onCancel={draft.cancel}
        placeholder={tAudio('promptPlaceholder')}
        ariaLabel={tAudio('promptLabel')}
        className="w-full"
        chips={[
          <AudioVoiceChip
            key="voice"
            voiceId={data.voiceProfile?.voiceId}
            voiceName={data.voiceProfile?.voiceName}
            speed={data.voiceProfile?.speed}
            volume={data.voiceProfile?.volume}
            disabled={draft.generating}
            onSelectVoice={(voice) => {
              void canvas.onApplyBatch(
                chooseVoiceOps(
                  node,
                  { voiceId: voice.voiceId, voiceName: voice.name },
                  canvas.nodes,
                ),
              )
              // 库里自带的试听样本**就是**这条音色的产物 —— 有就落进 `url`。
              if (voice.sampleUrl && !data.url) {
                canvas.onSetMedia(node.id, { url: voice.sampleUrl })
              }
            }}
            onSpeedChange={(speed) => patchProfile({ speed })}
            onVolumeChange={(volume) => patchProfile({ volume })}
            onOpenLibrary={() => setVoiceLibrary(true)}
          />,
          <NodeModelChip
            key="model"
            nodeId={node.id}
            kind={NODE_MEDIA_KIND_IDS.audio}
            value={data.model?.optionId ?? null}
            disabled={draft.generating}
            triggerEmptyLabel={tAudio('model.title')}
            hideUnitPrice
          />,
        ]}
      />
      <AnimatePresence>
        {voiceLibrary ? (
          <VoiceLibraryPanel
            key="voice-library"
            open
            onClose={() => setVoiceLibrary(false)}
            onUseClip={(clip) => {
              canvas.onSetMedia(node.id, {
                url: clip.url,
                source: {
                  kind: clip.sourceKind,
                  label: clip.sourceLabel,
                  // 封面跟着这副嗓子走（卡上按 `voiceId` 现查）。
                  ...(clip.voiceId ? { voiceId: clip.voiceId } : {}),
                },
              })
              // 落的是某副嗓子的示例 → 名字跟着它叫（与桌面卡同一条）。
              if (clip.voiceId) {
                const rename = renameForVoiceOps(node, clip.name, canvas.nodes)
                if (rename.length > 0) void canvas.onApplyBatch(rename)
              }
              setVoiceLibrary(false)
            }}
            onSetVoice={(clip: VoiceLibraryClip) => {
              if (!clip.voiceId) return
              // 名字一起记（`voiceName`）：收起的 chip 拉不动整库，没有它就只能
              // 显示那串哈希。
              void canvas.onApplyBatch(
                chooseVoiceOps(
                  node,
                  { voiceId: clip.voiceId, voiceName: clip.name },
                  canvas.nodes,
                ),
              )
              setVoiceLibrary(false)
            }}
          />
        ) : null}
      </AnimatePresence>
    </div>
  )
}

function TextSheetBody({ node }: { readonly node: NodeV4 }) {
  const tText = useTranslations('StudioNode.v4.text')
  const canvas = useNodeV4Canvas()
  const data = node.data as NodeV4TextData
  const [assistDraft, setAssistDraft] = useState('')

  return (
    <div className="flex flex-col gap-3">
      <SheetHeadline name={data.name} versionIndex={0} versionCount={0} />
      {/* 文本卡就是一只文本框：失焦即存（与全屏文档同一条 `onEditText`）。 */}
      <Textarea
        defaultValue={data.body}
        placeholder={tText('empty')}
        aria-label={data.name}
        data-mobile-text-body
        onBlur={(event) => canvas.onEditText(node.id, event.target.value)}
        className="min-h-40 resize-none"
      />
      <TextAssistantBar
        nodeId={node.id}
        draft={assistDraft}
        onDraftChange={setAssistDraft}
      />
    </div>
  )
}

/**
 * 抽屉里的价钱只有一处：标题行右端。底下那一行放不下（型号会和价钱叠在一起），药丸上
 * 就不写了。写得出这一下的总价写总价，写不出（没价目的档、按字数计价）写单价。
 */
function useSheetPrice(
  model: NodeWorkflowModelSelection | undefined,
  total: number | null,
): string | null {
  const tCost = useTranslations('StudioV2')
  const unitPriceText = useUnitPriceText()
  if (total !== null)
    return tCost('costApprox', { amount: formatUnitPriceAmount(total) })
  return model ? unitPriceText(model) : null
}

function SheetHeadline({
  name,
  versionIndex,
  versionCount,
  price = null,
}: {
  readonly name: string
  readonly versionIndex: number
  readonly versionCount: number
  readonly price?: string | null
}) {
  const tRail = useTranslations('StudioNode.mobileRail')
  return (
    <div className="flex items-center gap-2">
      <DrawerPrimitive.Title className="min-w-0 flex-1 truncate text-2sm font-semibold">
        {name}
      </DrawerPrimitive.Title>
      {versionCount > 1 ? (
        <span
          data-mobile-sheet-versions
          className="shrink-0 text-xs tabular-nums text-muted-foreground"
        >
          {tRail('versionReadout', {
            index: Math.min(versionIndex + 1, versionCount),
            total: versionCount,
          })}
        </span>
      ) : null}
      {price ? (
        <span
          data-mobile-sheet-price
          className="shrink-0 font-mono text-2xs tabular-nums text-muted-foreground"
        >
          {price}
        </span>
      ) : null}
    </div>
  )
}

export function MobileNodeSheet({ node, onClose }: MobileNodeSheetProps) {
  const snapPoints = NODE_MOBILE_RAIL.sheetSnapPoints
  const [snap, setSnap] = useState<number | string | null>(
    snapPoints[0] ?? 0.55,
  )

  return (
    <DrawerPrimitive.Root
      open={node !== null}
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
      snapPoints={[...snapPoints]}
      activeSnapPoint={snap}
      setActiveSnapPoint={setSnap}
    >
      <DrawerPrimitive.Portal>
        <DrawerPrimitive.Overlay className="fixed inset-0 z-50 bg-black/30" />
        <DrawerPrimitive.Content
          data-mobile-node-sheet
          className="fixed inset-x-0 bottom-0 z-50 flex flex-col rounded-t-2xl border-t border-border bg-background focus:outline-none"
          // ⚠ 高度写在 style 里而不是 `h-[95svh]`：Tailwind 任意值在本项目是禁用的
          // （Hard Rule 5），写成类名会**静默不生效** —— 抽屉塌成内容高、vaul 的
          // 吸附又按满高平移，结果整块被推到视口下面（2026-09-11 真机实测）。
          style={{
            height: '95svh',
            bottom: 'var(--keyboard-inset, 0px)',
            maxHeight: 'calc(100svh - var(--keyboard-inset, 0px) - 0.75rem)',
          }}
        >
          <div className="mx-auto mt-2 h-1.5 w-12 shrink-0 rounded-full bg-muted-foreground/30" />
          {/* ⚠ 抽屉内滚动**不带动列表**：`overscroll-contain` 把滚到头之后的
              那一下留在抽屉里（触屏上不加它会把身后的镜头带一起拖走）。 */}
          <div
            className="flex-1 overflow-y-auto overscroll-contain px-4 pt-3"
            style={{
              paddingBottom:
                'max(var(--keyboard-safe-area-bottom, 0px), 1.5rem)',
            }}
          >
            {node?.data.kind === NODE_MEDIA_KIND_IDS.video ? (
              <VideoSheetBody key={node.id} node={node} />
            ) : node?.data.kind === NODE_MEDIA_KIND_IDS.image ? (
              <ImageSheetBody key={node.id} node={node} />
            ) : node?.data.kind === NODE_MEDIA_KIND_IDS.audio ? (
              <AudioSheetBody key={node.id} node={node} />
            ) : node?.data.kind === NODE_MEDIA_KIND_IDS.text ? (
              <TextSheetBody key={node.id} node={node} />
            ) : null}
          </div>
        </DrawerPrimitive.Content>
      </DrawerPrimitive.Portal>
    </DrawerPrimitive.Root>
  )
}
