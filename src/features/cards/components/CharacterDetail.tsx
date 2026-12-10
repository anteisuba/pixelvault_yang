'use client'

import { useState, type ReactNode } from 'react'
import Image from 'next/image'
import { useLocale, useTranslations } from 'next-intl'

import {
  CHARACTER_CARD,
  CHARACTER_PERSONA_LIMITS,
} from '@/constants/cards/character-card'
import type { CharacterPinnableField } from '@/constants/cards/character-revision'
import { TAVERN_CARD } from '@/constants/cards/tavern-card'
import type {
  CharacterCardRecord,
  CharacterDialogueDraftKind,
  CharacterLookRecord,
  CreateCharacterLookRequest,
  UpdateCharacterCardRequest,
  UpdateCharacterLookRequest,
} from '@/types'
import {
  ChevronDown,
  ChevronLeft,
  Mic,
  Play,
  Plus,
  Square,
} from '@/components/icons'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import {
  ResponsiveMenu,
  ResponsiveMenuContent,
  ResponsiveMenuItem,
} from '@/components/ui/responsive-menu'
import { AssetSelectorDialog } from '@/features/assets'
import {
  CharacterInlineField,
  splitCharacterTags,
} from '@/features/cards/components/CharacterInlineField'
import {
  CardMacroNamesProvider,
  CharacterFieldEditor,
  CharacterTextField,
} from '@/features/cards/components/CharacterTextField'
import { CharacterImageShelves } from '@/features/cards/components/CharacterImageShelves'
import { CharacterLoraGrid } from '@/features/cards/components/CharacterLoraGrid'
import { CharacterLookStrip } from '@/features/cards/components/CharacterLookStrip'
import { CharacterLookTemplates } from '@/features/cards/components/CharacterLookTemplates'
import { VoicePickerDialog } from '@/components/business/voices/VoicePickerDialog'
import {
  appendSlotImages,
  type CharacterCardDraft,
  type CharacterLookDraft,
  draftFromCard,
  examplesToTavernText,
  lookUpdateFromDraft,
  makePrimary,
  removeSlot,
  replaceSlotImage,
  updateFromDraft,
} from '@/features/cards/hooks/use-character-card-editor'
import { useCharacterCardUsage } from '@/features/cards/hooks/use-character-card-usage'
import { useCharacterDialogueDraft } from '@/features/cards/hooks/use-character-dialogue-draft'
import { useCharacterLoras } from '@/features/cards/hooks/use-character-loras'
import { useCharacterSampleLines } from '@/features/cards/hooks/use-character-sample-lines'
import { useCharacterTemplates } from '@/features/cards/hooks/use-character-templates'
import { useVoiceCardDetail } from '@/features/cards/hooks/use-voice-card-detail'
import {
  canPreviewVoiceSample,
  useVoiceSamplePreview,
} from '@/hooks/use-voice-sample-preview'
import {
  characterImageCount,
  characterWork,
  workLabelFromTag,
} from '@/lib/character-works'
import { getApiErrorMessage } from '@/lib/api-error-message'
import { findLook } from '@/lib/card-bus'
import { lookLabel } from '@/lib/character-looks'
import { proxyCivitaiImageUrl } from '@/features/lora/core'
import { cn } from '@/lib/utils'

/**
 * **角色详情**（owner 09-27：图片放顶上占四成左右 · 点哪改哪，原型 B）。
 *
 * ⭐ 白卡里从上到下：造型切换（角色④）→ 图片带（滚动区的 5/12 ≈ 扣掉上下留白后白卡的
 *   四成，横滑，「全部 / 这套造型 / 用她出的」）→ 名字 · 作品与张数 · 一句外观 → 设定四格
 *   （两栏）→ 标签 · 作品 → 她的 LoRA（只读）→ 删除。图、外观文字、标签跟着造型切。
 * ⭐ ⛔ 没有编辑态：每一格本身就是输入框（`CharacterInlineField`），离开就存；图片悬停
 *   露出「换一张 / 设为主图 / 移除」，图片带末尾常驻一格「添加图片」（图少时占住空位）。
 * ⚠ 每次只存改动的那一格：以**当前角色记录**为底合进这一格再发整份更新（设定里没露出来的
 *   格原样带回，见 `updateFromDraft`），⛔ 不留一份会过期的整页草稿。
 * ⚠ 图片带的高度是滚动容器的百分比 —— 它必须是滚动容器的**直接子元素**，百分比才有参照。
 * ⚠ 那一行（‹ 角色 · 用她）住在地台上、白卡外面（布局 A），右端是助手头像那一格。
 */

type ImageScope = 'all' | 'card' | 'made'
type Save = (patch: Partial<CharacterCardDraft>) => Promise<boolean>
type SaveLook = (patch: Partial<CharacterLookDraft>) => Promise<boolean>

export function CharacterDetailHeader({
  onBack,
  title,
  action,
}: {
  onBack(): void
  /**
   * 手机详情的导航条（11-13 owner「不要照搬电脑」）：‹ 只留箭头，跟着她的头像 + 名字，右边一颗小「和她聊」——
   * ⛔ 底部常驻一整条黑钮（连同让底栏的空白吃掉 120 多高）。
   */
  title?: ReactNode
  action?: ReactNode
}) {
  const t = useTranslations('CharacterRoster')
  return (
    <>
      <button
        type="button"
        onClick={onBack}
        aria-label={title ? t('title') : undefined}
        className={cn(
          'flex shrink-0 items-center gap-0.5 rounded-full py-1 text-2sm text-muted-foreground outline-none transition-colors duration-fast hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring',
          title
            ? 'touch-target -ml-1.5 grid size-9 place-items-center text-foreground active:bg-muted'
            : 'coarse:min-h-11 pr-2',
        )}
      >
        <ChevronLeft className={title ? 'size-5' : 'size-4'} aria-hidden />
        {title ? null : t('title')}
      </button>
      {title ? (
        <div className="flex min-w-0 flex-1 items-center gap-2">{title}</div>
      ) : null}
      {action}
    </>
  )
}

