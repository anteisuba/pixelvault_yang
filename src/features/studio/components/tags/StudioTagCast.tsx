'use client'

import { useEffect, useState, type KeyboardEvent, type ReactNode } from 'react'
import { useTranslations } from 'next-intl'

import {
  NOVELAI_INTERACTION_PRESETS,
  NOVELAI_INTERACTION_TAG_MAX_CHARS,
  NOVELAI_MAX_INTERACTIONS_PER_CHARACTER,
  NOVELAI_MAX_SCENE_TEXTS,
  NOVELAI_SCENE_TEXT_KINDS,
  NOVELAI_TEXT_MAX_CHARS,
  findNovelAiInteractionPreset,
  type NovelAiSceneTextKind,
} from '@/constants/novelai'
import { useStudioForm } from '@/contexts/studio-context'
import { useNovelAiCharacters } from '@/hooks/use-novelai-characters'
import { useNovelAiText } from '@/hooks/use-novelai-text'
import { incomingNovelAiInteractions } from '@/lib/novelai-cast'
import {
  findNovelAiCharacterCountTags,
  suggestNovelAiCountTags,
} from '@/lib/novelai-compose'
import { parseTagChips, serializeTagChips } from '@/lib/tag-composer'
import { cn } from '@/lib/utils'
import type { NovelAiInteraction } from '@/types/novelai'
import type { TagChip } from '@/types/tag-composer'
import {
  ArrowLeftRight,
  ArrowRight,
  ChatCircleText,
  ChevronDown,
  Hand,
  Plus,
  Type,
  X,
} from '@/components/icons'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Button } from '@/components/ui/button'
import { ResponsivePopoverContent } from '@/components/ui/responsive-popover'
import { Switch } from '@/components/ui/switch'
import { Input } from '@/components/ui/input'
import {
  studioOutlineChipClass,
  studioOutlineChipOpenClass,
} from '@/components/ui/chip'
import {
  StudioToolSurface,
  StudioToolSurfaceTrigger,
  studioToolPopoverBaseClass,
  studioToolPopoverMaxHeightClass,
  studioToolSurfaceMobileClass,
  useStudioChipPopoverMotion,
} from '@/components/business/studio-shared/primitives/tool-surface'

/**
 * 标签台「人身上的互动与台词」+ 整体页的画面文字与人数提示（2026-10-07 owner 选
 * C「舞台预演」，设计画布「C 舞台预演 · 全部状态」）。
 *
 * 写进去的东西都是结构化的（`novelAiLayout` 各角色的 `interactions` /
 * `dialogue`，`novelAiSceneTexts`），发送时由 `novelai-compose` 翻成 NovelAI 的
 * 写法 —— ⛔ 不在这里拼 `source#` / `Text:`。
 */

/**
 * 输入框里的无框小工具（`Button variant="ghost" size="sm"` 上叠这一串）：加互动 / 台词 /
 * 画面文字和桌面那两排工具同一副，桌面 28 高（与 LoRA 台那一排同高）、手机 32。
 */
const tagToolClass =
  'px-2.5 has-[>svg]:px-2.5 aria-expanded:bg-fill-strong aria-expanded:text-foreground aria-pressed:bg-fill-strong aria-pressed:text-foreground lg:h-7'
const pillClass = cn(studioOutlineChipClass, 'gap-1 px-2.5')
const fieldClass =
  'flex h-8 min-w-0 max-w-xl flex-1 items-center gap-1.5 rounded-full bg-muted px-3 focus-within:shadow-focus'
/** 手机上给输入框留够宽度，同一行放不下时让「加一条」折到下一行，而不是把字挤没。 */
const mobileFieldClass = cn(fieldClass, 'min-w-40')
const inputClass =
  'min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted-foreground md:text-2sm'

/**
 * 手机：标题在上、内容一行。桌面（标签台 A，owner 2026-10-09）：⛔ 不画标题列 ——
 * 东西直接流进输入框卡里「跟着页签的那一行」（宿主给的 flex-wrap 行），
 * 互动有手的图标、台词有气泡图标、空的时候是「＋ 互动」「＋ 台词」，不用再写一遍。
 */
