import 'server-only'

import { ACCOUNT_EXPORT } from '@/constants/account'
import { db } from '@/lib/db'
import type { Prisma } from '@/lib/generated/prisma/client'
import { logger } from '@/lib/logger'
import { ensureUser } from '@/services/user.service'

/**
 * 导出我的数据：一个 JSON 文件，边读库边往外写，每张表按主键一页页翻，几万件作品也只占一页的内存。
 *
 * 每张按人存的表给不给（新表没登记，account-export.service.test.ts 会红）：
 * - 给：`PROFILE_MODELS`（一人一行，跟着资料走）和 `SECTIONS`（一节一张表）；
 * - 不给：`WITHHELD_MODELS`，后面写着原因。
 * 列也是挑着给。存储路径、服务商那边的编号、助手内部的历史摘要都不在里面；
 * 软删的行还在库里，照样给。
 */
export const PROFILE_MODELS: readonly Prisma.ModelName[] = [
  'UserCreativePreference',
  'AssistantPersona',
  'PromptTagStack',
]

export const WITHHELD_MODELS: Partial<Record<Prisma.ModelName, string>> = {
  UserApiKey: '钥匙',
  McpToken: '令牌',
  AssistantTurnRecord: '助手每一轮的工作过程，隐私说明写明不进导出',
  FreeTierSlot: '每日免费次数的计数，没有内容',
}

interface Page {
  where: { userId: string; id: { gt: string } }
  orderBy: { id: 'asc' }
  take: number
}

interface ExportSection {
  model: Prisma.ModelName
  pageSize?: number
  read: (page: Page) => Promise<{ id: string }[]>
}

function fields<const Key extends string>(...keys: Key[]) {
  return Object.fromEntries(keys.map((key) => [key, true])) as Record<Key, true>
}

