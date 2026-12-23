'use client'

import { useEffect, useRef } from 'react'
import { z } from 'zod'

import {
  isAspectRatio,
  VIDEO_GENERATION,
  type AspectRatio,
} from '@/constants/config'
import {
  DEFAULT_IMAGE_BATCH_COUNT,
  isImageBatchCount,
  type ImageBatchCount,
} from '@/constants/studio'
import {
  NovelAiCharacterDraftSchema,
  NovelAiSceneTextDraftsSchema,
} from '@/types/novelai'
import { TagChipListSchema } from '@/types/tag-composer'
import { VideoLoraStackSchema } from '@/types/video-lora'
import {
  AdvancedParamsSchema,
  CharacterImagePickSchema,
  RecipeUsageSchema,
} from '@/types'
import type { AssistantWorkspace } from '@/types/assistant-workspace'
import type { StudioFormState } from '@/contexts/studio-context'
import { logger } from '@/lib/logger'

export type StudioDraftWorkspace = Extract<
  AssistantWorkspace,
  'image-natural' | 'image-tags' | 'video'
>

const ReferenceUrlSchema = z.string().regex(/^https?:\/\//)
const StudioDraftSchema = z.object({
  prompt: z.string().default(''),
  advancedParams: AdvancedParamsSchema.extend({
    novelAiLayout: NovelAiCharacterDraftSchema.optional(),
    novelAiSceneTexts: NovelAiSceneTextDraftsSchema.optional(),
    resolution: AdvancedParamsSchema.shape.resolution.catch(undefined),
  }).default({}),
  searchGrounding: z.boolean().catch(false).default(false),
  aspectRatio: z
    .custom<AspectRatio>(
      (value) => typeof value === 'string' && isAspectRatio(value),
    )
    .catch('1:1'),
  selectedOptionId: z.string().nullable().default(null),
  modelSelectionTouched: z.boolean().default(false),
  imageBatchCount: z
    .custom<ImageBatchCount>(
      (value) => typeof value === 'number' && isImageBatchCount(value),
    )
    .default(DEFAULT_IMAGE_BATCH_COUNT),
  extraModelOptionIds: z.array(z.string()).default([]),
  recipeUsage: RecipeUsageSchema.nullable().default(null),
  tagChips: TagChipListSchema.default([]),
  tagNegativeChips: TagChipListSchema.default([]),
  referenceImages: z.array(ReferenceUrlSchema).default([]),
  videoDuration: z
    .number()
    .positive()
    .default(VIDEO_GENERATION.DEFAULT_DURATION),
  videoResolution: z.string().nullable().default(null),
  videoAudioRefs: z
    .array(
      z.object({
        id: z.string(),
        url: ReferenceUrlSchema,
        fileName: z.string(),
        ownerName: z.string().optional(),
      }),
    )
    .default([]),
  videoFrameSlots: z
    .object({
      first: ReferenceUrlSchema.nullable(),
      last: ReferenceUrlSchema.nullable(),
    })
    .default({ first: null, last: null }),
  videoReferenceVideos: z.array(ReferenceUrlSchema).default([]),
  videoGenerateAudio: z.boolean().nullable().default(null),
  /**
   * 在场角色（挑的图 / 造型）。角色选择住在 `useCharacterCards` 的本地 state 里，
   * 工作台整份重挂（刷新、错误边界恢复……）时和提示词一样要回来 —— 只回来参考图、
   * 角色却没了，用户看到的就是「出完图角色被摘掉」（11-19 真机走查）。
   * 坏数据只丢这一格。
   */
  characters: z
    .object({
      activeCardIds: z.array(z.string()),
      imagePicks: z.record(z.string(), z.array(CharacterImagePickSchema)),
      lookIds: z.record(z.string(), z.string()),
      novelAiPreciseReference: z.boolean(),
    })
    .optional()
    .catch(undefined),
})

// 视频草稿允许零权重并保存名字和轮次，图片草稿继续按原来的 LoRA 契约校验。
const VideoDraftSchema = StudioDraftSchema.extend({
  advancedParams: StudioDraftSchema.shape.advancedParams
    .unwrap()
    .extend({
      loras: VideoLoraStackSchema.optional(),
    })
    .default({}),
})
export type StudioDraft =
  | z.infer<typeof StudioDraftSchema>
  | z.infer<typeof VideoDraftSchema>
export type StudioDraftCharacters = NonNullable<StudioDraft['characters']>
/** 角色那份 state 是只读的（`useCharacterCards`），存进草稿时拷一份。 */
interface StudioDraftCharactersInput {
  activeCardIds: readonly string[]
  imagePicks: Readonly<
    Record<
      string,
      readonly StudioDraftCharacters['imagePicks'][string][number][]
    >
  >
  lookIds: Readonly<Record<string, string>>
  novelAiPreciseReference: boolean
}
export const EMPTY_STUDIO_DRAFT: StudioDraft = StudioDraftSchema.parse({})

/** 表单此刻那一份草稿（台上记的就是它）。 */
export function buildStudioDraft(
  state: StudioFormState,
  referenceImages: readonly string[],
  characters?: StudioDraftCharactersInput,
): StudioDraft {
  return {
    ...(characters
      ? {
          characters: {
            activeCardIds: [...characters.activeCardIds],
            imagePicks: Object.fromEntries(
              Object.entries(characters.imagePicks).map(([id, picks]) => [
                id,
                [...picks],
              ]),
            ),
            lookIds: { ...characters.lookIds },
            novelAiPreciseReference: characters.novelAiPreciseReference,
          },
        }
      : {}),
    prompt: state.prompt,
    advancedParams: state.advancedParams,
    searchGrounding: state.searchGrounding,
    referenceImages: [...referenceImages],
    aspectRatio: state.aspectRatio,
    selectedOptionId: state.selectedOptionId,
    modelSelectionTouched: state.modelSelectionTouched ?? false,
    imageBatchCount: state.imageBatchCount,
    extraModelOptionIds: state.extraModelOptionIds,
    recipeUsage: state.recipeUsage,
    tagChips: state.tagChips,
    tagNegativeChips: state.tagNegativeChips,
    videoDuration: state.videoDuration,
    videoResolution: state.videoResolution,
    videoAudioRefs: state.videoAudioRefs,
    videoFrameSlots: state.videoFrameSlots,
    videoReferenceVideos: state.videoReferenceVideos,
    videoGenerateAudio: state.videoGenerateAudio,
  }
}

function draftStorageKey(
  workspace: StudioDraftWorkspace,
  userId: string | null,
): string {
  return `pv:studio-draft:${workspace}:${userId ?? 'anonymous'}`
}

/**
 * 草稿按账号存在本机：关掉标签页再回来，没发出去的词还在。
 * ⚠ 只有「先搜再画」按会话记、默认关（owner 2026-10-07），所以它单独进 sessionStorage。
 */
function saveDraft(key: string, draft: StudioDraft): void {
  const { searchGrounding, ...rest } = draft
  try {
    localStorage.setItem(key, JSON.stringify(rest))
    sessionStorage.setItem(`${key}:search`, String(searchGrounding))
  } catch (error) {
    logger.warn('Studio draft save failed', {
      error: error instanceof Error ? error.message : String(error),
    })
  }
}

function loadDraft(
  key: string,
  workspace: StudioDraftWorkspace,
): StudioDraft | undefined {
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return undefined
    const schema = workspace === 'video' ? VideoDraftSchema : StudioDraftSchema
    const parsed = schema.safeParse({
      ...JSON.parse(raw),
      searchGrounding: sessionStorage.getItem(`${key}:search`) === 'true',
    })
    return parsed.success ? parsed.data : undefined
  } catch (error) {
    logger.warn('Studio draft restore failed', {
      error: error instanceof Error ? error.message : String(error),
    })
    return undefined
  }
}

