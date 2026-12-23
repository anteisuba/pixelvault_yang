# src/services/ — Server-Only Business Logic

## Rules

1. Every file here must import `'server-only'` at the top
2. Services are the ONLY layer that touches the database (Prisma) or external APIs (AI providers, R2)
3. API Routes must NOT contain business logic — they call services
4. Credit deduction logic MUST live here, never trust client-side values
5. All functions should accept typed inputs and return typed outputs (no `any`)

## Key Files

- `generation.service.ts` — Create, query, toggle visibility of generations
- `user.service.ts` — 用户建档（Clerk 同步）/ 资料 / 头像 / 创作者主页 / 软删除
- `usage.service.ts` — 生成 Job 创建与三道闸（失控速率 / Runner 月度 / 平台掏钱并发）+ `ApiUsageLedger` 记账 + 按月用量
- `storage/r2.ts` — Cloudflare R2 upload (fetchAsBuffer, uploadToR2, generateStorageKey)
- `node/node-workflow.service.ts` — 画布项目 state 的读写。⚠ **写端只收 v4**（v3 payload 在路由层就是 400，不兜空不降级）；**读端 `version !== 4` 过 v3 schema 只做校验后原样透传**，判版本与升级归客户端。⚠ `updatedAt` 就是内容版本：**只在写 state 时变**（touch / 改名显式保持原值），带 `baseUpdatedAt` 的写入是条件更新，对不上抛 `NodeWorkflowProjectConflictError`（路由 409）——新写路径若顺手改了它，别处标签页会被误判冲突。⚠ `state` 可以有几 MB：**只有按 id 打开那一下才读整份**，名单 / 保存 / 删除只取摘要列，节点数用 `NODE_COUNT_SQL` 在库里数
- `node/node-workflow-v3-backup.service.ts` — v3 原样 JSON 上 R2。⚠ **备份成功才允许写 v4**，失败即只读；惰性升级与批量回填（`scripts/migrate-node-workflow-v4.ts`）共用同一份映射

## Adding a New Service

1. Create `<name>.service.ts`
2. Import `'server-only'` as first line
3. Import Prisma from `@/lib/db`
4. Define input/output types (prefer Zod schemas in `@/types/`)
5. Export named functions (not a class)
