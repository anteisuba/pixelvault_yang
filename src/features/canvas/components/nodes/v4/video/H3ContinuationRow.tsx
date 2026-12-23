'use client'

import { useTranslations } from 'next-intl'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import { NODE_ASSISTANT_OP_V4_IDS as ids } from '@/constants/node-assistant-ops'
import { NODE_SLOT_IDS } from '@/constants/node-slots'
import {
  NODE_MEDIA_KIND_IDS,
  NODE_V4_IMAGE_SUBTYPE_IDS,
} from '@/constants/node-types'
import { useVideoReferenceSlots } from '@/features/canvas/hooks/use-video-reference-slots'
import {
  findH3ContinuationSource,
  type H3Continuation,
} from '@/lib/node-h3-continuation'

import { useNodeV4Canvas } from '../NodeV4Context'
import { VIDEO_CONTINUE_REFS } from './use-video-continue'

export function H3ContinuationRow({
  id,
  pin,
  locked,
  disabled,
}: {
  id: string
  pin: H3Continuation
  locked: boolean
  disabled: boolean
}) {
  const canvas = useNodeV4Canvas()
  const t = useTranslations('StudioNode.v4.video')
  const frames = useVideoReferenceSlots()
  const source = findH3ContinuationSource(canvas.nodes, pin)
  const clear = {
    op: ids.setParams,
    target: id,
    params: { h3Continuation: undefined },
  } as const

  const switchToFrame = async () => {
    if (!source) {
      await canvas.onApplyOp(clear)
      return
    }
    const tail = await frames.captureLastFrame(source.url, source.name)
    if (!tail.ok) {
      toast.error(t('h3MissingTail'))
      return
    }
    // 截图上传期间可能发生撤销、换卡或开始生成。
    const current = canvas
      .readGraph()
      .nodes.find((node) => node.id === id)?.data
    if (
      current?.kind !== NODE_MEDIA_KIND_IDS.video ||
      current.mediaJobId ||
      current.params?.h3Continuation?.generationId !== pin.generationId
    )
      return
    const image = {
      kind: NODE_MEDIA_KIND_IDS.image,
      subtype: NODE_V4_IMAGE_SUBTYPE_IDS.shot,
    }
    const [position] = canvas.onPlaceBeside(id, [image], 'left') ?? []
    const ref = VIDEO_CONTINUE_REFS.tail
    await canvas.onApplyBatch(
      [
        {
          op: ids.addNode,
          ...image,
          ref,
          name: t('tailFrameName', { name: source.name }),
          ...(position ? { position } : {}),
        },
        {
          op: ids.connect,
          source: ref,
          target: id,
          slot: NODE_SLOT_IDS.firstFrame,
        },
        clear,
      ],
      [{ url: tail.url }],
    )
  }

  return (
    <div className="flex flex-wrap items-center gap-x-2 px-1 text-2xs text-muted-foreground">
      <span>
        {locked ? t('h3Locked') : source ? t('h3Fallback') : t('h3MissingTail')}
      </span>
      {source ? (
        <Button
          type="button"
          variant="ghost"
          size="xs"
          onClick={() => canvas.onFocusNode(pin.sourceNodeId)}
        >
          <span className="max-w-32 truncate">{source.name}</span>
        </Button>
      ) : null}
      <Button
        type="button"
        variant="link"
        size="xs"
        className="px-0 underline underline-offset-2"
        disabled={disabled || !!frames.grabbing}
        onClick={() => void switchToFrame()}
      >
        {source ? t('h3UseTail') : t('h3Unlink')}
      </Button>
    </div>
  )
}
