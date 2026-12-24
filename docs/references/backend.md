# Backend 参考 — service / route / provider 契约（现状事实）

> 定位：服务端分层契约与现状事实。工程哲学见 `brand-dna.md` 工程气质节；红线见 `forbidden.md` 后端/数据库/安全节。改 provider / model / API 前必须按 `WORKFLOW.md` 联网核官方资料。

## 分层（谁能碰什么）

```text
app/api routes（156 个 route.ts，以 glob 为准）  ← 只做三件事，不含业务逻辑
  → services（src/services，101 个非测试文件，全部 server-only）
      ← 唯一能碰 Prisma 和外部 API（AI provider / R2）的层
      → provider adapters（src/services/providers/）
  ← lib 工具（src/lib：retry / breaker / logger / rate-limit / errors / 工厂）
```

- credit 扣减逻辑只能在 services 层；永不信任客户端值。
- service 导出 named functions（不用 class）；输入输出必须有类型（Zod schema 放 `@/types/`）。

## API route 契约

**三件事：auth → Zod `.safeParse()` → call service。优先走路由工厂** `src/lib/api-route-factory.ts`（2026-07-10 核验导出）：

| 工厂                                                                                                                          | 用途                                                                                                           |
| ----------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `createApiRoute`                                                                                                              | POST body 路由（必须登录）                                                                                     |
| `createApiGetRoute`                                                                                                           | GET query 路由；`requireAuth` / `skipAuth`（可缓存公开路由）/ `cacheHeader`（字符串或按请求算 public/private） |
| `createApiGetByIdRoute` / `createApiPutRoute` / `createApiDeleteRoute` / `createApiPostByIdRoute` / `createApiPatchByIdRoute` | by-id CRUD 族                                                                                                  |
| `createApiInternalRoute`                                                                                                      | 内部回调：**无 Clerk**，先 `verifySignature(rawBody)` 再 JSON→Zod→handler                                      |

工厂统一承担：Clerk `auth()` · 限流 · 写请求只收 JSON、带了 `Origin` 就必须是本站（没带照收：手机 App 与服务端调用不带）· Zod 校验 · 标准错误响应 · Sentry 捕获 · `GenerationError`/`i18nKey` 映射（`constants/generation-errors`）。

- 响应格式恒定：`{ success: true, data }` / `{ success: false, error, errorCode?, i18nKey? }`。
- **现状混合**：工厂路由与手写路由并存（现状事实；统一风格属架构决定，改前问 owner）。手写的登录 + 限流走 `src/lib/api-route-guard.ts` 的 `guardUserRoute`，没登录也能读的走 `limitViewer`。
- **限流**（`RATE_LIMIT_CONFIGS`，2026-12-23）：路由没写就用默认值 —— 登录每人每条路由 300 次 / 分（`signedInDefault`），没登录按 IP 300 次 / 分（`anonymousRead`）。这两个只在实例内存里数，不问 Redis；写明了上限的和 `failClosed` 的才走 Redis，Upstash 的 `analytics` 关着（没人读，每次检查还多写几条）。Redis 800 毫秒不回就退回内存桶；花平台自己钱的（`platformGeneration`、`PLATFORM_WEB_QUOTA` 的每人份额）改成拒绝。
- 新增 route 全链：`route.ts` → endpoint 常量进 `constants/config.ts` → 客户端包装进 `lib/api-client.ts`（组件不 fetch）→ 同目录 `.test.ts` 五段（401→400→mock→success→500）。

### 本月用量按模型（2026-09-18）

`GET /api/usage/by-model` —— `/settings/usage` 那张表的数据源，标准三件事（`createApiGetRoute` → 登录 → 空 Zod query → service）。

- service `getUserMonthlyUsageByModel` 走 `apiUsageLedger.groupBy(['adapterType','modelId'])`，窗口是 **UTC 自然月**，与 runner 月额度共用同一个 `startOfMonthUTC()`：两处说的必须是同一个「本月」。
- **只回次数，不回钱**。单价住 `constants/models/unit-prices.ts`（客户端可读），花费由页面按「次数 × 单价」累加。服务端算一遍就等于给单价开第二个家。
- 按**模型**而不是按 provider 分组：不然没法用逐模型单价累加。没有单价的模型照样回一行，页面上那一格留空。

## 认证与边界（现状，改权限策略先问 owner）

