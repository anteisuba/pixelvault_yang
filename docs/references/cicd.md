# CI/CD 参考 — 流水线与部署现状

> 定位：CI/CD 现状事实（按现状写，不引入新 CI——owner 2026-07-10 拍板；2026-09-03 owner 明确要求例外，加了 worker 部署 job，见下方「Execution Worker 部署」）。本地闸门见 `testing.md`；环境红线见 `forbidden.md` CI/CD 节。

## GitHub Actions（6 workflows，2026-07-10 核验；2026-08-25 新增 cron-monitor）

| Workflow                | 触发                                                                                                                               | 内容                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `ci.yml`                | push main/release/feat/\* · PR→main · workflow_dispatch                                                                            | **八个 job**：lint（prisma generate → `tsc --noEmit` → eslint）· app test（`--shard` 拆 4 片并行，2026-10-22 起；此前 3 片）· Execution Worker test · side-worker test（render-video / civitai-index / civitai-image-proxy / runner-modal）· audit（high 报告、critical 阻断、Prisma drift、空库迁移重放）· build（2026-10-22 起与测试并行、不再 needs，PR 约 11 → 6 分钟）· **deploy-worker**（needs worker-test，仅 release；见下方「Execution Worker 部署」）· **deploy-side-workers**（仅 release 且目录有改动；见「其余 Worker」）；Node 22 + npm cache |
| `deploy-check.yml`      | deployment_status（仅 **Production** 成功后）                                                                                      | 等 45s CDN 传播 → **内联 curl 冒烟**（`/api/health`、`/en`、`/en/gallery` 各重试 3 次；`/api/models/health` 失败不阻塞）；失败自动开/追评 issue（`deploy-failure` label；preview 部署有保护不跑，恒 401）                                                                                                                                                                                                                                                                                                                                                    |
| `health-monitor.yml`    | cron `17 */6 * * *`（每 6 小时）+ 手动                                                                                             | POST `/api/health/providers`（HEALTH_CHECK_TOKEN 鉴权）；有模型 unavailable → 开 issue（`provider-outage` label，已有 open 则不重复）；endpoint 非 200 → workflow 失败                                                                                                                                                                                                                                                                                                                                                                                       |
| `model-doc-monitor.yml` | cron `17 0 * * 1`（每周一）+ 手动                                                                                                  | `npm run models:check-docs`：模型文档/接口检查，报告进 job summary + artifact（用 OPENAI/GEMINI key 做探测）；errorCount 或 changeCount ≠ 0 时自动开/更新 issue（`model-doc-monitor` label）                                                                                                                                                                                                                                                                                                                                                                 |
| `post-deploy-smoke.yml` | **独立 workflow**（不是被 deploy-check 调用）：workflow_dispatch（手动传 base_url）+ deployment_status（同样仅 Production 成功后） | 跑 `scripts/smoke.ts`（带 Vercel protection bypass secret）；与 deploy-check 的内联冒烟是并行两套                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `cron-monitor.yml`      | cron `37 13 * * *`（每日）+ 手动                                                                                                   | GET `/api/health/crons`（HEALTH_CHECK_TOKEN 鉴权，与 health-monitor 同一把，无需新 secret）；`healthy:false` → 开/追评 issue（`cron-failure` label）；端点非 200 → workflow 失败。见下方「Vercel cron 的可见性」                                                                                                                                                                                                                                                                                                                                             |

### model-doc-monitor 基线

- **基线已补**（2026-07-10，commit `206df3d6`）：`docs/references/api/model-doc-monitor.snapshot.json` 已提交，每周一起有 diff 对比。本地生成时未带 OPENAI/GEMINI key（探测被干净 skip，快照 `apis:[]`），首次 CI 运行会把 2 个 API 探测报为 "added"——一次性噪音。
- **模型清单来源**：`scripts/check-model-docs.mjs` 自 2026-08-24（`6386b3a7` / `69d787ca`）起读 `src/constants/models/{enum,image,video,audio,model-3d}.ts`，只收 `available: true` 的条目（2026-09-06 为 58 个）。2026-09-06 owner 定并已落地：解析出 0 个模型时脚本**直接非零退出**（此前只记一条 finding、进程仍退 0），并已重建基线（58 模型 / 50 页，抓取全 200）；下次 CI 只会 diff 真实变化，一次性噪音仍只有无 key 时的 2 个 API 探测。

