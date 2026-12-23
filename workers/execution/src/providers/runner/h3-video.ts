import { directH3Dialogue } from '../../../../../src/lib/h3-dialogue'
import {
  H3_LATENT_TTL_MS,
  isH3Mode,
  type H3LatentsMetadata,
  type H3ReferenceRegions,
  type H3Mode,
} from '../../../../../src/lib/h3-latents'
import type {
  ExecutionEnv,
  FalQueueStatusResult,
  FalQueueSubmitResult,
  WorkerVideoRunContext,
} from '../../index'
import { reportProviderJobId } from '../../lib/app-bridge'
import {
  isRecord,
  readNumberField,
  readPositiveNumberField,
  readStringField,
} from '../../lib/fields'
import { buildR2PublicUrl } from '../../lib/image-io'
import {
  createProviderResponseError,
  WorkerProviderError,
} from '../../lib/provider-error'
import { modalH3RunnerRequest } from './modal'

export const H3_PROVIDER_JOB_ID_PREFIX = 'h3:'

export interface WorkerH3UploadTarget {
  url: string
  contentType: string
  cacheControl?: string
}

export interface WorkerH3LoraInput {
  filename: string
  url: string
  source: 'r2' | 'civitai' | 'huggingface'
  strength: number
  sha256?: string
  pass?: 'both' | 'pass1' | 'pass2'
}

export interface WorkerH3RunnerInput {
  mode: H3Mode
  referenceRegions?: H3ReferenceRegions
  checkpointId?: string
  outputUploads: {
    video: WorkerH3UploadTarget
    poster?: WorkerH3UploadTarget
    pass1Latent?: WorkerH3UploadTarget
    pass2Latent?: WorkerH3UploadTarget
  }
  posterKey?: string
  pass1LatentKey?: string
  pass2LatentKey?: string
  parentPass1LatentUrl?: string
  parentPass2LatentUrl?: string
  pass1ExpiresAt?: string
  frames?: number
  pass1Width?: number
  pass1Height?: number
  pass2Width?: number
  pass2Height?: number
  loras?: WorkerH3LoraInput[]
}

/**
 * Translate ANTEI mention tokens (`@Image1`, `@图1`, `@画像1`, `Image 1`) into
 * MiniMax H3 ComfyUI native `<Picture N>` tokens. Existing `<Picture N>` tokens
 * are preserved untouched.
 */
export function translateH3PromptTokens(prompt: string): string {
  return prompt
    .replace(/@(?:Image|image|图|画像)\s*([1-9]\d*)\b/g, '<Picture $1>')
    .replace(/(?<![<@\w])Image\s+([1-9]\d*)\b/g, '<Picture $1>')
    .replace(/@(?:Audio|音频|音声)\s*([1-9]\d*)\b/gi, '<Audio $1>')
    .replace(/(?<![<@\w])Audio\s+([1-9]\d*)\b/g, '<Audio $1>')
}

function inferImageExtFromUrl(url: string): string {
  try {
    const pathname = new URL(url).pathname.toLowerCase()
    if (pathname.endsWith('.png')) return '.png'
    if (pathname.endsWith('.webp')) return '.webp'
    if (pathname.endsWith('.jpeg') || pathname.endsWith('.jpg')) return '.jpg'
  } catch {
    // Ignore malformed URLs; default to .png
  }
  return '.png'
}

function isReferenceModelId(modelId: string): boolean {
  return modelId.endsWith('-reference')
}

function resolveH3Mode(context: WorkerVideoRunContext): H3Mode {
  const explicit = context.providerInput.h3Runner?.mode
  if (explicit && isH3Mode(explicit)) return explicit
  const resolution = context.providerInput.resolution
  return resolution === '480p' ? 'pass1' : 'two_pass'
}

function resolveCheckpointId(context: WorkerVideoRunContext): string {
  return (
    context.providerInput.h3Runner?.checkpointId ||
    context.providerInput.externalModelId ||
    'prism_uncensored'
  )
}

