import type { GenerationRecord } from '@/types'

/**
 * 给别人看的一条作品：作者没公开提示词时，提示词、负面词和参考图一起收走
 * （参考图也是「怎么做出来的」那一半）。⚠ 所有公开读口都过这里（列表 · 详情 · 创作者主页）。
 */
export function redactHiddenPrompt<
  T extends Pick<
    GenerationRecord,
    'isPromptPublic' | 'prompt' | 'negativePrompt' | 'referenceImageUrl'
  > & { referenceImages?: GenerationRecord['referenceImages'] },
>(generation: T): T {
  return generation.isPromptPublic
    ? generation
    : {
        ...generation,
        prompt: '',
        negativePrompt: null,
        referenceImageUrl: null,
        referenceImages: undefined,
      }
}