export const SECTIONS: Record<string, ExportSection> = {
  works: {
    model: 'Generation',
    read: async (page) => {
      const rows = await db.generation.findMany({
        ...page,
        select: {
          ...fields('id', 'seq', 'createdAt', 'outputType', 'status'),
          ...fields('model', 'provider', 'prompt', 'negativePrompt', 'seed'),
          ...fields('recipe', 'snapshot', 'referenceImageUrl'),
          ...fields('isPublic', 'isPromptPublic', 'isFeatured'),
          ...fields('url', 'thumbnailUrl', 'previewUrl', 'modelUrl'),
          ...fields('mimeType', 'width', 'height', 'duration'),
          ...fields('requestCount', 'sourceSurface', 'evaluation'),
          ...fields('runGroupId', 'isWinner'),
          folders: { select: fields('projectId') },
          characterCards: { select: fields('characterCardId', 'lookId') },
          layers: {
            select: fields('zIndex', 'url', 'name', 'description'),
          },
        },
      })
      // 新作品有整理好的配方；早期作品只有当时的参数快照。
      return rows.map(({ recipe, snapshot, ...row }) => ({
        ...row,
        settings: recipe ?? snapshot,
      }))
    },
  },
  generationAttempts: {
    model: 'GenerationJob',
    read: (page) =>
      db.generationJob.findMany({
        ...page,
        select: {
          ...fields('id', 'createdAt', 'completedAt', 'outputType', 'status'),
          ...fields('modelId', 'provider', 'prompt', 'errorMessage'),
          ...fields('generationId', 'conversationId', 'requestCount'),
        },
      }),
  },
  folders: {
    model: 'Project',
    read: (page) =>
      db.project.findMany({
        ...page,
        select: {
          ...fields('id', 'name', 'description', 'parentId', 'isDeleted'),
          ...fields('createdAt', 'updatedAt'),
        },
      }),
  },
  cutouts: {
    model: 'ExtractedElement',
    read: (page) =>
      db.extractedElement.findMany({
        ...page,
        select: {
          ...fields('id', 'name', 'prompt', 'sourceGenerationId'),
          ...fields('sourceImageUrl', 'extractedUrl', 'thumbnailUrl'),
          ...fields('width', 'height', 'modelId', 'createdAt'),
        },
      }),
  },
  characters: {
    model: 'CharacterCard',
    read: (page) =>
      db.characterCard.findMany({
        ...page,
        select: {
          ...fields('id', 'name', 'handle', 'summary', 'tags', 'persona'),
          ...fields('voiceCardId', 'voiceProfile', 'extensions'),
          ...fields('isFavorite', 'isDeleted', 'createdAt', 'updatedAt'),
          looks: {
            select: {
              ...fields('id', 'label', 'isDefault', 'description', 'tags'),
              ...fields('referenceSlots', 'createdAt'),
            },
          },
          loraLinks: { select: fields('loraAssetId', 'lookId') },
        },
      }),
  },
  characterChanges: {
    model: 'CharacterCardRevision',
    read: (page) =>
      db.characterCardRevision.findMany({
        ...page,
        select: {
          ...fields('id', 'characterCardId', 'source', 'fields', 'before'),
          ...fields('after', 'reason', 'revertedAt', 'createdAt'),
        },
      }),
  },
  characterJournals: {
    model: 'CharacterJournal',
    read: (page) =>
      db.characterJournal.findMany({
        ...page,
        select: fields('id', 'characterCardId', 'text', 'createdAt'),
      }),
  },
  characterFindings: {
    model: 'CharacterFinding',
    read: (page) =>
      db.characterFinding.findMany({
        ...page,
        select: {
          ...fields('id', 'characterCardId', 'source', 'url', 'title'),
          ...fields('note', 'seenAt'),
        },
      }),
  },
  characterOutings: {
    model: 'CharacterOuting',
    read: (page) =>
      db.characterOuting.findMany({
        ...page,
        select: {
          ...fields('id', 'characterCardId', 'status', 'model', 'sources'),
          ...fields('sites', 'videos', 'pinnedVideos', 'topic'),
          ...fields('budgetPoints', 'kept', 'startedAt', 'endedAt'),
        },
      }),
  },
  characterStickers: {
    model: 'CharacterSticker',
    read: (page) =>
      db.characterSticker.findMany({
        ...page,
        select: {
          ...fields('id', 'characterCardId', 'url', 'sourceUrl'),
          ...fields('whenToUse', 'isBlocked', 'createdAt'),
        },
      }),
  },
  voices: {
    model: 'VoiceCard',
    read: (page) =>
      db.voiceCard.findMany({
        ...page,
        select: {
          ...fields('id', 'name', 'provider', 'modelId', 'coverImage'),
          ...fields('referenceAudioUrl', 'sampleAudioUrl', 'sampleText'),
          ...fields('gender', 'age', 'tone', 'pace', 'pitch'),
          ...fields('pronunciationDictionary', 'isDeleted'),
          ...fields('createdAt', 'updatedAt'),
        },
      }),
  },
  loras: {
    model: 'LoraAsset',
    read: (page) =>
      db.loraAsset.findMany({
        ...page,
        select: {
          ...fields('id', 'name', 'styleCode', 'source', 'type'),
          ...fields('baseModelFamily', 'triggerWord', 'loraUrl'),
          ...fields('coverImageUrl', 'previewImageUrls', 'defaultScale'),
          ...fields('recommendedPrompt', 'sourceSnapshot', 'inLibrary'),
          ...fields('civitaiModelId', 'civitaiModelVersionId'),
          ...fields('trainingJobId', 'isPublic', 'usageCount', 'lastUsedAt'),
          ...fields('createdAt', 'updatedAt'),
        },
      }),
  },
  loraTrainings: {
    model: 'LoraTrainingJob',
    read: (page) =>
      db.loraTrainingJob.findMany({
        ...page,
        select: {
          ...fields('id', 'name', 'triggerWord', 'loraType', 'baseModel'),
          ...fields('status', 'errorMessage', 'loraUrl', 'characterCardId'),
          ...fields('lookId', 'createdAt', 'startedAt', 'completedAt'),
        },
      }),
  },
  savedPrompts: {
    model: 'Recipe',
    read: (page) =>
      db.recipe.findMany({
        ...page,
        select: {
          ...fields('id', 'name', 'outputType', 'compiledPrompt', 'seed'),
          ...fields('negativePrompt', 'userIntent', 'modelId', 'provider'),
          ...fields('params', 'referenceAssets', 'tags', 'version'),
          ...fields('parentGenerationId', 'coverGenerationId'),
          ...fields('coverImageUrl', 'isFavorite', 'isDeleted'),
          ...fields('usageCount', 'lastUsedAt', 'createdAt', 'updatedAt'),
        },
      }),
  },
  savedTags: {
    model: 'DanbooruFavorite',
    read: (page) =>
      db.danbooruFavorite.findMany({
        ...page,
        select: fields('id', 'kind', 'name', 'work', 'createdAt'),
      }),
  },
  canvases: {
    model: 'NodeWorkflowProject',
    pageSize: ACCOUNT_EXPORT.LARGE_ROW_PAGE_SIZE,
    read: (page) =>
      db.nodeWorkflowProject.findMany({
        ...page,
        select: {
          ...fields('id', 'name', 'state', 'isDeleted'),
          ...fields('lastActiveAt', 'createdAt', 'updatedAt'),
        },
      }),
  },
  conversations: {
    model: 'AssistantConversation',
    pageSize: ACCOUNT_EXPORT.LARGE_ROW_PAGE_SIZE,
    read: (page) =>
      db.assistantConversation.findMany({
        ...page,
        select: {
          ...fields('id', 'surface', 'projectId', 'title', 'messages'),
          ...fields('rounds', 'createdAt', 'updatedAt'),
          shares: { select: fields('createdAt', 'expiresAt', 'revokedAt') },
        },
      }),
  },
  research: {
    model: 'ResearchRun',
    pageSize: ACCOUNT_EXPORT.LARGE_ROW_PAGE_SIZE,
    read: (page) =>
      db.researchRun.findMany({
        ...page,
        select: {
          ...fields('id', 'surface', 'projectId', 'conversationId', 'goal'),
          ...fields('query', 'status', 'evidence', 'conclusions'),
          ...fields('createdAt', 'completedAt'),
        },
      }),
  },
  memories: {
    model: 'AssistantMemory',
    read: (page) =>
      db.assistantMemory.findMany({
        ...page,
        select: {
          ...fields('id', 'scope', 'kind', 'source', 'text', 'projectId'),
          ...fields('characterCardId', 'conversationId', 'pinned'),
          ...fields('expiresAt', 'createdAt', 'updatedAt'),
        },
      }),
  },
  notes: {
    model: 'ContextCard',
    read: (page) =>
      db.contextCard.findMany({
        ...page,
        select: {
          ...fields('id', 'kind', 'status', 'name', 'summary', 'body'),
          ...fields('images', 'negative', 'pinnedScopes'),
          ...fields('createdAt', 'updatedAt'),
        },
      }),
  },
  imageSources: {
    model: 'ProjectRule',
    read: (page) =>
      db.projectRule.findMany({
        ...page,
        select: fields('id', 'scope', 'text', 'source', 'kind', 'createdAt'),
      }),
  },
  skills: {
    model: 'AssistantSkill',
    read: (page) =>
      db.assistantSkill.findMany({
        ...page,
        select: {
          ...fields('id', 'name', 'description', 'body', 'references'),
          ...fields('builtinSlug', 'enabled', 'createdAt', 'updatedAt'),
        },
      }),
  },
  connectedAppRequests: {
    model: 'McpGenerationRequest',
    read: (page) =>
      db.mcpGenerationRequest.findMany({
        ...page,
        select: {
          ...fields('id', 'kind', 'request', 'summary', 'status', 'error'),
          ...fields('createdAt', 'decidedAt'),
        },
      }),
  },
  likes: {
    model: 'UserLike',
    read: (page) =>
      db.userLike.findMany({
        ...page,
        select: fields('id', 'generationId', 'createdAt'),
      }),
  },
  following: {
    model: 'UserFollow',
    read: ({ where: { userId, id }, ...page }) =>
      db.userFollow.findMany({
        ...page,
        where: { followerId: userId, id },
        select: {
          ...fields('id', 'createdAt'),
          following: { select: fields('username') },
        },
      }),
  },
  usage: {
    model: 'ApiUsageLedger',
    read: (page) =>
      db.apiUsageLedger.findMany({
        ...page,
        select: {
          ...fields('id', 'createdAt', 'modelId', 'provider', 'generationId'),
          ...fields('requestCount', 'inputImageCount', 'outputImageCount'),
          ...fields('width', 'height', 'durationMs', 'wasSuccessful'),
        },
      }),
  },
}