### Execution Worker 部署（2026-09-03 接进 CI）

`workers/execution` 由 `ci.yml` 的 **deploy-worker** job 部署：`needs: worker-test`，
`if` 限定 `refs/heads/release` 且事件为 push 或 workflow_dispatch，工作目录
`workers/execution`，跑 `npm run deploy`（= `wrangler deploy`，用 worker 自己
devDependencies 里 pin 的 wrangler，保证 CI 与本机同版本；没走官方
`cloudflare/wrangler-action`，就是为了不让 CI 和本机跑在两个 wrangler 版本上）。

**前置**：仓库 secret `CLOUDFLARE_API_TOKEN`（Cloudflare 后台 "Edit Cloudflare
Workers" 模板）+ `CLOUDFLARE_ACCOUNT_ID`。缺任一 wrangler 直接失败退出——**刻意
不静默跳过**，静默跳过等于把这个 job 要修的那个漂移原样请回来。

⚠ **不按路径过滤，每次 main push 都重新部署。** `workers/execution/src` 不 import
任何该目录之外的东西（自包含），所以按路径过滤本来是安全的；仍然不加，是因为
「main 上的 worker 代码 = 线上代码」要是**无条件**不变量——任何「决定不部署」的
机制都是漂移重新长出来的入口。代价是无关的 docs/UI push 也会重推一次 worker
（约 40s + 一个新版本号），等版本噪音真的变烦了再谈过滤。

🔥 **这个 job 的由来（2026-09-03）**：`29bef566`（08-29）修好了 NovelAI 的 ZIP
解包——线上报错 `Trailing bytes after end of compressed data`——推上 main、回归
测试也补了。**但 worker 此前只能手动 `wrangler deploy`，CI 从不部署它**，于是
生产一直跑修复前的代码，NovelAI 出图全数失败，5 天后才被发现。Vercel 那半边跟着
push 自动更新，worker 这半边停在原地，两边悄悄分叉且**没有任何信号**——绿的 CI
在这类问题上不构成任何证据（同族判断见下方「约束型迁移：CI 结构性地看不见」）。

### 其余 Worker（2026-10-06 接进 CI；civitai-index 2026-10-07；semantic-index 2026-10-25）

`render-video`、`civitai-index`、`semantic-index`、`civitai-image-proxy` 与 `runner-modal` 由 **deploy-side-workers**（matrix）部署，
`needs: side-worker-test`，同样只在 main 的 push / workflow_dispatch 上跑。

⚠ **与 execution 不同：只在自己目录有改动时部署**（`github.event.before..HEAD`
对 `workers/<name>` 做 diff；手动触发总是部署；上一个提交解析不到时按有改动处理）。
理由是 render-video 的容器镜像每次都要从源码冷编 ffmpeg（10–20 分钟），随每个
push 重推不值得。代价：某次部署失败后，后续不碰该目录的 push 不会自动重试——
那次失败本身是红的，补救用 workflow_dispatch。

- render-video 用自己 lock 里的 wrangler（`npm run deploy`），需要 runner 上的
  Docker（`ubuntu-latest` 自带）。
- civitai-index 用自己 lock 里的 wrangler：先 `npm run migrate`（D1 迁移，已打过的
  自动跳过；与 Neon 迁移一样，推 main 即改线上索引库）再 `npm run deploy`。测试在本地
  D1（miniflare）里跑真 SQLite + FTS5。⚠ 令牌需要 Account · D1 · Edit，未验证。
- semantic-index 用自己 lock 里的 wrangler，只 `npm run deploy`：向量库 `antei-semantic` 是一次性手建的
  （命令见 `semantic-search.md`），令牌要带 Account · Vectorize · Edit 与 Workers AI · Read。
- civitai-image-proxy 目录没有 `package.json`，借 `workers/execution` 锁定的
  wrangler 部署；测试是 `node --experimental-strip-types --test src/index.test.mjs`。
- ⚠ **未验证**：仓库 secret `CLOUDFLARE_API_TOKEN` 是按 "Edit Cloudflare Workers"
  模板建的，是否覆盖 Containers（render-video）与自定义域（proxy 的
  `img.anteisuba.com`）所需权限，第一次真跑之前不知道。缺权限时 job 会红，按报错
  去 Cloudflare 后台给 token 补权限即可。

## 部署（Vercel）