- Provider：`ClerkProvider` 按 locale 配置（localization / sign-in URL / redirect origins）。
- Middleware = `src/proxy.ts`（Clerk + next-intl 合体）：API 路由跳过 i18n；非公开 API 没有会话回 401 JSON（`errors.auth.unauthorized`，不用 `auth.protect()`——它对 API 回空的 404），非公开页面执行 `auth.protect()`。前台调 `/api` 一律走 `src/lib/api-client/api-fetch.ts` 的 `apiFetch`（401 时让 Clerk 续一次会话再重发；eslint 拦裸 `fetch`）。仅 development 且显式设置 `AUTH_BYPASS_FOR_E2E=true` 时允许 E2E 绕过；普通本地开发与生产使用同一认证边界。
- 公开路由（2026-09-03 口径）：首页 / gallery(+详情) / sign-in / sign-up / creator profile；公开 API：`/api/images`、`/api/og`（og:image，社交爬虫无 Clerk 会话，路由内部按 `isPublic` 判断）、公共声音库**只读**（`GET /api/voices`、`GET /api/voices/<音色 id>`，`isPublicVoiceLibraryApi` 按方法 + 单段 id 判；2026-11-01 前是 `/api/voices/(.*)` 前缀放行，sample / transcribe / upload-reference 在门口也是公开的）、`/api/webhooks/clerk`、`/api/health(/providers)`、`/api/internal/*`（走签名不走 Clerk）。`/api/users/:username` 公开、`/api/users/me/*` 要登录。
- 内部签名：`src/lib/signature-verifiers/`（`internal-execution`）；Clerk webhook 走 svix 三头验签（`CLERK_WEBHOOK_SECRET`）。Execution v1 签名绑定 timestamp、nonce、HTTP method、pathname 与 body SHA-256；应用侧通过 Upstash Redis 原子消费 nonce，拒绝过期、重放和跨路由请求，生产缺 Redis 时 fail closed。
- 出站 URL 边界（SSRF）：`src/lib/url-guard.ts`。`assertSafeUrl` 只看 URL 字面量（协议白名单 + 主机名黑名单 + IP 字面量私网段）；**取外部资源一律走 `safeFetch`**——它手动跟重定向（默认 ≤3 跳），每一跳都先 `assertSafeUrl`、再 `dns.lookup(host, { all: true })` 把**全部**解析结果过同一份私网/环回/link-local/metadata 判据（挡 DNS rebinding），并在跨源跳转时摘掉 `Authorization` / `Cookie` / `Proxy-Authorization`。用户填的服务商地址（`providerConfig.baseUrl`）每次请求也走它：adapter、`llm-core`、助手的 `aiGatewayFetch`。下载用 `fetchAsBuffer`：边读边数，默认最多 50 MB、30 秒，要更多的调用方自己写（生成结果 `GENERATED_RESULT_DOWNLOAD` 200 MB / 60 秒）。⚠ 残余风险：校验用的解析结果与 `fetch` 自己的解析是两次，TOCTOU 窗口仍在——钉死地址需要 undici `Agent({ connect: { lookup } })` 作 dispatcher，本仓无此依赖故未做。
- 公开桶只收名单里的类型（2026-12-23）：`src/lib/storable-mime.ts`，app 与 execution worker 共用。桶挂在 `cdn.` 子域、和本站同一个站点，⛔ 存进浏览器会当网页执行的东西（html / xml / svg）。直传链接把 `Content-Type` 和报过的大小签进去，换类型或换大小 R2 回 403。模型画的 SVG 只走 worker 清洗那条路。
- 用户名是公开的：没有 Clerk 用户名就给 `user-xxxxxxxx`，⛔ 用邮箱前缀凑。作者没公开提示词的作品，对外一律经 `redactHiddenPrompt`（`src/lib/hidden-prompt.ts`；提示词、负面词、参考图都不给），列表、详情、作者页、助手看画廊都一样。
- 对外的作品不带 `userId` 和任何 `*StorageKey`（`PUBLIC_GENERATION_SELECT` / `CREATOR_WORK_SELECT`），这些列只进本人自己的列表。别人的主页不公开时只回「不公开」，⛔ 不带名字和头像。
- 注销账号（设置 › 账号，`DELETE /api/account` → `account.service.closeOwnAccount`）：核对照着输的登录邮箱 → 先删 Clerk 的登录 → `closeUserAccount` 当场下架作品、LoRA 与分享出去的对话，清空 key / MCP 连接 / 公开资料 / 邮箱。Clerk 的 `user.deleted` 通知会再调一次 `closeUserAccount`，重复调没事。**只在正式站受理**（`allowsAccountClosing`：`VERCEL_ENV=production`）：本机和预览连的是同一个库、登录的却是按邮箱借来的正式行，那里的入口回 403、通知只记一条日志，Clerk 的登录也不删。
- 注销后的清理（`account.service.purgeClosedAccounts`，每日任务调）：注销满一天才动，先删桶里的文件再删行，断在哪里下一次接着来；一次最多 30 秒。名单是开头取的，轮到每个人时再按同一条件认一次，已经不是「等着删」的放过。只留空壳 `User` 行和 `ApiUsageLedger` 账目，邮箱前缀 `closed-` 改成 `purged-` = 清完了。本月平台出钱的任务（`adapterType = RUNNER`）另留一行不带内容的空壳，过了月由同一个任务删掉：全站月额度是数这些行数出来的，整行删掉额度会跟着注销变回来。⚠ 新加一种按人存的文件，要在 `personFolders` 登记；新加一张带 `userId` 的表漏了，`account.service.int.test.ts` 会红。
- 导出我的数据（`GET /api/account/export` → `account-export.service`）：一个 JSON，逐表按主键翻页、边读边发，每小时 5 次。每张表给不给、给哪些列都写在那个文件里，漏表测试会红；key、令牌、存储路径、服务商编号、助手每一轮的工作过程不给。
- 用户映射：`User.clerkId`；`user.service.ensureUser(clerkId)` JIT 建档（查→补同步→缺则建）；service 层收 clerkId，经 `ensureUser` 解析内部 `User.id`。Clerk Production 切换实例时，`provisionVerifiedClerkUser` 只接受已验证的主邮箱，并按邮箱原子更新旧记录的 `clerkId`，保持内部 `User.id` 与全部资产关系不变；该同邮箱重绑定仅允许在 `VERCEL_ENV=production`，Preview/Development 遇到已有邮箱会拒绝，避免测试与生产 Clerk ID 来回覆盖（本机没有 `VERCEL_ENV`，开发实例换了 id 也按邮箱重绑）。重绑只发生在本人登录时（`ensureUser`）：Clerk 的 `user.created / user.updated` 通知带 `fromNotice`，邮箱的行正连着另一个 id 就原样放着，⛔ 改挂——通知可能迟到、重发，证明不了那个 id 还有人在用。

## Service 纪律

