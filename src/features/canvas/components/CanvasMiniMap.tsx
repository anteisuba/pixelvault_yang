'use client'

import { useState } from 'react'
import { Map, ChevronDown } from '@/components/icons'

import { MiniMap } from '@xyflow/react'
import { motion, useReducedMotion } from 'motion/react'
import { useTranslations } from 'next-intl'
import { motionTransition } from '@/constants/motion'
import { studioShellPullAnchorProps } from '@/constants/studio-shell'
import { cn } from '@/lib/utils'

import { IconTooltip } from './IconTooltip'

/**
 * 画布右下的小地图（S7 §7：**常显可收**）。
 *
 * ⛔ 不再按「图上没有节点」隐藏：空项目里它一样在那儿，收放是用户自己的开关。
 * 藏起来的那一版让「小地图去哪了」变成一个要靠猜的问题 —— 一个会自己消失的
 * 控件，用户第二次找不到它时不会想到是因为画布空了。
 */
export function CanvasMiniMap({
  hidden = false,
}: {
  readonly hidden?: boolean
}) {
  const t = useTranslations('StudioNode')
  const tShell = useTranslations('StudioNode.shell.minimap')
  const [expanded, setExpanded] = useState(true)
  const reduceMotion = useReducedMotion()

  return (
    <motion.div
      animate={{ opacity: hidden ? 0 : 1 }}
      transition={motionTransition('base', reduceMotion)}
      inert={hidden}
      aria-hidden={hidden}
      // 靠右块：外壳「拉」时叠补偿平移（这一层只动 opacity，没有自己的 transform）。
      {...studioShellPullAnchorProps('end')}
      className={
        hidden
          ? 'pointer-events-none absolute right-4 bottom-18 @5xl:bottom-4'
          : 'pointer-events-auto absolute right-4 bottom-18 @5xl:bottom-4'
      }
    >
      <IconTooltip label={expanded ? tShell('collapse') : tShell('expand')}>
        <button
          type="button"
          aria-label={expanded ? tShell('collapse') : tShell('expand')}
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
          className={cn(
            'touch-target flex items-center justify-center rounded-full text-node-foreground canvas-glass hover:tint-hover focus-visible:shadow-focus focus-visible:outline-none',
            expanded
              ? 'absolute right-1 top-1 z-10 size-7'
              : 'h-8 gap-1 px-2.5',
          )}
        >
          {!expanded ? <Map className="size-4" aria-hidden /> : null}
          <ChevronDown
            className={expanded ? 'size-3' : 'size-3 rotate-180'}
            aria-hidden
          />
        </button>
      </IconTooltip>
      {expanded ? (
        <MiniMap
          ariaLabel={t('minimapTitle')}
          position="bottom-left"
          pannable
          zoomable
          nodeColor="var(--canvas-stroke-bold)"
          nodeStrokeColor="var(--canvas-ink-subtle)"
          nodeStrokeWidth={1.5}
          maskColor="color-mix(in oklab, var(--canvas-bg) 72%, transparent)"
          maskStrokeColor="var(--canvas-accent)"
          bgColor="transparent"
          style={{
            border: 0,
            borderRadius:
              'calc((var(--radius-node-bar) + var(--radius-node-thumb)) / 2)',
            boxShadow: 'var(--shadow-node-chrome)',
            // 小地图是外壳浮层：毛玻璃照挂（owner 2026-10-08 画布换皮，v2 §1 第 12 条）。
          }}
          className="canvas-glass pointer-events-auto !relative !bottom-auto !left-auto !m-0 !h-32 !w-48.5 cursor-grab overflow-hidden active:cursor-grabbing"
        />
      ) : null}
    </motion.div>
  )
}
