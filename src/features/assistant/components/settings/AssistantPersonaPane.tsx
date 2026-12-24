'use client'

import { useId, useRef, useState } from 'react'
import Image from 'next/image'
import { useTranslations } from 'next-intl'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { ChevronDown, ChevronRight, Plus, Upload } from '@/components/icons'

import {
  ASSISTANT_AVATAR_CHOICE_IDS,
  ASSISTANT_PERSONA_LANGUAGES,
  ASSISTANT_PERSONA_LIMITS,
  ASSISTANT_PERSONA_TONE_IDS,
  ASSISTANT_PERSONA_TONES,
  ASSISTANT_PERSONA_VERBOSITIES,
  EMPTY_ASSISTANT_USER_PROFILE,
  type AssistantAvatarChoice,
  type AssistantPersonaLanguage,
  type AssistantPersonaTone,
  type AssistantPersonaVerbosity,
} from '@/constants/assistant-persona'
import { PROFILE } from '@/constants/config'
import { DURATION, EASE_STANDARD } from '@/constants/motion'
import { ROUTES } from '@/constants/routes'
import { useCharacterCards } from '@/features/cards/hooks'
import type { UseAssistantPersonaAutosaveValue } from '@/hooks/use-assistant-persona'
import { Link } from '@/i18n/navigation'
import { characterCoverUrl } from '@/lib/card-bus'
import { hasPersonaProfile } from '@/lib/character-persona-fields'
import { cn } from '@/lib/utils'
import {
  withAssistantCharacter,
  type AssistantPersonaCharacter,
} from '@/types/assistant-persona'
import { AssistantAvatarGlyph } from '@/features/assistant/components/operator/AssistantAvatarGlyph'
import { getChipZoomMotion } from '@/components/business/studio-shared/primitives/tool-surface'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { LiquidSegmented } from '@/components/ui/liquid-segmented'
import { MENU_ROW_TWO_LINE_CLASS } from '@/components/ui/menu-spec'
import {
  SettingsRow,
  SettingsRows,
  SettingsSection,
  SettingsSwitchRow,
} from '@/components/ui/settings-section'

/**
 * 人设页（助手设置 B，画板「助手设置 B · 全部状态」）。
 *
 * 两块，一屏看完：
 *  ① **身份** —— 头像（点开是一张单选表）· 用角色 · 名字 · 怎么称呼你；
 *  ② **说话方式** —— 三档单选（改了高级才多出「自定义」）· 一句示例 · 就地
 *     展开的「高级」（语气 · 回复长度 · 回复语言 · 下一步建议 · 用我的词）。
 *
 * ⭐ 改了就存（owner 2026-09-26）：点选类控件当场存，输入框失焦 / 回车再存；
 * 存的状态只在右上角那一小行字（`AssistantSaveStatus`），⛔ 没有「保存」键。
 * ⭐ 三档不管语气（owner 2026-09-26）：档位按四格回推，选角色、换语气都不会
 * 让它跳成「自定义」。
 */

type ToneOption = AssistantPersonaTone | 'character'

/** 换头像 / 用角色两张菜单「从按钮长出来」（动效表：与工具行弹层同一种）。 */
const MENU_MOTION = getChipZoomMotion({
  side: 'bottom',
  align: 'start',
  sideOffset: 4,
})

/** 「用角色」下拉里的一行（卡片列表来自角色页那份缓存）。 */
interface CharacterOption {
  id: string
  name: string
  faceUrl: string | null
  hasSpeech: boolean
  hasProfile: boolean
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(new Error('READ_FAILED'))
    reader.readAsDataURL(file)
  })
}

/** 一张脸：有图用图，没有就用与时间线、顶栏相同的默认头像。 */
function PersonaFace({
  url,
  preset,
  className,
}: {
  url: string | null
  preset: string | null
  className?: string
}) {
  return (
    <span
      className={cn(
        'grid shrink-0 place-items-center overflow-hidden rounded-full bg-muted',
        className,
      )}
    >
      {url ? (
        <Image
          src={url}
          alt=""
          width={144}
          height={144}
          unoptimized
          className="size-full object-cover object-top"
        />
      ) : (
        <AssistantAvatarGlyph presetId={preset} className="size-full" />
      )}
    </span>
  )
}

