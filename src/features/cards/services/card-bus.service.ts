import 'server-only'

import { deriveCardHandleBase } from '@/lib/card-bus'
import {
  toCardBusCharacter,
  type CardBusCharacter,
} from '@/lib/card-bus-compile'
import { db } from '@/lib/db'
import { readReferenceSlots } from '@/features/cards/services/character-card.mapper'
import type { CharacterImagePick, CharacterReferenceSlot } from '@/types'

/**
 * **卡片总线唯一的读卡入口**（进度表 35 · 第 ⑤ 片）：按 id 读一组角色卡，产出
 * 中间形态（`CardBusCharacter[]`），顺序与传进来的 id 一致（第一个 = 焦点角色）。
 *
 * ⚠ 只认本人、未删的卡；读不到的 id 静默略过（卡在别处被删了不该让出图失败）。
 * ⚠ 参考槽坏了或还空着，这张卡只进文字，⛔ 不让出图失败。
 */
export async function loadCardBusCharacters(
  userId: string,
  cardIds: readonly string[],
  /**
   * 工作台上**挑了哪几张**（owner 09-27）：有挑的角色只送这几张、按挑的顺序；
   * 卡上的图按槽 id 认，「用她出的」按生成记录 id 认（只认本人的图片生成）。
   * 挑的全都认不出时退回自动排，⛔ 不让这个角色一张图都不带。
   */
  picks?: Readonly<Record<string, readonly CharacterImagePick[]>>,
  /**
   * 每位用哪套造型（角色④，键 = 角色卡 id）。没给或认不出 = 默认造型。
   * 挑的图（`picks` 的槽 id）在这套造型的参考槽里认。
   */
  lookIds?: Readonly<Record<string, string>>,
  includeVoice = false,
): Promise<CardBusCharacter[]> {
  const ids = [...new Set(cardIds)]
  if (ids.length === 0) return []
  const rows = await db.characterCard.findMany({
    where: { id: { in: ids }, userId, isDeleted: false },
    select: {
      id: true,
      version: true,
      handle: true,
      name: true,
      voiceCard: includeVoice && {
        select: {
          userId: true,
          isDeleted: true,
          referenceAudioUrl: true,
          sampleAudioUrl: true,
        },
      },
      extensions: true,
      looks: {
        select: {
          id: true,
          isDefault: true,
          description: true,
          tags: true,
          referenceSlots: true,
        },
      },
    },
  })
  const byId = new Map(rows.map((row) => [row.id, row]))
  const pickedGenerationIds = [
    ...new Set(
      ids.flatMap((id) =>
        (picks?.[id] ?? []).flatMap((pick) =>
          'generationId' in pick ? [pick.generationId] : [],
        ),
      ),
    ),
  ]
  const generationUrls = pickedGenerationIds.length
    ? new Map(
        (
          await db.generation.findMany({
            where: {
              id: { in: pickedGenerationIds },
              userId,
              outputType: 'IMAGE',
            },
            select: { id: true, url: true },
          })
        ).map((row) => [row.id, row.url]),
      )
    : new Map<string, string>()
  return ids.flatMap((id) => {
    const row = byId.get(id)
    if (!row) return []
    const wanted = lookIds?.[id]
    const look =
      (wanted && row.looks.find((item) => item.id === wanted)) ||
      row.looks.find((item) => item.isDefault) ||
      row.looks[0]
    const cardSlots = readReferenceSlots(look?.referenceSlots)
    const chosen = pickedSlots(picks?.[id], cardSlots, generationUrls)
    const slots = chosen.length ? chosen : cardSlots
    const voice = row.voiceCard
    const voiceSampleUrl =
      includeVoice && voice?.userId === userId && !voice.isDeleted
        ? voice.referenceAudioUrl?.trim() || voice.sampleAudioUrl?.trim()
        : undefined
    const character = toCardBusCharacter({
      id: row.id,
      version: row.version,
      handle: row.handle ?? deriveCardHandleBase(row.name),
      name: row.name,
      lookId: look?.id ?? null,
      description: look?.description ?? null,
      tags: look?.tags ?? [],
      extensions: row.extensions,
      slots,
      ...(chosen.length ? { keepOrder: true } : {}),
    })
    if (voiceSampleUrl) character.voiceSampleUrl = voiceSampleUrl
    return [character]
  })
}

/**
 * 只记归属的角色（LoRA 台）：留下本人、未删的那几位，顺序同传入；⛔ 不读卡内容。
 */
export async function ownedCharacterCardIds(
  userId: string,
  cardIds: readonly string[],
): Promise<string[]> {
  const ids = [...new Set(cardIds)]
  if (ids.length === 0) return []
  const rows = await db.characterCard.findMany({
    where: { id: { in: ids }, userId, isDeleted: false },
    select: { id: true },
  })
  const owned = new Set(rows.map((row) => row.id))
  return ids.filter((id) => owned.has(id))
}

/** 挑的那几张 → 参考槽（按挑的顺序）；认不出的略过。 */
function pickedSlots(
  picks: readonly CharacterImagePick[] | undefined,
  cardSlots: readonly CharacterReferenceSlot[],
  generationUrls: ReadonlyMap<string, string>,
): CharacterReferenceSlot[] {
  if (!picks?.length) return []
  return picks.flatMap((pick): CharacterReferenceSlot[] => {
    if ('slotId' in pick) {
      const slot = cardSlots.find((item) => item.id === pick.slotId)
      return slot ? [slot] : []
    }
    const url = generationUrls.get(pick.generationId)
    return url
      ? [
          {
            id: `generation:${pick.generationId}`,
            role: 'identity',
            url,
            isPrimary: false,
            origin: 'generation',
            generationId: pick.generationId,
          },
        ]
      : []
  })
}
