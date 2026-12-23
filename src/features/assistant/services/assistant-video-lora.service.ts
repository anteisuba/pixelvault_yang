import 'server-only'

import { ASSISTANT_OPERATOR_REJECT_REASON_IDS as REJECT } from '@/constants/assistant-operator'
import { isH3RunnerModel } from '@/constants/models'
import { inferBaseModelFamily, listCivitaiLoras } from '@/features/lora/server'
import { db } from '@/lib/db'
import {
  describeVideoLoras,
  editVideoLoras,
  videoLoraName,
} from '@/lib/video-lora'
import {
  VideoLoraStackSchema,
  type VideoLoraChange,
  type VideoLoraMount,
} from '@/types/video-lora'
import {
  reject,
  type OperatorRun,
  type ToolPlan,
} from './assistant-operator-run.service'

/** Use the same two sources as find. Resolve exact names or style codes, never a model-supplied URL. */
async function resolveAsset(userId: string, name: string) {
  const match = { equals: name, mode: 'insensitive' as const }
  const rows = await db.loraAsset.findMany({
    where: {
      AND: [
        {
          OR: [
            { userId, inLibrary: true },
            { source: 'curated', isPublic: true },
          ],
        },
        { OR: [{ name: match }, { styleCode: match }] },
      ],
    },
    select: {
      name: true,
      styleCode: true,
      loraUrl: true,
      baseModelFamily: true,
      defaultScale: true,
    },
  })
  const isH3 = (item: { baseModelFamily: string }) =>
    inferBaseModelFamily(item.baseModelFamily) === 'minimax-h3'
  const saved = rows.filter(isH3)
  if (saved.length) return saved.length === 1 ? saved[0] : null
  const { items } = await listCivitaiLoras({ search: name, pageSize: 12 })
  const matches = items.filter(
    (item) =>
      isH3(item) && item.name.trim().toLowerCase() === name.toLowerCase(),
  )
  if (matches.length !== 1) return null
  return matches[0]
}

export async function changeVideoLoras(
  userId: string,
  items: readonly VideoLoraMount[],
  change: VideoLoraChange,
): Promise<
  { ok: true; items: VideoLoraMount[] } | { ok: false; error: string }
> {
  const { action, pass, weight, name } = change
  const targets = items.flatMap((item, index) =>
    videoLoraName(item).toLowerCase() === name.toLowerCase() &&
    (!pass || (item.pass ?? 'both') === 'both' || item.pass === pass)
      ? [index]
      : [],
  )
  if (action !== 'add' && targets.length !== 1)
    return {
      ok: false,
      error:
        'Identify exactly one mounted H3 LoRA by name and pass. Mounted: ' +
        (describeVideoLoras(items) || 'none'),
    }
  const index = targets[0] ?? -1
  let result: ReturnType<typeof editVideoLoras>
  if (action === 'weight') {
    if (weight === undefined)
      return { ok: false, error: 'lora_weight needs weight (0–2).' }
    result = editVideoLoras(items, { action, index, pass, weight })
  } else if (action === 'remove') {
    result = editVideoLoras(items, { action, index, pass })
  } else {
    const wanted = action === 'add' ? name : change.replacement
    if (!wanted || /:\/\//.test(wanted))
      return { ok: false, error: 'Supply a library name for the new LoRA.' }
    const asset = await resolveAsset(userId, wanted)
    if (!asset)
      return {
        ok: false,
        error:
          'No unique MiniMax H3 LoRA with that name. Check the exact name or saved style code with find.',
      }
    const mount = { url: asset.loraUrl, name: asset.name }
    result =
      action === 'add'
        ? editVideoLoras(items, {
            action,
            asset: mount,
            pass,
            weight: weight ?? asset.defaultScale ?? 1,
          })
        : editVideoLoras(items, { action, index, asset: mount, pass, weight })
  }
  if (!result.ok)
    return {
      ok: false,
      error: {
        weight: 'Use weight 0–2.',
        limit:
          'H3 allows four mounts in total. Splitting a both-pass mount needs a free slot.',
        missing: 'No matching mount on that pass.',
        duplicate: 'This LoRA is already mounted on that pass.',
      }[result.reason],
    }
  const parsed = VideoLoraStackSchema.safeParse(result.items)
  return parsed.success
    ? { ok: true, items: parsed.data }
    : { ok: false, error: 'Invalid H3 LoRA mount.' }
}

export async function planVideoLoras(
  run: OperatorRun,
  change: VideoLoraChange,
): Promise<ToolPlan> {
  const { state } = run
  const selected =
    state.availableModels.find((item) => item.id === state.modelId) ??
    run.request.snapshot.model
  if (
    !selected ||
    selected.id !== state.modelId ||
    !isH3RunnerModel(selected.catalogId ?? selected.id)
  )
    return reject(
      REJECT.noSuchControl,
      'Select a self-hosted MiniMax H3 video model first.',
    )
  const previous = state.videoLoras ?? []
  const result = await changeVideoLoras(run.userId, previous, change)
  if (!result.ok) return reject(REJECT.unknownValue, result.error)
  return {
    kind: 'mutate',
    payload: { items: result.items },
    inverse: { items: previous },
    observation: 'H3 LoRAs: ' + (describeVideoLoras(result.items) || 'none'),
    apply: () => {
      state.videoLoras = result.items
    },
  }
}
