import {
  normalizeOptionalCivitaiHash,
  stripLoraFolderPath,
} from '@/lib/civitai-lora-reference'
import { repairUtf8Mojibake } from '@/lib/text-encoding-repair'

export interface ExtractedPromptLoraTag {
  name: string
  weight?: number
}

export interface ExtractedMetaHashLora {
  name?: string
  hash?: string
  weight?: number
}

export interface ExtractedComfyLora {
  name: string
  weight?: number
}

/**
 * 解析正文里的 `<lora:...>` 与 `<lyco:...>` 标签。
 * 兼容：
 *   - `<lora:name:0.8>` / `<lora:name:.8>` / `<lora:name:-.5>`
 *   - `<lora:name:0.8:0.6>`（UNet:CLIP 双权重，取第一段作主权重）
 *   - `<lora:name:1:lbw=OUTD>`（LoRA Block Weight 扩展语法）
 *   - `<lora:name>`（无权重）
 *   - `<lyco:name:0.7>`（LyCORIS 语法）
 */
const PROMPT_LORA_TAG_RE = /<(?:lora|lyco):([^:>]+?)(?::([^>]*))?>/gi
const LORA_WEIGHT_TOKEN_RE = /^-?(?:\d+(?:\.\d+)?|\.\d+)$/

export function parsePromptLoraTags(
  rawPrompt: string,
): ExtractedPromptLoraTag[] {
  const tags: ExtractedPromptLoraTag[] = []
  for (const match of rawPrompt.matchAll(PROMPT_LORA_TAG_RE)) {
    const rawName = match[1]?.trim()
    if (!rawName) continue
    const firstParam = match[2]?.split(':')[0]?.trim()
    const parsedWeight =
      firstParam && LORA_WEIGHT_TOKEN_RE.test(firstParam)
        ? Number(firstParam)
        : undefined
    tags.push({
      name: stripLoraFolderPath(repairUtf8Mojibake(rawName)),
      weight:
        parsedWeight !== undefined && Number.isFinite(parsedWeight)
          ? parsedWeight
          : undefined,
    })
  }
  return tags
}

function coerceFiniteNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value.trim())
    if (Number.isFinite(parsed)) return parsed
  }
  return undefined
}

function isNoneLoraName(value: string): boolean {
  const trimmed = value.trim()
  return !trimmed || trimmed.toLowerCase() === 'none'
}

function cleanLoraName(raw: string): string {
  return stripLoraFolderPath(repairUtf8Mojibake(raw))
}

/**
 * 从 `meta.hashes`（`LORA:*` / `LYCO:*`）、`meta['Lora hashes']` 与
 * `Lora_N Model name / hash / Strength model`（ComfyUI-SaveImageWithMetaData）
 * 抽取带 hash 的 LoRA 引用。
 *
 * 2026-11-28 实测（26 热门模型）：大量图只在 `meta.hashes` 写 LoRA 哈希（10 位 AutoV2），
 * `resources[]` 里仅列了底模；16/16 被忽略的 hash 调 Civitai `/by-hash/:hash` 均 100% 命中。
 */
