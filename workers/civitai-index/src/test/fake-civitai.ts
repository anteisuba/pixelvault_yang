/** 假的 Civitai 官方 REST：只替网络边界，回的形状照 2026-12-23 实测的样子。 */

const DAY_MS = 24 * 60 * 60 * 1000

export interface FakeModel {
  id: number
  name: string
  tags?: string[]
  /** 图片有哪几档分级；REST 里是相加后的位掩码 */
  nsfwLevel?: number[]
  downloadCount?: number
  thumbsUpCount?: number
  baseModel?: string
  trainedWords?: string[]
  /** 默认版本的发布时刻 */
  publishedAt?: string
  /** 默认版本之外的版本 */
  otherVersions?: {
    baseModel: string
    trainedWords?: string[]
    publishedAt?: string
  }[]
  /** 刚建好、还没发布任何版本 */
  noVersion?: boolean
  /** 单独问还在，但不进任何列表 */
  unlisted?: boolean
  takenDown?: boolean
}

const DEFAULT_PUBLISHED_AT = '2026-01-01T00:00:00.000Z'

export function imageUuid(id: number): string {
  return `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`
}

export function restModel(model: FakeModel) {
  const level = (model.nsfwLevel ?? [1]).reduce((sum, value) => sum + value, 0)
  const version = (
    id: number,
    name: string,
    hash: string,
    fields: {
      baseModel: string
      trainedWords?: string[]
      publishedAt?: string
    },
  ) => ({
    id,
    name,
    baseModel: fields.baseModel,
    publishedAt: fields.publishedAt ?? DEFAULT_PUBLISHED_AT,
    trainedWords: fields.trainedWords ?? [],
    files: [{ type: 'Model', primary: true, hashes: { AutoV3: hash } }],
    images: [
      {
        id: id * 10,
        url: `https://image.civitai.com/bucket/${imageUuid(id)}/original=true/${id * 10}.jpeg`,
        type: 'image',
        nsfwLevel: 1,
        hash: null,
      },
    ],
  })
  return {
    id: model.id,
    name: model.name,
    type: 'LORA',
    nsfw: level >= 4,
    nsfwLevel: level,
    tags: model.tags ?? [],
    stats: {
      downloadCount: model.downloadCount ?? 0,
      thumbsUpCount: model.thumbsUpCount ?? 0,
    },
    creator: { username: `creator-${model.id}`, image: `avatar-${model.id}` },
    allowCommercialUse: ['Image'],
    allowDerivatives: true,
    allowNoCredit: false,
    ...(model.takenDown ? { mode: 'TakenDown' } : {}),
    modelVersions: model.noVersion
      ? []
      : [
          version(model.id * 10, 'v1.0', `AV3-${model.id}`, {
            ...model,
            baseModel: model.baseModel ?? 'Illustrious',
          }),
          ...(model.otherVersions ?? []).map((other, index) =>
            version(
              model.id * 10 + index + 1,
              `${other.baseModel} v1`,
              `AV3-${model.id}-${index + 1}`,
              other,
            ),
          ),
        ],
  }
}

function lastPublishedAt(model: FakeModel): number {
  return Math.max(
    ...[model, ...(model.otherVersions ?? [])].map((version) =>
      Date.parse(version.publishedAt ?? DEFAULT_PUBLISHED_AT),
    ),
  )
}

export function jsonResponse(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), { status, headers })
}

export class FakeCivitai {
  requests: URL[] = []
  /** 第 n 次请求（从 0 数）改回这个 */
  overrides = new Map<number, () => Response>()

  constructor(
    public catalog: FakeModel[],
    private readonly now = Date.parse('2026-12-23T19:00:00.000Z'),
  ) {}

  fetch = async (input: string | URL | Request): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : input)
    const override = this.overrides.get(this.requests.length)
    this.requests.push(url)
    if (override) return override()

    const single = /^\/api\/v1\/models\/(\d+)$/.exec(url.pathname)
    if (single) {
      const id = Number(single[1])
      const model = this.catalog.find((entry) => entry.id === id)
      return model
        ? jsonResponse(restModel(model))
        : jsonResponse({ error: `No model with id ${id}` }, 404)
    }
    return this.list(url.searchParams)
  }

  private list(params: URLSearchParams): Response {
    const limit = Number(params.get('limit') ?? 100)
    const ids = params.get('ids')?.split(',').map(Number)
    const query = params.get('query')
    const byDownloads = params.get('sort') === 'Most Downloaded'
    const listed = this.catalog.filter(
      (model) =>
        !model.unlisted &&
        !model.takenDown &&
        (params.get('nsfw') === 'true' || !restModel(model).nsfw) &&
        (!ids || ids.includes(model.id)) &&
        (!query || model.name.includes(query)) &&
        (params.get('period') !== 'Month' ||
          lastPublishedAt(model) > this.now - 30 * DAY_MS),
    )
    const rank = (model: FakeModel) =>
      byDownloads ? (model.downloadCount ?? 0) : lastPublishedAt(model)
    listed.sort((a, b) => rank(b) - rank(a) || b.id - a.id)

    // 游标指着下一页的第一个。
    const cursor = params.get('cursor')
    const start = cursor
      ? listed.findIndex((model) => `${rank(model)}|${model.id}` === cursor)
      : 0
    if (start < 0) return jsonResponse({ message: 'Invalid cursor' }, 400)
    const next = listed[start + limit]
    return jsonResponse({
      items: listed.slice(start, start + limit).map(restModel),
      metadata: next ? { nextCursor: `${rank(next)}|${next.id}` } : {},
    })
  }
}
