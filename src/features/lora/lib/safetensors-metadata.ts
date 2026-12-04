/**
 * Pure SafeTensors header reader & LoRA metadata extractor.
 *
 * Works identically in browser (`File.slice`) and Node (`Buffer` / R2 Range GET)
 * without loading gigabyte tensor payloads into memory. Only the 8-byte header
 * length prefix + JSON header (typically a few KB) are ever read.
 *
 * Format spec (Hugging Face safetensors):
 *   bytes 0..7       : uint64 little-endian header JSON byte length (N)
 *   bytes 8..(8+N-1) : UTF-8 JSON object mapping tensor names → {dtype, shape, data_offsets}
 *                      plus optional "__metadata__" string dictionary.
 */

export const SAFETENSORS_HEADER_LENGTH_BYTES = 8
/** Defensive cap against malformed/hostile headers (real LoRA headers are <1 MB). */
export const SAFETENSORS_MAX_HEADER_BYTES = 16 * 1024 * 1024

export interface ParsedSafetensorsMetadata {
  suggestedName: string | null
  suggestedBaseModel: string | null
  suggestedTriggerWord: string | null
  networkDim: number | null
  networkAlpha: number | null
  networkModule: string | null
  tensorCount: number
  rawMetadata: Record<string, string>
}

const GENERIC_FREQUENCY_TAGS = new Set([
  '1girl',
  '1boy',
  'solo',
  'masterpiece',
  'best quality',
  'highres',
  'absurdres',
  'newest',
  'latest',
  'general',
  'sensitive',
  'nsfw',
  'sfw',
  'looking at viewer',
  'simple background',
  'white background',
])

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Read and validate the 8-byte little-endian uint64 header length against the
 * total file size. Throws when the file is truncated, empty, or not a valid
 * SafeTensors prefix.
 */
export function readSafetensorsHeaderLength(
  prefix: Uint8Array,
  totalFileBytes: number,
): number {
  if (
    !Number.isSafeInteger(totalFileBytes) ||
    totalFileBytes < SAFETENSORS_HEADER_LENGTH_BYTES + 2
  ) {
    throw new Error('File is too small to be a valid SafeTensors archive.')
  }
  if (prefix.byteLength < SAFETENSORS_HEADER_LENGTH_BYTES) {
    throw new Error('SafeTensors header prefix is truncated.')
  }

  const view = new DataView(prefix.buffer, prefix.byteOffset, prefix.byteLength)
  const low = view.getUint32(0, true)
  const high = view.getUint32(4, true)
  if (high > 0x001f_ffff) {
    throw new Error('SafeTensors header length exceeds supported bounds.')
  }
  const headerLength = high * 0x1_0000_0000 + low
  if (headerLength < 2) {
    throw new Error('SafeTensors header JSON is empty.')
  }
  if (headerLength > SAFETENSORS_MAX_HEADER_BYTES) {
    throw new Error(
      `SafeTensors header exceeds the ${Math.round(SAFETENSORS_MAX_HEADER_BYTES / (1024 * 1024))} MB limit.`,
    )
  }
  if (SAFETENSORS_HEADER_LENGTH_BYTES + headerLength > totalFileBytes) {
    throw new Error(
      'SafeTensors header length exceeds the file size (corrupted or not a .safetensors file).',
    )
  }
  return headerLength
}

function cleanStemFromFilename(filename?: string): string | null {
  if (!filename) return null
  const basename = filename.split(/[/\\]/).pop()?.trim() ?? ''
  const stem = basename.replace(/\.safetensors$/i, '').trim()
  return stem || null
}