- **上线走 `release` 分支（2026-11-03）**：Vercel 生产分支 = `release`，push main 只跑 CI、不建部署（`git.deploymentEnabled.main=false`）。owner 说「上线」→ `git push origin main:release` → Vercel 生产部署 + CI 的 deploy-worker / deploy-side-workers。一批改动只部署一次；回滚把 release 推回上一个提交。构建对比**上一个 deployment**（fix `5552da9a`）。
- **Preview 部署全关（2026-11-03）**：只有 main 上 Vercel。`vercel.json` 的
  `git.deploymentEnabled` 让 `claude/**` `codex/**` `dependabot/**` `chore/**` 连部署记录都不建，
  `scripts/vercel-ignore-build.sh` 再把其余非 production 一律跳过。起因：线程分支一天推几十次，
  每个 Preview 各存一份函数包，40 小时 49 个 READY 预览，Hobby 的 Function / Deployment Storage
  超到 2 倍，生产被暂停。CI 的 build job 照样构建每个分支；要看 UI 用本地 `next start` 跑 ui-check。
- **只改环境变量怎么生效（2026-12-24）**：改完在 Vercel 对**当前线上那条部署**点 Redeploy（或
  `vercel redeploy <线上部署地址> --target production`）。提交没变时 `vercel-ignore-build.sh` 会放行构建，
  切域名仍等 Deployment Checks。⚠ 检查会不会直接认这个提交已有的 CI 结果还没完整走过一次：构建完
  域名没切，就在 GitHub 重跑 release 上最近一次 CI。别用 `vercel deploy` 从本机上传：那种部署不关联
  GitHub，检查永远等不到结果。
- Production 部署成功 → `deploy-check` 自动冒烟；失败开 issue。
- 环境变量边界：`NEXT_PUBLIC_` 只准 Clerk public key / CDN domain / App URL；其余机密只进服务端。

### ⚠ Migrate 与运行时分用两个 URL：direct vs pooler（2026-08-25）

`buildCommand`（现在是 `bash scripts/vercel-build.sh`，只在
`VERCEL_ENV=production` 时跑 `prisma migrate deploy`；本节写下时它还是一行
`prisma migrate deploy && next build`）曾经和运行时共用同一个
`DATABASE_URL`——构建日志实证 `prisma migrate deploy` 连的是
`ep-flat-violet-aifhen7l-pooler...`，即迁移跑在 **pooled（PgBouncer）端点**上。
这不是 Neon 官方推荐的用法：PgBouncer 事务池化模式下 `migrate` 用来做互斥的
advisory lock 不可靠；反过来运行时若改走 direct，Vercel 突发并发下每实例
`DATABASE_POOL.MAX_CONNECTIONS`（3）条连接会直接打满 Neon 的连接上限。

现状（`prisma.config.ts`）：

- **`DIRECT_URL`** —— 专供 `prisma migrate` / `db` / `studio` 等 CLI 命令，
  Neon direct 端点（主机名不带 `-pooler`）。缺失时 `prisma.config.ts` 在这里
  就大声抛错，不回退到 `DATABASE_URL`。例外是 `generate`/`validate`/`format`
  这类不连库的纯 schema 命令——CI 的 lint/test/build 三个 job 就是在完全不设
  这两个变量的情况下跑 `prisma generate` 的（Prisma 7.2+ 官方允许），必须保持
  可用，否则会连累三个跟迁移无关的 job。
- **`DATABASE_URL`** —— 运行时（`src/lib/db.ts` 经 `@prisma/adapter-pg`）与各
  backfill/seed 脚本用，保持 Neon pooler 端点，未改动。

⚠ **部署时序**：这个改动上线前必须先在 Vercel 项目设置里配好 `DIRECT_URL`
（值取 Neon dashboard 里主机名不带 `-pooler` 的那条连接串），否则代码一上线，
下一次生产构建的 `prisma migrate deploy` 会在拿不到 `DIRECT_URL` 时直接失败，
短路整个生产构建（同一失败模式见下方「约束型迁移」节）。此外
`scripts/vercel-build.sh` 会在生产路径上先检查 `DIRECT_URL` 主机名含不含
`-pooler`，含就直接退出——把「迁移悄悄跑在 pooler 上」这个**没有任何症状**的
失败模式变成大声报错（只判子串，绝不回显含明文密码的 URL 本身）。

