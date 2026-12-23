import { z } from 'zod'

import { TutorialReferenceSchema, type TutorialReference } from './core'
import collection from './collection.json'

export const families = [...collection.focus, ...collection.other]
const byModel = new Map(
  families.flatMap((g) => g.models.map((m) => [m, g] as const)),
)
export const topicKeys = ['2d', '3d', 'toon', 'views', 'style'] as const

const imagePath =
  /^media\/[a-f0-9]{2}\/[a-f0-9]{64}\.(?:jpg|png|webp|avif|gif)$/
const videoPath = /^media\/[a-f0-9]{2}\/[a-f0-9]{64}\.(?:mp4|webm)$/
const PairSchema = TutorialReferenceSchema.omit({ truncated: true })
  .extend({
    prompt: z.string().trim().min(1).max(100000),
    title: z.string().max(420),
    author: z.string().max(210),
    action: z.boolean(),
    nai: z
      .array(
        z.object({
          role: z.enum([
            'global',
            'character',
            'negative',
            'scene',
            'outfit',
            'action',
            'style',
            'subject',
            'medium',
            'light',
          ]),
          text: z.string().max(100000),
          x: z.number().min(0).max(100).optional(),
          y: z.number().min(0).max(100).optional(),
          number: z.number().int().positive().max(20).optional(),
        }),
      )
      .min(1)
      .max(24)
      .optional(),
    topics: z.array(z.enum(topicKeys)).max(topicKeys.length).optional(),
    file: z.string(),
    poster: z.string().regex(imagePath).optional(),
  })
  .refine((r) => (r.kind === 'video' ? videoPath : imagePath).test(r.file))
const metric = z.number().int().nonnegative().safe()
const StyleLibrarySchema = z.object({
  images: z.record(
    z.string().regex(/^[a-z0-9-]+$/),
    z.string().regex(imagePath),
  ),
  works: z
    .array(
      z
        .object({
          key: z.string().regex(/^[a-z]+$/),
          style: z.string().regex(/^[a-z0-9-]+$/),
          author: z.string().max(200),
          model: z.string().max(96),
          kind: z.enum(['video', 'image', 'preview']),
          file: z.string(),
          poster: z.string().regex(imagePath).optional(),
          source: z.string().regex(/^https:\/\/x\.com\/\w+\/status\/\d+$/),
          evidence: z.enum(['rewrite', 'prompt', 'excerpt', 'starter']),
          text: z.string().min(1).max(100000),
          views: metric,
          reposts: metric,
          likes: metric,
          date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        })
        .refine((r) =>
          (r.kind === 'video' ? videoPath : imagePath).test(r.file),
        ),
    )
    .max(100),
})
export type StyleLibrary = z.infer<typeof StyleLibrarySchema>
export const PairIndexSchema = z.object({
  version: z.literal(1),
  styles: StyleLibrarySchema.optional(),
  samples: z
    .object({
      trio: z.string().regex(imagePath),
      paint: z.string().regex(imagePath),
    })
    .optional(),
  cases: z
    .array(PairSchema)
    .min(1)
    .max(100000)
    .transform(selectCollection)
    .refine((cases) => cases.length > 0),
})
export type Pair = z.infer<typeof PairSchema>

function selectCollection(rows: Pair[]) {
  const counts = new Map<string, number>()
  return rows.filter((r) => {
    const group = byModel.get(r.model)
    if (!group || (r.model === 'gpt-image-2' && !r.topics?.includes('views')))
      return false
    if (!collection.other.includes(group)) return true
    const count = (counts.get(group.label) ?? 0) + 1
    counts.set(group.label, count)
    return count <= collection.sampleSize
  })
}

export function familyId(model: string) {
  return byModel.get(model)?.models[0]
}

export function modelGroup(id: string) {
  if (id.startsWith('seedance-2.6')) return 'seedance-2-6'
  if (id.startsWith('seedance-2.5')) return 'seedance-2-5'
  if (id.startsWith('seedance-2.0')) return 'seedance-2-0'
  if (id === 'seedream-5.0-volcengine') return 'seedream-5-0-'
  if (id.startsWith('seedream-5.0-lite')) return 'seedream-5-0-lite'
  if (id.startsWith('seedream-5.0-pro')) return 'seedream-5-0-pro'
  if (id.startsWith('seedream-5.5')) return 'seedream-5-5'
  if (id.startsWith('minimax-h3') && !id.includes('turbo')) return 'minimax-h3'
  if (id.startsWith('magi-2')) return 'magi-2'
  if (id.startsWith('wan-3.0')) return 'wan-3-0'
  if (id.startsWith('nai-diffusion-'))
    return id.replace(/^nai-diffusion-([45])/, 'nai-diffusion-v$1')
  if (id === 'gemini-3-pro-image-preview') return 'nano-banana-pro'
  if (id === 'gemini-nano-banana-2.1') return 'nano-banana-2-1'
  return id.replace(/-(flare|sunburst)$/, '').replaceAll('.', '-')
}