function CastRow({
  label,
  mobile,
  children,
}: {
  label?: string
  mobile: boolean
  children: ReactNode
}) {
  if (mobile) {
    return (
      <div className="flex flex-col gap-1.5">
        {label ? <span className="text-md font-semibold">{label}</span> : null}
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          {children}
        </div>
      </div>
    )
  }
  return <>{children}</>
}

/**
 * 「全部文字 n / 上限」—— 全部台词 + 画面文字合计，与生成闸同一把尺。桌面挂在输入框里；
 * 手机（画板 NcPhone）框里不放计数，只在超了 / 只认英文时在这一行底下单占一行说原因。
 */
function TextCount({ mobile = false }: { mobile?: boolean }) {
  const t = useTranslations('StudioTags.cast')
  const { plan, maxChars, problem } = useNovelAiText()
  if (maxChars === undefined || (mobile && !problem)) return null
  return (
    <span
      className={cn(
        'flex shrink-0 items-center gap-1.5',
        mobile && 'basis-full',
      )}
    >
      <span
        className={cn(
          'font-mono text-2xs tabular-nums',
          problem ? 'font-semibold text-destructive' : 'text-muted-foreground',
        )}
      >
        {t('textCount', { count: plan.length, max: maxChars })}
      </span>
      {problem?.kind === 'latinOnly' ? (
        <span className="text-2xs text-destructive">{t('latinOnly')}</span>
      ) : null}
    </span>
  )
}

function useActionLabel() {
  const t = useTranslations('StudioTags.cast')
  return (tag: string) => {
    const preset = findNovelAiInteractionPreset(tag)
    return preset ? t(`actions.${preset.key}`) : tag
  }
}

/**
 * 选动作的弹层：常用 12 个 + 自己写 + 对谁 + 互相。从触发的那颗 chip 长出来
 * （② 放大），选了动作就收；改对谁 / 互相不收。
 */
function InteractionPicker({
  who,
  others,
  value,
  onPick,
  onTarget,
}: {
  who: string
  others: readonly number[]
  value: { tag: string; target: number; mutual: boolean }
  onPick: (tag: string, mutual: boolean) => void
  onTarget: (patch: { target?: number; mutual?: boolean }) => void
}) {
  const t = useTranslations('StudioTags.cast')
  const [custom, setCustom] = useState(
    findNovelAiInteractionPreset(value.tag) ? '' : value.tag,
  )
  const applyCustom = () => {
    const tag = custom.trim().toLowerCase()
    if (tag) onPick(tag, value.mutual)
  }
  return (
    <div className="flex flex-col gap-3">
      <h3 className="text-md font-semibold">{t('pickTitle', { who })}</h3>
      <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-4">
        {NOVELAI_INTERACTION_PRESETS.map((preset) => {
          const selected = preset.tag === value.tag
          return (
            <button
              key={preset.key}
              type="button"
              aria-pressed={selected}
              onClick={() =>
                onPick(preset.tag, 'mutual' in preset && preset.mutual)
              }
              className={cn(
                'flex min-h-11 min-w-0 flex-col items-start justify-center gap-0.5 rounded-lg px-2.5 py-1.5 text-left transition-colors duration-fast ease-standard hover:tint-hover focus-visible:outline-none focus-visible:shadow-focus',
                selected ? 'bg-fill-strong font-semibold' : 'bg-muted',
              )}
            >
              <span className="text-2sm">{t(`actions.${preset.key}`)}</span>
              <span
                title={preset.tag}
                className={cn(
                  'max-w-full truncate font-mono text-2xs font-normal',
                  selected ? 'text-ink-2' : 'text-muted-foreground',
                )}
              >
                {preset.tag}
              </span>
            </button>
          )
        })}
      </div>
      <div className="flex items-center gap-1.5">
        <Input
          value={custom}
          maxLength={NOVELAI_INTERACTION_TAG_MAX_CHARS}
          onChange={(event) => setCustom(event.target.value)}
          onKeyDown={(event: KeyboardEvent<HTMLInputElement>) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              applyCustom()
            }
          }}
          placeholder={t('pickCustom')}
          aria-label={t('pickCustom')}
          className="min-w-0 flex-1"
        />
        <Button
          type="button"
          variant="secondary"
          disabled={!custom.trim()}
          onClick={applyCustom}
        >
          {t('pickCustomApply')}
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-2sm">{t('pickTarget')}</span>
        {others.map((other) => (
          <button
            key={other}
            type="button"
            aria-pressed={other === value.target}
            onClick={() => onTarget({ target: other })}
            className={cn(
              pillClass,
              other === value.target && studioOutlineChipOpenClass,
            )}
          >
            {t('who', { number: other + 1 })}
          </button>
        ))}
        <label className="ml-auto flex h-9 cursor-pointer items-center gap-2 text-2sm coarse:h-11">
          {t('mutual')}
          <Switch
            checked={value.mutual}
            onCheckedChange={(mutual) => onTarget({ mutual })}
          />
        </label>
      </div>
    </div>
  )
}