- 首行 `import 'server-only'`；命名 `<name>.service.ts`；测试同目录。
- 日志一律 `lib/logger`；外部调用一律 `withRetry()`；per-provider `circuit-breaker`。读网页被站点挡住另有一张按主机记 30 分钟的表（`lib/read-url-blocks`，2026-10-15）：它记的是「这个站挡读者」而不是失败次数，⛔ 不走 `circuit-breaker`（那边按次数跳闸、跳一次记一条 error）。
- **kernel/ = prompt 引擎族**：`prompt-guard`（用户 prompt 送 AI 前必过）· `prompt-compiler` · `prompt-enhance` · `node-planner-route` / `research-route`。LLM 输出使用前必过 `lib/llm-output-validator`。
- **提示词字数不设我们自己的上限**（owner 2026-09-27）：长度只认模型声明的 `maxPromptChars`（厂商硬上限——前端提前拦，生成服务按它拒）；请求边界只有防滥用护栏 `PROMPT_TEXT_GUARD_MAX_CHARS`（32000），画布节点字段与剧本正文是 `NODE_V4_PROMPT_MAX_LENGTH`（20000）；超过型号上限的服务端拒绝归 `prompt_too_long`，三语说人话。`validatePrompt` 缺省不查长度，要拦就传真实的数。⛔ 不悄悄截断用户写的提示词：剧本对话装配预算放不下时只截旧消息，最新一条放不下就报 `promptTooLong`；上下文预算（LoRA 参考素材、整板快照的节点摘要）另算。名字、标签、简介与局部重绘 / 3D / 语音室台词 / 剪辑台字幕的上限不在此列。
- 可观测性：`lib/generation-observability`；错误层次在 `lib/errors`（AuthError / ApiRequestError / GenerationError / RateLimitError…）。

## 列表怎么读才不随表变慢（2026-12-23）

- **只读这一页**：每条列表都有 `LIMIT`，往下翻一律用游标，条件里除了「更早，或同一时刻 id 更小」还要写一条 `createdAt <= 游标`（光有 OR 走不成索引范围）。页码只给第一屏用，偏移超过 `PAGINATION.MAX_OFFSET` 直接回空页。
- **⛔ 列表 `select` 里写 `_count`，也 ⛔ 在关联里写带 `take` 的排序**：Prisma 会把整张关联表归组 / 整份读回来再挑。先拿到这一页的 id，再按 id 数（`countLikes`）或用 `LATERAL` 每个取前几条（文件夹封面、对话封面）。
- **公开范围不数总数**（`total: null`）；只有自己的库才数，往下翻也不再数。没有索引可走的公开读法（按提示词归组、一两个字的搜索）只翻最新 `PUBLIC_SCAN_MAX_WORKS` 件。
- **大列只在打开那一下读**：`snapshot`、画布 `state` 不进列表；只要里面一个数就在库里数。
- **匿名画廊缓存 30 秒**（`getAnonymousPublicGalleryPage`，存之前把 bigint 种子转成字符串，否则存不进去）；首页那面墙和 sitemap 各有自己的标签。新公开的等它自己过期；收回的（取消公开、收起提示词、删除、注销）当场清，新增这类写入记得调 `invalidatePublicGalleryCache`。

## 可选增强不许拖垮主流程（2026-09-20）

**起因**（owner 真机，助手第 1 条）：助手记忆的注入直接 `db.assistantMemory.findMany`，而迁移还没执行 —— 异常一路冒到 SSE 成帧器，用户看到的是一句没有原因的「出错了」。他损失的**本来只是几行可有可无的上下文**。

判据一句话：**这一跳失败了，这一轮还答得出来吗**。

- **答得出来 = 可选**：包进 try/catch，回退成空值，并且 `logger.warn` 记一行（带降级点的名字）。⛔ 不抛、⛔ 也不吞成静默成功 —— 日志里查不到的降级等于没发生过，下一次真机还是「我甚至不知道为什么没生效」。
- **答不出来 = 必须成功**：模型调用、op 落地、`ensureUser`、路由解析、鉴权与钱闸。它们失败时这一轮本来就没有正确答案，照常抛出去让错误条说原因。

落点（`features/assistant/services/assistant-operator-planning.service.ts` 的 `optionalContext`）：开跑前那一批 persona / 项目规则 / 来源名单 / 上下文卡 / 上几轮结论 / 创作偏好，记忆注入（读）与结账写记忆（写），以及结账里的证据本落本。⚠ 结账整体「任何一步失败都不阻塞 `done`」这条纪律在头注里写了很久，但证据落本那一步此前是直接冒出去的 —— 表现正是「一轮凭空消失」。

⛔ 这条不是「到处加 try/catch」的许可证：包住一个必须成功的东西，等于把一次真失败变成一次说不清的假成功。

### SSE 错误帧的两个诊断字段

`AssistantOperatorErrorEventSchema` 多了 `traceId`（8 位十六进制）与 `detail`（原始 message）两个可选字段。成帧器对**非 `GenerationError`** 生成短码，同一个值同时写进 `logger.error`（连同 stack）；`detail` **只在非生产环境下发**，⛔ 生产 UI 上没有原始 message、更没有 stack。`GenerationError` 那一族不编短码（它自带 `errorCode` + `i18nKey`）。UI 形态见 [`pages/assistant-shell-v2.md §3.7`](pages/assistant-shell-v2.md)。

## 外部动作的三条账（2026-11-05，借鉴 dafeiyu-astrbot）

**结果分三态，⛔ 只有两态的布尔不够**：

- **拿到回执**（对方给了 id / 状态码说已收下）= 成功，可以记账、可以往下走。
- **对方说成功但没回执**（只有一句 ok、或者 2xx 但没 body）= 记成「据称成功」，界面照实说，⛔ 不当回执用来做下一步。
- **不确定**（超时、连接断在请求发出之后、进程被杀）= 记成不确定，⛔ **不自动重发**。重发一个「可能已经成功」的动作会变成发两次 / 扣两次；只有能证明没发出去（请求没离开本机、对方明确拒收）才可以重试。要重发就让用户点，或先查对方那边有没有这条。

