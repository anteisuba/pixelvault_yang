'use client'

/**
 * 画布整镜优先续接 H3 的潜变量。普通视频和剪辑台按出点截末帧。
 *
 * 一批 op = 一个撤销；⛔ 不自动生成（花积分的那一下永远是用户按）。`then` 是跟在这一批
 * 后面、同一个撤销里的 op（剪辑台：在这一段后面插一段占位），新视频卡在批内叫
 * `VIDEO_CONTINUE_REFS.shot`。
 */

import { useTranslations } from 'next-intl'
import { toast } from 'sonner'

import { NODE_ASSISTANT_OP_V4_IDS } from '@/constants/node-assistant-ops'
import { NODE_SLOT_IDS } from '@/constants/node-slots'
import {
  NODE_MEDIA_KIND_IDS,
  NODE_V4_IMAGE_SUBTYPE_IDS,
  NODE_V4_VIDEO_SUBTYPE_IDS,
} from '@/constants/node-types'
import type { UseVideoReferenceSlotsValue } from '@/features/canvas/hooks/use-video-reference-slots'
import { planH3Continuation } from '@/lib/node-h3-continuation'
import type { NodeAssistantOpV4 } from '@/types/node-assistant-ops'
import type { NodeV4VideoData } from '@/types/node-workflow'

import { useNodeV4Canvas } from '../NodeV4Context'
import { videoContinueSourceHandle } from './video-node-model'

/** 这一批里的两个别名（只在这一批之内有效）。 */
export const VIDEO_CONTINUE_REFS = { tail: 'tail', shot: 'shot' } as const

export interface VideoContinueInput {
  readonly nodeId: string
  readonly source?: NodeV4VideoData
  readonly subtype: NodeV4VideoData['subtype']
  /** 截末帧的那一版的地址（剪辑台：段在用的那一版）。 */
  readonly url: string
  readonly displayName: string
  /** 截到这一秒为止（剪辑台：段的出点）。缺席 = 整版片尾。 */
  readonly untilSec?: number
  readonly then?: readonly NodeAssistantOpV4[]
}

export function useVideoContinue(
  frames: Pick<UseVideoReferenceSlotsValue, 'captureLastFrame'>,
): (input: VideoContinueInput) => Promise<{ readonly shotId: string } | null> {
  const tVideo = useTranslations('StudioNode.v4.video')
  const tCapture = useTranslations('VideoAnalysis')
  const canvas = useNodeV4Canvas()

  return async (input) => {
    const h3 =
      input.source && input.untilSec === undefined
        ? planH3Continuation(input.nodeId, input.source)
        : null
    const shot = {
      kind: NODE_MEDIA_KIND_IDS.video,
      subtype: NODE_V4_VIDEO_SUBTYPE_IDS.shot,
    }
    const ids = NODE_ASSISTANT_OP_V4_IDS
    const target = VIDEO_CONTINUE_REFS.shot
    const inherit: NodeAssistantOpV4[] = []
    if (h3) {
      if (
        !canvas.modelOptionsByKind.video?.some(
          (option) => option.modelId === h3.modelId,
        )
      ) {
        toast.error(tVideo('h3Unavailable'))
        return null
      }
      inherit.push(
        { op: ids.setModel, target, modelId: h3.modelId },
        { op: ids.setParams, target, params: h3.params },
      )
      if (h3.params.h3Continuation) {
        const [position] = canvas.onPlaceBeside(input.nodeId, [shot]) ?? []
        const outcome = await canvas.onApplyBatch([
          {
            op: ids.addNode,
            ...shot,
            ref: target,
            ...(position ? { position } : {}),
          },
          ...inherit,
          ...(input.then ?? []),
        ])
        const shotId = outcome?.createdNodeIds[0]
        if (shotId) canvas.onSelectNode?.(shotId)
        return shotId ? { shotId } : null
      }
      toast.info(tVideo('h3Fallback'))
    }
    const grabbed =
      input.untilSec === undefined
        ? await frames.captureLastFrame(input.url, input.displayName)
        : await frames.captureLastFrame(
            input.url,
            input.displayName,
            input.untilSec,
          )
    if (!grabbed.ok) {
      toast.error(tCapture(`captureReason.${grabbed.reasonKey}` as never))
      return null
    }
    const [tailAt, shotAt] =
      canvas.onPlaceBeside(input.nodeId, [
        {
          kind: NODE_MEDIA_KIND_IDS.image,
          subtype: NODE_V4_IMAGE_SUBTYPE_IDS.shot,
        },
        shot,
      ]) ?? []
    const outcome = await canvas.onApplyBatch(
      [
        {
          op: NODE_ASSISTANT_OP_V4_IDS.addNode,
          kind: NODE_MEDIA_KIND_IDS.image,
          subtype: NODE_V4_IMAGE_SUBTYPE_IDS.shot,
          ref: VIDEO_CONTINUE_REFS.tail,
          name: tVideo('tailFrameName', { name: input.displayName }),
          ...(tailAt ? { position: tailAt } : {}),
        },
        {
          op: NODE_ASSISTANT_OP_V4_IDS.addNode,
          ...shot,
          ref: VIDEO_CONTINUE_REFS.shot,
          ...(shotAt ? { position: shotAt } : {}),
        },
        ...inherit,
        {
          op: NODE_ASSISTANT_OP_V4_IDS.connect,
          source: VIDEO_CONTINUE_REFS.tail,
          target: VIDEO_CONTINUE_REFS.shot,
          slot: NODE_SLOT_IDS.firstFrame,
        },
        // H3 不接受参考视频。把来源接到参考槽会多发一条 videoUrl。
        ...(h3
          ? []
          : [
              {
                op: NODE_ASSISTANT_OP_V4_IDS.connect,
                source: input.nodeId,
                sourceHandle: videoContinueSourceHandle(input.subtype),
                target: VIDEO_CONTINUE_REFS.shot,
                slot: NODE_SLOT_IDS.reference,
              } as const,
            ]),
        ...(input.then ?? []),
      ],
      [{ url: grabbed.url }],
    )
    const [, shotId] = outcome?.createdNodeIds ?? []
    return shotId ? { shotId } : null
  }
}
