'use client'

import { useState, type ReactNode } from 'react'
import Image from 'next/image'
import { useTranslations } from 'next-intl'

import { ASSISTANT_PERSONA_DEFAULTS } from '@/constants/assistant-persona'
import {
  AssistantAvatarGlyph,
  assistantGlyphLetterName,
  timelineInitials,
} from '@/features/assistant/components/operator/AssistantAvatarGlyph'
import {
  Command,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from '@/components/ui/command'
import {
  ResponsivePopover,
  ResponsivePopoverContent,
  ResponsivePopoverTrigger,
} from '@/components/ui/responsive-popover'
import { useAssistantPersona } from '@/hooks/use-assistant-persona'
import { useChatCharacters } from '@/hooks/use-chat-characters'
import { usePersonaSwitch } from '@/hooks/use-chat-persona'
import { useStudioOperatorActions } from '@/features/assistant/hooks/use-studio-operator-actions'
import { useStudioOperatorSelector } from '@/hooks/use-studio-operator-store'
import { cn } from '@/lib/utils'

/** 角色超过这么多才在列表顶上出搜索。 */
const SEARCH_THRESHOLD = 8

/** 菜单里每一行的 cmdk `value`：行和「打开停在谁」用同一份。 */
const ASSISTANT_ROW_VALUE = '__assistant'
const characterRowValue = (character: { id: string; name: string }) =>
  `${character.name} ${character.id}`

/** 平圆灰底（ui-spec ㉗）：有图铺图，没图写首字；助手没传图用默认那一款。 */
export function AvatarDisc({
  url,
  name,
  assistantPreset,
}: {
  url: string | null | undefined
  name: string
  /** 给了 = 这是助手那一颗（没图时画助手的图标而不是首字）。 */
  assistantPreset?: string | null
}) {
  return (
    <span className="grid size-full place-items-center overflow-hidden rounded-full bg-muted text-2xs font-semibold text-foreground">
      {url ? (
        <Image
          src={url}
          alt=""
          width={64}
          height={64}
          unoptimized
          loading="eager"
          decoding="sync"
          // 立绘的脸在上半截：从顶上裁，⛔ 居中裁掉头。
          className="size-full object-cover object-top"
        />
      ) : assistantPreset !== undefined ? (
        <AssistantAvatarGlyph
          presetId={assistantPreset ?? ASSISTANT_PERSONA_DEFAULTS.avatarPreset}
        />
      ) : (
        timelineInitials(name)
      )}
    </span>
  )
}

/**
 * 此刻陪你的那一位的头像 = 全局助手（用户 10-25：头像菜单点谁，助手就是谁）。
 * 正看着以前的聊天（只读）时画那个角色。
 */
export function StudioOperatorCurrentAvatar() {
  const chatCharacter = useStudioOperatorSelector(
    (state) => state.chatCharacter,
  )
  const { persona } = useAssistantPersona()
  const characters = useChatCharacters(chatCharacter !== null)
  const assistantName = persona.name ?? ''
  const chat = chatCharacter
    ? characters.characters.find(
        (item) => item.character.id === chatCharacter.id,
      )
    : undefined
  // 没图的角色：画她的首字母（⛔ 退成品牌图标，见 `assistantGlyphLetterName`）。
  const letterName = assistantGlyphLetterName(persona)
  const disc = chatCharacter ? (
    <AvatarDisc url={chat?.avatarUrl} name={chatCharacter.name} />
  ) : letterName ? (
    <AvatarDisc url={null} name={letterName} />
  ) : (
    <AvatarDisc
      url={persona.avatarUrl}
      name={assistantName}
      assistantPreset={persona.avatarPreset ?? null}
    />
  )
  return <span className="block size-full">{disc}</span>
}

interface StudioOperatorAvatarSwitcherProps {
  /** 头像 + 名字 ▾（触发键）：对话头那一颗。 */
  children: ReactNode
}

/**
 * 换助手人设（用户 10-25 定 A）：点头像弹一个菜单 —— 第一行默认助手，下面一行一个角色（头像 + 名字，
 * 角色多了顶上出搜索）。点谁 = 全局助手换成谁（头像 + 名字 + 口吻，`withAssistantCharacter`，角色页
 * 「设为助手人设」同一份），对话不断、工具照旧；没开台时她就用自己的口吻聊天（②c）。现在是谁，头像套一圈。
 */
export function StudioOperatorAvatarSwitcher({
  children,
}: StudioOperatorAvatarSwitcherProps) {
  const t = useTranslations('StudioOperator')
  const [open, setOpen] = useState(false)
  const { persona } = useAssistantPersona()
  const characters = useChatCharacters(open)
  const chatCharacter = useStudioOperatorSelector(
    (state) => state.chatCharacter,
  )
  const operatorActions = useStudioOperatorActions()
  const personaSwitch = usePersonaSwitch()
  const currentId = persona.character?.id ?? null

  const pick = (characterCardId: string | null) => {
    // 正看着以前的聊天（只读）→ 开一段新的对话。
    if (chatCharacter) operatorActions?.newThread()
    setOpen(false)
    if (characterCardId === currentId) return
    void personaSwitch.switchTo(characterCardId)
  }

  // 角色多了（10-25 截图 13 个）才出搜索；少的时候一眼就看完。
  const searchable = characters.characters.length > SEARCH_THRESHOLD

  return (
    <ResponsivePopover open={open} onOpenChange={setOpen}>
      <ResponsivePopoverTrigger asChild>{children}</ResponsivePopoverTrigger>
      <ResponsivePopoverContent
        label={t('mode.pickCharacter')}
        side="bottom"
        align="start"
        sideOffset={8}
        className="w-60 p-0"
        mobileClassName="px-2"
      >
        <Command
          // 打开就停在现在这一位那一行（cmdk 默认停第一行，和头像上那一圈各指一个）。
          // 角色名单晚一拍才到，所以按 persona 自己拼，⛔ 等名单。
          defaultValue={
            persona.character
              ? characterRowValue(persona.character)
              : ASSISTANT_ROW_VALUE
          }
          aria-label={t('mode.pickCharacter')}
          data-testid="operator-avatar-switcher"
          className="max-h-96 md:max-h-(--radix-popover-content-available-height)"
        >
          <CommandList className="max-h-none flex-1 p-1.5">
            <PickItem
              value={ASSISTANT_ROW_VALUE}
              label={t('mode.defaultAssistant')}
              current={currentId === null}
              onSelect={() => pick(null)}
              testId="operator-avatar-switch-assistant"
            >
              <AvatarDisc
                url={currentId === null ? persona.avatarUrl : null}
                name={t('mode.defaultAssistant')}
                assistantPreset={
                  currentId === null ? (persona.avatarPreset ?? null) : null
                }
              />
            </PickItem>
            {characters.characters.length > 0 ? (
              <CommandSeparator className="mx-0 my-1.5" />
            ) : null}
            {searchable ? (
              <CommandInput placeholder={t('mode.searchCharacter')} />
            ) : null}
            {characters.characters.map((chat) => (
              <PickItem
                key={chat.character.id}
                value={characterRowValue(chat.character)}
                label={chat.character.name}
                current={currentId === chat.character.id}
                onSelect={() => pick(chat.character.id)}
              >
                <AvatarDisc url={chat.avatarUrl} name={chat.character.name} />
              </PickItem>
            ))}
          </CommandList>
        </Command>
      </ResponsivePopoverContent>
    </ResponsivePopover>
  )
}

/** 菜单一行（ui-spec §9 菜单）：头像 32 + 名字；现在是谁，头像套一圈（㉗）。 */
function PickItem({
  value,
  label,
  current,
  onSelect,
  testId,
  children,
}: {
  value: string
  label: string
  current: boolean
  onSelect: () => void
  testId?: string
  children: ReactNode
}) {
  return (
    <CommandItem
      value={value}
      keywords={[label]}
      aria-current={current ? 'true' : undefined}
      data-testid={testId}
      onSelect={onSelect}
      className="h-10 px-1.5 coarse:h-11"
    >
      <span
        className={cn(
          'size-8 shrink-0 rounded-full',
          current && 'ring-2 ring-foreground ring-offset-2 ring-offset-popover',
        )}
      >
        {children}
      </span>
      <span className="min-w-0 truncate">{label}</span>
    </CommandItem>
  )
}