/**
 * **「新角色」草稿**（owner 09-28：直接进一张空的详情页）。版式同详情，光标在名字格；
 * 名字写好离开那一格才建卡 —— handle 从真名派生（改名不会跟着变，⛔ 不先拿「新角色」
 * 占位建卡）。图片与设定等她建好再开。空着返回 = 什么都没建。
 */
export function CharacterDraftBody({
  onCreate,
}: {
  onCreate(name: string): Promise<boolean>
}) {
  const t = useTranslations('CharacterRoster')
  return (
    <div className="h-full overflow-y-auto px-5 pb-12 pt-6 sm:px-8 sm:pt-7">
      <section className="mb-7 flex h-5/12 min-h-60 flex-col gap-2.5">
        <div className="flex items-center gap-2.5">
          <h3 className="text-base font-semibold">{t('imagesTitle')}</h3>
          <span className="font-mono text-xs tabular-nums text-muted-foreground">
            0
          </span>
        </div>
        <div className="flex min-h-0 flex-1 pb-1.5">
          <div
            aria-disabled
            className="flex aspect-4/5 h-full shrink-0 flex-col items-center justify-center gap-1.5 rounded-xl border border-dashed border-border text-xs text-muted-foreground opacity-60"
          >
            <Plus className="size-5" aria-hidden />
            {t('addImage')}
          </div>
        </div>
      </section>
      <div className="flex max-w-3xl flex-col gap-1">
        <CharacterInlineField
          autoFocus
          value=""
          label={t('fieldName')}
          placeholder={t('fieldName')}
          onCommit={onCreate}
          className="text-3xl font-semibold tracking-tight"
        />
        <p className="text-xs text-muted-foreground">{t('draftHint')}</p>
      </div>
    </div>
  )
}

export function CharacterDetailBody({
  card,
  lookId,
  onLookChange,
  onUpdate,
  onCreateLook,
  onUpdateLook,
  onDeleteLook,
  onDelete,
}: {
  card: CharacterCardRecord
  /** 正看着的那套造型（`null` = 默认）；与地台那一行的「用她 ▾」共用。 */
  lookId: string | null
  onLookChange(lookId: string | null): void
  onUpdate(data: UpdateCharacterCardRequest): Promise<boolean>
  onCreateLook(data: CreateCharacterLookRequest): Promise<string | null>
  onUpdateLook(
    lookId: string,
    data: UpdateCharacterLookRequest,
  ): Promise<boolean>
  onDeleteLook(lookId: string): Promise<boolean>
  onDelete(): Promise<boolean>
}) {
  const t = useTranslations('CharacterRoster')
  const locale = useLocale()
  const look = findLook(card, lookId)
  const save: Save = (patch) =>
    onUpdate(updateFromDraft(card, { ...draftFromCard(card), ...patch }))
  const saveLook: SaveLook = (patch) =>
    look.id
      ? onUpdateLook(look.id, lookUpdateFromDraft(look, patch))
      : Promise.resolve(false)
  const work = characterWork(card, locale)

  return (
    <div className="h-full space-y-3 overflow-y-auto px-3 pt-1 pb-12">
      <CharacterLookStrip
        card={card}
        lookId={look.id}
        onSelect={onLookChange}
        onCreate={onCreateLook}
        onRename={(id, label) => onUpdateLook(id, { label })}
        onMakeDefault={(id) => onUpdateLook(id, { isDefault: true })}
        onDelete={async (id) => {
          const ok = await onDeleteLook(id)
          if (ok) onLookChange(null)
          return ok
        }}
      />
      <ImageBand card={card} look={look} save={saveLook} />

      <section className="flex flex-col gap-3 rounded-2xl bg-card p-3.5 shadow-ring">
        <div className="flex flex-col gap-0.5">
          <CharacterInlineField
            value={card.name}
            label={t('fieldName')}
            placeholder={t('fieldName')}
            onCommit={(name) => save({ name })}
            className="text-xl font-semibold tracking-tight"
          />
          <p className="text-xs text-muted-foreground">
            {t('tileMeta', {
              work: work.label ?? t('workOriginal'),
              images: characterImageCount(card),
            })}
          </p>
        </div>
        <div className="border-t border-border/50 pt-2.5">
          <CharacterTextField
            label={t('fieldLooks')}
            value={look.description ?? ''}
            placeholder={t('fieldLooks')}
            limit={CHARACTER_CARD.DESCRIPTION_MAX_LENGTH}
            clamp={false}
            onSave={(description) => saveLook({ description })}
            textClassName="text-sm leading-relaxed"
          />
        </div>
      </section>

      <CharacterSettingModule card={card} save={save} />
      <TagsModule card={card} look={look} save={save} saveLook={saveLook} />
      <LorasModule card={card} />
      <DeleteCharacter name={card.name} onDelete={onDelete} />
    </div>
  )
}

/** 电脑详情各页签共用的那几样（角色大项目 ①）：手里这套造型 + 存一格 / 存造型一格。 */
interface CharacterPaneProps {
  card: CharacterCardRecord
  lookId: string | null
  onLookChange(lookId: string | null): void
  onUpdate(data: UpdateCharacterCardRequest): Promise<boolean>
  onCreateLook(data: CreateCharacterLookRequest): Promise<string | null>
  onUpdateLook(
    lookId: string,
    data: UpdateCharacterLookRequest,
  ): Promise<boolean>
  onDeleteLook(lookId: string): Promise<boolean>
}

