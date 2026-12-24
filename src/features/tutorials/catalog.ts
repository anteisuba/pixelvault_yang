import { isTagBasedPromptModel } from '@/constants/model-strengths'
import {
  AI_MODELS,
  getModelById,
  isRetiredModelId,
  MODEL_OPTIONS,
} from '@/constants/models'

import prompts from './prompts.json'
import methods from './methods.json'

export type Lesson = keyof typeof prompts

function practiceKeys(group: keyof typeof methods): Lesson[] {
  return methods[group].filter((key): key is Lesson =>
    Object.hasOwn(prompts, key),
  )
}

export const KLING_PREVIEW = 'kling-4-5-preview'
export const KLING_OMNI = 'kling-4-0'
export const WEB_MODELS = [
  {
    id: KLING_PREVIEW,
    label: 'Kling 4.5 Preview',
    url: 'https://kling.ai/feature/kling-4-5-preview',
  },
  {
    id: KLING_OMNI,
    label: 'Kling 4.0',
    url: 'https://kling.ai/quickstart/kling-4-model-user-guide',
  },
]

/** 官网教学和站内直连是同一个型号，练习与出处共用。 */
const isKlingPreview = (id: string): boolean =>
  id === KLING_PREVIEW || id === AI_MODELS.KLING_45_PREVIEW

export const TUTORIAL_MODELS = MODEL_OPTIONS.filter(
  (model) => model.available && !isRetiredModelId(model.id),
)

export function tutorialLessons(id: string): Lesson[] {
  if (isKlingPreview(id))
    return [...practiceKeys('kling-4-5-preview'), 'volume']
  if (id === KLING_OMNI) return ['omni']
  const model = getModelById(id)
  if (!model || !model.available || isRetiredModelId(model.id)) return []
  switch (model.outputType) {
    case 'VIDEO':
      if (model.videoKind === 'edit') return ['vEdit']
      return videoLessons(id)
    case 'IMAGE':
      if (model.imageKind === 'edit') return ['edit']
      if (id.startsWith('gpt-image-2.6'))
        return [...practiceKeys('gpt-image-2-6'), 'poster', 'still']
      if (id.startsWith('nai-diffusion-5'))
        return practiceKeys('nai-diffusion-v5-full')
      if (id.startsWith('nai-diffusion-4-5'))
        return practiceKeys('nai-diffusion-v4-5-full')
      if (isTagBasedPromptModel(id)) return ['tags']
      return ['poster', 'still']
    case 'AUDIO':
      return [model.audioKind ?? 'speech']
    case 'MODEL_3D':
      return ['mesh']
    default:
      return []
  }
}

function videoLessons(id: string): Lesson[] {
  const shared: Lesson[] = id.includes('reference')
    ? ['ref', 'walk']
    : ['walk', 'fight', 'anime', 'volume']
  if (id.startsWith('seedance-')) {
    const group = id.startsWith('seedance-2.5')
      ? 'seedance-2-5'
      : 'seedance-2-0'
    return [...new Set<Lesson>(['matchCut', ...practiceKeys(group), ...shared])]
  }
  if (id.startsWith('minimax-h3')) return ['follow', ...shared]
  if (id.startsWith('magi-2')) return ['dialogue', ...shared]
  return shared
}

export function tutorialSource(model: string, lesson: Lesson) {
  if (isKlingPreview(model)) {
    if (lesson === 'fight')
      return 'https://www.novitckii.com/resources/kling-anime-prompts/'
    if (lesson === 'toon')
      return 'https://docs.blender.org/manual/zh-hans/latest/render/shader_nodes/color/shader_to_rgb.html'
    if (lesson === 'anime' || lesson === 'keypose')
      return 'https://github.com/apimodels/kling-4-5-anime-prompts'
    if (lesson === 'volume')
      return 'https://x.com/derek_wall90176/status/2131312225348723151'
    return 'https://x.com/IamEmily2050/status/2131738668889247793'
  }
  if (model === 'nai-diffusion-5-full')
    return 'https://novelai.net/explore/image/d858a8f8-cd22-4265-aead-f6f4b42c7feb'
  if (model.startsWith('gpt-image-2.6'))
    return 'https://developers.openai.com/api/docs/guides/image-prompting?model=gpt-image-2.6'
  if (model === 'gpt-image-2')
    return 'https://github.com/YouMind-OpenLab/awesome-gpt-image-2'
  if (model.startsWith('seedance-2.5'))
    return 'https://github.com/apimodels/awesome-seedance2.5-prompts'
  if (model.startsWith('seedance-2.0'))
    return 'https://huggingface.co/datasets/GokuScraper/seedance-2-prompts-datasets'
  if (model.startsWith('seedream-5.0-pro'))
    return 'https://github.com/velokey-ai/awesome-seedream-5.0-pro-prompts'
  if (model.startsWith('minimax-h3') && model !== 'minimax-h3-max-turbo')
    return 'https://github.com/SkyNotSilent/awesome-MiniMax-H3-cases'
  if (model.startsWith('magi-2'))
    return 'https://github.com/sandbase-lab/awesome-magi-2'
  return undefined
}