⚠ **Preview 不再跑迁移（2026-08-25）**：`buildCommand` 已从一行
`prisma migrate deploy && next build` 换成 `bash scripts/vercel-build.sh`，脚本
按 `VERCEL_ENV` 分支——**只有 `production` 才跑 `prisma migrate deploy`**，
Preview / Development 直接进 `next build`。起因是三件事叠在一起：Preview 与
Production 在 Vercel 项目设置里配的是**同一个库**；`scripts/vercel-ignore-build.sh`
只按改动路径决定建不建、不按 `VERCEL_ENV` 分支；而旧的 `buildCommand` 无条件
跑迁移。合起来 = 任何 feature 分支只要碰了 `prisma/` 等受监视路径并 push，
**在合并进 main 之前** schema 就已经改到生产库上了。

**代价是期望行为，不是 bug**：Preview 现在跑在**生产的 schema** 上——代码是新
的、schema 还是旧的。带新迁移的分支在 Preview 上会在相关代码路径报错，这正是
要的效果：把「这条分支需要迁移」摆到台面上，而不是偷偷改生产库；真正应用迁移
的是合进 main 之后的那次生产构建。⚠ 生产路径的语义完全没变——迁移仍先于
`next build`，迁移失败仍然短路整个构建（脚本 `set -euo pipefail`）。

Preview scope 的 `DIRECT_URL` 至此已经用不上了（那条路径不跑迁移），留着无害，
不必特意去 Vercel 项目设置里删。

## 状态查询与排障（agent 可直接执行，2026-07-10 验证可用）

- **GitHub 侧（gh CLI，本机已登录 anteisuba）**：`gh run list --limit 10`（最近运行）· `gh run view <id> --log-failed`（失败日志）· `gh pr list`（PR 积压）· `gh run watch`（push 后盯 CI）。
- **Vercel 侧（Vercel MCP 工具）**：team `team_L2sUE4zqPCy2CNhTByObDN9v` · project `pixelvault` = `prj_euIIwn2fBxBjwfy1IvGZqDQ5ERAf`；`list_deployments` 看部署状态（target=production 是生产），`get_deployment_build_logs`（errorsOnly）查构建失败。
- 生产异常时序：先看最新 production 部署 state → deploy-check / post-deploy smoke 结果 → 需要回滚找 `isRollbackCandidate` 的上一个 READY 部署。
- Vercel 计划：Pro（2026-11-03 起；`studio/assistant-operator` 的 `maxDuration = 800` 已在线上，Hobby 超过 300 部署直接失败）。

### ⚠ 加 cron 前必须做的三件事（2026-08-20 又栽了一次，补成清单；第 3 条 2026-08-25 加）

1. **表达式可以到分钟级，但每条都要扛得住重复投递和重叠。** 现存两条：
   `execution/reconcile`（`*/5 * * * *`，判死 / 补派发 / 补预览图）与
   `execution/sweep`（`0 12 * * *`，每日清理）。⚠ 回到 Hobby 会让高频表达式直接炸构建
   （`6320100a` 删过两条）。
   `execution/reconcile` 最近 6 小时没有生成任务就不连库、回 `{ skipped: true }`（心跳照写），
   免得数据库睡不下去；标记在 `src/lib/generation-activity.ts`，漏标由每日清理补上。
   Civitai 索引的每日同步跑在 Cloudflare Worker 的定时任务里（`workers/civitai-index`），
   不占 Vercel Cron。
2. **同步把路径加进 `src/proxy.ts` 的 `isPublicRoute`。** Vercel Cron 没有
   Clerk 会话，漏了不是"偶尔失败"是 **100% 被拦在路由外**——连路由里的
   `CRON_SECRET` 校验都够不到，失败也不进 logger，表现为这条 cron 静悄悄地
   永远没跑过。症状是门口回的 **401**（`{ errorCode: 'UNAUTHORIZED' }`，
   2026-10-29 起；之前 `auth.protect()` 对非页面请求回空的 404）。门口的 401
   不进 logger，去 Vercel 日志里按路径找 401。`src/proxy.test.ts` 有 `it.each` 守着
   这些路径，加 cron 时把新路径加进那个数组。

3. **登记心跳**：路由用 `createCronRoute`（`src/lib/cron-route.ts`：验 `CRON_SECRET`、
   开跑与结果各写一条心跳），名字加进 `src/constants/cron.ts` 的 `CRON_JOBS` 与
   `CRON_JOB_NAMES`；不是每日一次的，在 `MAX_AGE_MS_BY_JOB` 给它自己的过期线。漏了不会
   报错，只会让这条 cron **不在监控里**——和它压根没跑一样安静。`cron-monitor.yml`
   按健康端点返回的名单逐条报，不用改。