function inferBaseModelFromHint(hint: string): string | null {
  const s = hint.trim().toLowerCase()
  if (!s) return null
  const compact = s.replace(/[\s_-]/g, '')

  if (s.includes('illustrious') || s.includes('noob')) return 'Illustrious'
  if (s.includes('pony') && !s.includes('v7')) return 'Pony'
  if (s.includes('moss')) return 'MOSS Image'
  if (
    compact.includes('minimaxh3') ||
    s.includes('minimax_h3') ||
    s.includes('minimax-h3')
  )
    return 'MiniMax H3'
  if (compact.includes('zimage')) return 'Z-Image'
  if (compact.includes('krea2')) return 'Krea 2'
  if (s.includes('qwen')) return 'Qwen'
  if (
    s === 'anima' ||
    /\banima(?:[\s_-]*(?:base|turbo|dit|v\d))/.test(s) ||
    s.includes('circlestone-labs/anima') ||
    s.includes('cosmos-predict2')
  ) {
    return 'Anima'
  }
  if (s.includes('flux')) return 'Flux.1 D'
  if (
    s.includes('sdxl') ||
    s.includes('stable-diffusion-xl') ||
    s.includes('animagine') ||
    s.includes('anima_pencil') ||
    s.includes('animapencil')
  ) {
    return 'SDXL 1.0'
  }
  if (
    s.includes('sd_v1') ||
    s.includes('sd15') ||
    s.includes('sd1.5') ||
    s.includes('sd 1.5') ||
    s.includes('stable-diffusion-v1')
  ) {
    return 'SD 1.5'
  }
  return null
}

function inferBaseModelFromTensorKeys(keys: readonly string[]): string | null {
  let hasTe1 = false
  let hasTe2 = false
  let hasUnet = false
  let hasFluxBlocks = false

  for (const key of keys) {
    if (
      key.startsWith('lora_te2_') ||
      key.includes('conditioner.embedders.1') ||
      key.includes('text_encoder_2')
    ) {
      hasTe2 = true
    } else if (
      key.startsWith('lora_te1_') ||
      key.startsWith('lora_te_') ||
      key.includes('text_encoder')
    ) {
      hasTe1 = true
    }
    if (key.startsWith('lora_unet_') || key.startsWith('unet.')) {
      hasUnet = true
    }
    if (
      key.includes('single_transformer_blocks') ||
      key.includes('double_blocks') ||
      key.includes('single_blocks')
    ) {
      hasFluxBlocks = true
    }
  }

  if (hasTe2) return 'SDXL 1.0'
  if (hasFluxBlocks) return 'Flux.1 D'
  if (hasUnet && hasTe1) return 'SD 1.5'
  return null
}

function extractTopTriggerFromTagFrequency(raw: string): string | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (!isPlainRecord(parsed)) return null

  const counts = new Map<string, number>()
  for (const bucket of Object.values(parsed)) {
    if (!isPlainRecord(bucket)) continue
    for (const [tag, freq] of Object.entries(bucket)) {
      if (typeof freq !== 'number' || !Number.isFinite(freq) || freq <= 0) {
        continue
      }
      const cleaned = tag.trim()
      if (!cleaned) continue
      counts.set(cleaned, (counts.get(cleaned) ?? 0) + freq)
    }
  }
  if (counts.size === 0) return null

  const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1])
  const specific = ranked.find(
    ([tag]) => !GENERIC_FREQUENCY_TAGS.has(tag.toLowerCase()),
  )
  return (specific ?? ranked[0])?.[0] ?? null
}

function parsePositiveNumber(value: string | undefined): number | null {
  if (!value) return null
  const num = Number(value)
  return Number.isFinite(num) && num > 0 ? num : null
}

/**
 * Parse and validate a SafeTensors JSON header buffer against the total file
 * size, extracting LoRA name / base model / trigger word / rank hints when
 * available.
 */