function toModalUploadSpec(target: WorkerH3UploadTarget): {
  url: string
  content_type: string
  cache_control?: string
} {
  return {
    url: target.url,
    content_type: target.contentType,
    ...(target.cacheControl ? { cache_control: target.cacheControl } : {}),
  }
}

export function buildRunnerH3RequestBody(context: WorkerVideoRunContext): {
  input: Record<string, unknown>
} {
  const providerInput = context.providerInput
  const h3 = providerInput.h3Runner
  if (!h3?.outputUploads?.video?.url) {
    throw new WorkerProviderError({
      message:
        'MiniMax H3 runner requires a presigned video output upload URL.',
      provider: context.providerId,
      phase: 'provider_submit',
    })
  }

  const mode = resolveH3Mode(context)
  const checkpointId = resolveCheckpointId(context)
  const referenceMode = isReferenceModelId(providerInput.modelId)
  const withSound =
    mode !== 'pass2_refine' && providerInput.generateAudio !== false
  const audio =
    withSound && referenceMode
      ? providerInput.audioBindings?.length
        ? providerInput.audioBindings
        : (providerInput.audioUrls ?? []).map((url) => ({
            url,
            characterName: undefined,
          }))
      : []
  if (audio.length > 3) {
    throw new WorkerProviderError({
      message: 'H3 accepts up to three audio references.',
      provider: context.providerId,
      phase: 'provider_submit',
    })
  }
  const text = translateH3PromptTokens(providerInput.prompt)
  const prompt = withSound ? directH3Dialogue(text, audio) : text

  const inputFilesToFetch: Array<{ filename: string; url: string }> = []
  const refImageFiles: string[] = []
  let firstFrameFile: string | undefined
  let lastFrameFile: string | undefined
  let parentPass1LatentFile: string | undefined
  let parentPass2LatentFile: string | undefined

  if (
    mode === 'pass2_refine' ||
    h3.parentPass1LatentUrl ||
    h3.parentPass2LatentUrl
  ) {
    if (!h3.parentPass1LatentUrl) {
      throw new WorkerProviderError({
        message: 'H3 parent input requires parentPass1LatentUrl.',
        provider: context.providerId,
        phase: 'provider_submit',
      })
    }
    parentPass1LatentFile = 'parent_pass1_latent.safetensors'
    inputFilesToFetch.push({
      filename: parentPass1LatentFile,
      url: h3.parentPass1LatentUrl,
    })
    if (mode === 'two_pass') {
      if (!h3.parentPass2LatentUrl) {
        throw new WorkerProviderError({
          message: 'Two-pass continuation requires parentPass2LatentUrl.',
          provider: context.providerId,
          phase: 'provider_submit',
        })
      }
      parentPass2LatentFile = 'parent_pass2_latent.safetensors'
      inputFilesToFetch.push({
        filename: parentPass2LatentFile,
        url: h3.parentPass2LatentUrl,
      })
    }
  }
  if (mode !== 'pass2_refine') {
    const allRefs: string[] =
      providerInput.referenceImages && providerInput.referenceImages.length > 0
        ? providerInput.referenceImages
        : providerInput.referenceImage
          ? [providerInput.referenceImage]
          : []

    if (referenceMode) {
      allRefs.slice(0, 9).forEach((url, idx) => {
        const filename = `ref_${idx + 1}${inferImageExtFromUrl(url)}`
        refImageFiles.push(filename)
        inputFilesToFetch.push({ filename, url })
      })
    } else if (allRefs.length > 0) {
      firstFrameFile = `first_frame${inferImageExtFromUrl(allRefs[0])}`
      inputFilesToFetch.push({ filename: firstFrameFile, url: allRefs[0] })
      if (allRefs[1]) {
        lastFrameFile = `last_frame${inferImageExtFromUrl(allRefs[1])}`
        inputFilesToFetch.push({ filename: lastFrameFile, url: allRefs[1] })
      }
    }
  }

  const refAudioFiles = audio.map(({ url }, i) => {
    // LoadAudio probes the container. Keep known suffixes, including signed OGG URLs.
    const ext = new URL(url).pathname.match(
      /\.(wav|mp3|ogg|opus|m4a|flac|aac|webm)$/i,
    )
    const filename = `ref_audio_${i + 1}.${ext?.[1].toLowerCase() ?? 'wav'}`
    inputFilesToFetch.push({ filename, url })
    return filename
  })
  const lorasToFetch: Array<Record<string, unknown>> = []
  const h3SpecLoras: Array<Record<string, unknown>> = []
  for (const lora of h3.loras ?? []) {
    // A single weight file can have a different strength in each pass.
    if (!lorasToFetch.some((file) => file.filename === lora.filename)) {
      lorasToFetch.push({
        filename: lora.filename,
        url: lora.url,
        source: lora.source,
        ...(lora.sha256 ? { sha256: lora.sha256 } : {}),
      })
    }
    h3SpecLoras.push({
      filename: lora.filename,
      strength: lora.strength,
      pass: lora.pass ?? 'both',
    })
  }

  const outputUploads: Record<string, unknown> = {
    video: toModalUploadSpec(h3.outputUploads.video),
  }
  if (h3.outputUploads.poster) {
    outputUploads.poster = toModalUploadSpec(h3.outputUploads.poster)
  }
  if (h3.outputUploads.pass1Latent && mode !== 'pass2_refine') {
    outputUploads.pass1_latent = toModalUploadSpec(h3.outputUploads.pass1Latent)
  }
  if (h3.outputUploads.pass2Latent && mode !== 'pass1') {
    outputUploads.pass2_latent = toModalUploadSpec(h3.outputUploads.pass2Latent)
  }

  const seconds =
    typeof providerInput.duration === 'number' && providerInput.duration > 0
      ? providerInput.duration
      : 5

  const h3Spec: Record<string, unknown> = {
    prompt,
    checkpoint_id: checkpointId,
    mode,
    // Modal's resolution selects a *pair* of latent sizes. A 480p draft
    // stops at pass 1 of the same pair used for a direct 1080p render.
    resolution: '1080p',
    aspect_ratio: providerInput.aspectRatio,
    seconds,
    generate_audio: providerInput.generateAudio ?? true,
    ...(providerInput.seed !== undefined ? { seed: providerInput.seed } : {}),
    ...(h3.frames ? { frames: h3.frames } : {}),
    ...(h3.pass1Width ? { pass1_width: h3.pass1Width } : {}),
    ...(h3.pass1Height ? { pass1_height: h3.pass1Height } : {}),
    ...(h3.pass2Width ? { pass2_width: h3.pass2Width } : {}),
    ...(h3.pass2Height ? { pass2_height: h3.pass2Height } : {}),
    ...(refImageFiles.length > 0
      ? { ref_image_files: refImageFiles, ref_image_size: 'max' }
      : {}),
    ...(refAudioFiles.length ? { ref_audio_files: refAudioFiles } : {}),
    ...(refImageFiles.length && h3.referenceRegions
      ? { ref_image_regions: h3.referenceRegions }
      : {}),
    ...(firstFrameFile ? { first_frame_file: firstFrameFile } : {}),
    ...(lastFrameFile ? { last_frame_file: lastFrameFile } : {}),
    ...(parentPass1LatentFile
      ? { parent_pass1_latent_file: parentPass1LatentFile }
      : {}),
    ...(parentPass2LatentFile
      ? { parent_pass2_latent_file: parentPass2LatentFile }
      : {}),
    ...(h3SpecLoras.length > 0 ? { loras: h3SpecLoras } : {}),
  }

  return {
    input: {
      h3_spec: h3Spec,
      ...(inputFilesToFetch.length > 0
        ? { input_files_to_fetch: inputFilesToFetch }
        : {}),
      ...(lorasToFetch.length > 0 ? { loras_to_fetch: lorasToFetch } : {}),
      output_uploads: outputUploads,
    },
  }
}