**额度先占后结**：会花钱 / 花 token 的一跳，开跑前先把**估值**写进库（预占），跑完按实扣结账，失败也按估值结。理由是进程可能死在调用中途（Vercel 300 s 硬杀、分段交接），只在跑完后记账会把这一笔漏掉，下一段从库里接着跑时就超额了。预占写库失败 = 这一跳不跑（预占退回、抛出去）。落点：`features/cards/services/character-browse.service.ts` 的 `OutingMeter.reserve / settle`，出门的 `persistUsed` 回调写 `CharacterOuting.usedTokens`。

**表演不是记录**：模型「说」它做了什么（日记写「今天去看了展」、回复里说「我已经帮你存好了」）不等于发生过。能被下一轮读回去的东西（日记、记忆、兴趣、状态）只许写真发生过的事 —— 角色休息时就是休息，⛔ 不编一段经历填空。写进去的会被下一次当成事实读回，编的东西会自我强化。

## 生成链路（现状要点）

第一主路径：`选模型 → prompt/参考图 → 生成 → 永久保存 → 管理/复用`。Studio 是主入口；Node workflow 是长视频/高级编排层，不替代 Studio。

- 入口分模态：`api/studio/generate` → `studio-generate.service` → `image/submit-image.service`；`api/generate-video` / `generate-audio` / `generate-3d` 各有 service；画布持久化 `api/node-workflow/projects/**` → `node/node-workflow.service`。
- `image/generate-image.service`（~480 行）= 路由解析 + 校验 + 参考图上传模块（**高风险，8+ 依赖**）；**不再是 orchestrator**——2026-08-24 死执行链清理删掉了它内部的 provider 调用/fallback/落库路径（`generateImageForUser` 等），真正的 provider 调用现在只在 `workers/execution`。它现在只做「算出该用哪个 model/key/provider config」（`resolveGenerationRoute` / `resolveImageRouteAndValidate`），由 `image/submit-image.service` 拿着这份路由结果去签名派发给 Worker。
- **`Generation` = 全模态统一资产记录**（outputType / status / url+storageKey / 缩略图 / 尺寸时长 / 3D 模型字段 / prompt / model+provider / 可见性 / userId / projectId / 卡片-配方-runGroup 元数据）；`generation.service` 拥有创建/查询/可见性/列表/删除。
- 异步执行骨架：`GenerationJob` + `ApiUsageLedger`（`usage.service`：免费位预留 / job 创建 / 完成 / 失败 / 账本挂接）+ `execution-outbox` / `execution-callback` / `execution-sweeper` services + `/api/internal/execution/*`（签名回调）。**Comfy runner 复用此骨架**（见 `domains/runner.md`）。
- 图片缩略图 / 预览图（2026-09-28）：回调落库后入 `IMAGE_PREVIEW_DERIVATIVES` outbox，回调路由用 `after` 在响应之后立刻处理这一条；**小图由 execution Worker 做（2026-11-03）**：`r2.ts` 的 `createImagePreviewAssets` / `createImageThumbnailAsset` / `createVideoPosterAsset` 只定 key，签名 POST 给 Worker `/image-derivatives`，Worker 经 R2 绑定读源图（不走 CDN，刚写入的对象 CDN 边缘可能还在慢速回源）、用 Cloudflare Images 绑定缩成 WebP 写回 R2；网站不再下载大图也不再用 sharp 编码（原来是 Vercel CPU 最大头）。源图须先落 R2；Images 上限 20 MB；计费按每张图每种尺寸一次。失败或被中断的留在 outbox，由每 5 分钟的 `execution/reconcile` cron（每批 5 条、最旧优先，时间够就接着取）兜底。⚠ 2026-06-03 迁 worker 时丢了原来的即时处理，此后只剩 cron，缺图时界面退回加载原图。
- 服务端读图 / 改图（2026-11-03）：⛔ 再用 sharp（原生库，搬 Cloudflare Workers 跑不了；现只留在测试和本地脚本里当 devDependency）。只要格式 / 宽高 / EXIF 转向 → `src/lib/image-header.ts`（image-size，只读文件头）；要改像素（遮罩、参考图缩放、拼图、读 NAI 隐写）→ `src/lib/image-pixels.ts`（`@cf-wasm/photon` 解码 / 缩放 / 编码，拼图与通道运算直接在 RGBA 数组上做；支持 png / jpeg / webp / gif，其它格式先挡掉）。都是整张进内存，只给遮罩、参考图这类有限尺寸用；大图缩略图仍走 Worker 的 Cloudflare Images。
- 无付费公开体验保护：生产环境未显式设置 `PLATFORM_GENERATION_ENABLED=true` 时平台生成 fail closed；免费位在同一数据库 advisory lock 内执行全局日预算（500）与用户日额度（20）检查；创建 Job 时按用户串行限制最多 2 个 `QUEUED/RUNNING` 任务。
- 按账号排队（出图，2026-10-23 第 5a 步）：Worker 解析完 key 后先 `POST /api/internal/execution/slot`（`execution-slot.service`）问轮到没有，没轮到就 3→10 秒一问，最多约 25 分钟。每个账号同时几张见 `IMAGE_ACCOUNT_CONCURRENCY`（不在表里的 adapter 不排队），账号 = 平台 key 按 adapter / 自带 key 按那把 key / 没指定按人 + adapter，存在 `GenerationJob.slotKey`；`slotAcquiredAt` 有值且 RUNNING = 占位（出完、失败、取消自动让出），先来先出。兜底：占位超 20 分钟、排队超 60 秒没来问的不算。排队中 `startedAt` 不动，排上号时重设；状态接口回 `executionStage: accountQueued`（界面「排队中」）。排队服务出错就不排直接出。服务商回 429（`PROVIDER_RATE_LIMIT`）不算失败：等 20 秒带 `-requeue-N` 后缀重跑出图步骤，最多 6 轮。
- Worker 日志（2026-11-03，`workers/execution/src/lib/log.ts`）：每个 Workflow 步骤真跑一次就打一行 `event: workflow_step`（replay 不重复），字段 `runId`（= `GenerationJob.id`）/ `workflowId` / `providerId` / `modelId` / `step` / `attempt` / `durationMs` / `outcome`（ok / retry / failed），失败带 `errorCode` / `phase` / `httpStatus` / `error`（截 200 字）。⛔ 不打 key、提示词、图片地址。在 Cloudflare Workers Logs 按 `runId` 过滤即可看一单的全过程。
- Worker 实例 ID 固定使用 `GenerationJob.id`；Worker 对重复 ID 返回既有实例。应用侧把超时、网络失败、5xx 与无效 ACK 视为“接收结果未知”，只做同 ID 有界重试，不把可能已执行的 Job 误标为确定失败。
- 派发 outbox（2026-11-02，`o-worker` 第 6 步「派发只走一条路」，`worker-dispatch-outbox.service`）：图 / 视频 / 音频 / 3D 走 Worker 时，`createWorkerGenerationJob` 在建任务的同一事务里写一行 `WORKER_DISPATCH` outbox（`phase: preparing`）；参数备齐后 `dispatchWorkerRunDurably` 把整份 run context 写进去（`phase: ready`）再抢租约派发。回执 → COMPLETED（送到了、这一行却没写上：当场再写一次，还不行也仍算送到，⛔ 判任务失败；租约过期后对账再送一次补记。抢租约那一句失败 = 这一趟没送，原样留着等下一趟）；明确拒收 → FAILED、任务照旧判失败；接收结果未知 → 放回 PENDING，**任务照常把 jobId 交回前端**（以前图 / 视频 / 3D 是抛错）。补发：状态轮询统一走 `reconcileActiveGenerationJob`（先派发 outbox、再 1 小时 stale），隔 `REDELIVERY_DELAY_MS`（20 秒）原样重发同一份 run context，Worker 按任务 id 去重所以不会跑两遍、不重复扣费；试满 `MAX_DELIVERY_ATTEMPTS`（5 轮）或停在 preparing 超过 10 分钟 → 判 `execution_worker_unavailable`，不再干等 1 小时。没人轮询的由每 5 分钟的 `execution/reconcile` 补发（任务已不在 RUNNING 的直接收尾）。outbox 唯一键是 `(generationJobId, kind)`，派发行与预览图行并存。⚠ run context 补发时**不重新过 Zod**（会剥掉 schema 外字段），只核 `runId` / `workflowId`。
- 成功、失败回调与 stale reconciliation 都通过状态条件更新（CAS）竞争终态；CAS 失败后重新读取数据库真实状态。文件已在 R2 时应用落库失败会原样抛错，execution 与 render-video 两个 Worker 的结果回调各在单独一步里重送（最长约 4 小时），⛔ 送不到不改报生成失败；判死的任务（`callback_timeout` 等）收到迟来的成品照收。平台计费使用服务端模型目录的 `creditCost`，Worker 的 provider 请求次数不能覆盖计费单位。
- 模型执行目录由 `model-config.service` 解析：数据库 `ModelConfig` 覆盖内置 bootstrap 配置，并把 `available`、adapter、external model ID、cost、timeout 与 provider config 一致传入实际执行面；后台变更会失效模型缓存。
- 存储：`storage/r2.ts`（55 importers，高风险）；provider URL 只能作 ingestion source，成功作品永久保存进 R2。app 与 execution worker 写 R2 一律带 `Cache-Control: public, max-age=31536000, immutable`（worker 自 2026-09-28 起；此前 worker 写的对象走 Cloudflare 默认的边缘约 2 小时 / 浏览器 4 小时），新增写入点照此。