### ⚠ Vercel cron 的可见性：日志只留 1 天（2026-08-25 立）

**「昨天那条 cron 跑没跑」在没有心跳的情况下是结构上无法回答的**，两条平台事实叠在一起：

| 事实                                                                                                                                       | 来源                                                                           |
| ------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------ |
| 「Vercel will not retry an invocation if a cron job fails.」                                                                               | <https://vercel.com/docs/cron-jobs/manage-cron-jobs> · Cron job error handling |
| 投递是 best effort；漏投时「your function does not execute, and **no runtime log is created** for that scheduled run」，也可能**重复投递** | 同页 · Cron job delivery and idempotency                                       |
| **runtime log 保留期 = 1 天**（Pro；Hobby 只有 1 小时）                                                                                    | <https://vercel.com/docs/logs/runtime> · Limits 表                             |

**补法（已落地）**：

- `src/lib/cron-heartbeat.ts` — 每条 cron 开跑与结束各写一条心跳到 **Upstash Redis**（`pv:cron-heartbeat:<name>:started` 与 `pv:cron-heartbeat:<name>`，后者带耗时，TTL 7 天）。只有开跑没有结束 = 被平台中途杀掉；两条都旧 = 平台那次没触发。
  - 落点选 Upstash 不选新建表：Upstash 在生产**已经是硬依赖**（`execution-replay-guard` 没它直接 fail-closed），而加 Prisma 表要在开发机上跑迁移——本仓开发机连的就是生产库。
  - 写心跳 **永不抛错**：不能让观测手段反过来制造故障。
  - `readCronHeartbeats` **故意会抛**：读不到就是「监控本身瞎了」，必须冒到 HTTP 层。
- `GET /api/health/crons` — 汇总心跳：Vercel Cron 读 Upstash，Cloudflare 上的 Civitai 索引同步直接问索引的 `/status`。**状态码约定**：cron 出事仍是 200（判据在响应体 `healthy` 上），**非 200 只表示监控自己坏了**。两种故障因此能分开报警。
- `cron-monitor.yml` — 每天 13:37 UTC 读一次；`healthy:false` 开 `cron-failure` issue，非 200 直接让 workflow 红。

**过期阈值按任务定**：每日任务 26h（正常间隔 24h，留两小时余量），每 5 分钟的 20 分钟（一趟最长 5 分钟）。**调大它就等于把「漏跑一次」变成「漏跑两次才报」**，别随手放宽。

⚠ **新 cron 首次部署可能有一条 bootstrap issue**：心跳要等到它自己下一次 cron 才第一次写入，在那之前 `lastRun` 为 null → 判 stale。跑过一次就自愈，同标签只会开一条。

**`maxDuration` 的真实上限：Pro = 800s**（fluid compute；默认 300，扩展到 1800 是 Beta，
不用；Hobby 最多 300）。来源：
<https://vercel.com/docs/functions/configuring-functions/duration> 的 Duration
limits 表，2026-08-21 查证。

⚠ **几条路由写的 240 是个惯例数字（2026-03-25 的 `7fdd984b`），不是上限**，也不代表
「240 已验证」：它们全是快返路由（提交即返回，等待在 /status 轮询侧），没有一条真跑到过
240——部署通过只证明配置被接受。

🔥 **2026-08-24：60 秒第一次被真的跑穿。** 助手三条路由（`prompt/assistant`、
`prompt/assistant/stream`、`studio/node-assistant`）此前都写 60，Grok 一轮对话
把它跑满 → `Vercel Runtime Timeout Error: Task timed out after 60 seconds` →
客户端拿到 **504**。三条已改成 300。

⚠ **别把这条读成「时长不够，调大即可」**：真正的病是那条流式路由在没有 SSE 的
provider 上一个字节都不产出，**响应头因此从未 flush**，函数被杀时网关只能回 504
（有 SSE 时同样超时只会得到一条截断的 200，字还在）。300 是兜底，解法是
`LLM_TEXT_STREAMING_ADAPTERS`——判据见 `model-catalog.md` 的 xAI 段。

✅ **2026-08-25 追加：这条路由上的 504 已经在协议层被关死，300 退回成纯粹的兜底。**