const aliases: [RegExp, string][] = [
  [/(?:可灵|可靈|kling)\s*4[. -]?5/i, 'kling-4-5-preview'],
  [/(?:可灵|可靈|kling)\s*4(?:\.0)?/i, 'kling-4-0'],
  [/(?:可灵|可靈|kling)\s*o3/i, 'kling-o3-'],
  [/(?:可灵|可靈|kling)\s*v?3(?:\.0)?/i, 'kling-3-0'],
  [/(?:可灵|可靈|kling)/i, 'kling-4-5-preview'],
  [/(?:seedance|即梦视频)\s*2[. -]?6/i, 'seedance-2-6'],
  [/(?:seedance|即梦视频)\s*2[. -]?5/i, 'seedance-2-5'],
  [/(?:seedance|即梦视频)\s*2(?:[. -]?0)?/i, 'seedance-2-0'],
  [/seedance/i, 'seedance-'],
  [/seedream\s*5[. -]?5/i, 'seedream-5-5'],
  [/seedream.*lite/i, 'seedream-5-0-lite'],
  [/seedream\s*5(?:\.0)?\s*pro/i, 'seedream-5-0-pro'],
  [/seedream\s*5\.0/i, 'seedream-5-0-'],
  [/seedream/i, 'seedream-'],
  [/(?:gpt[- ]?image|gpt出图)\s*2[. -]?6/i, 'gpt-image-2-6'],
  [/(?:gpt[- ]?image|gpt出图)\s*2[. -]?5/i, 'gpt-image-2-5'],
  [/gpt[- ]?image\s*1[. -]?5/i, 'gpt-image-1-5'],
  [/gpt\s*image\s*2(?!\.\d)/i, 'gpt-image-2'],
  [/(?:chat)?gpt(?:\s*image|出图|生图|绘图)?/i, 'gpt-image-'],
  [
    /(?:novelai|nai)\s*(?:diffusion\s*)?v?5\s*(?:full\s*)?(?:medium|中等)/i,
    'nai-diffusion-v5-full-medium',
  ],
  [/(?:novelai|nai)\s*v?5\s*curated/i, 'nai-diffusion-v5-curated'],
  [/(?:novelai|nai)\s*v?5\s*full/i, 'nai-diffusion-v5-full'],
  [/(?:novelai|nai)\s*v?5/i, 'nai-diffusion-v5-'],
  [/(?:novelai|nai)\s*v?4[. -]?5\s*curated/i, 'nai-diffusion-v4-5-curated'],
  [/(?:novelai|nai)\s*v?4[. -]?5\s*full/i, 'nai-diffusion-v4-5-full'],
  [/(?:novelai|nai)\s*v?4[. -]?5/i, 'nai-diffusion-v4-5-'],
  [/novelai|\bnai\b|nai出图/i, 'nai-'],
  [/minimax|海螺|\bh3\b/i, 'minimax-h3'],
  [/magi[\s-]*2?/i, 'magi-2'],
  [/happy\s*wan/i, 'happywan'],
  [/wan\s*3|万相/i, 'wan-3-0'],
  [/nano\s*banana\s*lite/i, 'gemini-3-1-flash-lite-image'],
  [/nano\s*banana\s*pro/i, 'nano-banana-pro'],
  [/nano\s*banana\s*2\.1/i, 'nano-banana-2-1'],
  [/nano\s*banana\s*2/i, 'nano-banana-2'],
  [/nano\s*banana\s*3?/i, 'nano-banana-'],
  [/gemini\s*omni(?:\s*1\.2)?/i, 'gemini-omni-1-2-guide'],
  [/ideogram/i, 'ideogram-'],
]
const topicQueries = {
  '2d': /2d|二维|二次元|手绘|アニメ|anime/i,
  '3d': /3d|三维|cgi/i,
  toon: /三渲二|3渲2|toon.shad/i,
  views: /三视图|三面图|三視図|正侧背|turnaround|three.view/i,
  style: /画风|画法|絵柄|art style/i,
}
const subjects = [
  ...Object.values(topicQueries),
  /打斗|动作戏|对打|武打|格斗|战斗|战场|打戏|战い|戦闘|fight|martial arts|duel|combat|battle|boxing|punch/i,
  /动画|卡通渲染|cel.shad|立体/i,
  /雨|rain/i,
  /首尾帧|关键帧|keyframes?|first.{0,12}last frame/i,
  /运镜|镜头|カメラ|camera|tracking shot/i,
  /夜景|夜晚|night/i,
  /海报|排版|ポスター|poster|typography/i,
  /产品|商品|product/i,
  /追逐|追车|chase/i,
  /转场|転換|transition/i,
  /武侠|剑|刀|sword|katana/i,
]