### 生成任务取消（2026-09-04，commit `205026c9` + 收尾）

五层，自上而下：

1. **状态机**：`GenerationJobStatus` 新增终态 `CANCELLED`（`QUEUED`/`RUNNING` → `CANCELLED`）。
2. **`generation-cancel.service.ts`**：三分区 image / video / audio-3d；命中 `alreadyFinished`（job 已经完成/失败）必须回滚，前端 `use-unified-generate.ts` 同步回滚，不留假取消态。
3. **Worker `terminate`**：`workers/execution/src/index.ts` 的 cancel 处理，托底关闭执行。
4. **Provider 侧取消**：靠 worker 上报 `providerJobId` 才能打到 provider——`reportProviderJobId()`（worker 侧，best-effort）→ app `execution-callback.service.ts` 的 `persistProviderJobIdFromStatusCallback` 用 `status in [QUEUED, RUNNING]` 做 CAS 落库到 `GenerationJob.providerJobId`（迁移 `20260903201844_generation_job_provider_job_id`）；取消时读出这个值喂给 `cancelProviderJob`。
5. **五入口取消 UI**：取消相关文案只集中在 `GenerationCancel` 组件。

`providerJobId` 上报点（谁报、报什么）：

| Provider         | 上报值                             |
| ---------------- | ---------------------------------- |
| 视频 fal         | `{model_id}/requests/{request_id}` |
| MiniMax          | `taskId`                           |
| VolcEngine       | `taskId`                           |
| 图片 Replicate   | `prediction.id`                    |
| Runner（Modal）  | Modal call id（`fc-…`）            |
| 图片 fal         | fal request id                     |
| Hunyuan3D（fal） | fal request id                     |

