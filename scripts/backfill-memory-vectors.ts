/**
 * 把存量还活着的 `AssistantMemory` 与已写小结的 `CharacterOuting` 一次性补进语义检索
 * （`workers/semantic-index`，方案 B 切片 3）。
 *
 * Usage:
 *   npx tsx --conditions=react-server --tsconfig tsconfig.json \
 *     scripts/backfill-memory-vectors.ts            # 默认干跑只报条数，不写
 *   … --apply                                       # ⚠ 写入 Vectorize（SEMANTIC_INDEX_URL / SEMANTIC_INDEX_TOKEN）
 *   … --apply --user <userId>                       # 仅补单个用户
 *
 * 重跑安全：同 namespace + kind + key 覆盖写，幂等无副作用。
 */
import process from 'node:process'

const PAGE = 500

async function main(): Promise<void> {
  const apply = process.argv.includes('--apply')
  const userIdx = process.argv.indexOf('--user')
  const onlyUserId = userIdx > 0 ? process.argv[userIdx + 1] : undefined

  const { db } = await import('../src/lib/db')
  const { Prisma } = await import('../src/lib/generated/prisma/client')
  const { CHARACTER_OUTING_STATUS } =
    await import('../src/constants/character-browse')
  const { characterNamespace, SEMANTIC_SEARCH, userNamespace } =
    await import('../src/constants/semantic-search')
  const { storeByMeaning } =
    await import('../src/services/semantic-search.service')
  const { CharacterOutingTopicSchema } =
    await import('../src/types/character-growth')

  const now = new Date()
  const memoryWhere = {
    ...(onlyUserId ? { userId: onlyUserId } : {}),
    dormantAt: null,
    OR: [{ expiresAt: null }, { expiresAt: { gt: now } }, { pinned: true }],
  }
  const totalMemories = await db.assistantMemory.count({ where: memoryWhere })
  console.log(
    `[memories] 待回填 ${totalMemories} 条${onlyUserId ? ` (userId=${onlyUserId})` : ''}${apply ? '' : ' · 干跑未写（加 --apply 才写）'}`,
  )

  let memoryCursor: string | undefined
  let indexedMemories = 0
  for (;;) {
    const rows = await db.assistantMemory.findMany({
      where: {
        ...memoryWhere,
        ...(memoryCursor ? { id: { gt: memoryCursor } } : {}),
      },
      orderBy: { id: 'asc' },
      take: PAGE,
      select: {
        id: true,
        userId: true,
        characterCardId: true,
        scope: true,
        kind: true,
        text: true,
      },
    })
    if (rows.length === 0) break
    memoryCursor = rows.at(-1)!.id

    if (apply) {
      const byNamespace = new Map<
        string,
        {
          kind: typeof SEMANTIC_SEARCH.KINDS.ASSISTANT_MEMORY
          key: string
          text: string
          meta: { scope: string; memoryKind: string }
        }[]
      >()
      for (const row of rows) {
        if (!row.text.trim()) continue
        const ns = row.characterCardId
          ? characterNamespace(row.characterCardId)
          : userNamespace(row.userId)
        const batch = byNamespace.get(ns) ?? []
        batch.push({
          kind: SEMANTIC_SEARCH.KINDS.ASSISTANT_MEMORY,
          key: row.id,
          text: row.text,
          meta: {
            scope: row.scope.toLowerCase(),
            memoryKind: row.kind.toLowerCase(),
          },
        })
        byNamespace.set(ns, batch)
      }
      for (const [namespace, batch] of byNamespace) {
        indexedMemories += await storeByMeaning(batch, namespace)
      }
    } else {
      indexedMemories += rows.length
    }
  }
  console.log(`[memories] 完成 ${indexedMemories} 条`)

  const outingWhere = {
    ...(onlyUserId ? { userId: onlyUserId } : {}),
    status: { not: CHARACTER_OUTING_STATUS.running },
    topic: { not: Prisma.DbNull },
  }
  const totalOutings = await db.characterOuting.count({ where: outingWhere })
  console.log(
    `[outing-digests] 扫描 ${totalOutings} 趟话题出门${apply ? '' : ' · 干跑未写'}`,
  )

  let outingCursor: string | undefined
  let indexedDigests = 0
  for (;;) {
    const rows = await db.characterOuting.findMany({
      where: {
        ...outingWhere,
        ...(outingCursor ? { id: { gt: outingCursor } } : {}),
      },
      orderBy: { id: 'asc' },
      take: PAGE,
      select: { id: true, characterCardId: true, topic: true },
    })
    if (rows.length === 0) break
    outingCursor = rows.at(-1)!.id

    const byNamespace = new Map<
      string,
      {
        kind: typeof SEMANTIC_SEARCH.KINDS.CHARACTER_OUTING_DIGEST
        key: string
        text: string
      }[]
    >()
    for (const row of rows) {
      const parsed = CharacterOutingTopicSchema.safeParse(row.topic)
      if (!parsed.success || !parsed.data.digest) continue
      const text = `${parsed.data.text}\n${parsed.data.digest.lines
        .map((line) => line.text)
        .join('\n')}`.slice(0, 4000)
      if (!text.trim()) continue
      const ns = characterNamespace(row.characterCardId)
      const batch = byNamespace.get(ns) ?? []
      batch.push({
        kind: SEMANTIC_SEARCH.KINDS.CHARACTER_OUTING_DIGEST,
        key: row.id,
        text,
      })
      byNamespace.set(ns, batch)
    }
    for (const [namespace, batch] of byNamespace) {
      if (apply) {
        indexedDigests += await storeByMeaning(batch, namespace)
      } else {
        indexedDigests += batch.length
      }
    }
  }
  console.log(`[outing-digests] 完成 ${indexedDigests} 份小结`)
  await db.$disconnect()
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