export function parseSafetensorsHeader(
  headerBytes: Uint8Array,
  totalFileBytes: number,
  fallbackFilename?: string,
): ParsedSafetensorsMetadata {
  const payloadBytes =
    totalFileBytes - SAFETENSORS_HEADER_LENGTH_BYTES - headerBytes.byteLength
  if (payloadBytes < 0) {
    throw new Error('SafeTensors header length exceeds file size.')
  }

  let parsed: unknown
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(headerBytes)
    parsed = JSON.parse(text)
  } catch {
    throw new Error('SafeTensors header is not valid UTF-8 JSON.')
  }

  if (!isPlainRecord(parsed)) {
    throw new Error('SafeTensors header must be a JSON object.')
  }

  const rawMetadata: Record<string, string> = {}
  const tensorKeys: string[] = []

  for (const [key, entry] of Object.entries(parsed)) {
    if (key === '__metadata__') {
      if (isPlainRecord(entry)) {
        for (const [metaKey, metaVal] of Object.entries(entry)) {
          if (typeof metaVal === 'string') {
            rawMetadata[metaKey] = metaVal
          }
        }
      }
      continue
    }

    if (!isPlainRecord(entry)) {
      throw new Error(`Invalid tensor entry in SafeTensors header: ${key}`)
    }
    const offsets = entry.data_offsets
    if (
      typeof entry.dtype !== 'string' ||
      !Array.isArray(entry.shape) ||
      !Array.isArray(offsets) ||
      offsets.length !== 2 ||
      typeof offsets[0] !== 'number' ||
      typeof offsets[1] !== 'number' ||
      !Number.isSafeInteger(offsets[0]) ||
      !Number.isSafeInteger(offsets[1]) ||
      offsets[0] < 0 ||
      offsets[1] < offsets[0] ||
      offsets[1] > payloadBytes
    ) {
      throw new Error(`Corrupted tensor offsets in SafeTensors header: ${key}`)
    }
    tensorKeys.push(key)
  }

  if (tensorKeys.length === 0) {
    throw new Error('SafeTensors archive contains no tensors.')
  }

  const suggestedName =
    rawMetadata['modelspec.title']?.trim() ||
    rawMetadata.ss_output_name?.trim() ||
    cleanStemFromFilename(fallbackFilename)

  // Specific checkpoint filenames (e.g. waiIllustriousSDXL_v150 / ponyDiffusionV6XL)
  // preserve fine-grained lineage that generic ss_base_model_version ("sdxl_base_v1-0")
  // collapses to SDXL, so inspect checkpoint names before generic architecture tags.
  const baseHints = [
    rawMetadata.ss_sd_model_name,
    rawMetadata.ss_base_model_name,
    rawMetadata['modelspec.architecture'],
    rawMetadata.ss_base_model_version,
    fallbackFilename,
  ]
  let suggestedBaseModel: string | null = null
  for (const hint of baseHints) {
    if (!hint) continue
    const detected = inferBaseModelFromHint(hint)
    if (detected) {
      suggestedBaseModel = detected
      break
    }
  }
  if (!suggestedBaseModel) {
    suggestedBaseModel = inferBaseModelFromTensorKeys(tensorKeys)
  }

  const suggestedTriggerWord =
    rawMetadata['modelspec.trigger_phrase']?.trim() ||
    (rawMetadata.ss_tag_frequency
      ? extractTopTriggerFromTagFrequency(rawMetadata.ss_tag_frequency)
      : null) ||
    null

  const dim = parsePositiveNumber(rawMetadata.ss_network_dim)

  return {
    suggestedName,
    suggestedBaseModel,
    suggestedTriggerWord,
    networkDim: dim !== null ? Math.round(dim) : null,
    networkAlpha: parsePositiveNumber(rawMetadata.ss_network_alpha),
    networkModule: rawMetadata.ss_network_module?.trim() || null,
    tensorCount: tensorKeys.length,
    rawMetadata,
  }
}

/**
 * Browser helper: read ONLY the header bytes from a local `.safetensors` File
 * via `Blob.slice` (typically a few KB even for a 1.5 GB file).
 */
export async function inspectLocalSafetensorsFile(
  file: Blob & { name?: string },
): Promise<ParsedSafetensorsMetadata> {
  const prefixSlice = file.slice(0, SAFETENSORS_HEADER_LENGTH_BYTES)
  const prefixBytes = new Uint8Array(await prefixSlice.arrayBuffer())
  const headerLength = readSafetensorsHeaderLength(prefixBytes, file.size)
  const headerSlice = file.slice(
    SAFETENSORS_HEADER_LENGTH_BYTES,
    SAFETENSORS_HEADER_LENGTH_BYTES + headerLength,
  )
  const headerBytes = new Uint8Array(await headerSlice.arrayBuffer())
  return parseSafetensorsHeader(headerBytes, file.size, file.name)
}