**不上报**（故意）：Rodin（无取消分支）· Fish 音频（无取消分支，靠 terminate 兜底）。

边界：

- 用户自带 key 的任务，取消只能解系统 key，不能解用户 key。
- 火山 / MiniMax 只能取消 `queued` 态，`running` 态取消不了。
- `multiview-generate.service.ts` 把 `CANCELLED` 映射到 `FAILED` 让轮询终止。

判断与教训：第 4 层「打不到 provider」的真因几乎总是 **DB 里没有 `providerJobId`**，不是 provider 本身不支持取消。新增 provider 派发路径时必须同时接 `reportProviderJobId`，否则取消只能停在 terminate 这一层（进程级兜底，打不到 provider 那端的排队/执行）。

## Provider 接入（现状）

- Adapter 目录 `src/services/providers/`（2026-08-24 清点，`runway.adapter.ts` 已随死执行链清理整删）：elevenlabs · fal（含子目录）· fish-audio · gemini · huggingface · minimax（`minimaxAdapter`/`minimaxCnAdapter` 两个 type）· novelai · openai · replicate · runner · volcengine（`volcengineAdapter`/`byteplusAdapter` 两个 type）+ `registry.ts` + `types.ts`；11 个文件、13 个 registry 条目；adapter type 集中 `src/constants/providers.ts`。
- Provider adapter 输入包含解析后的 `externalModelId`；adapter 优先使用该值，不能重新从硬编码目录取执行模型 ID。
- BYOK：`api-key-resolver.service`；**显式 `apiKeyId` 不可 fallback 到平台 key**；平台 key 在 `lib/platform-keys`。
- 加模型四件套必须同步：`AI_MODELS` enum + 模型配置 + i18n ×3 + provider adapter。
- 接入优先直连官方 API；只在没直连或 FAL 唯一/更优时走 FAL（owner 拍板）。

## 高风险模块（改前先 grep 影响面；调用方在同一个改动里一起改完）

grep 的目的是**把所有调用方收进同一个 diff**——不留旧签名垫片、不加兼容层、不写 fallback（CLAUDE.md Engineering Principle 1「不保留向后兼容」）。引用面大只意味着这次改动会大，不构成「改成兼容式」的理由。

| 模块                                           | 引用面（2026-06 口径）                                       |
| ---------------------------------------------- | ------------------------------------------------------------ |
| `src/types/index.ts`                           | 333 files（见 `src/types/CLAUDE.md`）                        |
| `src/services/user.service.ts`                 | 141 files                                                    |
| `src/services/image/generate-image.service.ts` | 路由解析+上传模块（非 orchestrator，2026-08-24 起），8+ deps |
| `src/constants/models.ts`                      | 99 files（见 `src/constants/CLAUDE.md`）                     |
| `src/services/storage/r2.ts`                   | 55 importers                                                 |

## 安全红线

`NEXT_PUBLIC_` 只准 Clerk public key / CDN domain / App URL · credit 只在服务端 · ownership（userId）服务端校验 · rate-limit 登录按人、没登录按 IP（`lib/client-ip.ts`；没登录又花平台 key 的读口用 `RATE_LIMIT_CONFIGS.anonymousPlatformRead`）· 平台那把搜索 / 读页 key 每人每天有份额（`services/web-search-quota.service.ts`）· 存库的 key 密文带版本号前缀（`v1:`，没前缀的旧密文照读）· 从客户端来、要拼进上游 URL 路径的 id 先过形状校验（例：`FISH_AUDIO_VOICE_ID_PATTERN`）· 公开图的提示词只在 `isPromptPublic` 或本人时给（列表 / 详情 / 「用这张」replay 同一条规则）· MCP 每个工具在 `MCP_TOOL_ACCESS` 显式登记权限档（完整 Record，漏登记类型检查拦）· 测试 key 一次性 dev 实例 · 日志一律经过 `lib/logger` 递归脱敏，不记录 prompt/LLM 原文、Authorization/Cookie、密钥或签名 URL 查询参数。

## Source of Truth

- `src/lib/api-route-factory.ts` · `src/lib/{with-retry,circuit-breaker,logger,llm-output-validator,rate-limit,errors,db-scope,platform-keys}.ts` · `src/lib/signature-verifiers/`
- `src/services/**`（含就地 `src/services/CLAUDE.md`、`src/app/api/CLAUDE.md`）· `src/services/providers/registry.ts` · `src/proxy.ts`
- 历史详版：`git show cddc4384:docs/architecture/{auth,generation,overview,storage}.md`

## Civitai LoRA 库：全量索引（2026-10-07 起）

**列表与搜索只查我们自己的索引**：Cloudflare D1 上的 `civitai-index`（`workers/civitai-index`），应用侧入口 `src/features/lora/services/civitai-lora-library.service.ts`（`CIVITAI_INDEX_URL` / `CIVITAI_INDEX_TOKEN`）。条目、总数、翻页都以索引为准。上游只用 Civitai **官方公开 REST**（`GET /api/v1/models`，不带 key）：每日同步、本地一条都搜不到时的现查、按名字 / 哈希反查单个 LoRA（`civitai-lora.service.ts`）。2026-12-23 前同步借的是 civitai.com 网页自己的搜索端点和它写在页面里的 key，那把 key 12-03 起开始轮换，索引停在 12-02 三周——⛔ 别再接回去。

**为什么重做，而不是在旧链上再打补丁**：2026-10-07 实测上游搜索把 offset 翻页**和总数**都封顶在 1000（9-27 还能拿到 1065）。旧的「上游 → L2 快照 → L3 镜像（Neon 里只装得下下载量前 5 万）→ REST 回落」四层，每一层都在补上一层的缺口：总数不准、深页翻不到、镜像同步按下载量 offset 扫，扫到 1000 就「完成」，于是把 4.9 万行判成过期、被比例闸挡住。owner 要「条目全、搜得快、准」——只能把目录整份搬到自己手里。