/** 一颗互动（「摸头 → 角色 2」），点哪一半都打开同一个选动作弹层。 */
function InteractionChip({
  index,
  slot,
  interaction,
  others,
  disabled,
  onChange,
  onRemove,
}: {
  index: number
  slot: number
  interaction: NovelAiInteraction
  others: readonly number[]
  disabled: boolean
  onChange: (next: NovelAiInteraction) => void
  onRemove: () => void
}) {
  const t = useTranslations('StudioTags.cast')
  const actionLabel = useActionLabel()
  const [open, setOpen] = useState(false)
  const motion = useStudioChipPopoverMotion({
    side: 'top',
    align: 'start',
    sideOffset: 8,
  })
  const label = actionLabel(interaction.tag)
  return (
    <span className="inline-flex items-center gap-0.5">
      <StudioToolSurface open={open} onOpenChange={setOpen}>
        <StudioToolSurfaceTrigger asChild>
          <button
            type="button"
            disabled={disabled}
            data-interaction-slot={slot}
            className="inline-flex items-center gap-1.5 rounded-full focus-visible:outline-none focus-visible:shadow-focus disabled:pointer-events-none disabled:opacity-45"
          >
            <span className={cn(pillClass, open && studioOutlineChipOpenClass)}>
              <Hand className="text-muted-foreground" aria-hidden />
              {label}
              <ChevronDown
                className="size-3 text-muted-foreground"
                aria-hidden
              />
            </span>
            {interaction.mutual ? (
              <ArrowLeftRight
                className="size-3.5 text-muted-foreground"
                aria-hidden
              />
            ) : (
              <ArrowRight
                className="size-3.5 text-muted-foreground"
                aria-hidden
              />
            )}
            <span className={pillClass}>
              {t('who', { number: interaction.target + 1 })}
              <ChevronDown
                className="size-3 text-muted-foreground"
                aria-hidden
              />
            </span>
          </button>
        </StudioToolSurfaceTrigger>
        <ResponsivePopoverContent
          label={t('pickTitle', { who: t('who', { number: index + 1 }) })}
          side="top"
          align="start"
          sideOffset={8}
          style={motion.style}
          className={cn(
            studioToolPopoverBaseClass,
            studioToolPopoverMaxHeightClass,
            'w-md max-w-full overflow-y-auto overscroll-contain p-3',
            motion.className,
          )}
          mobileClassName={studioToolSurfaceMobileClass.action}
        >
          <InteractionPicker
            who={t('who', { number: index + 1 })}
            others={others}
            value={{
              tag: interaction.tag,
              target: interaction.target,
              mutual: interaction.mutual === true,
            }}
            onPick={(tag, mutual) => {
              onChange({
                tag,
                target: interaction.target,
                ...(mutual ? { mutual: true } : {}),
              })
              setOpen(false)
            }}
            onTarget={(patch) => {
              const mutual = patch.mutual ?? interaction.mutual === true
              onChange({
                tag: interaction.tag,
                target: patch.target ?? interaction.target,
                ...(mutual ? { mutual: true } : {}),
              })
            }}
          />
        </ResponsivePopoverContent>
      </StudioToolSurface>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        disabled={disabled}
        aria-label={t('removeInteraction', { action: label })}
        onClick={onRemove}
      >
        <X className="size-3.5" aria-hidden />
      </Button>
    </span>
  )
}