08-24 当天只补了 provider 侧的 SSE，当时留了一个已知窗口：Next 要等流吐出第一个
**字节**才 flush 响应头，而推理模型在「想」的时候可能一个 content delta 都不吐，
于是「首字之前」仍然是零字节 → 超时仍是 504。08-25 换帧协议时这个窗口被关掉：
助手流改成 `text/event-stream`，**开流立刻发一帧 `event: open`**，那一帧的字节就
把响应头顶出去了，与模型开没开口无关。

于是超时的表现从「504 错误」变成「一条截断的 200」——已经出的字留在屏幕上。
判据钉在 `src/lib/assistant-stream.test.ts`：「模型一个字都还没吐时，open 帧已经
出去了」。⛔ **别把 `open` 挪到模型开口之后**，那等于把 504 请回来。

⚠ **同日补的第二件事：`maxDuration` 不是超时机制。** 到点是平台杀进程，回给
客户端的 504 不带任何可诊断信息。真正的超时要写在发请求的那一侧
（`LLM_TEXT_TIMEOUTS_MS`：缓冲补全 120s、流式只盖「连接 + 响应头」30s），
这样上游挂住时是我们主动放弃并报 `PROVIDER_TIMEOUT`。

🔥 **2026-10-07：300 秒也被跑穿了**——`studio/assistant-operator` 2 天里 7 次，
画布回合连跑慢模型的只读步所致。实测、不用 DO 的软截止接力与 DO 方案见
[assistant-durable-turns](assistant-durable-turns.md)。

## Dependabot 分流规则（2026-07-10 实践沉淀）

配置（2026-10-06）：minor/patch 按 `dependency-type` 分 **生产 / 开发两组**（此前
单一大组里一个包类型检查失败就让整组 40 个包连红一个月）；`cooldown` 新版本发布
3 天后才提 PR、major 7 天（只作用于版本更新，不影响安全更新）；
`open-pull-requests-limit` 5 → 10（曾被 4 个长期挂着的 major PR 占满）。

| 类型                                            | 处理                                                                                          |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------- |
| dev 依赖 minor/patch（jsdom / lint-staged 类）  | 本地 checkout → 全量 vitest → 绿即可合                                                        |
| 生产依赖 minor/patch 组升级                     | 同上，但出现 peer 冲突（如 three vs model-viewer）时把冲突包摘出组单独处理或等上游，不硬合    |
| **major 升级（尤其认证/框架级，如 Clerk 6→7）** | **绝不机器人式合并**——立专项任务按官方迁移指南做，走 `scenes/new-model.md` 同级的联网核验纪律 |
| CI ❌ + Vercel ERROR 的 PR                      | 不合，先诊断（`gh run view --log-failed`）                                                    |

## ⚠ 数据库：`.env.local` 就是生产库（2026-08-22 由构建日志证实）

| 文件                          | 主机                       | 是什么                                                   |
| ----------------------------- | -------------------------- | -------------------------------------------------------- |
| `.env.local`（dev server 用） | `ep-flat-violet-aifhen7l`  | **Vercel 生产库本身**（owner 确认：有意为之，就一个库）  |
| `.env.production.local`       | `ep-solitary-dew-airqqs4u` | ⛔ **陈旧库，不是生产**。当时落后 6 条迁移、数据也对不上 |

证据：`dpl_DhWtqAFLvBHacQmjsjWpKC9LBvDV` 的构建日志写着
`Datasource "db": ... at "ep-flat-violet-aifhen7l-pooler..."`；而 `.env.local` 指向的库里，
那几条迁移的应用时间戳（08-19 15:03、08-21 12:05…）正是当初在开发机上跑 `migrate dev` 的时刻。

**这条事实的后果，动数据库前必须先想到：**

- `npx prisma migrate dev` 在开发机上跑 = **直接改生产 schema**，没有中间地带。
  08-21 12:05 那条唯一索引就是这样先于代码上线、单方面在生产上生效的（那几天生产
  跑的是旧代码 + 新 schema）。
- 本地随手生成的图 / 会话 / LoRA 收藏都是**生产数据**。
- 要先试一遍迁移，用 `npm run preflight:migrations`：从生产开一个即用即弃的
  Neon 分支（写时复制，初始不占存储，免费档 10 个分支）跑 `migrate deploy`，跑完删掉。
