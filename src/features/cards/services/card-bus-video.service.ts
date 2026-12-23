import 'server-only'

import {
  getModelById,
  isH3RunnerModel,
  isH3RunnerReferenceModel,
} from '@/constants/models'
import { resolveVideoSendModelId } from '@/constants/video-node-modes'
import { getVideoModelSendContract } from '@/constants/video-model-send-plan'
import type { CardBusCharacter } from '@/lib/card-bus-compile'
import { h3OffscreenOnly } from '@/lib/h3-dialogue'
import { isSafeUrl } from '@/lib/url-guard'
import { GenerateImageServiceError } from '@/services/image/generate-image.service'
import type { GenerateVideoRequest } from '@/types'
import { loadCardBusCharacters } from '@/features/cards/services/card-bus.service'

/**
 * 卡片总线的**视频出口**（画布镜头里 @她，画布用角色 ④ 第 2 片，owner 09-28）。
 *
 * ⭐ 在场的角色 = `characterCardIds`；每位带哪几张 = `characterImagePicks`（与图片出口
 *   同一份形状、同一个装载器，按本人校验）。没挑的角色只带主图 1 张。
 * ⭐ 追加在请求自带的参考图**后面**，按这个端点一次能收几张封顶，已有的同一张不重复。
 * 自建 H3 还带音色。画外发言者仅带声音，原文保留到 Worker 再按句编排。
 */
export async function withCharacterVideoReferences(
  userId: string,
  input: GenerateVideoRequest,
): Promise<GenerateVideoRequest & { h3CastPrompt?: string }> {
  const h3 = isH3RunnerModel(input.modelId)
  if (!input.characterCardIds?.length && !h3) return input
  const sound =
    h3 && input.generateAudio !== false && !input.h3RefineParentGenerationId
  const characters = await loadCardBusCharacters(
    userId,
    input.characterCardIds ?? [],
    input.characterImagePicks,
    input.characterLookIds,
    sound,
  )
  const model = getModelById(input.modelId)
  const hidden = h3 ? h3OffscreenOnly(input.prompt) : undefined
  if (h3 && !sound) {
    input = { ...input, audioUrls: undefined, audioBindings: undefined }
  } else if (sound) {
    input = withH3Voices(input, characters)
  }
  if (h3 && model && !input.h3RefineParentGenerationId) {
    const hasCardImages = characters.some(
      (c) => c.slots.length && !hidden?.has(c.name),
    )
    if (hasCardImages || input.audioUrls?.length || input.h3ReferenceRegions) {
      input = {
        ...input,
        modelId: resolveVideoSendModelId(
          input.modelId,
          model.adapterType,
          true,
        ),
      }
    }
  }
  if (!characters.length) return input
  const cap = model
    ? getVideoModelSendContract(input.modelId, model.adapterType).slots.images
    : null
  const existing = input.referenceImages?.length
    ? input.referenceImages
    : input.referenceImage
      ? [input.referenceImage]
      : []
  const images = [...existing]
  const cast: string[] = []
  for (const character of characters) {
    if (hidden?.has(character.name)) continue
    const picked = input.characterImagePicks?.[character.cardId]
    const slots = picked?.length ? character.slots : character.slots.slice(0, 1)
    for (const slot of slots) {
      let index = images.indexOf(slot.url)
      if (index < 0) {
        if (typeof cap === 'number' && images.length >= cap) continue
        index = images.push(slot.url) - 1
      }
      if (sound && isH3RunnerReferenceModel(input.modelId)) {
        cast.push(`<Picture ${index + 1}> 对应${character.name}。`)
      }
    }
  }
  if (!cast.length && images.length === existing.length) return input
  return {
    ...input,
    referenceImages: images,
    ...(cast.length ? { h3CastPrompt: cast.join('') } : {}),
  }
}

function invalidVoice(message: string): never {
  throw new GenerateImageServiceError('VALIDATION_ERROR', message, 400)
}

/** Preserve manual slot numbers. Match labels by URL even if supplied out of order. */
function withH3Voices(
  input: GenerateVideoRequest,
  characters: CardBusCharacter[],
): GenerateVideoRequest {
  const manual = input.audioBindings ?? []
  const urls = input.audioUrls?.length
    ? input.audioUrls
    : manual.map(({ url }) => url)
  const labels = new Map(
    manual.map(({ url, characterName }) => [url, characterName]),
  )
  if (
    labels.size !== manual.length ||
    manual.some(({ url }) => !urls.includes(url))
  ) {
    invalidVoice('Each H3 voice binding must match one reference clip.')
  }
  const bindings: NonNullable<GenerateVideoRequest['audioBindings']> = []
  const speakers = new Set<string>()
  const used = new Set<string>()
  function add(url: string, characterName?: string) {
    if (!isSafeUrl(url))
      invalidVoice('H3 voice references require a public HTTPS URL.')
    if (used.has(url) || (characterName && speakers.has(characterName))) {
      invalidVoice('Use a distinct H3 voice sample and name for each speaker.')
    }
    used.add(url)
    if (characterName) speakers.add(characterName)
    bindings.push(characterName ? { url, characterName } : { url })
  }
  for (const url of urls) {
    const name =
      labels.get(url) ??
      characters.find((c) => c.voiceSampleUrl === url)?.name ??
      (characters.length === 1 && urls.length === 1
        ? characters[0].name
        : undefined)
    add(url, name)
  }
  for (const character of characters) {
    if (!character.voiceSampleUrl || speakers.has(character.name)) continue
    if (characters.some((c) => c !== character && c.name === character.name)) {
      invalidVoice('H3 voice bindings require unique character names.')
    }
    add(character.voiceSampleUrl, character.name)
  }
  if (!bindings.length) return input
  return {
    ...input,
    audioUrls: bindings.map(({ url }) => url),
    audioBindings: bindings,
  }
}