/** 「＋ 互动」/「再加一条」：先选动作才落成一条（对谁默认第一个别人）。 */
function AddInteraction({
  index,
  others,
  disabled,
  label,
  onAdd,
}: {
  index: number
  others: readonly number[]
  disabled: boolean
  label: string
  onAdd: (interaction: NovelAiInteraction) => void
}) {
  const t = useTranslations('StudioTags.cast')
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState({
    target: others[0] ?? 0,
    mutual: false,
  })
  const motion = useStudioChipPopoverMotion({
    side: 'top',
    align: 'start',
    sideOffset: 8,
  })
  const target = others.includes(draft.target) ? draft.target : others[0]
  if (target === undefined) return null
  return (
    <StudioToolSurface open={open} onOpenChange={setOpen}>
      <StudioToolSurfaceTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={disabled}
          className={tagToolClass}
        >
          <Plus className="size-3.75" aria-hidden />
          {label}
        </Button>
      </StudioToolSurfaceTrigger>
      <ResponsivePopoverContent
        label={t('pickTitle', { who: t('who', { number: index + 1 }) })}
        side="top"
        align="start"
        sideOffset={8}
        style={motion.style}
        className={cn(
          studioToolPopoverBaseClass,
          studioToolPopoverMaxHeightClass,
          'w-md max-w-full overflow-y-auto overscroll-contain p-3',
          motion.className,
        )}
        mobileClassName={studioToolSurfaceMobileClass.action}
      >
        <InteractionPicker
          who={t('who', { number: index + 1 })}
          others={others}
          value={{ tag: '', target, mutual: draft.mutual }}
          onPick={(tag, mutual) => {
            onAdd({ tag, target, ...(mutual ? { mutual: true } : {}) })
            setDraft({ target, mutual: false })
            setOpen(false)
          }}
          onTarget={(patch) =>
            setDraft((current) => ({ ...current, ...patch }))
          }
        />
      </ResponsivePopoverContent>
    </StudioToolSurface>
  )
}

/**
 * 角色页的「互动」「台词」两行。两行都没东西时收成一行「＋互动 ＋台词」；
 * 被别人做了什么，在这里只读一行「被 角色 1 摸头 · 去角色 1 改」。
 */