- ⚠ **别按名字猜哪个是生产。** 2026-08-22 我就是照 `.env.production.local` 查的，
  据此得出「生产有 2 组重复行、部署一定会炸」并写进了 `d5fa8587` 的提交信息 ——
  **那段描述是错的**，真生产在 08-21 12:05 就建好唯一索引了，部署一路 READY。
  判据只能是构建日志里那行 `Datasource "db": ... at ...`。

## ⚠ 约束型迁移：CI 结构性地看不见（2026-08-22 立闸）

`ci.yml` 的「从零重建数据库」是在**空库**上跑迁移历史 —— 没有存量数据，唯一索引 /
`SET NOT NULL` / 外键 / 列类型转换怎么都建得上。**绿色的 CI 在这类迁移上不构成证据。**

而失败的代价不只是「索引没建上」：`vercel.json` 的 `buildCommand` 走
`scripts/vercel-build.sh`，生产构建里迁移仍先于 `next build` 且 `set -e` 短路 →
**整个生产构建炸掉**，且 `_prisma_migrations` 会留下一条 failed 记录，得
`prisma migrate resolve` 才能继续。（Preview 不跑迁移，所以这个失败模式只在
production 出现——反过来说，**Preview 绿了不构成迁移能成功的证据**。）

两道闸：

1. **`prisma/migration-safety.test.ts`（自动，进 pre-push 的全量 vitest）** —— 扫所有
   `migration.sql`，对「给**已存在的表**加约束」的语句（同文件 `CREATE TABLE` 出来的新表
   不算）要求在 `ACKNOWLEDGED` 里登记一句「在真实数据上为什么安全」。实测 50 条迁移里
   只命中 7 条，噪声很低。
   ⛔ **理由写在测试文件里，不能写进迁移 SQL** —— Prisma 给每个迁移存了校验和，改动
   已应用迁移的文件（哪怕只加一行注释）会让 `migrate deploy` 报
   「migration was modified after it was applied」。
   ⚠ 它拦的是「你忘了想这件事」，不是「你想了但想错了」——**不会**因为文件里有
   `DELETE` 就自动放行，那样只会把闸门变成安慰剂。
2. **`npm run preflight:migrations`（手动，最彻底）** —— 见上一节。
   ⚠ 需要 `NEON_API_KEY` / `NEON_PROJECT_ID`（放 `.env.local`）；**脚本本身尚未在真实
   key 下跑通过**。

⚠ **闸为什么不在 CI**：本项目直接在 main 上干活，push 即触发 Vercel 生产部署，而 CI 与
Vercel 构建是**并行**的 —— CI 报警时构建已经炸了。所以闸必须在 push 之前、在本机生效。

数据修复的形状参考 `prisma/migrations/20260821210441_dedupe_lora_assets`：时间戳排在约束
迁移前一秒，谓词是严格全序（每组恰好活一行）。

## 本地闸门（与 CI 的关系）

pre-commit（lint-staged 格式化）→ pre-push（tsc + lint + 全量 vitest，本机实测 2026-07-10 合计 ~15.8min，详见 testing.md）→ CI 复跑 tsc + lint + unit。**本地过了 CI 才可能过**；跳过本地钩子（--no-verify）被禁止。

## 环境纪律

- owner 已开 dev（3000）→ 直接复用，绝不另起实例；要 server log 直接向 owner 要。
- dev 跑着不并行 build（污染 .next/Turbopack 缓存 → 嵌套路由 404，需删 .next 重启恢复）。
- 测试 key 一次性 dev 实例，严禁进生产。
- ⚠ 别把 lint / tsc 和全量 vitest 并行跑：CPU 饥饿会把测试拖到超时，表现是**假失败**（2026-08-22 实测三条测试跑到 657 秒然后红，单独复跑全过）。闸门必须串行，且判据是日志里的 `EXIT=`，不是包装它的那条 shell 语句的退出码。

### ⚠ 本地执行 worker：「8787 在听 + /health 200」**不等于**它能用（2026-08-22 实测）

`workers/execution` 的 `GENERATION_BUCKET`（R2）是 **remote 模式**绑定，靠 wrangler 的 `RemoteRuntimeController` 维持一条远端会话，其 preview token 需要**周期性去 Cloudflare 刷新**。刷新链一断，进程不会退出：

- 本地 runtime 照常心跳、8787 照常 LISTENING、`/health` 照常 `{"ok":true}` —— **它碰不到 R2，所以什么都证明不了**
- 远端绑定已死，生成会在写 R2 那步失败