/** 夹在 JSON 列里、不该给出去的键：钥匙编号、存储路径、服务商那边的编号和回执、过期的签名地址。 */
const WITHHELD_KEYS =
  /^(?:apiKeyId|executionCallback|observability|h3Latents|runnerLoras|runnerCheckpoint|voiceId|providerJobId|externalRequestId)$|(?:storageKey|r2Key)s?$/i

export function toExportJson(value: unknown): string {
  return JSON.stringify(value, (key, item: unknown) => {
    if (WITHHELD_KEYS.test(key)) return undefined
    return typeof item === 'bigint' ? item.toString() : item
  })
}

async function* exportChunks(userId: string): AsyncGenerator<string> {
  const profile = await db.user.findUniqueOrThrow({
    where: { id: userId },
    select: {
      ...fields('id', 'email', 'username', 'displayName', 'bio'),
      ...fields('avatarUrl', 'bannerUrl', 'isPublic', 'createdAt'),
      creativePreference: {
        select: {
          ...fields('favoriteStyles', 'rejectedStyles', 'commonNegativeTags'),
          ...fields('preferredModelsByTask', 'preferredAspectRatios'),
        },
      },
      assistantPersona: {
        select: {
          ...fields('name', 'avatarUrl', 'tone', 'toneCustom', 'verbosity'),
          ...fields('characterCardId', 'memoryCapture', 'language'),
          ...fields('nextStepHint', 'useMyWords', 'addressUserAs'),
          ...fields('userProfile', 'routeModel', 'reasoningEffort'),
        },
      },
      promptTagStack: { select: fields('positive', 'negative', 'updatedAt') },
    },
  })
  yield `{\n"exportedAt": ${toExportJson(new Date())},\n"profile": ${toExportJson(profile)}`

  for (const [name, section] of Object.entries(SECTIONS)) {
    yield `,\n"${name}": [`
    const take = section.pageSize ?? ACCOUNT_EXPORT.PAGE_SIZE
    let lastId = ''
    for (;;) {
      // 按「主键大于上一页最后一行」翻：翻页途中删掉一行也不会漏掉后面的。
      const rows = await section.read({
        where: { userId, id: { gt: lastId } },
        orderBy: { id: 'asc' },
        take,
      })
      if (rows.length > 0) {
        yield `${lastId ? ',' : ''}\n${rows.map(toExportJson).join(',\n')}`
      }
      if (rows.length < take) break
      lastId = rows[rows.length - 1].id
    }
    yield '\n]'
  }
  yield '\n}\n'
}

export interface AccountExport {
  fileName: string
  contentType: string
  body: ReadableStream<Uint8Array>
}

/** 读库出错时流直接断掉：下载会失败，⛔ 给一个看着完整、其实少一截的文件。 */
export async function exportAccountData(
  clerkId: string,
): Promise<AccountExport> {
  const user = await ensureUser(clerkId)
  const chunks = exportChunks(user.id)
  const encoder = new TextEncoder()
  return {
    fileName: `antei-data-${new Date().toISOString().slice(0, 10)}.json`,
    contentType: 'application/json; charset=utf-8',
    body: new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const { done, value } = await chunks.next()
          if (done) controller.close()
          else controller.enqueue(encoder.encode(value))
        } catch (error) {
          logger.error('Account export stopped halfway', {
            userId: user.id,
            error: error instanceof Error ? error.message : String(error),
          })
          throw error
        }
      },
      async cancel() {
        await chunks.return(undefined)
      },
    }),
  }
}
