'use client'

import { useState } from 'react'
import { useTranslations } from 'next-intl'

import { CHARACTER_PERSONA_LIMITS } from '@/constants/cards/character-card'
import type { CharacterCardRecord, UpdateCharacterCardRequest } from '@/types'
import { Pin, Plus, X } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { IconTooltip } from '@/components/ui/tooltip'
import {
  draftFromCard,
  updateFromDraft,
  type CharacterCardDraft,
} from '@/features/cards/hooks/use-character-card-editor'
import { cn } from '@/lib/utils'

/**
 * **她在意的东西**（角色大项目第 ④ 步，owner 10-30）：详情左栏一排小签。
 *
 * ⭐ 你能加（「＋」原地输入，回车加）、能去（悬停出 ×）；她出门照着找（不全照，留一个给别的），
 *   回来也会自己加减 —— 右上图钉钉住，她就动不了。
 * ⭐ 空着照旧：她按设定自己想去看什么。
 */
export function CharacterInterests({
  card,
  onUpdate,
}: {
  card: CharacterCardRecord
  onUpdate(data: UpdateCharacterCardRequest): Promise<boolean>
}) {
  const t = useTranslations('CharacterRoster')
  const interests = card.persona?.interests ?? []
  const pinned = card.pinnedFields.includes('interests')
  const [adding, setAdding] = useState(false)
  const [text, setText] = useState('')
  const full = interests.length >= CHARACTER_PERSONA_LIMITS.interests

  const save = (patch: Partial<CharacterCardDraft>) =>
    onUpdate(updateFromDraft(card, { ...draftFromCard(card), ...patch }))

  const add = async () => {
    const item = text.trim()
    if (!item) {
      setAdding(false)
      return
    }
    if (await save({ interests: [...interests, item] })) setText('')
  }

  return (
    <section className="flex flex-col gap-2" data-testid="character-interests">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-2xs text-muted-foreground">
          {t('interestsTitle')}
        </h2>
        <IconTooltip label={pinned ? t('pinnedHint') : t('pinHint')}>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-pressed={pinned}
            aria-label={
              pinned
                ? t('unpinField', { field: t('interestsTitle') })
                : t('pinField', { field: t('interestsTitle') })
            }
            onClick={() =>
              void save({
                pinnedFields: pinned
                  ? card.pinnedFields.filter((field) => field !== 'interests')
                  : [...card.pinnedFields, 'interests'],
              })
            }
            className={cn(pinned && 'text-foreground')}
          >
            <Pin
              weight={pinned ? 'fill' : 'regular'}
              className="size-3.5"
              aria-hidden
            />
          </Button>
        </IconTooltip>
      </div>
      {interests.length === 0 && !adding ? (
        <p className="text-2sm text-muted-foreground">{t('interestsEmpty')}</p>
      ) : null}
      <ul className="flex flex-wrap gap-1.5">
        {interests.map((item) => (
          <li
            key={item}
            className="group flex h-7 items-center gap-0.5 rounded-full bg-muted pr-1 pl-3 text-2sm"
          >
            <span className="max-w-40 truncate">{item}</span>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={t('interestsRemove', { item })}
              onClick={() =>
                void save({
                  interests: interests.filter((other) => other !== item),
                })
              }
              className="opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100 motion-reduce:transition-none"
            >
              <X aria-hidden />
            </Button>
          </li>
        ))}
        {adding ? (
          <li>
            <Input
              autoFocus
              value={text}
              maxLength={CHARACTER_PERSONA_LIMITS.interestChars}
              placeholder={t('interestsPlaceholder')}
              aria-label={t('interestsAdd')}
              onChange={(event) => setText(event.target.value)}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return
                if (event.key === 'Enter') {
                  event.preventDefault()
                  void add()
                }
                if (event.key === 'Escape') {
                  // 只收起输入框：⛔ 冒到库那一层把详情关掉。
                  event.stopPropagation()
                  setText('')
                  setAdding(false)
                }
              }}
              onBlur={() => {
                if (!text.trim()) setAdding(false)
              }}
              className="h-7 w-32 px-3 coarse:h-7"
            />
          </li>
        ) : full ? null : (
          <li>
            <IconTooltip label={t('interestsAdd')}>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={t('interestsAdd')}
                onClick={() => setAdding(true)}
                className="size-7 border border-dashed border-border"
              >
                <Plus className="size-3.5" aria-hidden />
              </Button>
            </IconTooltip>
          </li>
        )}
      </ul>
    </section>
  )
}