export async function submitRunnerH3VideoJob(
  context: WorkerVideoRunContext,
  _apiKey: string,
  env: ExecutionEnv,
): Promise<FalQueueSubmitResult> {
  const body = buildRunnerH3RequestBody(context)
  const response = await modalH3RunnerRequest(env, '/run', {
    method: 'POST',
    body,
  })
  if (!response.ok) {
    throw await createProviderResponseError(response, {
      provider: context.providerId,
      phase: 'provider_submit',
      fallbackMessage: `Modal H3 runner /run failed with status ${response.status}.`,
    })
  }

  const rawText = await response.text()
  let payload: unknown = null
  try {
    payload = rawText ? JSON.parse(rawText) : null
  } catch {
    payload = null
  }

  const requestId = isRecord(payload) ? readStringField(payload, 'id') : null
  if (!requestId) {
    throw new WorkerProviderError({
      provider: context.providerId,
      phase: 'provider_submit',
      message: 'Modal H3 runner /run response did not include a job id.',
      bodyExcerpt: rawText.slice(0, 400),
    })
  }

  // Best-effort report with `h3:` prefix so `/cancel` routes to pixelvault-h3-runner
  // instead of the image runner (`pixelvault-runner`).
  await reportProviderJobId(
    env,
    context,
    `${H3_PROVIDER_JOB_ID_PREFIX}${requestId}`,
  )

  return {
    requestId,
    statusUrl: `/status/${requestId}`,
    responseUrl: `/status/${requestId}`,
  }
}