export function rankPairs(rows: Pair[], query: string, group = '') {
  const q = query.trim().toLowerCase().slice(0, 240)
  const intent = topicKeys.filter((key) => topicQueries[key].test(q))
  const topics = subjects.filter((pattern) => pattern.test(q))
  const words = [
    ...new Set(q.match(/[a-z0-9]{3,}|[\u3400-\u9fff]{2,}/g) ?? []),
  ].slice(0, 12)
  const ranked: { row: Pair; score: number }[] = []
  for (const row of rows) {
    if (!byModel.has(row.model)) continue
    if (
      group &&
      !(group.endsWith('-') ? row.model.startsWith(group) : row.model === group)
    )
      continue
    if (!q) {
      ranked.push({ row, score: 0 })
      continue
    }
    const haystack = (
      row.title +
      ' ' +
      row.author +
      ' ' +
      row.prompt
    ).toLowerCase()
    let score = haystack.includes(q) ? 50 : 0
    if (
      row.topics &&
      intent.length &&
      !intent.some((key) => row.topics?.includes(key))
    )
      continue
    for (const key of intent) if (row.topics?.includes(key)) score += 10
    for (const topic of topics)
      if (topic.test(haystack) || (topic === subjects[0] && row.action))
        score += 5
    for (const word of words) if (haystack.includes(word)) score += 2
    if (score) ranked.push({ row, score })
  }
  return ranked.sort((a, b) => b.score - a.score).map((x) => x.row)
}

export function matchTutorials(
  rows: Pair[],
  question: string,
  modelId?: string,
  currentId?: string,
): TutorialReference[] {
  const q = question.trim()
  const current = rows.find((r) => r.id === currentId && byModel.has(r.model))
  const named = aliases.find(([pattern]) => pattern.test(q))
  if (!q || /不要参考|别搜案例|不用案例|do not use examples/i.test(q)) return []
  const aboutCurrent =
    current &&
    /这[个张条段幅]|当前|刚才|这幅|改写|this (one|image|clip|case)|この/.test(
      q.toLowerCase(),
    )
  const asksForExamples =
    /案例|教程|参考图|参考视频|提示词|怎么[画拍]|出图|生图|生成视频|文生|图生|prompt|tutorial|example|プロンプト|作り方|事例/i.test(
      q,
    )
  if (
    !aboutCurrent &&
    !asksForExamples &&
    !(named && subjects.some((t) => t.test(q)))
  )
    return []
  const group =
    named?.[1] ?? current?.model ?? (modelId ? modelGroup(modelId) : '')
  const terms = (named ? q.replace(named[0], '') : q)
    .replace(/案例|教程|提示词|找几个|参考|prompt|tutorial|examples?/gi, ' ')
    .trim()
  let hits =
    aboutCurrent &&
    current &&
    (!named ||
      current.model === group ||
      (group.endsWith('-') && current.model.startsWith(group)))
      ? [current]
      : rankPairs(rows, terms, group)
  if (
    !hits.length &&
    group &&
    !subjects.some((t) => t.test(terms)) &&
    /^(?:帮我|给我|找|看看|几个|的|有吗|show|me|\s|[?？])*$/i.test(terms)
  )
    hits = rankPairs(rows, '', group)
  if (!group && !terms) return []
  return hits
    .slice(0, 3)
    .map(({ id, model, kind, evidence, source, prompt }) => ({
      id,
      model,
      kind,
      evidence,
      source,
      prompt: prompt.slice(0, 1400),
      truncated: prompt.length > 1400,
    }))
}