export function StudioTagCharacterExtras({
  index,
  mobile,
  disabled,
}: {
  index: number
  mobile: boolean
  disabled: boolean
}) {
  const t = useTranslations('StudioTags.cast')
  const actionLabel = useActionLabel()
  const c = useNovelAiCharacters()
  const [dialogueOpen, setDialogueOpen] = useState(false)
  const character = c.characters[index]
  if (!character) return null

  const others = c.characters.map((_, i) => i).filter((i) => i !== index)
  const own = character.interactions ?? []
  const incoming = incomingNovelAiInteractions(c.characters, index)
  const canAdd =
    others.length > 0 && own.length < NOVELAI_MAX_INTERACTIONS_PER_CHARACTER
  const showInteractions = own.length > 0 || incoming.length > 0
  const showDialogue = dialogueOpen || Boolean(character.dialogue)

  const setInteractions = (next: NovelAiInteraction[]) =>
    c.update(index, { interactions: next.length ? next : undefined })
  const addInteraction = (interaction: NovelAiInteraction) =>
    setInteractions([...own, interaction])

  return (
    <>
      {showInteractions ? (
        <CastRow label={t('interaction')} mobile={mobile}>
          {own.map((interaction, slot) => (
            <InteractionChip
              key={`${slot}-${interaction.tag}-${interaction.target}`}
              index={index}
              slot={slot}
              interaction={interaction}
              others={others}
              disabled={disabled}
              onChange={(next) =>
                setInteractions(
                  own.map((item, i) => (i === slot ? next : item)),
                )
              }
              onRemove={() => setInteractions(own.filter((_, i) => i !== slot))}
            />
          ))}
          {incoming.map((item) => (
            <span
              key={`in-${item.from}-${item.tag}`}
              className="inline-flex items-center gap-1.5 text-2sm text-muted-foreground"
            >
              {t(item.mutual ? 'incomingMutual' : 'incoming', {
                who: t('who', { number: item.from + 1 }),
                action: actionLabel(item.tag),
              })}
              <button
                type="button"
                onClick={() => c.select(item.from)}
                className="underline underline-offset-2 hover:text-foreground focus-visible:outline-none focus-visible:shadow-focus"
              >
                {t('editOn', { who: t('who', { number: item.from + 1 }) })}
              </button>
            </span>
          ))}
          {canAdd ? (
            <AddInteraction
              index={index}
              others={others}
              disabled={disabled}
              label={
                own.length ? t('addAnotherInteraction') : t('addInteraction')
              }
              onAdd={addInteraction}
            />
          ) : null}
        </CastRow>
      ) : null}
      {showDialogue ? (
        <CastRow label={t('dialogue')} mobile={mobile}>
          <div
            className={cn(
              'flex min-w-0 items-center gap-1.5',
              !mobile && 'basis-full',
              mobile && 'w-full flex-wrap',
            )}
          >
            <label className={mobile ? mobileFieldClass : fieldClass}>
              <ChatCircleText
                className="size-3.5 shrink-0 text-muted-foreground"
                aria-hidden
              />
              <input
                // 点「＋ 台词」打开时直接落焦点；切页回来已有台词时不抢焦点。
                autoFocus={dialogueOpen && !character.dialogue}
                value={character.dialogue ?? ''}
                maxLength={NOVELAI_TEXT_MAX_CHARS}
                disabled={disabled}
                placeholder={t('dialoguePlaceholder')}
                aria-label={t('dialogueAria', { number: index + 1 })}
                onChange={(event) =>
                  c.update(index, {
                    dialogue: event.target.value || undefined,
                  })
                }
                onBlur={(event) => {
                  if (!event.target.value.trim()) {
                    c.update(index, { dialogue: undefined })
                    setDialogueOpen(false)
                  }
                }}
                className={inputClass}
              />
              {mobile ? null : <TextCount />}
            </label>
            {mobile ? <TextCount mobile /> : null}
          </div>
        </CastRow>
      ) : null}
      {!showInteractions || !showDialogue ? (
        <CastRow mobile={mobile}>
          {!showInteractions && canAdd ? (
            <AddInteraction
              index={index}
              others={others}
              disabled={disabled}
              label={t('addInteraction')}
              onAdd={addInteraction}
            />
          ) : null}
          {!showDialogue ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={disabled}
              onClick={() => setDialogueOpen(true)}
              className={tagToolClass}
            >
              <Plus className="size-3.75" aria-hidden />
              {t('addDialogue')}
            </Button>
          ) : null}
        </CastRow>
      ) : null}
    </>
  )
}

const kindLabelKey = (kind: NovelAiSceneTextKind) =>
  `sceneKinds.${kind}` as const