export async function pollRunnerH3VideoJob(
  queue: FalQueueStatusResult | FalQueueSubmitResult,
  _apiKey: string,
  context: WorkerVideoRunContext,
  env: ExecutionEnv,
): Promise<FalQueueStatusResult> {
  const requestId = 'requestId' in queue ? queue.requestId : ''
  const response = await modalH3RunnerRequest(env, `/status/${requestId}`, {
    method: 'GET',
  })
  if (!response.ok) {
    throw await createProviderResponseError(response, {
      provider: context.providerId,
      phase: 'provider_poll',
      fallbackMessage: `Modal H3 runner /status failed with status ${response.status}.`,
      requestId,
    })
  }

  const rawText = await response.text()
  let payload: unknown = null
  try {
    payload = rawText ? JSON.parse(rawText) : null
  } catch {
    payload = null
  }

  if (!isRecord(payload)) {
    throw new WorkerProviderError({
      provider: context.providerId,
      phase: 'provider_poll',
      message: 'Modal H3 runner /status response was not a JSON object.',
      requestId,
      bodyExcerpt: rawText.slice(0, 400),
    })
  }

  const status = readStringField(payload, 'status')
  if (status === 'IN_QUEUE') return { status: 'IN_QUEUE' }
  if (status === 'IN_PROGRESS') return { status: 'IN_PROGRESS' }
  if (status === 'FAILED') {
    return {
      status: 'FAILED',
      error:
        readStringField(payload, 'error') ??
        'MiniMax H3 runner reported job failure.',
    }
  }
  if (status !== 'COMPLETED') {
    return { status: 'IN_PROGRESS' }
  }

  const output = isRecord(payload.output) ? payload.output : null
  const artifacts =
    output && isRecord(output.artifacts) ? output.artifacts : null
  const videoArtifact =
    artifacts && isRecord(artifacts.video) ? artifacts.video : null
  const videoUploaded = videoArtifact?.uploaded === true
  const outputStorageKey = context.providerInput.outputStorageKey
  if (!videoUploaded || !outputStorageKey) {
    return {
      status: 'FAILED',
      error: 'MiniMax H3 runner completed without direct video upload to R2.',
    }
  }

  const h3 = context.providerInput.h3Runner
  const mode = resolveH3Mode(context)
  const checkpointId = resolveCheckpointId(context)
  const specMeta =
    output && isRecord(output.metadata) ? output.metadata : undefined

  const width =
    (output ? readPositiveNumberField(output, 'width') : null) ??
    (specMeta ? readPositiveNumberField(specMeta, 'width') : null) ??
    context.providerInput.width
  const height =
    (output ? readPositiveNumberField(output, 'height') : null) ??
    (specMeta ? readPositiveNumberField(specMeta, 'height') : null) ??
    context.providerInput.height
  const duration =
    (output ? readPositiveNumberField(output, 'duration') : null) ?? undefined
  const seed =
    (specMeta ? readNumberField(specMeta, 'seed') : null) ??
    context.providerInput.seed

  const posterArtifact =
    artifacts && isRecord(artifacts.poster) ? artifacts.poster : null
  const thumbnailUrl =
    posterArtifact?.uploaded === true && h3?.posterKey
      ? buildR2PublicUrl(env, h3.posterKey)
      : undefined

  const pass1Artifact =
    artifacts && isRecord(artifacts.pass1_latent)
      ? artifacts.pass1_latent
      : null
  const pass2Artifact =
    artifacts && isRecord(artifacts.pass2_latent)
      ? artifacts.pass2_latent
      : null

  const pass1Width =
    (specMeta ? readPositiveNumberField(specMeta, 'pass1Width') : null) ??
    h3?.pass1Width
  const pass1Height =
    (specMeta ? readPositiveNumberField(specMeta, 'pass1Height') : null) ??
    h3?.pass1Height
  const pass2Width =
    (specMeta ? readPositiveNumberField(specMeta, 'pass2Width') : null) ??
    h3?.pass2Width
  const pass2Height =
    (specMeta ? readPositiveNumberField(specMeta, 'pass2Height') : null) ??
    h3?.pass2Height
  const frames =
    (specMeta ? readPositiveNumberField(specMeta, 'frames') : null) ??
    h3?.frames

  // A refine reuses the original draft in R2. Its expiry cannot be reset
  // when the new pass 2 artifact is written.
  const reusedPass1 = mode === 'pass2_refine' && h3?.pass1ExpiresAt
  const h3Latents: H3LatentsMetadata = {
    mode,
    checkpointId,
    expiresAt:
      reusedPass1 || new Date(Date.now() + H3_LATENT_TTL_MS).toISOString(),
    ...((reusedPass1 || pass1Artifact?.uploaded === true) && h3?.pass1LatentKey
      ? { pass1Key: h3.pass1LatentKey }
      : {}),
    ...(pass2Artifact?.uploaded === true && h3?.pass2LatentKey
      ? { pass2Key: h3.pass2LatentKey }
      : {}),
    width,
    height,
    ...(pass1Width ? { pass1Width } : {}),
    ...(pass1Height ? { pass1Height } : {}),
    ...(pass2Width ? { pass2Width } : {}),
    ...(pass2Height ? { pass2Height } : {}),
    ...(frames ? { frames } : {}),
  }

  return {
    status: 'COMPLETED',
    artifactUrl: buildR2PublicUrl(env, outputStorageKey),
    ...(thumbnailUrl ? { thumbnailUrl } : {}),
    mimeType: 'video/mp4',
    width,
    height,
    ...(duration !== undefined ? { duration } : {}),
    ...(seed !== undefined ? { seed } : {}),
    providerMetadata: {
      directUploaded: true,
      h3Latents,
      ...(output && readStringField(output, 'promptId')
        ? { promptId: readStringField(output, 'promptId') }
        : {}),
      ...(output && isRecord(output.timings)
        ? { timings: output.timings }
        : {}),
      ...(output && typeof output.containerBootSeconds === 'number'
        ? { containerBootSeconds: output.containerBootSeconds }
        : {}),
    },
  }
}

export async function cancelRunnerH3VideoJob(
  jobId: string,
  env: ExecutionEnv,
): Promise<boolean> {
  try {
    const response = await modalH3RunnerRequest(env, `/cancel/${jobId}`, {
      method: 'POST',
    })
    return response.ok
  } catch {
    return false
  }
}