2026-08-22 实测到的完整形态（三环，只有第一环会被人看见）：

1. `Failed to fetch auth token: TypeError: fetch failed` / `read ECONNRESET` → `Token refresh failed`
   —— **传输层被 reset，不是凭据问题**，所以「重新登录」不是这一环的解释
2. 约 4 小时后：`Error in RemoteRuntimeController: Error refreshing preview token` +
   `UserError: Timed out waiting for authorization code`（`user oauth authorization timeout`）
   —— 刷新失败后 wrangler 退回**交互式 OAuth**，没人完成就超时
3. 之后 `Network connection lost.`，然后**只剩心跳，一次都不再重试**

**判据**（别只看端口和 /health）：

```bash
npx wrangler whoami
```

报 `Not logged in.` 即远端凭据已失效。要看时间线就 grep wrangler 自己的日志（路径在每次报错的末行给出，形如 `%APPDATA%/xdg.config/.wrangler/logs/wrangler-<时间戳>.log`）里的 `RemoteRuntimeController`。

**恢复**：`npx wrangler login`（交互式，只能由 owner 做）→ **然后必须重启 worker**。⛔ 光重新登录救不活已经跑着的那个进程里的 controller —— 实测它死了 7 小时、自己一次都没恢复。

**结构性解**：改用 `CLOUDFLARE_API_TOKEN`（R2 读写权限）代替 OAuth，就没有周期性刷新，这个失败模式整个消失。wrangler 的错误文案自己也给了这条路。

**登录不了时的退路**：`wrangler dev --local` 不需要 Cloudflare 凭据。⚠ 代价写在 `wrangler.jsonc` 那条 `"remote": true` 的注释里 —— 产物落本地 R2 模拟，而 Next.js 存下来的 CDN URL 指向真实桶，于是**库里会出现一批打不开的图**。只当临时手段，别拿它跑要留档的生成。

⚠ 与另一条形态分开：**全线 502 = worker 根本没起**（跑 `npm --prefix workers/execution run dev` 等 `Ready on 8787`）；本条是**起着但远端会话已死**，症状完全不同 —— 前者连不上，后者连得上且健康检查绿。

## Source of Truth

- `.github/workflows/*.yml`（6 个）· `.husky/` · `package.json`（scripts）· `workers/execution/package.json`（`deploy` = `wrangler deploy`）· `scripts/check-model-docs.mjs` · Vercel 项目设置 · GitHub 仓库 secrets · `workers/execution/wrangler.jsonc`（远端绑定声明，`GENERATION_BUCKET` 的 `"remote": true`）

## Last Verified

- Date: 2026-07-23 · Method: 读取并解析 `ci.yml`；Execution Worker tests 已成为 build 前置，critical audit 阻断、high audit 报告，Prisma 同时检查 drift 与 fresh-database replay。当前本地审计为 0 critical；high/moderate 仍需按上游与 breaking-change 风险分批治理。
- Date: 2026-09-03 · Scope: 仅「Execution Worker 部署」那一节 + `ci.yml` job 数 · Method: 全仓 grep `wrangler deploy` 在 `.github/` 与 `scripts/` 下**零命中**，确认 CI 此前从不部署 worker；`gh secret list` 实查仓库只有 `HEALTH_CHECK_TOKEN` / `PROD_URL`，两个 Cloudflare secret **尚未配置**；`29bef566` 已是 `origin/main` 祖先（`merge-base --is-ancestor` 验证），本地跑该修复的回归测试通过——即「源码已修、线上未部署」。⚠ **未核实的一点**：`wrangler deployments list` 因本机 OAuth 刷新失败（`Failed to fetch auth token: 400`）跑不通，**没有直接读到线上部署时间戳**，「线上是旧代码」是从上述四条推的。
- Date: 2026-08-22 · Scope: 仅「本地执行 worker」那一节 · Method: 真机实测 —— 8787 LISTENING + `/health` 返 `{"ok":true}` 与 `wrangler whoami` 报 `Not logged in.` **同时成立**；wrangler 运行日志里三环失败（ECONNRESET → OAuth 授权码超时 → Network connection lost）时间线逐条读出；`"remote": true` 与 `--local` 的代价取自 `wrangler.jsonc` 注释。⚠ **未实测的一点**：没有真跑一次生成去证「写 R2 必失败」（会花钱），那一步是从 remote 绑定语义推的。