/** 整体页的画面文字：种类 + 内容，可多条；不属于任何人。 */
export function StudioTagSceneTexts({ mobile }: { mobile: boolean }) {
  const t = useTranslations('StudioTags.cast')
  const { state, dispatch } = useStudioForm()
  const [justAdded, setJustAdded] = useState<number | null>(null)
  const items = state.advancedParams.novelAiSceneTexts ?? []
  const write = (next: typeof items) =>
    dispatch({
      type: 'SET_ADVANCED_PARAMS',
      payload: {
        ...state.advancedParams,
        novelAiSceneTexts: next.length ? next : undefined,
      },
    })
  const add = () => {
    setJustAdded(items.length)
    write([...items, { kind: 'sign', text: '' }])
  }

  if (items.length === 0) {
    return (
      <CastRow label={t('sceneText')} mobile={mobile}>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={add}
          className={tagToolClass}
        >
          <Plus className="size-3.75" aria-hidden />
          {/* 桌面没有标题列，按钮自己说「画面文字」。 */}
          {mobile ? t('addSceneText') : t('sceneText')}
        </Button>
      </CastRow>
    )
  }
  return (
    <>
      {items.map((item, slot) => (
        <CastRow
          key={slot}
          label={slot === 0 ? t('sceneText') : undefined}
          mobile={mobile}
        >
          <div
            className={cn(
              'flex min-w-0 items-center gap-1.5',
              mobile ? 'w-full flex-wrap' : 'basis-full',
            )}
          >
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  aria-label={t('sceneKindLabel')}
                  className={cn(pillClass, 'shrink-0')}
                >
                  {t(kindLabelKey(item.kind))}
                  <ChevronDown
                    className="size-3 text-muted-foreground"
                    aria-hidden
                  />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start">
                <DropdownMenuRadioGroup
                  value={item.kind}
                  onValueChange={(kind) =>
                    write(
                      items.map((entry, i) =>
                        i === slot
                          ? { ...entry, kind: kind as NovelAiSceneTextKind }
                          : entry,
                      ),
                    )
                  }
                >
                  {NOVELAI_SCENE_TEXT_KINDS.map((kind) => (
                    <DropdownMenuRadioItem key={kind} value={kind}>
                      {t(kindLabelKey(kind))}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
            <label className={mobile ? mobileFieldClass : fieldClass}>
              <Type
                className="size-3.5 shrink-0 text-muted-foreground"
                aria-hidden
              />
              <input
                autoFocus={justAdded === slot}
                value={item.text}
                maxLength={NOVELAI_TEXT_MAX_CHARS}
                placeholder={t('sceneTextPlaceholder')}
                aria-label={t(kindLabelKey(item.kind))}
                onChange={(event) =>
                  write(
                    items.map((entry, i) =>
                      i === slot
                        ? { ...entry, text: event.target.value }
                        : entry,
                    ),
                  )
                }
                className={inputClass}
              />
            </label>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={t('removeSceneText')}
              onClick={() => write(items.filter((_, i) => i !== slot))}
            >
              <X className="size-3.5" aria-hidden />
            </Button>
          </div>
          {slot === items.length - 1 ? (
            <div
              className={cn(
                'flex min-w-0 items-center justify-between gap-2',
                mobile ? 'w-full flex-wrap' : 'basis-full',
              )}
            >
              {items.length < NOVELAI_MAX_SCENE_TEXTS ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={add}
                  className={tagToolClass}
                >
                  <Plus className="size-3.75" aria-hidden />
                  {t('addAnotherSceneText')}
                </Button>
              ) : (
                <span />
              )}
              <TextCount mobile={mobile} />
            </div>
          ) : null}
        </CastRow>
      ))}
    </>
  )
}

/**
 * 人数提示那一行：一行灰字 + 一颗白药丸（⛔ 黑：台上唯一的黑键是生成）。手机垫一块
 * 灰底，桌面靠右；被点名的那几格在框里带小黑点（`useStudioTagCountMarks`）。
 */
function HintRow({
  mobile,
  children,
}: {
  mobile: boolean
  children: ReactNode
}) {
  return (
    <div
      className={cn(
        'flex max-w-full flex-wrap items-center gap-2 text-2xs text-muted-foreground',
        mobile
          ? 'w-fit rounded-12 bg-muted px-3 py-1.5'
          : 'ml-auto justify-end',
      )}
    >
      {children}
    </div>
  )
}

/**
 * 人数提示，挂在正向标签正下方：整体页 = ≥2 人而还写着 `1girl` / `solo` 这类单人
 * 标签；角色页 = 角色栏里写了 `1girl`（官方写法是 girl）。一行灰字 + 一键改，
 * ⛔ 不自动改。
 */
export function StudioTagCountHint({
  activeIndex,
  mobile,
  disabled,
}: {
  activeIndex: number | null
  mobile: boolean
  disabled: boolean
}) {
  return activeIndex === null ? (
    <WholeCountHint mobile={mobile} />
  ) : (
    <CharacterCountHint
      index={activeIndex}
      mobile={mobile}
      disabled={disabled}
    />
  )
}

/**
 * 「不用」点掉的那一条建议（按内容认）。模块级：输入框卡要读它决定点不点小黑点，
 * 提示行要写它 —— 两边不是父子，⛔ 不为这一位值挪进 context。
 */
let dismissedCountSuggestion: string | null = null
const dismissListeners = new Set<() => void>()
function useDismissedCountSuggestion() {
  const [value, setValue] = useState(dismissedCountSuggestion)
  useEffect(() => {
    const sync = () => setValue(dismissedCountSuggestion)
    dismissListeners.add(sync)
    return () => {
      dismissListeners.delete(sync)
    }
  }, [])
  const dismiss = (signature: string | null) => {
    dismissedCountSuggestion = signature
    dismissListeners.forEach((listener) => listener())
  }
  return [value, dismiss] as const
}

function useWholeCountSuggestion() {
  const { state } = useStudioForm()
  const c = useNovelAiCharacters()
  const [dismissed, dismiss] = useDismissedCountSuggestion()
  const people = c.characters.filter(
    (character) => character.enabled !== false && character.prompt.trim(),
  )
  const suggestion = suggestNovelAiCountTags(
    serializeTagChips(state.tagChips),
    people.map((character) => character.prompt),
  )
  const signature = suggestion ? JSON.stringify(suggestion) : null
  return {
    people: people.length,
    suggestion: !suggestion || dismissed === signature ? null : suggestion,
    dismiss: () => dismiss(signature),
  }
}

/**
 * 正在被人数提示点名的那几格（输入框里给它们点小黑点）：整体页 = 建议要去掉的
 * `1girl` / `solo`；角色页 = 写成 `1girl` 的那几格。
 */
export function useStudioTagCountMarks(
  activeIndex: number | null,
): readonly string[] {
  const whole = useWholeCountSuggestion()
  const c = useNovelAiCharacters()
  if (!c.mode) return []
  if (activeIndex === null) return whole.suggestion?.remove ?? []
  const character = c.characters[activeIndex]
  return character ? findNovelAiCharacterCountTags(character.prompt) : []
}

function WholeCountHint({ mobile }: { mobile: boolean }) {
  const t = useTranslations('StudioTags.cast')
  const { state, dispatch } = useStudioForm()
  const { people, suggestion, dismiss } = useWholeCountSuggestion()
  if (!suggestion) return null

  const apply = () => {
    const remove = new Set(suggestion.remove)
    const kept = state.tagChips.filter(
      (chip) => !remove.has(chip.text.trim().toLowerCase()),
    )
    const added: TagChip[] = suggestion.add.map((text) => ({ text, weight: 1 }))
    dispatch({
      type: 'SET_TAG_CHIPS',
      payload: { polarity: 'positive', chips: [...added, ...kept] },
    })
  }
  return (
    <HintRow mobile={mobile}>
      {t('countHint', {
        count: people,
        tags: suggestion.remove.join(' · '),
      })}
      <Button type="button" variant="secondary" size="xs" onClick={apply}>
        {suggestion.add.length
          ? t('countFix', { tags: suggestion.add.join(', ') })
          : t('countRemove', { tags: suggestion.remove.join(' · ') })}
      </Button>
      <Button type="button" variant="ghost" size="xs" onClick={dismiss}>
        {t('countKeep')}
      </Button>
    </HintRow>
  )
}

/** 角色栏里写了 `1girl` 这类人数标签：官方写法是 girl。 */
function CharacterCountHint({
  index,
  mobile,
  disabled,
}: {
  index: number
  mobile: boolean
  disabled: boolean
}) {
  const t = useTranslations('StudioTags.cast')
  const c = useNovelAiCharacters()
  const character = c.characters[index]
  const tags = character ? findNovelAiCharacterCountTags(character.prompt) : []
  if (!character || !tags.length) return null

  const fix = () => {
    const seen = new Set<string>()
    const chips = parseTagChips(character.prompt).flatMap((chip) => {
      const key = chip.text.trim().toLowerCase()
      const text = /^\d+girls?$/.test(key)
        ? 'girl'
        : /^\d+boys?$/.test(key)
          ? 'boy'
          : key === 'solo'
            ? null
            : chip.text
      if (text === null || seen.has(text.toLowerCase())) return []
      seen.add(text.toLowerCase())
      return [{ ...chip, text }]
    })
    c.update(index, { prompt: serializeTagChips(chips) })
  }
  return (
    <HintRow mobile={mobile}>
      {t('characterCountHint', { tags: tags.join(' · ') })}
      <Button
        type="button"
        variant="secondary"
        size="xs"
        disabled={disabled}
        onClick={fix}
      >
        {t('characterCountFix')}
      </Button>
    </HintRow>
  )
}
