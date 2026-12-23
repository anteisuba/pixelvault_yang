import 'server-only'

import { AI_MODELS } from '@/constants/models'
import { db } from '@/lib/db'
import { readImageHeader, orientedSize } from '@/lib/image-header'
import { readKlingDraft, canFinishKlingDraft } from '@/lib/kling-draft'
import type { GenerateVideoRequest } from '@/types'
import { GenerateImageServiceError } from './image/generate-image.service'

function invalid(message: string): never {
  throw new GenerateImageServiceError('VALIDATION_ERROR', message, 400)
}

/** Resolve the paid conversion by owned generation. Lock the original key, prompt and clip specs. */
export async function resolveKlingDraft(
  userId: string,
  request: GenerateVideoRequest,
) {
  if (!request.klingDraftGenerationId) return
  if (
    request.modelId !== AI_MODELS.KLING_45_PREVIEW ||
    request.h3ContinueParentGenerationId ||
    request.h3RefineParentGenerationId ||
    request.klingPromptMode
  )
    invalid('Only an original Kling 4.5 draft can be finished.')
  const parent = await db.generation.findUnique({
    where: {
      id: request.klingDraftGenerationId,
      userId,
      outputType: 'VIDEO',
      status: 'COMPLETED',
      model: AI_MODELS.KLING_45_PREVIEW,
    },
    select: {
      prompt: true,
      recipe: true,
      snapshot: true,
      width: true,
      height: true,
    },
  })
  if (!parent)
    throw new GenerateImageServiceError(
      'NOT_FOUND',
      'Kling draft not found',
      404,
    )
  const draft = readKlingDraft(parent.snapshot)
  const recipe = parent.recipe
  if (
    !draft ||
    !recipe ||
    typeof recipe !== 'object' ||
    Array.isArray(recipe) ||
    recipe.resolution !== '480p' ||
    typeof recipe.duration !== 'number'
  )
    invalid('Select a 480p Kling draft.')
  if (!canFinishKlingDraft(draft.expiresAt))
    throw new GenerateImageServiceError(
      'VALIDATION_ERROR',
      'Kling draft expired',
      410,
    )
  if (request.apiKeyId && request.apiKeyId !== draft.apiKeyId)
    invalid('Finish the draft with the original Kling key.')
  const ratio = recipe.aspectRatio
  if (
    ratio !== '16:9' &&
    ratio !== '9:16' &&
    ratio !== '1:1' &&
    ratio !== '4:3' &&
    ratio !== '3:4'
  )
    invalid('Kling draft aspect ratio missing.')
  const input: GenerateVideoRequest = {
    modelId: AI_MODELS.KLING_45_PREVIEW,
    prompt: parent.prompt,
    apiKeyId: draft.apiKeyId,
    workflowId: request.workflowId,
    aspectRatio: ratio,
    duration: recipe.duration,
    resolution: '1080p',
    displayLabel: request.displayLabel,
  }
  return {
    input,
    id: draft.id,
    ratio:
      parent.width && parent.height
        ? parent.width + ':' + parent.height
        : undefined,
  }
}

export function validateKlingInput(input: GenerateVideoRequest) {
  if (input.modelId !== AI_MODELS.KLING_45_PREVIEW) {
    if (input.klingPromptMode) invalid('Kling prompt mode requires Kling 4.5.')
    return
  }
  if (
    input.duration === 'auto' ||
    input.negativePrompt ||
    input.seed != null ||
    input.generateAudio === false ||
    input.loras?.length ||
    input.h3RefineParentGenerationId ||
    input.h3ContinueParentGenerationId
  )
    invalid('Unsupported Kling 4.5 option.')
  // Count code points. The provider applies a combined English / non-English budget.
  let latin = 0,
    other = 0
  for (const char of input.prompt) {
    if (char.charCodeAt(0) <= 127) latin++
    else other++
  }
  if (latin * 22 + other * 52 > 52000 * 22)
    invalid('Kling 4.5 prompt exceeds the mixed-language limit.')
}

export function klingFrameRatio(buffer: Uint8Array) {
  const header = readImageHeader(buffer)
  if (
    !header ||
    !['jpeg', 'png'].includes(header.format) ||
    buffer.byteLength > 30 * 1024 * 1024
  )
    invalid('Kling frames must be JPEG or PNG up to 30 MB.')
  const { width, height } = orientedSize(header)
  if (
    Math.min(width, height) < 300 ||
    width / height < 0.4 ||
    width / height > 2.5
  )
    invalid(
      'Kling frames must be at least 300 pixels per side, ratio 2:5 to 5:2.',
    )
  return width + ':' + height
}