function usePaneSave({
  card,
  lookId,
  onUpdate,
  onUpdateLook,
}: Pick<CharacterPaneProps, 'card' | 'lookId' | 'onUpdate' | 'onUpdateLook'>) {
  const look = findLook(card, lookId)
  const save: Save = (patch) =>
    onUpdate(updateFromDraft(card, { ...draftFromCard(card), ...patch }))
  const saveLook: SaveLook = (patch) =>
    look.id
      ? onUpdateLook(look.id, lookUpdateFromDraft(look, patch))
      : Promise.resolve(false)
  return { look, save, saveLook }
}

/**
 * 电脑详情「人物」页签：名字 + 设定（人物含声音 / 对话 / 酒馆三组，每格编辑 + 图钉，第 ② 步）。
 */
export function CharacterPersonPane(props: CharacterPaneProps) {
  const t = useTranslations('CharacterRoster')
  const { card } = props
  const { save } = usePaneSave(props)
  return (
    <div>
      <div className="mb-6 flex flex-col gap-1">
        <p className="text-xs text-muted-foreground">{t('fieldName')}</p>
        <CharacterInlineField
          value={card.name}
          label={t('fieldName')}
          placeholder={t('fieldName')}
          onCommit={(name) => save({ name })}
          className="text-base lg:text-sm"
        />
      </div>
      <CharacterSettingModule card={card} save={save} />
    </div>
  )
}

/**
 * 电脑详情「图片」页签：全部造型的图摆一起（owner 11-01：造型只在「模板」页签管，
 * 这里去掉造型条和外观两格）。
 */
export function CharacterImagesPane({
  card,
  onUpdateLook,
}: CharacterPaneProps) {
  return (
    <div className="flex h-full flex-col gap-7 overflow-y-auto pb-12">
      <CharacterImageShelves
        card={card}
        save={(look, patch) =>
          look.id
            ? onUpdateLook(look.id, lookUpdateFromDraft(look, patch))
            : Promise.resolve(false)
        }
      />
    </div>
  )
}

/**
 * 电脑详情「模板」页签（owner 11-01 定 C + 甲）：左列造型（＋ 新造型、改名 / 默认 / 删除），
 * 右边这套造型的外观两格 + 挂在它名下的模板。
 */
export function CharacterTemplatesPane(props: CharacterPaneProps) {
  const t = useTranslations('CharacterRoster')
  const { card, onLookChange, onCreateLook, onUpdateLook, onDeleteLook } = props
  const { look, save, saveLook } = usePaneSave(props)
  const { byLook, isLoading } = useCharacterTemplates(card.id)
  return (
    <div className="flex h-full gap-6">
      <div className="w-48 shrink-0 overflow-y-auto pb-12">
        <CharacterLookStrip
          orientation="column"
          card={card}
          lookId={look.id}
          meta={(id) => {
            const count = byLook.get(id)?.length ?? 0
            return count > 0 ? String(count) : null
          }}
          onSelect={onLookChange}
          onCreate={onCreateLook}
          onRename={(id, label) => onUpdateLook(id, { label })}
          onMakeDefault={(id) => onUpdateLook(id, { isDefault: true })}
          onDelete={async (id) => {
            const ok = await onDeleteLook(id)
            if (ok) onLookChange(null)
            return ok
          }}
        />
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-7 overflow-y-auto pb-12">
        <SettingGroup title={t('settingLook')}>
          <CharacterTextField
            label={t('fieldLooks')}
            value={look.description ?? ''}
            limit={CHARACTER_CARD.DESCRIPTION_MAX_LENGTH}
            clamp={false}
            onSave={(description) => saveLook({ description })}
          />
          <TagsModule
            card={card}
            look={look}
            save={save}
            saveLook={saveLook}
            bare
          />
        </SettingGroup>
        <section className="flex flex-col gap-2.5">
          <h3 className="flex items-baseline gap-2 text-sm font-semibold">
            {t('templates.title')}
            <span className="font-mono text-xs font-normal tabular-nums text-muted-foreground">
              {byLook.get(look.id)?.length ?? 0}
            </span>
          </h3>
          <CharacterLookTemplates
            templates={byLook.get(look.id) ?? []}
            isLoading={isLoading}
          />
        </section>
      </div>
    </div>
  )
}

/** 电脑详情「LoRA」页签：她收的 LoRA，库那种格子 + 虚线添加 + 卸下（第 ⑧ 步）。 */
export function CharacterLorasPane({ card }: { card: CharacterCardRecord }) {
  return <CharacterLoraGrid card={card} />
}