**同步**（Worker 定时任务 `0 19 * * *` = 日本凌晨 4 点，owner 定每天一次；手动 `POST /sync`）：

- **三段，逐页写完才往下翻**（`src/sync.ts`）：① 「最新」列表从头翻到上次跑完的时刻再往回两天——新模型和出了新版本的老模型都在里面，停了多久就多翻多少页，自己补齐；② 下载榜（总榜 + 近一月）各前一千，刷新下载量；③ 按 id 核对本地 1/28 的行（`model_id % 28`），改名、改标签、改分级和被删的模型都靠它，四周轮完一遍。
- 与库里存的内容比（`rows.ts` 的 `contentKey`）：新的或内容变了 → 整行重写；只是下载量 / 点赞 / 头像变了 → 只改这几列（不碰全文索引与向量）；没变的不写。
- **删行只认明说**：按 id 查不到的再单独问一次，回「No model with id」或标着 `TakenDown` 才删；查不到的太多（一轮超过 4000 个，或整批 100 个全没有）就停。
- 读不懂、没翻到该到的日期就断了、整页只有安全内容（上游按地区过滤、不报错）都抛错，不当成「扫到头」。429 / 503 按 `Retry-After` 睡够再接着，一轮最多等 6 小时；核对时单独问每分钟只答二三十个（2026-12-24 实测），问到一半被叫停会先删掉已确认没有的，再重来那一页。
- 跑在 Cloudflare Workflow 里，一步 5 页、失败按步重试。结果写进 `sync_state`，`/api/health/crons` 里那条 `civitai-index-sync` 读它：报了错就把原因原样给出来（例：`Civitai refused the newest LoRA list (HTTP 403: …)`），没报错但 26 小时没跑完才算漏跑。没跑成的那一轮不更新「上次跑完」，第二天自动从那里补。
- 索引多存一样东西（新列、新的派生索引）**不会自动重写旧行**：要另写回填，或等四周核对轮到且内容有变。空库首灌约 7000 页，超过一个 Workflow 默认的 1 万次子请求，要先在 `wrangler.jsonc` 调高 `limits.subrequests`；**要 Workers 付费版**。

**查询**（`POST /search`，结构化条件由应用侧算好，Worker 只按白名单拼 SQL）：

- **一个模型一行，但存全部版本**（2026-10-15）：`versions` 列存每一版的底模 / 触发词 / AutoV3，触发词列是所有版本的并集（进全文索引）。底模筛选看**任一版本**，卡片上换成符合筛选的那一版（`search.ts` 的 `pickVersion`）——原先只存 Civitai 默认展示的那一版，krea2 + anima + il 三版的模型在 Anima 筛选下整个消失（最新 1000 个模型里约 4–6% 是多底模）。
- 全文：FTS5 `trigram`（名字 / 作者 / 标签 / 触发词，任意 ≥ 3 字的子串，中日文一样）。trigram 管不好的条件查 B 树词表 `lora_term`（同步写入，`rows.ts` 的 `indexTerms`）：`w:` 名字整词与中日韩单字 / 相邻两字（不到 3 个字的词，「鸣潮」「oc」，按整词）、`t:` 标签原文（内容类型）、`b:` 非默认版本的底模。全表 `LIKE` 冷的时候 7 s，trigram 解码 42 万个标签命中要 1 s 以上。
- 「推荐」有搜索词时按相关度分档：名字完全相同 → 名字以它开头 → 名字含整句 → 名字含每个词 → 只在标签 / 作者 / 触发词里命中，同档按下载量；没有搜索词按点赞。「最多下载 / 最新」照字段排。
- 三态是「存在」语义（owner 2026-09-27）：安全 = 至少一张图 ≤ Soft（看 `nsfw_level_min`），仅 NSFW = 至少一张 > Soft（看 `nsfw_level_max`），两档不互斥。每个模型安全图与其余图各存前 6 张，安全档才挑得出封面。
- 内容类型：标签精确命中（`t:`）或名字含关键词（≥ 3 字走 trigram 名字列，「oc」这类短词按整词 `w:`）。「其他」底模 = 任一版本不在具名家族里。
- 总数**数到 1 万为止**（`TOTAL_CAP`，返回 `totalCapped`，界面写「1万+ / 10K+」，owner 2026-10-15）：常见词（girl 命中 17 万行）照实数冷的时候 5–11 s，应用侧超时，一周 16 次「库加载失败」；有长搜索词时计数从全文索引的命中流往外接 `lora`，数够就停（约 30 ms）。**有搜索词时筛选一律走覆盖索引 `lora_filter`**（`model_id, base_model, nsfw_level_min, nsfw_level_max`，迁移 0006，`search.ts` 的 `filterSource`，`INDEXED BY` 写死）：2026-10-22 查到「girl + Illustrious」这类组合仍要逐条回表 15 万行——旧模型 id 小、全文命中按 id 升序出来，前面大半不符合底模——一行 1.3 KB，冷的时候 4 s 以上、尾巴过 8 s，LoRA 库刷新不出来；只读筛选列时同类计数照实数完也只要 0.25–0.4 s。`WHERE` 只能引用这几列，加筛选列要一起加进索引。命中少于 2000 时先经它筛出候选，再只对候选回表排序。相关度排序且命中 ≥ 2000 时，只在下载量最高的 1000 条里分档排，其后照下载量接着排（整体排序要把命中集全读一遍）。翻页按页码。先数再取：命中 ≥ 2000 条时过滤列前加一元 `+`，让规划器沿排序索引走、够一页就停（排序索引与 `ORDER BY` 逐列一致、以 `model_id` 升序收尾）；少于 2000 条时按过滤条件取出再排（冷门底模沿排序索引走反而要 0.9 s）。没有搜索词的总数按「条件 + 算出它时的同步时刻」存进 `count_cache`，**过期了照用旧数、后台重数（`ctx.waitUntil`），不清表**：2026-10-23 查到同步一完缓存全清，当天第一个打开 LoRA 库的人要等 D1 冷计数 16–24 s（结果页本身 26 ms、热的时候计数 5 ms），两次 8 s 都超时，两周 17 次「库加载失败」全是这个。每轮同步完成后工作流再跑一步 `warm-counts`（`warmBrowseCounts`），把缓存里见过的组合按新数据先重数一遍。只有从没见过的组合才当场数。
- **按意思搜**（2026-10-25）：有搜索词时同时问 semantic-index（service binding `SEMANTIC`）意思接近的前 50 条，过同样的筛选、去掉字面已命中的，**接在字面结果后面**（owner 定：字面在前，意思接后）；向量每日同步后补算。自己的图 / 提示词 / 角色 / LoRA 则是把搜索词翻成标签再整词字面搜（`expandSearchQuery`）。细节见 [`semantic-search.md`](semantic-search.md)。
- 一次搜索连查 D1 两三次，Worker 开了 Smart Placement（跑在 D1 旁边）。响应带 `Server-Timing: index;dur=…, count;dur=…, page;dur=…, meaning;dur=…`；超过 2 s 的搜索在 Workers Logs 里留一行 `slow_search`（条件 + 各段耗时），应用侧超时断开后照样跑完再记（`waitUntil`）。路由边缘缓存 1 小时（索引一天才变一次）。**D1 冷启动**（2026-10-27 查明）：库闲十几分钟 D1 就要重新醒，醒之前到的请求一起卡 8–35 s（`slow_search` 里 `countMs` 大、`pageMs` 几十毫秒；D1 查询分析里同时段 SQL 只要几毫秒），24～26 日每天好几次「库加载失败」都是它，不是计数慢。对策三层：① 应用侧**不带搜索词的浏览页**进 `unstable_cache`（`cacheableFn`，1 小时，过期先给旧的、后台再要新的），默认那页与换底模 / 分级 / 类型 / 排序都不等 D1；有搜索词照常现查；② Worker 每 3 分钟一条保温 cron（`KEEP_WARM_CRON`，读 `sync_state` 一行）；③ 应用侧一次等 30 s，**超时不重试**（重试只会在没醒的库后面多排一个），5xx 才再试一次。

