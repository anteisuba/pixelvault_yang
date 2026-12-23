'use client'

import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { useTranslations } from 'next-intl'

import { EASE_STANDARD, SHELL_MOTION } from '@/constants/motion'
import { ChevronDown, History } from '@/components/icons'
import { Button } from '@/components/ui/button'
import {
  StudioOperatorAvatarSwitcher,
  StudioOperatorCurrentAvatar,
} from '@/features/assistant'
import { STUDIO_SHELL_AVATAR_ATTR } from '@/components/business/studio/shell/StudioShellAvatarFlight'
import { ShellHistoryMenu } from '@/components/business/studio/shell/ShellHistoryMenu'
import { useChatPersona } from '@/hooks/use-chat-persona'
import { useStudioOperatorSelector } from '@/hooks/use-studio-operator-store'

/**
 * 对话头最左那颗「记录」（owner 11-04：首页、台上、手机同一颗）：点开 = 搜索 +「＋ 新对话」+
 * 最近十几段 +「全部对话记录」。⛔ 框里摊一列（`StudioShellHistoryColumn` 已删）。
 */
export function StudioShellHistoryKey() {
  const t = useTranslations('StudioShell')

  return (
    <ShellHistoryMenu testId="studio-shell-work-history">
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label={t('history')}
        data-testid="studio-shell-history"
        className="data-[state=open]:tint-hover"
      >
        <History className="size-4.5" />
      </Button>
    </ShellHistoryMenu>
  )
}

/**
 * 头像 + 名字 ▾（对话头，用户 10-26 定稿 v5）：点开换人（`StudioOperatorAvatarSwitcher`）。
 * 正看着以前的聊天（只读）时写那个角色的名字，和头像同一个判据。
 */
const PERSONA_SWAP_HIDDEN = {
  opacity: 0,
  scale: SHELL_MOTION.personaSwapScale,
  filter: `blur(${SHELL_MOTION.personaSwapBlurPx}px)`,
}
const PERSONA_SWAP_SHOWN = { opacity: 1, scale: 1, filter: 'blur(0px)' }
const PERSONA_SWAP_TRANSITION = {
  duration: SHELL_MOTION.personaSwapS,
  ease: EASE_STANDARD,
}

export function StudioShellPersonaKey() {
  const t = useTranslations('StudioShell')
  const chatPersona = useChatPersona()
  const chatCharacter = useStudioOperatorSelector(
    (state) => state.chatCharacter,
  )
  const name = chatCharacter?.name ?? chatPersona.name
  const reduceMotion = useReducedMotion()

  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <StudioOperatorAvatarSwitcher>
        <button
          type="button"
          aria-label={t('switchPersona', { name })}
          data-testid="studio-shell-persona"
          className="group/persona touch-target-y relative flex h-9 min-w-0 shrink items-center gap-2 rounded-full py-0 pr-2 pl-0.5 text-foreground transition-colors duration-fast ease-standard hover:tint-hover focus-visible:outline-none focus-visible:shadow-focus data-[state=open]:tint-hover motion-reduce:transition-none max-md:h-6 max-md:gap-1.5 max-md:bg-transparent max-md:px-1.5 max-md:shadow-none"
        >
          <AnimatePresence mode="popLayout" initial={false}>
            <motion.span
              // 按名字换：换人时名字先到（乐观更新），卡 id 晚一拍，按 id 会先硬换名字、过一会儿再闪一次。
              key={name}
              className="flex min-w-0 items-center gap-1.5 md:gap-2"
              initial={reduceMotion ? false : PERSONA_SWAP_HIDDEN}
              animate={PERSONA_SWAP_SHOWN}
              exit={reduceMotion ? undefined : PERSONA_SWAP_HIDDEN}
              transition={PERSONA_SWAP_TRANSITION}
            >
              <span
                {...{ [STUDIO_SHELL_AVATAR_ATTR]: 'header' }}
                className="size-5 shrink-0 rounded-full md:size-8"
              >
                <StudioOperatorCurrentAvatar />
              </span>
              <span className="min-w-0 truncate text-md font-semibold">
                {name}
              </span>
            </motion.span>
          </AnimatePresence>
          <ChevronDown
            aria-hidden
            className="size-3.5 shrink-0 text-muted-foreground transition-transform duration-base ease-standard group-data-[state=open]/persona:rotate-180 motion-reduce:transition-none"
          />
        </button>
      </StudioOperatorAvatarSwitcher>
    </span>
  )
}