export function AssistantPersonaPane({
  autosave,
}: {
  autosave: UseAssistantPersonaAutosaveValue
}) {
  const t = useTranslations('AssistantSettings')
  const reducedMotion = useReducedMotion()
  const { persona, draft, apply, edit, commit, replace } = autosave
  const { cards } = useCharacterCards()
  const fileInputRef = useRef<HTMLInputElement>(null)
  const roleLabelId = useId()
  const advancedId = useId()
  const [avatarMenuOpen, setAvatarMenuOpen] = useState(false)
  const [avatarError, setAvatarError] = useState<string | null>(null)
  const [advancedOpen, setAdvancedOpen] = useState(false)
  /**
   * 选了「自定义」语气但还没写那一句：先只在界面上亮着，⛔ 不落库 —— 空的
   * 自定义语气服务端会拒，而用户此刻还没来得及写。写完失焦 / 回车才存。
   */
  const [customToneOpen, setCustomToneOpen] = useState(false)
  const [customToneText, setCustomToneText] = useState<string | null>(null)
  /**
   * 展开「高级」时，若那几行整块落在可视区外，就在弹窗 / 页面里平滑滚到第一行
   * 露出来（动效表：不自动收、不一下跳到底）。⚠ 稳定引用：只在展开那一下调一次。
   */
  const advancedRef = useRef<HTMLDivElement>(null)
  const revealAdvanced = () => {
    const node = advancedRef.current
    if (!node) return
    const root = node.closest<HTMLElement>('[data-assistant-settings-scroll]')
    const bottom = root?.getBoundingClientRect().bottom ?? window.innerHeight
    if (node.getBoundingClientRect().top < bottom - 24) return
    node.scrollIntoView({
      block: 'nearest',
      behavior: reducedMotion ? 'auto' : 'smooth',
    })
  }

  const characterOptions: CharacterOption[] = cards.map((card) => ({
    id: card.id,
    name: card.name.slice(0, ASSISTANT_PERSONA_LIMITS.maxNameChars),
    faceUrl: characterCoverUrl(card),
    hasSpeech: Boolean(card.persona?.speech?.trim()),
    hasProfile: hasPersonaProfile(card.persona),
  }))
  /**
   * 正在用的角色：服务端读回来的那份为准；刚在下拉里选、还没落库的那一拍用
   * 列表里那张补上（名字、脸、写没写说话方式立刻就对）。
   */
  const activeCharacter: AssistantPersonaCharacter | null =
    draft.characterCardId
      ? persona.character?.id === draft.characterCardId
        ? persona.character
        : (characterOptions.find(
            (option) => option.id === draft.characterCardId,
          ) ?? null)
      : null
  function faceFor(choice: AssistantAvatarChoice): {
    url: string | null
    preset: string | null
  } {
    if (choice === ASSISTANT_AVATAR_CHOICE_IDS.character) {
      return {
        url: activeCharacter?.faceUrl ?? null,
        preset: draft.avatarPreset,
      }
    }
    if (choice === ASSISTANT_AVATAR_CHOICE_IDS.upload) {
      return { url: persona.uploadedAvatarUrl, preset: draft.avatarPreset }
    }
    return { url: null, preset: choice }
  }
  const currentFace = faceFor(draft.avatarChoice)

  const avatarChoices: AssistantAvatarChoice[] = [
    ...(activeCharacter ? [ASSISTANT_AVATAR_CHOICE_IDS.character] : []),
    ...(persona.uploadedAvatarUrl ? [ASSISTANT_AVATAR_CHOICE_IDS.upload] : []),
    ASSISTANT_AVATAR_CHOICE_IDS.mark,
  ]
  const avatarChoiceLabel = (choice: AssistantAvatarChoice) =>
    choice === ASSISTANT_AVATAR_CHOICE_IDS.character
      ? t('avatar.character', { name: activeCharacter?.name ?? '' })
      : t(`avatar.${choice}`)

  async function handleFile(file: File | undefined) {
    if (!file) return
    setAvatarError(null)
    if (!PROFILE.SUPPORTED_IMAGE_TYPES.includes(file.type)) {
      setAvatarError(t('avatar.unsupported'))
      return
    }
    if (file.size > PROFILE.AVATAR_MAX_SIZE_BYTES) {
      setAvatarError(t('avatar.tooLarge'))
      return
    }
    await autosave.uploadAvatar(await readFileAsDataUrl(file))
  }

  /** 用角色 / 不用角色 —— 与角色页「设为助手人设」同一条（`withAssistantCharacter`）。 */
  function pickCharacter(characterCardId: string | null) {
    if (characterCardId === draft.characterCardId) return
    setCustomToneOpen(false)
    replace(withAssistantCharacter({ ...persona, ...draft }, characterCardId))
  }

  const characterTone =
    activeCharacter !== null &&
    activeCharacter.hasSpeech &&
    draft.toneFromCharacter
  const toneValue: ToneOption = customToneOpen
    ? ASSISTANT_PERSONA_TONE_IDS.custom
    : characterTone
      ? 'character'
      : draft.tone
  const toneLabel = (tone: ToneOption) =>
    tone === 'character'
      ? t('tone.character', { name: activeCharacter?.name ?? '' })
      : t(`tone.${tone}`)
  const toneItems = [
    ...(activeCharacter
      ? [{ value: 'character' as const, label: toneLabel('character') }]
      : []),
    ...ASSISTANT_PERSONA_TONES.map((tone) => ({
      value: tone,
      label: toneLabel(tone),
    })),
  ]

  function pickTone(next: ToneOption) {
    if (next === 'character') {
      setCustomToneOpen(false)
      apply({ toneFromCharacter: true })
      return
    }
    if (next === ASSISTANT_PERSONA_TONE_IDS.custom && !draft.toneCustom) {
      // 还没写那一句：先亮着，写完再存（见 `customToneOpen` 的头注）。
      setCustomToneOpen(true)
      return
    }
    setCustomToneOpen(false)
    apply({ tone: next, toneFromCharacter: false })
  }

  const showCustomTone = toneValue === ASSISTANT_PERSONA_TONE_IDS.custom
  const customToneValue = customToneText ?? draft.toneCustom ?? ''
  function commitCustomTone() {
    const text = customToneValue.trim()
    setCustomToneText(null)
    if (!text) return
    setCustomToneOpen(false)
    if (
      text === draft.toneCustom &&
      draft.tone === ASSISTANT_PERSONA_TONE_IDS.custom &&
      !draft.toneFromCharacter
    ) {
      return
    }
    apply({
      tone: ASSISTANT_PERSONA_TONE_IDS.custom,
      toneCustom: text,
      toneFromCharacter: false,
    })
  }

  const onOff = (value: boolean) =>
    value ? t('advanced.on') : t('advanced.off')
  const advancedSummary = [
    t('advanced.summary.tone', { value: toneLabel(toneValue) }),
    t('advanced.summary.length', { value: t(`length.${draft.verbosity}`) }),
    t('advanced.summary.language', { value: t(`language.${draft.language}`) }),
    t('advanced.summary.nextStep', { value: onOff(draft.nextStepHint) }),
    t('advanced.summary.myWords', { value: onOff(draft.useMyWords) }),
  ].join(' · ')

  const opener =
    toneValue === 'character'
      ? t('preview.opener.character', { name: activeCharacter?.name ?? '' })
      : t(`preview.opener.${toneValue}`)
  const address = draft.addressUserAs?.trim()

  return (
    <div className="flex flex-col gap-5 lg:gap-7 @container">
      {/* ── 身份 ───────────────────────────────────────────────── */}
      <SettingsSection title={t('identity.title')}>
        <div className="flex flex-col gap-4 max-lg:rounded-2xl max-lg:bg-card max-lg:p-4 max-lg:shadow-ring @md:flex-row @md:items-start @md:gap-5">
          <div className="flex items-center gap-4 @md:flex-col @md:gap-2">
            <DropdownMenu
              open={avatarMenuOpen}
              onOpenChange={setAvatarMenuOpen}
            >
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  data-testid="assistant-avatar-button"
                  aria-label={t('identity.changeAvatar')}
                  className="touch-target rounded-full transition-[scale] duration-fast ease-standard hover:tint-hover focus-visible:outline-none focus-visible:shadow-focus active:scale-98 motion-reduce:transition-none"
                >
                  <PersonaFace
                    url={currentFace.url}
                    preset={currentFace.preset}
                    className="size-18 text-2xl"
                  />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="start"
                className={cn('w-60', MENU_MOTION.className)}
                style={MENU_MOTION.style}
              >
                <DropdownMenuRadioGroup
                  value={draft.avatarChoice}
                  onValueChange={(value) =>
                    apply({ avatarChoice: value as AssistantAvatarChoice })
                  }
                >
                  {avatarChoices.map((choice) => {
                    const face = faceFor(choice)
                    return (
                      <DropdownMenuRadioItem
                        key={choice}
                        value={choice}
                        data-testid={`assistant-avatar-choice-${choice}`}
                        className="gap-2.5 coarse:min-h-11"
                      >
                        <PersonaFace
                          url={face.url}
                          preset={face.preset}
                          className="size-6 text-2xs"
                        />
                        {avatarChoiceLabel(choice)}
                      </DropdownMenuRadioItem>
                    )
                  })}
                </DropdownMenuRadioGroup>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  className="gap-2.5 coarse:min-h-11"
                  onSelect={() => fileInputRef.current?.click()}
                >
                  <span className="grid size-6 place-items-center rounded-full border border-dashed border-input text-muted-foreground">
                    <Upload className="size-3" aria-hidden />
                  </span>
                  {t('avatar.uploadNew')}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setAvatarMenuOpen(true)}
              className="px-3 max-lg:bg-muted max-lg:text-foreground"
            >
              {t('identity.changeAvatar')}
            </Button>
            <input
              ref={fileInputRef}
              type="file"
              accept={PROFILE.SUPPORTED_IMAGE_TYPES.join(',')}
              className="hidden"
              onChange={(event) => {
                void handleFile(event.target.files?.[0])
                // 同一张图连传两次也要触发 change —— ⛔ 别忘了清值。
                event.target.value = ''
              }}
            />
          </div>

          <div className="flex min-w-0 flex-1 flex-col gap-3">
            <div className="flex flex-col gap-1.5">
              <span id={roleLabelId} className="text-2sm text-muted-foreground">
                {t('character.label')}
              </span>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    aria-labelledby={roleLabelId}
                    data-testid="assistant-character-select"
                    className="touch-target-y flex h-9 w-full items-center gap-2 rounded-full bg-muted pr-3 pl-2 text-left text-md transition-colors duration-fast ease-standard hover:tint-hover focus-visible:outline-none focus-visible:shadow-focus data-[state=open]:bg-fill-strong md:text-2sm coarse:h-11"
                  >
                    {activeCharacter ? (
                      <>
                        <PersonaFace
                          url={activeCharacter.faceUrl}
                          preset={draft.avatarPreset}
                          className="size-6 text-2xs"
                        />
                        <span className="min-w-0 truncate">
                          {activeCharacter.name}
                        </span>
                      </>
                    ) : (
                      <span className="pl-1 text-muted-foreground">
                        {t('character.none')}
                      </span>
                    )}
                    <ChevronDown
                      className="ml-auto size-3.5 shrink-0 text-muted-foreground"
                      aria-hidden
                    />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  align="start"
                  className={cn(
                    'w-(--radix-dropdown-menu-trigger-width)',
                    MENU_MOTION.className,
                  )}
                  style={MENU_MOTION.style}
                >
                  <DropdownMenuRadioGroup
                    value={draft.characterCardId ?? ''}
                    onValueChange={(value) => pickCharacter(value || null)}
                  >
                    <DropdownMenuRadioItem
                      value=""
                      className="gap-2.5 coarse:min-h-11"
                    >
                      <span
                        className="size-6 shrink-0 rounded-full border border-dashed border-input"
                        aria-hidden
                      />
                      {t('character.none')}
                    </DropdownMenuRadioItem>
                    {characterOptions.map((option) => (
                      <DropdownMenuRadioItem
                        key={option.id}
                        value={option.id}
                        data-testid="assistant-character-option"
                        className={cn(
                          'gap-2.5 coarse:min-h-11',
                          !option.hasSpeech && MENU_ROW_TWO_LINE_CLASS,
                        )}
                      >
                        <PersonaFace
                          url={option.faceUrl}
                          preset={draft.avatarPreset}
                          className="size-6 text-2xs"
                        />
                        <span className="flex min-w-0 flex-col leading-tight">
                          <span className="truncate">{option.name}</span>
                          {option.hasSpeech ? null : (
                            <span className="text-2xs text-muted-foreground">
                              {t('character.noSpeech')}
                            </span>
                          )}
                        </span>
                      </DropdownMenuRadioItem>
                    ))}
                  </DropdownMenuRadioGroup>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    asChild
                    className="gap-2.5 text-muted-foreground coarse:min-h-11"
                  >
                    <Link href={ROUTES.CARDS}>
                      <span className="grid size-6 place-items-center rounded-full border border-dashed border-input">
                        <Plus className="size-3" aria-hidden />
                      </span>
                      {t('character.create')}
                    </Link>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
              {activeCharacter ? (
                <p className="text-2sm text-muted-foreground">
                  {activeCharacter.hasSpeech
                    ? t('character.caption', { name: activeCharacter.name })
                    : t('character.captionNoSpeech', {
                        name: activeCharacter.name,
                      })}
                </p>
              ) : null}
            </div>

            <div className="grid grid-cols-1 gap-3 @sm:grid-cols-2">
              <label className="flex min-w-0 flex-col gap-1.5">
                <span className="text-2sm text-muted-foreground">
                  {t('name.label')}
                </span>
                <Input
                  data-testid="assistant-persona-name"
                  value={draft.name ?? ''}
                  maxLength={ASSISTANT_PERSONA_LIMITS.maxNameChars}
                  placeholder={t('name.placeholder')}
                  onChange={(event) =>
                    edit({
                      name: event.target.value.trim()
                        ? event.target.value
                        : null,
                      nameFromCharacter: false,
                    })
                  }
                  onBlur={commit}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') event.currentTarget.blur()
                  }}
                />
              </label>
              <label className="flex min-w-0 flex-col gap-1.5">
                <span className="text-2sm text-muted-foreground">
                  {t('address.label')}
                </span>
                <Input
                  data-testid="assistant-address-user-as"
                  value={draft.addressUserAs ?? ''}
                  maxLength={ASSISTANT_PERSONA_LIMITS.maxAddressUserAsChars}
                  placeholder={t('address.placeholder')}
                  onChange={(event) =>
                    edit({
                      addressUserAs: event.target.value.trim()
                        ? event.target.value
                        : null,
                    })
                  }
                  onBlur={commit}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') event.currentTarget.blur()
                  }}
                />
              </label>
            </div>
          </div>
        </div>
        {avatarError ? (
          <p role="alert" className="text-2sm text-status-risk">
            {avatarError}
          </p>
        ) : null}
      </SettingsSection>

      {/* ── 说话方式 ─────────────────────────────────────────────── */}
      <SettingsSection title={t('style.title')}>
        <div className="flex flex-col gap-3.5 max-lg:rounded-2xl max-lg:bg-card max-lg:p-4 max-lg:shadow-ring">
          {/* 一句示例（由右栏缩来）：改名、改称呼、换语气、改长度时跟着变。本地模板，⛔ 不调 LLM。 */}
          <div className="flex items-start gap-2.5">
            <PersonaFace
              url={currentFace.url}
              preset={currentFace.preset}
              className="size-6 text-2xs"
            />
            <div
              data-testid="assistant-persona-preview"
              aria-label={t('preview.label')}
              className="flex min-w-0 flex-col gap-1 rounded-2xl rounded-tl-sm bg-muted px-3.5 py-2 text-2sm leading-relaxed"
            >
              <p>
                {address ? t('preview.address', { name: address }) : null}
                {opener}
              </p>
              {draft.nextStepHint ? (
                <p className="text-2sm text-muted-foreground">
                  {t('preview.nextStep')}
                </p>
              ) : null}
            </div>
          </div>

          <button
            type="button"
            data-testid="assistant-advanced-toggle"
            aria-expanded={advancedOpen}
            aria-controls={advancedId}
            onClick={() => setAdvancedOpen((open) => !open)}
            className="touch-target-y -mx-2 flex min-h-9 items-center gap-2 rounded-md px-2 text-left text-2sm text-muted-foreground transition-colors duration-fast ease-standard hover:tint-hover hover:text-foreground focus-visible:outline-none focus-visible:shadow-focus"
          >
            <ChevronRight
              aria-hidden
              className={cn(
                'size-3.5 shrink-0 transition-transform duration-base ease-standard motion-reduce:transition-none',
                advancedOpen && 'rotate-90',
              )}
            />
            <span className="shrink-0 text-foreground">
              {t('advanced.label')}
            </span>
            {advancedOpen ? null : (
              <span className="min-w-0 truncate">{advancedSummary}</span>
            )}
          </button>

          <AnimatePresence initial={false}>
            {advancedOpen ? (
              <motion.div
                key="advanced"
                ref={advancedRef}
                className="grid"
                initial={
                  reducedMotion
                    ? false
                    : { gridTemplateRows: '0fr', opacity: 0 }
                }
                animate={{ gridTemplateRows: '1fr', opacity: 1 }}
                exit={{ gridTemplateRows: '0fr', opacity: 0 }}
                transition={{
                  duration: reducedMotion ? 0 : DURATION.slow,
                  ease: EASE_STANDARD,
                }}
                onAnimationComplete={revealAdvanced}
              >
                {/* 左右各让 1 再抵回：收放要裁，控件的焦点环不能一起裁掉。 */}
                <div className="-mx-1 min-h-0 overflow-hidden px-1">
                  <SettingsRows
                    id={advancedId}
                    data-testid="assistant-advanced"
                    className="@md:pl-5.5"
                  >
                    <SettingsRow label={t('tone.label')} align="start">
                      <LiquidSegmented
                        items={toneItems}
                        value={toneValue}
                        onChange={pickTone}
                        ariaLabel={t('tone.label')}
                        disabledValues={
                          activeCharacter && !activeCharacter.hasSpeech
                            ? ['character']
                            : undefined
                        }
                        size="md"
                        semantics="radio"
                        className="max-w-full self-start overflow-x-auto"
                      />
                      {showCustomTone ? (
                        <>
                          <Input
                            aria-label={t('tone.customLabel')}
                            data-testid="assistant-tone-custom"
                            value={customToneValue}
                            maxLength={
                              ASSISTANT_PERSONA_LIMITS.maxToneCustomChars
                            }
                            placeholder={t('tone.customPlaceholder')}
                            aria-invalid={!customToneValue.trim()}
                            onChange={(event) =>
                              setCustomToneText(event.target.value)
                            }
                            onBlur={commitCustomTone}
                            onKeyDown={(event) => {
                              if (event.key === 'Enter')
                                event.currentTarget.blur()
                            }}
                          />
                          {customToneValue.trim() ? null : (
                            <p className="text-2sm text-muted-foreground">
                              {t('tone.customRequired')}
                            </p>
                          )}
                        </>
                      ) : null}
                      {activeCharacter && characterTone ? (
                        <p className="text-2sm text-muted-foreground">
                          {t('tone.characterNote', {
                            name: activeCharacter.name,
                          })}
                        </p>
                      ) : null}
                      {activeCharacter && !activeCharacter.hasSpeech ? (
                        <p className="text-2sm text-muted-foreground">
                          {t('tone.characterMissing', {
                            name: activeCharacter.name,
                          })}{' '}
                          <Link
                            href={ROUTES.CARDS}
                            className="text-foreground underline-offset-2 hover:underline"
                          >
                            {t('tone.characterMissingLink')} ›
                          </Link>
                        </p>
                      ) : null}
                    </SettingsRow>

                    <SettingsRow label={t('length.label')}>
                      <LiquidSegmented
                        items={ASSISTANT_PERSONA_VERBOSITIES.map(
                          (verbosity) => ({
                            value: verbosity,
                            label: t(`length.${verbosity}`),
                          }),
                        )}
                        value={draft.verbosity}
                        onChange={(verbosity: AssistantPersonaVerbosity) =>
                          apply({ verbosity })
                        }
                        ariaLabel={t('length.label')}
                        size="md"
                        semantics="radio"
                        className="self-start"
                      />
                    </SettingsRow>

                    <SettingsRow label={t('language.label')}>
                      <LiquidSegmented
                        items={ASSISTANT_PERSONA_LANGUAGES.map((language) => ({
                          value: language,
                          label: t(`language.${language}`),
                        }))}
                        value={draft.language}
                        onChange={(language: AssistantPersonaLanguage) =>
                          apply({ language })
                        }
                        ariaLabel={t('language.label')}
                        size="md"
                        semantics="radio"
                        className="self-start"
                      />
                    </SettingsRow>

                    <SettingsSwitchRow
                      label={t('nextStep.label')}
                      checked={draft.nextStepHint}
                      onCheckedChange={(nextStepHint) =>
                        apply({ nextStepHint })
                      }
                      testId="assistant-next-step-hint"
                    />
                    <SettingsSwitchRow
                      label={t('myWords.label')}
                      checked={draft.useMyWords}
                      onCheckedChange={(useMyWords) => apply({ useMyWords })}
                      testId="assistant-use-my-words"
                    />
                  </SettingsRows>
                </div>
              </motion.div>
            ) : null}
          </AnimatePresence>
        </div>
      </SettingsSection>

      {/* ── 关于你（p-user-profile 共享层） ─────────────────────── */}
      <SettingsSection title={t('userProfile.title')}>
        <div className="flex flex-col gap-3 max-lg:rounded-2xl max-lg:bg-card max-lg:p-4 max-lg:shadow-ring">
          <label className="flex min-w-0 flex-col gap-1.5">
            <span className="text-2sm text-muted-foreground">
              {t('userProfile.aboutMe.label')}
            </span>
            <Input
              data-testid="assistant-user-profile-about"
              value={draft.userProfile?.aboutMe ?? ''}
              maxLength={ASSISTANT_PERSONA_LIMITS.maxUserProfileAboutChars}
              placeholder={t('userProfile.aboutMe.placeholder')}
              onChange={(event) =>
                edit({
                  userProfile: {
                    ...(draft.userProfile ?? EMPTY_ASSISTANT_USER_PROFILE),
                    aboutMe: event.target.value,
                  },
                })
              }
              onBlur={commit}
              onKeyDown={(event) => {
                if (event.key === 'Enter') event.currentTarget.blur()
              }}
            />
          </label>
          <label className="flex min-w-0 flex-col gap-1.5">
            <span className="text-2sm text-muted-foreground">
              {t('userProfile.taboos.label')}
            </span>
            <Input
              data-testid="assistant-user-profile-taboos"
              value={draft.userProfile?.taboos ?? ''}
              maxLength={ASSISTANT_PERSONA_LIMITS.maxUserProfileTaboosChars}
              placeholder={t('userProfile.taboos.placeholder')}
              onChange={(event) =>
                edit({
                  userProfile: {
                    ...(draft.userProfile ?? EMPTY_ASSISTANT_USER_PROFILE),
                    taboos: event.target.value,
                  },
                })
              }
              onBlur={commit}
              onKeyDown={(event) => {
                if (event.key === 'Enter') event.currentTarget.blur()
              }}
            />
          </label>
          <label className="flex min-w-0 flex-col gap-1.5">
            <span className="text-2sm text-muted-foreground">
              {t('userProfile.preferredModels.label')}
            </span>
            <Input
              data-testid="assistant-user-profile-models"
              value={draft.userProfile?.preferredModels ?? ''}
              maxLength={ASSISTANT_PERSONA_LIMITS.maxUserProfileModelsChars}
              placeholder={t('userProfile.preferredModels.placeholder')}
              onChange={(event) =>
                edit({
                  userProfile: {
                    ...(draft.userProfile ?? EMPTY_ASSISTANT_USER_PROFILE),
                    preferredModels: event.target.value,
                  },
                })
              }
              onBlur={commit}
              onKeyDown={(event) => {
                if (event.key === 'Enter') event.currentTarget.blur()
              }}
            />
          </label>
        </div>
      </SettingsSection>
    </div>
  )
}