export function extractMetaHashLoras(
  meta: Record<string, unknown> | undefined,
): ExtractedMetaHashLora[] {
  if (!meta) return []
  const out: ExtractedMetaHashLora[] = []
  const seenHashes = new Set<string>()
  const seenNames = new Set<string>()

  const push = (entry: ExtractedMetaHashLora) => {
    const hash = normalizeOptionalCivitaiHash(entry.hash)
    const name = entry.name ? cleanLoraName(entry.name) : undefined
    const nameKey = name?.toLowerCase()
    if (!hash && !name) return
    if (hash && seenHashes.has(hash)) {
      const existing = out.find((item) => item.hash === hash)
      if (existing) {
        if (!existing.name && name) existing.name = name
        if (existing.weight === undefined && entry.weight !== undefined) {
          existing.weight = entry.weight
        }
      }
      return
    }
    if (nameKey && seenNames.has(nameKey)) {
      const existing = out.find((item) => item.name?.toLowerCase() === nameKey)
      if (existing) {
        if (!existing.hash && hash) {
          existing.hash = hash
          seenHashes.add(hash)
        }
        if (existing.weight === undefined && entry.weight !== undefined) {
          existing.weight = entry.weight
        }
      }
      return
    }
    if (hash) seenHashes.add(hash)
    if (nameKey) seenNames.add(nameKey)
    out.push({
      ...(name ? { name } : {}),
      ...(hash ? { hash } : {}),
      ...(entry.weight !== undefined ? { weight: entry.weight } : {}),
    })
  }

  // 1. `meta.hashes`: { "LORA:path\\foo.safetensors": "7715e3cb75", ... }
  const hashes = meta.hashes
  if (hashes && typeof hashes === 'object' && !Array.isArray(hashes)) {
    for (const [key, value] of Object.entries(
      hashes as Record<string, unknown>,
    )) {
      if (typeof value !== 'string') continue
      const match = key.match(/^(?:lora|lyco):(.+)$/i)
      if (!match) continue
      const hash = normalizeOptionalCivitaiHash(value)
      if (!hash) continue
      push({ name: match[1]!.trim(), hash })
    }
  }

  // 2. `meta['Lora hashes']`: "foo: abcdef1234, bar: 9876543210"
  const loraHashesRaw = meta['Lora hashes']
  if (typeof loraHashesRaw === 'string' && loraHashesRaw.trim()) {
    for (const segment of loraHashesRaw.split(',')) {
      const colonIdx = segment.lastIndexOf(':')
      if (colonIdx <= 0) continue
      const rawName = segment
        .slice(0, colonIdx)
        .trim()
        .replace(/^["']|["']$/g, '')
      const rawHash = segment
        .slice(colonIdx + 1)
        .trim()
        .replace(/^["']|["']$/g, '')
      const hash = normalizeOptionalCivitaiHash(rawHash)
      if (!hash) continue
      push({ name: rawName, hash })
    }
  }

  // 3. `Lora_0 Model name` / `Lora_0 Model hash` / `Lora_0 Strength model`
  const indexed = new Map<
    string,
    { name?: string; hash?: string; weight?: number }
  >()
  for (const [key, value] of Object.entries(meta)) {
    const match = key.match(/^Lora_(\d+)\s+(.+)$/i)
    if (!match) continue
    const idx = match[1]!
    const field = match[2]!.trim().toLowerCase()
    const bucket = indexed.get(idx) ?? {}
    if (field === 'model name' && typeof value === 'string') {
      bucket.name = value
    } else if (field === 'model hash' && typeof value === 'string') {
      bucket.hash = value
    } else if (
      (field === 'strength model' || field === 'strength') &&
      bucket.weight === undefined
    ) {
      bucket.weight = coerceFiniteNumber(value)
    }
    indexed.set(idx, bucket)
  }
  for (const [, entry] of [...indexed.entries()].sort(
    (a, b) => Number(a[0]) - Number(b[0]),
  )) {
    if (entry.weight === 0) continue
    push(entry)
  }

  return out
}

const COMFY_SINK_CLASS_RE =
  /sampler|saveimage|previewimage|imagesave|vaedecode|detailer|upscale/i

interface ComfyPromptNode {
  class_type?: unknown
  inputs?: unknown
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * 从执行图（`comfy.prompt`）里的采样 / 解码 / 存图节点沿输入引用倒推可达节点集合，
 * 挡掉作者留在画布上未连线的孤立 LoRA 加载节点。若图里认不出任何终点节点，
 * 退回扫描全部节点。
 */
function collectReachableComfyNodeIds(
  graph: Record<string, ComfyPromptNode>,
): Set<string> | null {
  const sinks: string[] = []
  for (const [nodeId, node] of Object.entries(graph)) {
    if (
      typeof node?.class_type === 'string' &&
      COMFY_SINK_CLASS_RE.test(node.class_type)
    ) {
      sinks.push(nodeId)
    }
  }
  if (sinks.length === 0) return null

  const visited = new Set<string>()
  const queue = [...sinks]
  while (queue.length > 0) {
    const current = queue.pop()!
    if (visited.has(current)) continue
    visited.add(current)
    const inputs = graph[current]?.inputs
    if (!isRecord(inputs)) continue
    for (const value of Object.values(inputs)) {
      // ComfyUI 连线形态：`["18", 0]` 或 `[18, 0]`
      if (
        Array.isArray(value) &&
        value.length === 2 &&
        (typeof value[0] === 'string' || typeof value[0] === 'number') &&
        typeof value[1] === 'number'
      ) {
        const refId = String(value[0])
        if (Object.hasOwn(graph, refId) && !visited.has(refId)) {
          queue.push(refId)
        }
      }
    }
  }
  return visited
}

function isSwitchEnabled(value: unknown): boolean {
  if (value === false || value === 0) return false
  if (typeof value === 'string') {
    const lower = value.trim().toLowerCase()
    if (lower === 'off' || lower === 'false' || lower === 'disabled') {
      return false
    }
  }
  return true
}

/**
 * 安全解析 ComfyUI `meta.comfy` 工作流中的**实际启用** LoRA 节点。
 * 覆盖实测 Top 节点：
 *   - `Power Lora Loader (rgthree)`（严格要求 `on === true`）
 *   - `LoraLoader` / `LoraLoaderModelOnly` / `LoraBypassGuidance`（`lora_name`）
 *   - `DonutLoRAStack` / `CR LoRA Stack`（`lora_name_N` + `switch_N`）
 *   - `DenoMultiLoraLoader` / `Lora Loader Stack (rgthree)`（`lora_N` / `lora_0N` + `enabled_N`）
 *   - `easy loraStack`（`lora_N_name` + `num_loras`）
 *   - `Lora Loader (LoraManager)`（节点 `text` 里的 `<lora:...>`）
 *
 * 严格跳过关闭项（`on: false` / `switch: "Off"` / `enabled: false` / `strength === 0`）
 * 与未连线的孤立节点。
 */
export function extractComfyWorkflowLoras(
  meta: Record<string, unknown> | undefined,
): ExtractedComfyLora[] {
  if (!meta || meta.comfy === undefined || meta.comfy === null) return []
  let comfyObj: unknown = meta.comfy
  if (typeof comfyObj === 'string') {
    try {
      comfyObj = JSON.parse(comfyObj)
    } catch {
      return []
    }
  }
  if (!isRecord(comfyObj)) return []
  const rawGraph = isRecord(comfyObj.prompt) ? comfyObj.prompt : comfyObj
  const graph: Record<string, ComfyPromptNode> = {}
  for (const [nodeId, node] of Object.entries(rawGraph)) {
    if (isRecord(node) && typeof node.class_type === 'string') {
      graph[nodeId] = node as ComfyPromptNode
    }
  }
  if (Object.keys(graph).length === 0) return []

  const reachable = collectReachableComfyNodeIds(graph)
  const out: ExtractedComfyLora[] = []
  const seenNames = new Set<string>()

  const push = (rawName: string, weight?: number) => {
    if (isNoneLoraName(rawName)) return
    if (weight === 0) return
    const name = cleanLoraName(rawName)
    if (!name) return
    const key = name.toLowerCase()
    if (seenNames.has(key)) {
      const existing = out.find((item) => item.name.toLowerCase() === key)
      if (existing && existing.weight === undefined && weight !== undefined) {
        existing.weight = weight
      }
      return
    }
    seenNames.add(key)
    out.push({ name, ...(weight !== undefined ? { weight } : {}) })
  }

  for (const [nodeId, node] of Object.entries(graph)) {
    if (reachable && !reachable.has(nodeId)) continue
    const cls = String(node.class_type ?? '')
    if (!/lora/i.test(cls)) continue
    const inputs = node.inputs
    if (!isRecord(inputs)) continue

    // 1. 标准单 LoRA 节点（LoraLoader / LoraLoaderModelOnly / LoraBypassGuidance）
    if (typeof inputs.lora_name === 'string') {
      const weight = coerceFiniteNumber(
        inputs.strength_model ?? inputs.strength,
      )
      push(inputs.lora_name, weight)
    }

    // 2. Lora Loader (LoraManager)：把 `<lora:...>` 写在节点 `text` 字段里
    if (
      typeof inputs.text === 'string' &&
      /<(?:lora|lyco):/i.test(inputs.text)
    ) {
      for (const tag of parsePromptLoraTags(inputs.text)) {
        push(tag.name, tag.weight)
      }
    }

    const numLoras = coerceFiniteNumber(inputs.num_loras)

    for (const [key, value] of Object.entries(inputs)) {
      // 3. Power Lora Loader (rgthree): lora_1: { on: true, lora: "...", strength: 0.8 }
      if (isRecord(value) && typeof value.lora === 'string') {
        if (value.on !== true) continue
        const weight = coerceFiniteNumber(value.strength ?? value.strengthTwo)
        push(value.lora, weight)
        continue
      }

      if (typeof value !== 'string') continue

      // 4. DonutLoRAStack / CR LoRA Stack: lora_name_1 + switch_1 + model_weight_1
      const stackNameMatch = key.match(/^lora_name_(\d+)$/i)
      if (stackNameMatch) {
        const idx = stackNameMatch[1]!
        if (
          !isSwitchEnabled(inputs[`switch_${idx}`]) ||
          !isSwitchEnabled(inputs[`enabled_${idx}`])
        ) {
          continue
        }
        const weight = coerceFiniteNumber(
          inputs[`model_weight_${idx}`] ??
            inputs[`lora_wt_${idx}`] ??
            inputs[`strength_model_${idx}`] ??
            inputs[`strength_${idx}`],
        )
        push(value, weight)
        continue
      }

      // 5. easy loraStack: lora_1_name + lora_1_strength / lora_1_model_strength + num_loras
      const easyMatch = key.match(/^lora_(\d+)_name$/i)
      if (easyMatch) {
        const idx = easyMatch[1]!
        if (numLoras !== undefined && Number(idx) > numLoras) continue
        if (
          !isSwitchEnabled(inputs[`lora_${idx}_on`]) ||
          !isSwitchEnabled(inputs[`switch_${idx}`])
        ) {
          continue
        }
        const weight = coerceFiniteNumber(
          inputs[`lora_${idx}_model_strength`] ??
            inputs[`lora_${idx}_strength`],
        )
        push(value, weight)
        continue
      }

      // 6. DenoMultiLoraLoader / Lora Loader Stack (rgthree): lora_1 / lora_01
      const directIdxMatch = key.match(/^lora_(\d+)$/i)
      if (directIdxMatch) {
        const rawIdx = directIdxMatch[1]!
        const numericIdx = String(Number(rawIdx))
        if (
          !isSwitchEnabled(inputs[`enabled_${rawIdx}`]) ||
          !isSwitchEnabled(inputs[`enabled_${numericIdx}`]) ||
          !isSwitchEnabled(inputs[`switch_${rawIdx}`]) ||
          !isSwitchEnabled(inputs[`switch_${numericIdx}`])
        ) {
          continue
        }
        const weight = coerceFiniteNumber(
          inputs[`model_strength_${rawIdx}`] ??
            inputs[`model_strength_${numericIdx}`] ??
            inputs[`strength_${rawIdx}`] ??
            inputs[`strength_${numericIdx}`] ??
            inputs[`lora_wt_${rawIdx}`] ??
            inputs[`lora_wt_${numericIdx}`],
        )
        push(value, weight)
      }
    }
  }

  return out
}