**容量与费用**（2026-10-07 实测，首灌 681,517 条、51 分钟）：一行连索引约 2.2 KB，约 1.6 GB（10-15 加词表前 2.07 GB，词表每模型约 11 个词）；Workers 付费版包含 D1 存储 5 GB、每月写 5000 万行、读 250 亿行，日常同步约 320 个上游请求；写入按本机 D1 实测的单行成本（新行 30、整行重写 43、只改计数 3）估每天约 13 万行、一月约 400 万行，全在额度内。

### 上游实测事实（改同步前先看，别重新踩）

- **下载地址可直接构造**：`https://civitai.com/api/download/models/{versionId}`，32/32 与 REST 返回值一致。
- **AutoV3 在 `modelVersions[].files[].hashes.AutoV3`**，取 `primary` 那个文件，存小写；少数版本没有。
- **`nsfw=true` 必带**（列表、`query=`、`ids=` 都是）：不带时带成人标记的模型悄悄不出现，不报错。
- **每页最多 100 个**（约 1.1 MB；下载榜前排的模型版本多，100 个有 4.7–6.5 MB，所以那段每页 50）。几个 `types` 可以一起给。游标指向下一个条目，边翻边有新模型也不重不漏；坏游标回 400。
- **`sort=Newest` 按最新版本的发布时刻排**，每天约 900–1200 个；没有「最近改过」这种排序，`period` 也只按最新版本的日期筛。
- **`ids=` 一次给 100 个**，查不到的只是不出现；单个 `/models/{id}` 没了回 404 `No model with id N`。
- **`query=` 对文件名不准**：文件名和模型标题常对不上，要找的那个能排到第 35，所以按名字反查一次取 50 个。
- `nsfwLevel` 是按位的分级；一张图的 uuid 和 id 都从图片 URL 里拆。列表不给总数。
- **部署后马上 `POST /sync` 可能落在旧版本上**（10-15 实测：部署 11 秒后触发，整轮跑的旧代码）——等一两分钟再触发。

## Last Verified

- Date: 2026-07-23 · Method: 核验执行 Worker 幂等创建、应用派发分类、回调 CAS、DB-first 模型解析、平台免费体验闸门、Execution v1 防重放协议、日志脱敏、认证边界、Clerk Production 已验证邮箱重绑定和对应回归测试。route/service 数量与高风险引用计数仍沿用 2026-07-10 快照；据此改动前先对实际代码。
- Date: 2026-09-20 · Method: 按 owner 真机第 1 条改码并核验 —— 新增「可选增强不许拖垮主流程」一节（`optionalContext` 的八个落点 + 判据），错误帧新增 `traceId` / `detail` 两个可选字段（生产不下发 `detail`、任何环境都不下发 stack）。测试：`src/lib/assistant-operator-stream.test.ts` · `src/features/assistant/services/assistant-operator.service.test.ts`「助手记忆（56a）」组。
- Date: 2026-09-04 · Method: 核验生成任务取消五层链路（状态机 CANCELLED、`generation-cancel.service`、worker terminate、`providerJobId` 上报 + CAS 落库、五入口 UI），对照 commit `205026c9` 与 `providerJobIdFromStatusCallback` 实现补「生成任务取消」一节。