/**
 * 替那一台记下一份草稿：它下次挂上时照这份恢复（首页「去图片台接着改」，第 9g 步）。
 * ⚠ 只在那一台**没挂着**时有用（挂着的台只认自己表单里的那份）。
 */
export function writeStudioDraft(
  workspace: StudioDraftWorkspace,
  userId: string,
  draft: StudioDraft,
): void {
  saveDraft(draftStorageKey(workspace, userId), draft)
}

export function useStudioDraft({
  userId,
  workspace,
  enabled,
  draft,
  onRestore,
}: {
  userId: string | null
  workspace: StudioDraftWorkspace
  enabled: boolean
  draft: StudioDraft
  onRestore: (draft: StudioDraft, applyTransfer: boolean) => void
}) {
  const loaded = useRef<{
    key: string
    userId: string | null
    workspace: StudioDraftWorkspace
  } | null>(null)
  const drafts = useRef(new Map<string, StudioDraft>())
  const skipSnapshot = useRef<StudioDraft | null>(null)

  useEffect(() => {
    if (!enabled || (!userId && !loaded.current)) return
    const key = draftStorageKey(workspace, userId)
    const previous = loaded.current
    if (previous?.key !== key) {
      loaded.current = { key, userId, workspace }
      skipSnapshot.current = draft
      const initial =
        !previous ||
        (previous.userId === null && previous.workspace === workspace)
      if (
        initial &&
        (draft.prompt ||
          draft.advancedParams.negativePrompt ||
          (workspace === 'video' && draft.advancedParams.loras?.length) ||
          draft.referenceImages.length ||
          (draft.advancedParams.novelAi?.preciseReferences?.length ?? 0) > 0)
      ) {
        drafts.current.set(key, draft)
        skipSnapshot.current = null
      } else {
        const restored =
          drafts.current.get(key) ??
          (userId ? loadDraft(key, workspace) : undefined) ??
          EMPTY_STUDIO_DRAFT
        drafts.current.set(key, restored)
        onRestore(
          restored,
          Boolean(
            previous &&
            previous.userId === userId &&
            previous.workspace !== workspace,
          ),
        )
        return
      }
    }
    if (skipSnapshot.current === draft) return
    drafts.current.set(key, draft)
    if (userId) saveDraft(key, draft)
  }, [userId, workspace, enabled, draft, onRestore])
}