function ImageBand({
  card,
  look,
  save,
}: {
  card: CharacterCardRecord
  look: CharacterLookRecord
  save: SaveLook
}) {
  const t = useTranslations('CharacterRoster')
  const [scope, setScope] = useState<ImageScope>('all')
  /** 素材库选择器开着时在做什么：加几张，或换掉某一格。 */
  const [picking, setPicking] = useState<
    { kind: 'add' } | { kind: 'replace'; slotId: string } | null
  >(null)
  const [menuSlotId, setMenuSlotId] = useState<string | null>(null)
  const usage = useCharacterCardUsage(card.id, true)
  const madeCount = usage.total ?? card.generationCount
  const slots = look.referenceSlots
  const remaining = CHARACTER_CARD.MAX_REFERENCE_SLOTS - slots.length

  const scopes: { id: ImageScope; label: string }[] = [
    { id: 'all', label: t('imagesAll') },
    { id: 'card', label: t('imagesOnCard', { count: slots.length }) },
    { id: 'made', label: t('imagesMade', { count: madeCount }) },
  ]
  const showCard = scope !== 'made'
  const menuSlot = slots.find((slot) => slot.id === menuSlotId) ?? null
  const madeImages = scope === 'card' ? [] : usage.generations

  return (
    <section className="flex flex-col gap-2.5 rounded-2xl bg-card p-3.5 shadow-ring">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-baseline gap-1.5">
          <h3 className="text-sm font-semibold">{t('imagesTitle')}</h3>
          <span className="font-mono text-xs tabular-nums text-muted-foreground">
            {characterImageCount(card)}
          </span>
        </div>
        <div
          role="group"
          aria-label={t('imagesTitle')}
          className="flex gap-0.5 rounded-full bg-fill-strong/85 p-0.5"
        >
          {scopes.map((item) => (
            <button
              key={item.id}
              type="button"
              aria-pressed={scope === item.id}
              onClick={() => setScope(item.id)}
              className={cn(
                'touch-target-y h-6.5 truncate rounded-full px-2.5 text-2xs font-medium outline-none transition-colors duration-fast focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
                scope === item.id
                  ? 'bg-raise font-semibold text-foreground shadow-seg'
                  : 'text-ink-2 hover:text-foreground',
              )}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      <div className="scrollbar-none -mx-3.5 flex h-56 gap-2.5 overflow-x-auto overflow-y-hidden px-3.5">
        {showCard
          ? slots.map((slot) => (
              // 手机：点一张，从底下升起「换一张 · 设为主图 · 移除」（11-13 owner「看着挤」）。
              // ⛔ 每张图上常驻两三颗小白钮：两张并排时一屏六七颗，点中靠运气。
              <button
                key={slot.id}
                type="button"
                onClick={() => setMenuSlotId(slot.id)}
                aria-label={t('imageActions', {
                  label: slot.isPrimary ? t('primary') : t('onCard'),
                })}
                className="relative aspect-4/5 h-full shrink-0 overflow-hidden rounded-xl bg-muted ring-1 ring-inset ring-foreground/8 outline-none transition-transform duration-fast ease-standard active:scale-98 focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none"
              >
                <Image
                  src={slot.url}
                  alt=""
                  fill
                  sizes="(min-width: 1024px) 280px, 45vw"
                  className="object-cover object-top"
                />
                <span className="absolute left-2 top-2 rounded-full bg-black/55 px-2 py-0.5 text-2xs font-medium text-white backdrop-blur-md">
                  {slot.isPrimary ? t('primary') : t('onCard')}
                </span>
              </button>
            ))
          : null}
        {madeImages.map((generation) => (
          <figure
            key={generation.id}
            className="relative aspect-4/5 h-full shrink-0 overflow-hidden rounded-xl bg-muted ring-1 ring-inset ring-foreground/8"
          >
            <Image
              src={generation.thumbnailUrl ?? generation.url}
              alt=""
              fill
              sizes="(min-width: 1024px) 280px, 45vw"
              className="object-cover object-top"
            />
          </figure>
        ))}
        {showCard && remaining > 0 ? (
          <button
            type="button"
            onClick={() => setPicking({ kind: 'add' })}
            className="flex aspect-4/5 h-full shrink-0 flex-col items-center justify-center gap-1.5 rounded-xl border border-dashed border-border bg-muted/40 text-xs text-muted-foreground outline-none transition-colors duration-fast hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Plus className="size-5" aria-hidden />
            {t('addImage')}
          </button>
        ) : null}
        {scope === 'made' && madeImages.length === 0 ? (
          <p className="self-center text-2sm text-muted-foreground">
            {usage.isLoading ? t('loading') : t('noUses')}
          </p>
        ) : null}
      </div>
      {scope !== 'card' && usage.total && usage.total > madeImages.length ? (
        <p className="text-xs text-muted-foreground">
          {t('imagesMore', { count: usage.total - madeImages.length })}
        </p>
      ) : null}

      <ResponsiveMenu
        open={menuSlot !== null}
        onOpenChange={(open) => {
          if (!open) setMenuSlotId(null)
        }}
      >
        <ResponsiveMenuContent
          label={t('imageActions', {
            label: menuSlot?.isPrimary ? t('primary') : t('onCard'),
          })}
        >
          <ResponsiveMenuItem
            onSelect={() => {
              if (menuSlot) setPicking({ kind: 'replace', slotId: menuSlot.id })
            }}
          >
            {t('replaceImage')}
          </ResponsiveMenuItem>
          {menuSlot && !menuSlot.isPrimary ? (
            <ResponsiveMenuItem
              onSelect={() =>
                void save({ slots: makePrimary(slots, menuSlot.id) })
              }
            >
              {t('makePrimary')}
            </ResponsiveMenuItem>
          ) : null}
          {menuSlot && slots.length > 1 ? (
            <ResponsiveMenuItem
              variant="destructive"
              onSelect={() =>
                void save({ slots: removeSlot(slots, menuSlot.id) })
              }
            >
              {t('removeImage')}
            </ResponsiveMenuItem>
          ) : null}
        </ResponsiveMenuContent>
      </ResponsiveMenu>

      <AssetSelectorDialog
        open={picking !== null}
        onOpenChange={(open) => {
          if (!open) setPicking(null)
        }}
        title={t('pickTitle')}
        description={t('addImageHint')}
        mediaType="image"
        multiSelect={picking?.kind === 'add'}
        maxSelection={remaining}
        onConfirmMany={(generations) =>
          void save({ slots: appendSlotImages(slots, generations) })
        }
        onSelect={(generation) => {
          if (picking?.kind === 'replace')
            void save({
              slots: replaceSlotImage(slots, picking.slotId, generation),
            })
        }}
      />
    </section>
  )
}

/** 决定「像不像活人」的核心 4 格（2026-12-03 方向 3）：默认展开，其余背景与酒馆设定收进折叠区。 */
const CORE_PERSON_FIELDS = [
  ['identity', 'fieldIdentity'],
  ['speech', 'fieldSpeech'],
  ['behavior', 'fieldBehavior'],
  ['boundaries', 'fieldBoundaries'],
] as const

/** 设定里的一组（人物 / 对话 / 酒馆）：一块浅灰底，owner 2026-10-15 选原型 A、10-29 定三组。 */
function SettingGroup({
  title,
  children,
  action,
}: {
  title: string
  children: ReactNode
  action?: ReactNode
}) {
  return (
    <div className="flex flex-col gap-4 rounded-2xl bg-muted/60 px-4 py-4 max-md:bg-card max-md:p-3.5 max-md:shadow-ring sm:px-5">
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm font-semibold">{title}</p>
        {action}
      </div>
      {children}
    </div>
  )
}

/**
 * 一格的图钉（角色大项目第 ② 步）：钉住的格她整理聊天时不改、你叫助手改也拦下。
 */
function usePin(card: CharacterCardRecord, save: Save) {
  return (field: CharacterPinnableField) => ({
    pinned: card.pinnedFields.includes(field),
    onPinnedChange: (on: boolean) =>
      void save({
        pinnedFields: on
          ? [...card.pinnedFields, field]
          : card.pinnedFields.filter((item) => item !== field),
      }),
  })
}

/**
 * 人物组的「声音」格（第 ② 步，owner 10-30「从声音库拿」）：绑的那副嗓子 · 试听 · 换。
 * 挑选框就是声音库那一个（`VoicePickerDialog`），公开库的先收藏成音色卡再绑。
 */
function CharacterVoiceField({
  card,
  save,
}: {
  card: CharacterCardRecord
  save: Save
}) {
  const t = useTranslations('CharacterRoster')
  const voice = useVoiceCardDetail(card.voiceCardId)
  const preview = useVoiceSamplePreview()
  const [picking, setPicking] = useState(false)
  const target = voice
    ? {
        id: voice.id,
        url: voice.sampleAudioUrl ?? voice.referenceAudioUrl,
        voiceId: voice.voiceId,
      }
    : null
  const playing = target !== null && preview.playingId === target.id

  return (
    <div className="flex min-w-0 flex-col gap-1">
      <div className="flex min-h-7 items-center gap-1.5 text-xs text-muted-foreground">
        <p>{t('fieldVoice')}</p>
        <span className="flex-1" />
        <button
          type="button"
          data-testid="character-voice-pick"
          onClick={() => setPicking(true)}
          className="touch-target-y h-7 rounded-full px-2 transition-colors duration-fast ease-standard hover:bg-background/70 hover:text-foreground focus-visible:outline-none focus-visible:shadow-focus motion-reduce:transition-none"
        >
          {card.voiceCardId ? t('voiceChange') : t('voicePick')}
        </button>
      </div>
      {card.voiceCardId ? (
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="relative grid size-8 shrink-0 place-items-center overflow-hidden rounded-full bg-background text-muted-foreground">
            {voice?.coverImage ? (
              <Image
                src={voice.coverImage}
                alt=""
                fill
                sizes="32px"
                className="object-cover"
              />
            ) : (
              <Mic className="size-4" aria-hidden />
            )}
          </span>
          <span className="min-w-0 truncate text-base lg:text-sm">
            {voice?.name ?? t('voiceLoading')}
          </span>
          {target && canPreviewVoiceSample(target) ? (
            <button
              type="button"
              aria-pressed={playing}
              onClick={() => preview.toggle(target)}
              className="flex h-7 shrink-0 items-center gap-1 rounded-full bg-background px-2.5 text-xs text-foreground transition-colors duration-fast ease-standard hover:bg-surface-fill focus-visible:outline-none focus-visible:shadow-focus motion-reduce:transition-none"
            >
              {preview.loadingId === target.id ? (
                <Spinner size="sm" />
              ) : playing ? (
                <Square className="size-3" aria-hidden />
              ) : (
                <Play className="size-3" aria-hidden />
              )}
              {playing ? t('voiceStop') : t('voicePreview')}
            </button>
          ) : null}
        </div>
      ) : (
        <p className="text-base leading-relaxed text-muted-foreground lg:text-sm">
          {t('voiceEmpty')}
        </p>
      )}
      <VoicePickerDialog
        open={picking}
        onOpenChange={setPicking}
        onPick={(picked) => {
          preview.stop()
          void save({ voiceCardId: picked.id })
        }}
      />
    </div>
  )
}

/** 设定（2026-12-03 方向 3：核心人格 + 折叠背景/酒馆设定）。配音间顶栏「人设 ▾ → 改设定」也就地开这一块。 */
export function CharacterSettingModule({
  card,
  save,
}: {
  card: CharacterCardRecord
  save: Save
}) {
  const t = useTranslations('CharacterRoster')
  const reading = useCharacterSampleLines(card.id)
  const drafting = useCharacterDialogueDraft(card.id)
  const tErrors = useTranslations('Errors')
  const [speechEditing, setSpeechEditing] = useState(false)
  const pin = usePin(card, save)
  const persona = card.persona
  const draft = draftFromCard(card)
  const written =
    CORE_PERSON_FIELDS.some(([key]) => persona?.[key]?.trim()) ||
    Boolean(persona?.backstory?.trim())

  const draftButton = (kind: CharacterDialogueDraftKind) => (
    <div className="flex flex-col gap-1.5">
      <button
        type="button"
        onClick={() =>
          void drafting.run(kind).then((result) => {
            if (!result) return
            if ('examples' in result)
              void save({ examples: examplesToTavernText(result.examples) })
            else void save({ opening: result.opening })
          })
        }
        disabled={drafting.running !== null}
        className="flex w-fit items-center gap-2 text-sm text-muted-foreground transition-colors duration-fast hover:text-foreground"
      >
        {drafting.running === kind ? <Spinner size="sm" /> : null}
        {drafting.failed === kind
          ? t('draftFailed')
          : t(kind === 'examples' ? 'draftExamples' : 'draftOpening')}
      </button>
      {drafting.failed === kind && drafting.reason ? (
        <p role="status" className="text-xs text-muted-foreground">
          {getApiErrorMessage(tErrors, drafting.reason, t('draftFailed'))}
        </p>
      ) : null}
    </div>
  )

  return (
    // 阅读态里 `{{char}}` / `{{user}}` 换成名字（编辑框里仍是原样的宏）。
    <CardMacroNamesProvider char={card.name}>
      <section className="mb-8 flex flex-col gap-3 max-md:mb-0">
        <h3 className="text-base font-semibold max-md:px-1 max-md:text-xs max-md:font-medium max-md:text-muted-foreground">
          {t('setting')}
        </h3>
        <SettingGroup title={t('settingCore')}>
          {/* 平板（<1280）一列、电脑两列：聚焦决定真人感的核心 4 格 + 日常短对白 + 关系 + 声音。 */}
          <div className="grid gap-x-10 gap-y-5 xl:grid-cols-2">
            {CORE_PERSON_FIELDS.map(([key, label]) => (
              <CharacterTextField
                key={key}
                label={t(label)}
                value={persona?.[key] ?? ''}
                limit={CHARACTER_PERSONA_LIMITS[key]}
                hint={key === 'behavior' ? t('behaviorHint') : undefined}
                onSave={(text) => save({ [key]: text })}
                {...pin(key)}
                {...(key === 'speech'
                  ? {
                      editing: speechEditing,
                      onEditingChange: setSpeechEditing,
                    }
                  : {})}
              />
            ))}
            <div className="flex min-w-0 flex-col gap-2 xl:col-span-2">
              <CharacterTextField
                label={t('fieldExamples')}
                value={draft.examples}
                hint={t('examplesHint')}
                onSave={(text) => save({ examples: text })}
                {...pin('examples')}
              />
              {draft.examples.trim() ? null : draftButton('examples')}
            </div>
            {/* 和你的关系（10-26「更像真人」C）：她整理聊天时自己写，称呼跟着它。 */}
            <CharacterTextField
              label={t('fieldRelationship')}
              value={draft.relationship}
              limit={CHARACTER_PERSONA_LIMITS.relationship}
              hint={t('relationshipHint')}
              onSave={(text) => save({ relationship: text })}
              {...pin('relationship')}
            />
            <CharacterVoiceField card={card} save={save} />
          </div>

          {/* 「试读一下」那一行一直占着位（11-18）：以前写下第一格才插进来，存完一下把下面整块顶下去；
            没写设定时只是看不见、点不到（`invisible` + `inert`），高度不变。 */}
          {written && reading.lines ? (
            <div className="flex max-w-2xl flex-col gap-2.5">
              <p className="text-xs text-muted-foreground">
                {t('readingTitle', { name: card.name })}
              </p>
              <div className="rounded-2xl rounded-tl-sm bg-muted px-3.5 py-3 text-sm leading-7">
                {reading.lines.map((line) => (
                  <p key={line}>{line}</p>
                ))}
              </div>
              <div className="flex items-center gap-2.5">
                {/* 「像她」= 这两句存进对话示例（10-26「更像真人」A）：试读一次攒一次，不想要的去示例里删。 */}
                <Button
                  type="button"
                  size="sm"
                  onClick={() => {
                    const lines = reading.lines ?? []
                    reading.clear()
                    void save({
                      examples: examplesToTavernText(
                        [
                          ...(persona?.examples ?? []),
                          ...lines.map((reply) => ({ user: '', reply })),
                        ].slice(0, CHARACTER_PERSONA_LIMITS.examples),
                      ),
                    })
                  }}
                >
                  {t('readingLike')}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    reading.clear()
                    setSpeechEditing(true)
                  }}
                >
                  {t('readingUnlike')}
                </Button>
              </div>
            </div>
          ) : (
            <div
              data-testid="character-reading-try"
              aria-hidden={!written}
              inert={!written}
              className={cn('flex flex-col gap-1.5', !written && 'invisible')}
            >
              <button
                type="button"
                onClick={() => void reading.run()}
                disabled={reading.isLoading}
                className="flex w-fit items-center gap-2 text-sm text-muted-foreground transition-colors duration-fast hover:text-foreground"
              >
                {reading.isLoading ? <Spinner size="sm" /> : null}
                {reading.error ? t('readingFailed') : t('readingTry')}
              </button>
              {/* 助手那一家跑不了就照实说（owner 2026-10-15「全跟助手」），⛔ 不悄悄换一家。 */}
              {reading.reason && !reading.isLoading ? (
                <p role="status" className="text-xs text-muted-foreground">
                  {getApiErrorMessage(
                    tErrors,
                    reading.reason,
                    t('readingFailed'),
                  )}
                </p>
              ) : null}
            </div>
          )}
        </SettingGroup>
        <SettingOptionalLoreGroup
          card={card}
          draft={draft}
          save={save}
          draftOpeningButton={draftButton('opening')}
        />
      </section>
    </CardMacroNamesProvider>
  )
}

/** 世界书只认条目数（内容原样存着，不在这里改）。 */
function lorebookEntryCount(book: unknown): number {
  if (!book || typeof book !== 'object' || !('entries' in book)) return 0
  const entries = book.entries
  if (Array.isArray(entries)) return entries.length
  return entries && typeof entries === 'object'
    ? Object.keys(entries).length
    : 0
}

/**
 * 折叠区（2026-12-03 方向 3）：背景故事、场景、开场白、学到的说法与酒馆卡扩展设定。
 * 默认收起，避免 11 个大框平铺把人设写成厚重 RPG 百科；点一下随时展开编辑。
 */
function SettingOptionalLoreGroup({
  card,
  draft,
  save,
  draftOpeningButton,
}: {
  card: CharacterCardRecord
  draft: ReturnType<typeof draftFromCard>
  save: Save
  draftOpeningButton: ReactNode
}) {
  const t = useTranslations('CharacterRoster')
  const [open, setOpen] = useState(false)
  const [adding, setAdding] = useState(false)
  const pin = usePin(card, save)
  const greetings = draft.alternateGreetings
  const lorebook = lorebookEntryCount(card.tavern?.characterBook)
  const filledCount = [
    card.persona?.backstory?.trim(),
    draft.scenario.trim(),
    draft.opening.trim(),
    greetings.length > 0 ? 'greetings' : '',
    draft.learnedPhrases.trim(),
    draft.summary.trim(),
    draft.systemPrompt.trim(),
    draft.postHistoryInstructions.trim(),
    lorebook > 0 ? 'lorebook' : '',
  ].filter(Boolean).length

  return (
    <div className="flex flex-col rounded-2xl bg-muted/60 max-md:bg-card max-md:shadow-ring">
      <button
        type="button"
        data-testid="character-setting-more-toggle"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="flex w-full items-center justify-between gap-3 px-4 py-3.5 text-left transition-colors duration-fast hover:text-foreground focus-visible:outline-none focus-visible:shadow-focus sm:px-5"
      >
        <span className="flex items-center gap-2 text-sm font-semibold">
          {t('settingMoreLore')}
          {filledCount > 0 ? (
            <span className="font-normal text-xs text-muted-foreground">
              {t('settingMoreLoreCount', { count: filledCount })}
            </span>
          ) : null}
        </span>
        <ChevronDown
          aria-hidden
          className={cn(
            'size-4 shrink-0 text-muted-foreground transition-transform duration-fast ease-standard motion-reduce:transition-none',
            open && 'rotate-180',
          )}
        />
      </button>
      {open ? (
        <div className="flex flex-col gap-5 border-t border-border/60 px-4 pt-4 pb-5 sm:px-5">
          <div className="grid gap-x-10 gap-y-5 xl:grid-cols-2">
            <CharacterTextField
              label={t('fieldBackstory')}
              value={card.persona?.backstory ?? ''}
              limit={CHARACTER_PERSONA_LIMITS.backstory}
              className="xl:col-span-2"
              onSave={(text) => save({ backstory: text })}
              {...pin('backstory')}
            />
            <CharacterTextField
              label={t('fieldScenario')}
              value={draft.scenario}
              limit={CHARACTER_PERSONA_LIMITS.scenario}
              onSave={(text) => save({ scenario: text })}
              {...pin('scenario')}
            />
            <div className="flex min-w-0 flex-col gap-2">
              <CharacterTextField
                label={t('fieldOpening')}
                value={draft.opening}
                limit={CHARACTER_PERSONA_LIMITS.opening}
                onSave={(text) => save({ opening: text })}
                {...pin('opening')}
              />
              {draft.opening.trim() ? null : draftOpeningButton}
            </div>
            {/* 学到的说法（10-26「更像真人」F）：聊天里从你的话学来的。 */}
            <CharacterTextField
              label={t('fieldLearnedPhrases')}
              value={draft.learnedPhrases}
              hint={t('learnedPhrasesHint')}
              onSave={(text) => save({ learnedPhrases: text })}
              {...pin('learnedPhrases')}
            />
            <div className="flex min-w-0 flex-col gap-3">
              {greetings.map((greeting, index) => (
                <CharacterTextField
                  key={`${index}-${greeting}`}
                  label={t('alternateGreetingLabel', { index: index + 1 })}
                  value={greeting}
                  limit={CHARACTER_PERSONA_LIMITS.opening}
                  hint={t('alternateGreetingHint')}
                  onSave={(text) =>
                    save({
                      alternateGreetings: text
                        ? greetings.map((item, i) =>
                            i === index ? text : item,
                          )
                        : greetings.filter((_, i) => i !== index),
                    })
                  }
                />
              ))}
              {greetings.length < TAVERN_CARD.MAX_ALTERNATE_GREETINGS ? (
                <button
                  type="button"
                  onClick={() => setAdding(true)}
                  className="flex w-fit items-center gap-1 text-xs text-muted-foreground transition-colors duration-fast hover:text-foreground"
                >
                  <Plus className="size-3.5" aria-hidden />
                  {t('alternateGreetingAdd')}
                </button>
              ) : null}
              <CharacterFieldEditor
                open={adding}
                label={t('alternateGreetingLabel', {
                  index: greetings.length + 1,
                })}
                value=""
                limit={CHARACTER_PERSONA_LIMITS.opening}
                onSave={(text) =>
                  save({ alternateGreetings: [...greetings, text] })
                }
                onClose={() => setAdding(false)}
              />
            </div>
            <CharacterTextField
              label={t('fieldSummary')}
              value={draft.summary}
              limit={CHARACTER_CARD.SUMMARY_MAX_LENGTH}
              hint={t('summaryWhat')}
              onSave={(text) => save({ summary: text })}
            />
            <CharacterTextField
              label={t('fieldSystemPrompt')}
              value={draft.systemPrompt}
              hint={t('systemPromptWhat')}
              onSave={(text) => save({ systemPrompt: text })}
            />
            <CharacterTextField
              label={t('fieldPostHistory')}
              value={draft.postHistoryInstructions}
              hint={t('postHistoryWhat')}
              onSave={(text) => save({ postHistoryInstructions: text })}
            />
            <div className="flex min-w-0 flex-col gap-1">
              <p className="flex min-h-7 items-center text-xs text-muted-foreground">
                {t('fieldLorebook')}
              </p>
              <p className="text-xs text-muted-foreground">
                {t('lorebookWhat')}
              </p>
              <p className="text-base leading-relaxed lg:text-sm">
                {lorebook
                  ? t('lorebookCount', { count: lorebook })
                  : t('emptyField')}
              </p>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  )
}

function TagsModule({
  card,
  look,
  save,
  saveLook,
  bare = false,
}: {
  card: CharacterCardRecord
  look: CharacterLookRecord
  save: Save
  saveLook: SaveLook
  /** 电脑详情页签里：⛔ 顶上那道分隔线。 */
  bare?: boolean
}) {
  const t = useTranslations('CharacterRoster')
  const locale = useLocale()
  const tagWork = characterWork(card, locale).tag
  const tagWorkLabel = tagWork ? workLabelFromTag(tagWork, locale) : null

  return (
    <section
      className={cn(
        'flex flex-col gap-4',
        !bare &&
          'mb-8 border-t border-border pt-6 max-md:mb-0 max-md:rounded-2xl max-md:border-0 max-md:bg-card max-md:p-3.5 max-md:shadow-ring',
      )}
    >
      <div className="flex flex-col gap-1.5">
        <p className="text-xs text-muted-foreground">{t('fieldTags')}</p>
        {/* 标签是一段逗号隔开的字（owner 2026-10-24 ㉘），与标签台同一个写法。 */}
        <CharacterInlineField
          multiline
          value={look.tags.join(', ')}
          label={t('fieldTags')}
          placeholder={t('tagsTitle')}
          onCommit={(text) => saveLook({ tags: splitCharacterTags(text) })}
          className="font-mono text-base lg:text-xs"
        />
      </div>
      <div className="grid max-w-3xl gap-x-11 gap-y-4 sm:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-1">
          <p className="text-xs text-muted-foreground">{t('fieldWork')}</p>
          <CharacterInlineField
            value={card.workOverride ?? ''}
            label={t('fieldWork')}
            placeholder={
              tagWorkLabel
                ? t('workFromTag', { work: tagWorkLabel })
                : t('workNoTag')
            }
            onCommit={(work) => save({ work })}
            className="text-base lg:text-sm"
          />
        </div>
      </div>
    </section>
  )
}

/**
 * 她的 LoRA（角色③，owner 2026-10-22「顶多可以查看」）：只读。收进来在 LoRA 库详情
 * 「加到角色…」或从「用她 ▾」训练，挂在 LoRA 台「从角色选」。挂在某套造型下的
 * 标出造型名（角色④）。
 */
function LorasModule({ card }: { card: CharacterCardRecord }) {
  const t = useTranslations('CharacterRoster')
  const tLooks = useTranslations('CharacterLooks')
  const { groups, isLoading } = useCharacterLoras(card.id)
  const loras = groups[0]?.loras ?? []
  const lookName = (lookId: string | null) => {
    const look = lookId
      ? card.looks.find((item) => item.id === lookId)
      : undefined
    return look ? lookLabel(look, card.looks, tLooks) : null
  }
  return (
    <section className="mb-8 flex flex-col gap-3 border-t border-border pt-6 max-md:mb-0 max-md:rounded-2xl max-md:border-0 max-md:bg-card max-md:p-3.5 max-md:shadow-ring">
      <p className="text-xs font-medium text-muted-foreground">
        {t('fieldLoras')}
      </p>
      {isLoading && loras.length === 0 ? (
        <Spinner />
      ) : loras.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('lorasEmpty')}</p>
      ) : (
        <ul className="flex max-w-3xl flex-wrap gap-2">
          {loras.map((lora) => (
            <li
              key={lora.id}
              className="flex min-w-0 items-center gap-2 rounded-lg bg-muted/60 py-1 pl-1 pr-3 text-sm"
            >
              {lora.coverImageUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={proxyCivitaiImageUrl(lora.coverImageUrl)}
                  alt=""
                  loading="lazy"
                  decoding="async"
                  className="size-8 shrink-0 rounded-md bg-muted object-cover"
                />
              ) : null}
              <span className="min-w-0 truncate">{lora.name}</span>
              <span className="shrink-0 text-xs text-muted-foreground">
                {[lookName(lora.lookId), lora.baseModelFamily]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

function DeleteCharacter({
  name,
  onDelete,
}: {
  name: string
  onDelete(): Promise<boolean>
}) {
  const t = useTranslations('CharacterRoster')
  const [confirming, setConfirming] = useState(false)
  return confirming ? (
    <div className="flex flex-col gap-2.5 max-md:rounded-2xl max-md:bg-card max-md:p-3.5 max-md:shadow-ring">
      <p className="text-sm">{t('deleteConfirm', { name })}</p>
      <div className="flex gap-2.5">
        <Button
          type="button"
          variant="destructive"
          size="sm"
          className="rounded-full"
          onClick={() => void onDelete()}
        >
          {t('delete')}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="rounded-full"
          onClick={() => setConfirming(false)}
        >
          {t('cancel')}
        </Button>
      </div>
    </div>
  ) : (
    <button
      type="button"
      onClick={() => setConfirming(true)}
      className="touch-target-y text-sm text-muted-foreground outline-none transition-colors duration-fast hover:text-status-risk focus-visible:ring-2 focus-visible:ring-ring max-md:w-full max-md:rounded-2xl max-md:bg-card max-md:py-3 max-md:text-center max-md:font-medium max-md:text-status-risk max-md:shadow-ring max-md:active:bg-muted"
    >
      {t('deleteCharacter')}
    </button>
  )
}
