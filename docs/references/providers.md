# Providers 参考 — 接入契约与错误信息（现状事实）

> 定位：provider / model / API 集成的契约与现状。**慢改原则**：任何 endpoint、model id、payload、鉴权、轮询、webhook、限制、返回结构、key 验证方式的改动，必须先查当前官方文档（WORKFLOW 联网核验）；官方与代码不一致时停下问 owner。模型阵容与月度审计见 `model-catalog.md`。

## Hard rules（继承 2026-06 契约，仍有效）

1. Client 只能表达用户选择意图（如 `apiKeyId`）；key resolution、routing、解密、用量、存储全在 server/service/worker 层。
2. **显式 BYOK 失败不得静默 fallback 到 platform key**——同一请求不能偷偷改烧平台额度。
3. Provider 返回的临时 URL 只是 ingestion source；成功作品必须进 R2，R2 storageKey 才是平台内媒体事实源。
4. 生成执行目标是 **worker-only**：Next.js 只做 auth / validation / route+key resolution / job create / signed dispatch / callback finalization；provider submit / poll / 结果下载 / R2 上传在 Cloudflare Worker。
5. 官方文档打不开、要登录、只渲染 shell 时，**不能把字段写成已确认事实**。
6. **缺 key 不禁用 UI**（CLAUDE.md Hard Rule 8）——2026-09-18 全站收口完成。3D 工作台是最后两处「死控件 + 解释」：模型卡下的缺 key 警告横幅、以及被禁用的多视角按钮。两者现在与生成键同形——仍可点，点了开对应 provider 的 `QuickSetupDialog`；多视角跑在自己的模型上，所以弹它自己那一个，不是 3D 那一个。四条横幅文案随之删除。
7. **「通盘管理 key」全站只有 `/settings/keys` 一个去处**（见 `pages/settings.md`）。旧的两个 key 抽屉（侧栏 / 画布）与它们共用的 `ApiKeyManager` 已整删。就地补录仍由 `QuickSetupDialog` 负责，两者不重叠。

## Adapter 架构（2026-12-01 复核：registry 实到 15 个）

- Registry `src/services/providers/registry.ts` 注册 **15 个 adapter**：huggingface · gemini · openai · fal · replicate · novelai · **pixai** · volcengine · **byteplus** · fish_audio · elevenlabs · **minimax** · **minimax_cn** · **sand_ai** · **runner**（Comfy Runner / Modal 上的 ComfyUI，见 `domains/runner.md`）。⚠ **名册的事实源是 `registry.ts` 里的 `PROVIDER_ADAPTERS` 那张表**，不是这里的数字——加/删 adapter 时以文件为准，别照抄本行。
- **Replicate 2026-09-17 起没有任何在售模型**：`ILLUSTRIOUS_XL` 退役后它的两条目录条目（另一条是 `ANIMA_PENCIL_XL`）全是 `available: false`。`ACTIVE_API_KEY_ADAPTER_OPTIONS` 由「可用模型 ∪ LLM 能力域」推导，所以 key 选择器**自动**把 Replicate 排除掉了（与 HuggingFace / Runway 同处境，无需改代码）。⚠ **adapter 保留在 registry，不照 Runway 先例整删**——Runway 目录里从来没有过条目，Replicate 有两条归档条目、历史 Generation 记录引用着它，且 HuggingFace 就是「registry 在册、key 选择器不在册」的既有形状。`PROVIDER_ADAPTERS` 2026-09-20 起是 **14 个**（进度表 26 加入 pixai）。
- `runway`（Runway gen4.5）2026-08-24 随死执行链清理**整删**：`runway.adapter.ts` 文件、registry 条目、`ADAPTER_PROMPT_HINTS`/`provider-capabilities.ts` 里的死细节全部移除。目录里从来没有过一个可选的 Runway 模型，adapter 本身在 registry 里存在的全部意义只剩 `healthCheck`——删除前已确认 `AI_ADAPTER_TYPES.RUNWAY` 枚举保留（退役≠删除）且 `apiKey.service.ts` 的 key 校验是自包含 switch（不依赖 registry），已有 Runway key 的用户仍能查看/校验/删除该 key，只是不能再新建。
- **同一份实现挂多个 adapter type** 是既有形状，不是漏写：`byteplus` = `{ ...volcengineAdapter, adapterType: BYTEPLUS }`（BytePlus ModelArk 国际站 vs 火山 Ark 国内站）；`minimax` / `minimax_cn` 同理（`api.minimax.io` vs `api.minimaxi.com`）。分成两个 type 而不是一个 config flag 的原因只有一个——**两站账号独立、key 不可互换**，而 key 存储按 adapterType 分槽。
- `runner` 是 BYOK 六步之外的特例：无 API key 可配（`AI_ADAPTER_TYPE_OPTIONS` 故意不含它），`resolveGenerationRoute()` 命中它就走独立分支——不需要任何 key（Worker 自带 `RUNNER_MODAL_TOKEN` 调 Modal，跳过 resolve-key）+ 月度限额（`RUNNER_MONTHLY_LIMIT`）。真正的 provider 调用（Modal submit/poll + recipe→ComfyUI workflow 映射）在 Worker（`workers/execution/src/providers/runner/`），adapter 侧 `generateImage()` 只是契约占位（同步路径不支持，冷启动太长）。
- `HYPER3D_RODIN` **故意不进 registry**——3D 走 `generate-3d.service.ts` 直发 Worker。
- `deepseek` 不是 media adapter——用于 text / planner / assistant 路径（`llm-text.service.ts`）。
- 文本响应异常（2026-09-09）：`llm-text.service.ts` 为 OpenAI / DeepSeek / Grok / Gemini / Claude 保留空回复、拒绝、输出截断及上游错误分类。流式完成须有正文和结束事件（OpenAI 兼容线路 `[DONE]`、Gemini `finishReason=STOP`、Claude `message_stop`）；损坏事件、提前 EOF 或读流失败不能视为完整回复。已输出部分正文后发生拒绝或截断也会抛错；助手保留错误码，不进入 JSON 格式纠错重试，不执行该轮工具。非流式也检查异常停止原因，GPT 推理耗尽但无正文的既有专用错误保留。核验：[OpenAI Chat Completions](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create)、[DeepSeek 返回契约](https://api-docs.deepseek.com/api/create-chat-completion/)、[JSON 模式空回复说明](https://api-docs.deepseek.com/guides/json_mode/)、[Claude 流式错误](https://platform.claude.com/docs/en/build-with-claude/streaming)。
- 契约 `types.ts`：`ProviderGenerationInput/Result`（图）、`ProviderVideoInput/Result`（视频，`fetchHeaders` 支持需鉴权下载的 provider 如 Sora）、`ProviderQueueSubmitInput`（队列型，duration 支持 `'auto'`）；`civitaiToken` 全链穿透（Civitai 下载 401 需鉴权）。

### Assistant LLM 媒体契约（2026-08-05）

- 助手 LLM 是同步 text/vision 会话路径，不属于媒体生成 adapter，也不改 worker-only 的媒体生成边界。
- 默认 OpenAI 助手模型为原生 `gpt-6.2-sol`；无媒体引用时画布可走 AI Gateway 的
  `openai/gpt-6.2-sol`。当前 ANTEI OpenAI 助手只声明文本与图片输入，不接收原生视频；与
  [OpenAI GPT-6.2 Sol 模型能力页](https://developers.openai.com/api/docs/models/gpt-6.2-sol) 一致。
- OpenAI 助手的流式与非流式图片输入统一由服务端安全下载后发送原字节 data URL，保留参考顺序，不再让 provider 下载 CDN URL。图片大小按下节官方请求限额校验，不再耦合站内图片导入的单图 20 MiB 限制。图片不可达、格式及大小错误保留具体错误码，真正的 401/403 仍按鉴权失败处理。
- Gemini 助手支持真实视频理解：小视频可用 inline data，大视频经 Gemini Files API
  resumable upload → 状态轮询 → `fileData` 输入；稳定附件 URL 仅由服务端受控抓取。实现依据
  [Gemini 视频理解](https://ai.google.dev/gemini-api/docs/video-understanding) 与
  [Files API](https://ai.google.dev/api/files)。
- DeepSeek 的 `deepseek-v4-pro` 继续按纯文本路由处理；视觉档是 `deepseek-flash`，
  可在同一 OpenAI-compatible Chat Completions 接口中接收 `text + image_url` 内容块，
  ANTEI 自 2026-10-01 将它作为默认助手与文本档位；默认能力支持图片，显式型号仍单独判断。
  图片只允许进入该视觉档：显式选 V4 Pro 仍在能力闸和请求构造器两层拒绝；调用方**未指定型号**
  且带图时，请求构造器直接用 `deepseek-flash`（2026-10-01 起无图请求也默认此型号）。
  ⚠ 2026-10-15「全跟助手」起，助手与小功能（标签台翻译、「满意」评估、卡片取材、3D 预检、试读）
  都带着 `resolveAssistantRoute` 给的型号去调：助手选了 V4 Pro，要看图的那几样就照实报
  `ASSISTANT_MODEL_CANNOT_SEE`（或静默跳过可省的那一步），⛔ 不换型号、⛔ 不借别家的 key。⚠ **2026-09-17 换型号**：
  官方模型列表已把 `deepseek-v4-flash` / `deepseek-v4-flash-vision-exp` 标为 legacy
  并写明「对应模型已退役」（旧名仍被接受但由 DeepSeek-V4.1-Flash 承接），现行 id 是
  `deepseek-flash`——1M 上下文、384K 最大输出、Vision ✓、非高峰 $0.15/$0.6 每 MTok
  （高峰 $0.3/$1.2），缓存命中 $0.003–0.006。依据：
  [DeepSeek Vision](https://api-docs.deepseek.com/guides/vision/) 与
  [定价 / 模型列表](https://api-docs.deepseek.com/quick_start/pricing)。Claude 已接入图片输入
  （2026-09-23）：`data:` URL 发 `base64` source、http(s) 发 `url` source，图片块在文字前；
  能力矩阵 `image: true`、`video: false`（与 Grok 同为只读图）。官方限制：jpeg/png/gif/webp，
  直连 API 单图 10 MB（base64 后）、单边 8000 px，单请求超过 20 张图时每张 ≤2000 px。依据：
  [Claude vision](https://platform.claude.com/docs/en/build-with-claude/vision)（2026-09-23 读取）。
  自此 `LLM_TEXT_ADAPTERS` 五条文本线路都能读图（型号级例外：DeepSeek V4 Pro）。助手与小功能
  没点名 key 时用「助手那一家」（`resolveAssistantRoute`：选定的模型，或「自动」按
  `ASSISTANT_PROVIDER_ORDER` Gemini → DeepSeek → OpenAI → Claude → Grok 取第一家配了 key 的），
  ⛔ 不按读图能力另挑一家（旧的视觉借路 `findVisionCapableRoute` 已删）。
- ⚠ **Qwen 文字线已于 2026-09-17 整体退役**（owner「文字路由合一」拍板）：`AI_ADAPTER_TYPES.DASHSCOPE`
  枚举、`qwen3-max` / `qwen-plus` / `qwen-flash` / `qwen3-vl-plus` 四个文本模型 id、
  DashScope 的 completion / stream 分支、enhance 与 planner 路由候选、key 校验与
  三语文案全部删除。Qwen 只作为**图像 / LoRA 底模**（Qwen-Image 家族）与 Comfy Runner 的
  Anima 工作流文本编码器继续存在，那条线与本节无关、未受影响。
  能力不匹配时服务端和客户端都必须拒绝，不得丢弃附件、传 URL 文本或以视频封面静默降级。
- 交互、模型清单和最多 8 个稳定 URL 附件契约见 [`pages/assistant-shell.md`](pages/assistant-shell.md)。

### Assistant 图片大小限制（2026-09-30 核验）

流式与非流式共用 `ASSISTANT_IMAGE_LIMITS` 和请求构造器；本节仅约束助手看图，不用于图片生成或站内上传。MB 按 1,000,000 字节、MiB 按 1,048,576 字节计；未公开的独立限额不臆设。

| 服务商          | 单图大小                                    | 整个请求大小                                | 官方依据                                                                                                                                                                                                        |
| --------------- | ------------------------------------------- | ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Gemini          | inline 图片与文字共同计入请求               | 100 MB，含 Base64 编码后的图片、文字与 JSON | [文件输入方式](https://ai.google.dev/gemini-api/docs/generate-content/file-input-methods)、[2026-01-12 上调公告](https://blog.google/innovation-and-ai/technology/developers-tools/gemini-api-new-file-limits/) |
| OpenAI          | 视觉指南未另列单图字节上限                  | 512 MB 总 payload                           | [视觉输入要求](https://developers.openai.com/api/docs/guides/images-vision)                                                                                                                                     |
| Claude 直连 API | Base64 编码后 10 MB                         | 32 MB                                       | [Vision 限制](https://platform.claude.com/docs/en/build-with-claude/vision)                                                                                                                                     |
| Grok            | 原始文件 20 MiB                             | 当前依据未列独立字节上限                    | [图像理解](https://docs.x.ai/developers/model-capabilities/images/understanding)                                                                                                                                |
| DeepSeek 视觉档 | 原始文件 32 MiB；非 file_id 图片总计 64 MiB | 48 MiB                                      | [Vision 限制](https://api-docs.deepseek.com/guides/vision/)                                                                                                                                                     |

- Gemini 官方旧图片理解示例仍写 20 MB；当前文件输入指南与上调公告明确将 inline 上限提高到 100 MB，按后者执行。移除旧的本地单图 10 MiB 下载门槛。
- Gemini / OpenAI 的 URL 图片继续安全下载原图再编码；每次下载按剩余 Base64 预算限制大小，所有图片准备完后检查完整 UTF-8 JSON 字节数。不压缩、不删图。已有 Base64 输入也执行相同限额；多图、系统提示与正文均计入请求大小。
- Claude / Grok / DeepSeek 的 URL 图片继续由 provider 读取，远端文件单图及图片总量由 provider 校验；本地校验已知 Base64 图片字节及最终请求体。不为查大小额外下载远端原图。
- 单图超限沿用 `reference_image_too_large`；请求总量超限返回 `PROVIDER_REQUEST_TOO_LARGE`（413）及中英日提示，区分上下文 token 超限、限流与 API key 认证失败。混合附件构造出的请求超限时，清理已上传的 Gemini 临时视频。

## BYOK 路由（`resolveGenerationRoute()`，五步顺序）

1. 显式 `apiKeyId` → 服务端读该用户 active BYOK key。
2. key 不存在 / 不属于该用户 / inactive / adapter 不匹配 → **直接失败**。
3. 显式路径**永不** fallback 平台 key。
4. 无显式 keyId → 找该用户对应 adapter 最新 active BYOK key。
5. 都没有 → `MISSING_API_KEY`，要求绑 key（UI 侧走 QuickSetupDialog，不禁用）。

⚠ **生成类（图 / 视 / 音 / 3D）没有「平台额度 / 免费额度」这一档**（owner 2026-09-17 拍板）：
`ModelOption.freeTier` 字段、`FREE_TIER` 常量、每日 slot 预留（`atomicReserveFreeTierSlot` /
`FreeTierSlot` 计数）、选择器里的「平台免费额度」分组与额度徽章全部删除，
`resolveModelChannel` 的档位从 `userKey › freeQuota › cheapest` 收成 `userKey › cheapest`。
生成一律走用户自己的 key，缺 key 直接 `MISSING_API_KEY`。

⚠ **文本 / 视觉 LLM 路由也没有平台兜底**（owner 2026-10-07「平台 key 直接清空」）：
`llm-text.service.ts`、`vision-route.service.ts`、`research-route.service.ts`、
`node-planner-route.service.ts` 与图片编辑（fal）都只认用户自己的 key，
缺 key 抛 `MISSING_API_KEY`；助手错误条上给「配置 Key」，直接配 Gemini（AI Studio 文本模型有免费档）。
平台掏钱的只剩 `runner`（见上方 `RUNNER_MONTHLY_LIMIT`），它本来就没有 BYOK 通道。
`model-health.service.ts` 仍读平台 key 做免费的元数据探测，env 清空后对应厂商报「无系统 key」降级，不影响用户。

**Cloudflare AI Gateway（2026-10-07 接入，env 开关）**：配了 `CLOUDFLARE_AI_GATEWAY_URL`（`https://gateway.ai.cloudflare.com/v1/<account>/<gateway>`）后，`llm/llm-core.ts` 的 `fetchLlmText`（补全 / 流式 / 原生联网搜索的唯一出口）把官方默认地址改道网关（`AI_GATEWAY_PROVIDER_ROUTES`：Gemini → `google-ai-studio`、OpenAI → `openai`、Claude → `anthropic`、DeepSeek → `deepseek`、Grok → `grok`），用户 key 照常透传；用户自配的 baseUrl 不改道。网关开了鉴权时再配 `CLOUDFLARE_AI_GATEWAY_TOKEN`（`cf-aig-authorization`）。Worker 里的出图请求暂未改道。

## Sand AI MAGI-2（verified 2026-12-08）

- 独立官方直连 BYOK adapter `AI_ADAPTER_TYPES.SAND_AI`（`'sand_ai'`），不并入字节双站折叠，也不复用 `volcengine` 请求构造器。
- 官方 Ark 兼容双站（协议与外部模型 ID `magi-2` 完全一致，但账号与 Key 相互独立）：
  - **国内站**：`https://api.sandai.cn/compatible/ark/api/v3`（控制台 `https://platform.sandai.cn/app/keys/`，¥0.5/秒）
  - **海外站**：`https://api.sand.ai/compatible/ark/api/v3`（控制台 `https://platform.sand.ai/app/keys/`，$0.08/秒）
  - 鉴权头均为 `Authorization: Bearer <SAND_API_KEY>`。
- 保存/更新 Key 时并发探测两站任务探活端点，自动把命中的站点地址写入该 Key 的 `providerConfig.baseUrl`；视频提交（`generate-video.service`）把路由命中的 `executionRoute.providerConfig.baseUrl` 透传给 Execution Worker，设置页按 `baseUrl` 展示「国内站 / 海外站」。
- 任务路径：`POST /contents/generations/tasks` → `{ id }`，`GET /contents/generations/tasks/{id}` → `{ status, content: { video_url }, seed?, error }`，`DELETE /contents/generations/tasks/{id}`（仅 `queued` 状态可取消，复用 `cancelArkTaskIfQueued`）。下载链接有效期 60 分钟，Worker 完成后立即落 R2。
- Key 校验：无轻量 `list models` 路由，探活 `GET {baseUrl}/contents/generations/tasks/healthcheck-probe`（401/403 及 5xx 判无效，404/400 等非鉴权错误判有效，同 MiniMax 模式）。
- 目录双条目合为一个型号 `magi-2`（系列 `MAGI`）：`MAGI_2`（文生 / 首帧 / 首尾帧 `keyframeSlots: 2`）与 `MAGI_2_REFERENCE`（全能参考：≤10 图、≤5 视频 2–30s 合计 ≤30s、≤5 音频 合计 ≤30s，总计 ≤20 项，支持纯音频参考 `audioRequiresVisual: false`），外部模型 ID 均为 `magi-2`。
- 参数与差异硬约束：整数时长 `4–30s`（默认 5s）、固定 `1080p`、画幅 `16:9 / 9:16 / 1:1 / 4:3 / 3:4`、`maxPromptChars: 15_000`、`generate_audio` 可开关（默认 true，开关同价 `$0.08/s`）、`seed` `0..4294967295`；**必须省略 `watermark`（传任何布尔值均返回 HTTP 400）**，不发送 `return_last_frame`。
- 限流保护：Sand AI 组织级 GET 轮询上限为 **20 次 / 60 秒**（最大 5 并发）。`generate-video.service` 下发 `pollIntervalMs: 10_000` / `maxAttempts: 90` / `timeoutMs: 900_000`，同时 `queue-drivers.ts` 对 `sand_ai` 强制 10 秒轮询间隔下限。

## Ideogram 4.5（verified 2026-10-01）

- 官方根地址 `https://api.ideogram.ai`，鉴权头 `Api-Key`。生成：`POST /v2/image/generate/ideogram-4-5`；精确编辑：`POST /v2/image/precise-edit/ideogram-4-5`。无图生成使用 JSON，带图使用 multipart；`async=true` 后通过 `GET /v2/generations/{id}` 轮询。执行交给 Execution Worker，结果使用现有回调链归档至 R2。
- BYOK Key 从 [Ideogram API Keys](https://ideogram.ai/platform/api-keys?intent=api&source=api-doc) 获取。验证使用生成接口的 `?dry_run=true`，官方明确不会生成、保存或计费；不能用管理员账户管理接口的 404 判定普通 Key 无效。无 Key 不回落到 fal 或平台 Key。
- 提示词 1–10000 字符；seed 0–2147483647；`num_images` 1–8、默认 1。质量为 `very_low / low / medium / high`，纯文生图不能使用 `very_low`。本应用显式使用 `medium` 缺省，编辑另提供 `very_low`。
- 普通生成的 multipart `images` 最多 5 张，首图为底图；`size` 为 `auto / source / WIDTHxHEIGHT`。纯文生图只收预设尺寸，官方公开示例包含 1024×1024 和 2048×2048；本轮只开放这两档。含图自定义尺寸要求边长为 32 的倍数且不小于 256，总像素不超过 2048²、长宽比不超过 6:1。不可把 fal 的尺寸枚举当成原生契约。
- Precise Edit 收 1 张主图、最多 4 张参考图（有蒙版时最多 3 张），不收 `size`。JPEG / PNG / WebP、单图最多 25 MB。蒙版为黑色编辑、白色保留，必须同时包含两种区域；应用白色编辑蒙版在接口边界只反转一次。未给蒙版的整图精确编辑保留官方自身的区域判断语义。
- 官方未公布取消或幂等请求键契约，不虚构对应请求；上游提交返回未知时不能重新提交造成重复收费。站内任务幂等与回调终态竞争沿用现有 Job 机制。
- 官方依据：[Generate](https://developer.ideogram.ai/api-reference/images/generate/ideogram-4-5)、[Precise Edit](https://developer.ideogram.ai/api-reference/images/precise-edit/ideogram-4-5)、[API Setup](https://developer.ideogram.ai/ideogram-api/api-setup)。本轮实际付费生成与编辑验收状态见 `docs/status.md`。

## 文本模型升级（verified 2026-12-24）

- 2026-12-24 旧型号直接换新（**未做真实付费调用**）：
  - **Claude Opus 5.6 / Sonnet 5.6**：请求形状与 5.5 相同（自适应思考、不发采样参数、不强制 tool choice）。默认 effort 均为 medium。多出两条：① 结构化输出可能以 HTTP 200 + `stop_reason: "schema_enforcement_failed"` 结束，`checkTextFinishReason` 当成临时失败，不解析、重试一次；② 改动历史里的思考块在所有账号上都是 400，所以带联网和不带联网两条线都发 `drop_block`（`src/features/assistant/models.ts`）。思考摘要要等一段思考结束才到，不再逐字出现。**Opus 5.6 要求 key 所在组织开启 30 天数据保留**，否则 400。
  - **GPT-6.3 Astra**（$8/$40）：工具调用走 Responses API，在 `OPENAI_TOOLS_NEED_RESPONSES_MODELS` 里。
  - **Gemini Helium**（$1.50/$7.50，有免费档）：不收采样参数与 thinking budget，思考档五级、缺省 high，默认输出 65,536。
  - 依据：[Claude 型号](https://platform.claude.com/docs/en/about-claude/models/overview)、[OpenAI 型号](https://developers.openai.com/api/docs/models)、[Gemini 更新日志](https://ai.google.dev/gemini-api/docs/changelog)。下面按日期写的条目是当时的记录，型号以 `LLM_TEXT_MODEL_IDS` 为准。

- OpenAI：助手／默认文本／剧本规划使用 `gpt-6.1-sol`，增强与自动问答使用 `gpt-6-luna`，选择器保留 `gpt-6-astra`。原生调用继续 Chat Completions，Gateway 字符串同步为 `openai/gpt-6.1-sol`。6.1 Sol 不支持 `none/minimal` 推理档；当前原生调用不发送原生 tools 或这两种推理档，JSON 与 SSE 沿用现有路径。
- DeepSeek：助手、规划与通用文本默认 `deepseek-flash`（V4.1 Flash），显式 `deepseek-v4-pro` 继续可用并保持纯文本。无型号请求的能力闸与实际默认模型一致。
- DeepSeek 自带联网（2026-10-14 接入，**未实测**）：走 Anthropic 兼容入口 `{baseUrl 去掉 /v1}/anthropic/v1/messages`（头 `x-api-key` + `anthropic-version`，不带 beta 头），工具 `web_search_20250305` 只给 `max_uses`。依据：[Anthropic 兼容字段表](https://api-docs.deepseek.com/zh-cn/guides/anthropic_api) 把 `server_tool_use` / `web_search_tool_result` 标为支持；第三方用法文章说该入口可用。失败或没调用时 `research-fanout` 退回 Serper（`via: 'serper-fallback'`），线上首次实测后把结论写回这里。走 Cloudflare AI Gateway 时改道为 `…/deepseek/anthropic/v1/messages`。
- Claude：助手默认 `claude-opus-5-6`，可选 `claude-sonnet-5-6` 与 `claude-fable-5-2`。三者均保持自适应思考，不发送禁用 thinking、非默认采样参数、强制 tool choice 或 assistant prefill；保留 Messages 的 token 预算、JSON 系统指令与官方 `fallbacks: "default"` 契约。默认 effort 分别为 medium / medium / high；Sonnet 复用原生 Messages、图片输入、结构化 JSON、流式与搜索路径。Fable 的数据保留限制不推定适用于其他型号。
- 2026-11-26 文本与音频更新（**真实 API 未联调**）：
  - **OpenAI GPT-6.2**（2026-11-17 发布）：助手 / 规划 / 默认文本升级至 `gpt-6.2-sol`（\$2/\$10，1.05M 上下文 / 128K 输出，网关 `openai/gpt-6.2-sol`），Astra 升级至 `gpt-6.2-astra`（\$8/\$40，降价 20%）。两者的工具调用均要求 Responses API，已一并加入 `OPENAI_TOOLS_NEED_RESPONSES_MODELS`；增强与自动问答仍用 `gpt-6-luna`，`gpt-6.1-terra` 保留。依据：[GPT-6.2 Sol](https://developers.openai.com/api/docs/models/gpt-6.2-sol)、[GPT-6.2 Astra](https://developers.openai.com/api/docs/models/gpt-6.2-astra)。
  - **Gemini 4 全系可选档**（2026-11 发布）：新增 `gemini-4-hydrogen`（\$1.50/\$7.50）、`gemini-4-neon`（\$3/\$15）、`gemini-4-carbon`（\$2/\$10 推出价至 11-30，12-01 起 \$4/\$20）进入助手 / 增强选择器、结构化输出名单与 v3 输出上限表（默认 65,536）；Gemini 默认仍保持 `gemini-3.8-flash`。依据：[Gemini 模型目录](https://ai.google.dev/gemini-api/docs/models)、[Gemini 价格](https://ai.google.dev/gemini-api/docs/pricing)。
  - **ElevenLabs SFX v3**：`ELEVENLABS_SFX_V2`（目录 ID `eleven-sfx-v2` 保持稳定）执行 ID 升至 `eleven_text_to_sound_v3`（替代已弃用、2027-03-01 下线的 `eleven_text_to_sound_v2`）；同步修复 `generateSoundEffectForUser` 与 `elevenLabsAdapter.generateSoundEffect` 此前未传 `model_id` 的缺陷。依据：[Sound Generation API](https://elevenlabs.io/docs/api-reference/text-to-sound-effects/convert)。
  - **NovelAI V5 Full Medium Effort**（蒸馏档，**需连同 Execution Worker 一并部署**）：新增独立目录条目 `NOVELAI_V5_FULL_MEDIUM`（`nai-diffusion-5-full-medium`，inpaint 对应 `nai-diffusion-5-full-medium-inpainting`），约省 42% 用量 / Anlas。官方锁死 14 步、`k_euler_ancestral`、`cfg_rescale: 0` 与 Heavy UC 预设且忽略自定义正/角色负面，能力表与 Worker 双重强制该契约；标签联想映射回 `nai-diffusion-5-full`。依据：[NovelAI Models](https://docs.novelai.net/en/image/models)。
- 2026-11-01 新增两档可选（不改任何默认）：`gpt-6.1-terra`（10-26 发布，$1/$5，1.05M 上下文 / 128K 输出，看图 ✓，推理档含 none~max）与 `gemini-4-argon`（9-30 发布，Gemini 4 目前唯一一档；⚠ 无免费档，$2/$10 推出价到 11-30，12-01 起 $4/$20；65,536 默认输出，thinkingLevel 三档）。进助手选择器、增强选择器、结构化输出名单、v3 输出上限表；规划器（每家一条）不动。依据：[GPT-6.1 Terra](https://developers.openai.com/api/docs/models/gpt-6.1-terra)、[Gemini 4 Argon](https://ai.google.dev/gemini-api/docs/models/gemini-4-argon)、[Gemini 价格](https://ai.google.dev/gemini-api/docs/pricing)。**真实 API 未联调**。
- Grok：增强／助手统一 `grok-4.7`，沿用 Chat Completions、`reasoning_effort: "low"`、`max_completion_tokens` 与长首包等待。4.7 Fast 不在公共 API 上，不加入目录。
- 模型名称沿用共享路由常量，en/ja/zh 使用同一官方名称；未增加翻译键。BYOK、平台权限和站内额度不变。
- 官方依据：[GPT-6.1 Sol](https://developers.openai.com/api/docs/models/gpt-6.1-sol)、[Luna](https://developers.openai.com/api/docs/models/gpt-6-luna)、[DeepSeek 模型与价格](https://api-docs.deepseek.com/quick_start/pricing/)、[Opus 5.5 迁移](https://platform.claude.com/docs/en/models/opus-5-5/migration-guide)、[Sonnet 5.5](https://platform.claude.com/docs/en/models/sonnet-5-5/overview)、[Claude fallback](https://platform.claude.com/docs/en/build-with-claude/refusals-and-fallback)、[Grok 4.7](https://docs.x.ai/developers/grok-4-7)。后续若加入 GPT-6.1 原生 function calling，须重新核验端点支持，不能复用旧 Sol 的 `none` 方案。

### Eleven Music v2.5（verified 2026-10-01）

- Compose API 的执行 ID 为 `music_v2_5`；目录枚举 `ELEVENLABS_MUSIC_V2`、保存身份 `eleven-music-v2` 与翻译键保持稳定，用户可见名称更新为 v2.5。
- `maxPromptChars: 4100` 同时约束工作台与服务端；超限在创建任务、调用供应商前拒绝。原有时长范围和纯音乐开关不变。
- Music 使用同步 service → ElevenLabs adapter 的 `/v1/music` 路径，不走 Execution Worker；BYOK 与归档方式不变。未核实 v2.5 独立价格，不推算新费率。
- 官方依据：[Music Compose API](https://elevenlabs.io/docs/api-reference/music/compose)。

### 可灵 4.5 Preview 官方直连

- 使用国际站 [API Key](https://kling.ai/dev/api-key) 和 [Bearer 鉴权](https://kling.ai/document-api/api/get-started/authentication)，固定请求 `https://api-singapore.klingai.com`。设置页用 `POST /tasks` 查最近一分钟的任务，最多一条。验钥成功只说明可以查询，无法证明已获模型或精准模式权限。
- `kling-4-5-preview` 走独立的 `kling` 渠道。Worker 调用 [文生视频](https://kling.ai/document-api/api/video/4-5-preview/text-to-video) 或 [图生视频](https://kling.ai/document-api/api/video/4-5-preview/image-to-video)，外部型号为 `kling-4.5-preview`。默认导演模式，仅在显式选择精准模式时传 `settings.prompt_mode=precision`。精准模式需要企业白名单，错误 1103 提示权限不足，不自动换模式重发。
- 图生视频按首帧、可选尾帧顺序组成 `contents`，跟随首帧画幅。JPEG 或 PNG 每张最大 30 MB，短边至少 300 px，宽高比从 2:5 到 5:2。轮询 `GET /tasks?task_ids=…` 后归档视频。
- [草稿升清](https://kling.ai/document-api/api/video/4-5-preview/draft-to-video) 使用草稿输出的 `outputs[].id`。应用按站内作品 ID 核对所有者、完成状态、480p 配方、原密钥和 `expires_at`。有效期以服务端返回为准，缺少视频 ID 或截止时间时不提供入口。升清仅提交 `draft_id` 和 1080p 设置，不重新读取参考素材，按[官方定价](https://kling.ai/document-api/pricing/base/video)单独计费。

### 自建 MiniMax H3 视频

2026-12-20 核对 [MiniMax H3 模型卡](https://huggingface.co/MiniMaxAI/MiniMax-H3) 与 [Modal GPU 价格](https://modal.com/pricing)。以下是本项目自建工作流的约定，托管 API 的规格另见 [MiniMax 官方目录](https://platform.minimax.io/docs/api-reference/api-overview)。

- [视频服务](../../src/services/generate-video.service.ts) 接受作品 ID。精修用 `h3RefineParentGenerationId`，续拍用 `h3ContinueParentGenerationId`，二者互斥。服务端校验本人已完成的 H3 视频、底模、潜空间文件所属路径、有效期和 R2 对象，签名链接只下发给执行端。找不到本人作品返回 404，潜空间缺失或失效返回 410。
- 精修沿用一采的帧数和文件到期时间，按二采计额。续拍沿用原片底模、配方画幅和两轮尺寸，按新片时长计额并另存潜空间。快抽续拍只需一采，双采片或精修片续拍必须有两轮文件。已有作品缺必要记录时无法走潜空间续拍。
- [执行 Worker](../../workers/execution/src/providers/runner/h3-video.ts) 的 `h3_spec.resolution` 指向 [配对尺寸表](../../workers/runner-modal/h3/catalog.py) 的 `1080p` 档。快抽停在一采，双采跑完整组。该档按画幅对齐 32 像素，例如竖屏为 544×960 → 1088×1920，横屏为 864×480 → 1728×960。回传按实际像素记录，尺寸字段用 `pass1Width` 等驼峰名称。
- 请求的 `loras[].pass` 支持 `both`（默认）、`pass1`、`pass2`。仅为当前执行的轮次准备非零权重，保留文件来源及上游提供的 SHA-256。同文件可在两轮使用不同强度。工作台和画布的 [LoRA 控件](../../src/components/business/studio-shared/video/VideoLoraChip.tsx) 逐条选择全程、仅一采或仅二采，权重范围为 0 到 2，每镜最多四条。同一文件在不同轮次分别设权重时计两条，同一轮不能重复挂载。480p 快抽跳过仅二采的挂载，基于快抽的精修跳过仅一采的挂载。草稿保留整份设置，作品配方只记录本次生效的挂载及其原始来源。
- [Modal 探针](../../workers/runner-modal/h3_app.py) 的 `single` 按指定底模生成一条，`compare` 对比两种底模并从第一条续拍。两者可按序传入参考图，续拍可单设 `--prompt-seg2`。可选的 `--ref-regions` 按图序指定像素范围，例如 `[[0,0,512,640],null]` 取第一张左上角的 512×640 区域、保留第二张全图。坐标按 EXIF 校正后的左上角计算。探针在上传前检查范围，执行时上传原文件，由 [ComfyUI 工作流](../../workers/runner-modal/h3/workflow_builder.py) 在参考编码前按 `ref_image_regions` 取景。耗时估价只按 H200 公开单价乘客户端耗时，实际账单还受冷启动、CPU、存储等影响。
- 从已有探针结果续拍一条时，用 `single` 和 `--prompt`，把父片报告的 `probeFiles.pass1_latent`、`probeFiles.pass2_latent` 分别传给 `--parent-pass1-vol-rel`、`--parent-pass2-vol-rel`。两者须是不同的卷内相对路径。沿用父片底模、画幅和分辨率，探针只运行新片。两轮各恢复 22 帧，`--seconds` 包含重叠区。工作流在编码前裁掉重叠帧，拼接时不应重复裁剪。`compare` 只从本次生成的第一条续拍。
- 站内自建 H3 官方版和 PRISM 版支持 3、5、6、7、9、10 秒。时长包含续拍重叠区。按 24 fps 对齐到 `17k+5` 帧后，6 秒和 9 秒续拍分别新增 119 帧和 187 帧。参考端点最多收九张图和三段独立音频，支持只传声音。可选的 `h3ReferenceRegions` 按最终图序传入，每项为校正 EXIF 后的像素坐标 `[x,y,width,height]` 或 `null`，包括角色卡追加的图。服务端检查数量和图像边界。
- [卡片总线](../../src/features/cards/services/card-bus-video.service.ts) 按 `characterCardIds` 读取当前用户未删除角色和音色。先排本镜手动 `audioUrls`，按 URL 匹配 `audioBindings[].characterName`，再按角色顺序补默认样本。优先取音色卡的 `referenceAudioUrl`，其次取 `sampleAudioUrl`。只有服务商音色 ID 时不代调 TTS。外部样本按站内参考音频规则验证并转存。关闭原生声音或只做二采精修时不带音色。配方保存原文、音频归属和取景范围。
- 工作台和画布在自建 H3 提示词中用 `@角色名` 引用角色。动作和台词分行，按发言顺序写 `@女工（画外）：谢谢`、`@厄什栗（画内）：还有几个人没出来？`。[对白处理](../../src/lib/h3-dialogue.ts) 也识别 `(off-screen)`、`(on-screen)` 和 `（画面外）`、`（画面内）`。全程只有画外台词的角色不自动带图。手动挂图仍会发送。画外发声要求可见角色闭口，画内只让当句角色开口。以上为生成提示，无法逐帧锁定嘴部。
- `single` 和 `compare` 探针支持 `--ref-audio` 传入一段独立参考音频。站内执行 Worker 把样本按序写入 `ref_audio_files`，提示词用 `<Audio 1>` 等编号。Python 构图器通过 `LoadAudio` 连接 [MiniMaxH3ReferenceToVideo](https://github.com/Comfy-Org/ComfyUI/blob/cab5f4e13b83c58482cd514afb22ca925e117638/comfy_extras/nodes_minimax_h3.py#L236-L350) 的 `ref_audios`。若在 Python 工作流中同时提供参考视频原声，音频编号先计视频原声。独立参考保留续拍的父片音频上下文。

### H3 Max Turbo（verified 2026-10-01）

- fal 专属变体，使用 `minimax/h3-max-turbo/text-to-video` 与 `minimax/h3-max-turbo/image-to-video`；不推定 MiniMax 原生 API 存在同名 ID，不替换已有 H3 2K 路径或视频默认值。
- 时长为 5–15 秒整数，分辨率 `480P` / `768P` / `1080P`，1080P 从原生 768P 细化。提示词最多 50,000 字符；支持 seed。发送 `prompt_expansion_mode: "balanced"`，不增加独立 UI 参数。
- 文生沿用工作台现有 16:9 / 9:16 / 1:1 / 4:3 / 3:4 五档，官方额外支持的 21:9 本轮未开放；图生发送 `image_url`、可选 `end_image_url`，画幅跟随首图。音频由模型生成，不发送 `generate_audio` 或负面提示词；不将音轨替换接口冒充音频参考生成。
- 工作台与画布默认 768p；图生尺寸记录按已下载首帧的 EXIF 校正比例与清晰度估算，不沿用旧文生比例，也不冒称已读取最终视频编码尺寸。全局异常请求护栏提升至 50,000 字符，其他模型仍执行各自声明的提示词上限。
- 复用 fal queue → Execution Worker → 归档与失败处理。按 9/30 促销结束后的 $0.025 / $0.04 / $0.08 每秒显示分辨率费用，不将官方推理基准当作端到端延迟承诺。
- 官方依据：[文生](https://fal.ai/models/minimax/h3-max-turbo/text-to-video/api)、[图生](https://fal.ai/models/minimax/h3-max-turbo/image-to-video/api)。

## 错误信息机制（全链路）

```text
adapter / Worker 抛错
  → src/lib/errors.ts 错误类层次（GenerationError 基类：ProviderError / RateLimitError /
    AuthError / SafetyFilterError…，各类自带 SCREAMING_SNAKE errorCode + httpStatus + i18nKey）
  → src/lib/api-route-factory.ts handleRouteError() 统一序列化为
    { success:false, error, errorCode, i18nKey }
    （GenerationError 直接 toJSON；legacy GenerateImageServiceError 才现场调
     getGenerationErrorI18nKey(message) 补 i18nKey；未知错误收敛为 INTERNAL_ERROR 500，
     仅"临时上游故障"白名单以 PROVIDER_TRANSIENT 原文透出、故意不带 i18nKey）
  → 异步失败路径（轮询/回调）由 generation-failure-response.service.ts 组装同形 payload
    （normalizeErrorCode + parseGenerationErrorCode 归一到 17 个小写标准码 + i18nKey）
  → 客户端 src/lib/api-error-message.ts：i18nKey 优先 → errorCode/message 归一到 17 码
    → Errors.generation.{code} 三语文案 → 原文兜底
```

注意：17 个小写标准码是**客户端分类字典**；服务端错误类用 SCREAMING_SNAKE 码（PROVIDER_TIMEOUT、RATE_LIMIT_EXCEEDED…），两套由 `normalizeErrorCode()` 的 BACKEND_ERROR_CODE_MAP 桥接。

**标准错误码（21）**：provider_timeout（仅服务商自己报超时）· generation_wait_limit（我们的 worker 等满预算先停手，服务商可能仍在跑 / 已计费）· account_queue_timeout（同账号排队没轮到，未发给服务商、未扣费）· runner_start_timeout / runner_run_timeout（Runner 窗口用完已撤掉：一直没开始 / 开始了但太久，不会有迟到结果）· provider_rate_limit · provider_overloaded · invalid_api_key · content_filtered · model_unavailable · provider_no_output · callback_timeout · storage_upload_failed · provider_insufficient_balance · insufficient_credits · unsupported_reference_image_format · reference_image_too_large · reference_image_unreachable · reference_image_limit_exceeded · invalid_reference_image_dimensions · unknown。

- **参考图错误分类**：`REFERENCE_IMAGE_ERROR_PATTERNS` 五类正则（格式 / 过大 / 不可达 / 数量超限 / 尺寸不合）扫 provider 原始 message；`PROVIDER_REFERENCE_FORMAT_GUIDANCE` 按 provider 给用户格式指引，共 4 条（OpenAI=JPEG/PNG/WebP · Gemini=+HEIC/HEIF · fal=+GIF 且 URL 须直接可达 · VolcEngine/Seedream=常见格式且 URL 须直接可达）。
- **新接 provider 的义务**：把该 provider 的错误码/message 特征映射进标准码表 + i18n 三语文案；**raw provider error 不许直达用户**。

## 原生 vs 聚合（调研指针）

各模型走 **厂商原生 API** 还是 **fal/Replicate 等合法聚合**、以及「中转是否有更好原生」的取舍结论出自《模型接入原生与中转调研-2026-07》（调研文档已随任务包清理，git 历史可取）；原则 = 官方直连优先（owner 拍板）。

本文件仍以契约与错误处理为权威；路由类型以 `AI_PROVIDER_ENDPOINTS` 为准。

### 新模型接入的默认路由策略（2026-07-31 从调研升格为规则）

| 情形                                            | 默认走                        | 说明                                                                   |
| ----------------------------------------------- | ----------------------------- | ---------------------------------------------------------------------- |
| 厂商有官方 HTTP API **且**可 BYOK               | **原生**（A 类）              | OpenAI / Gemini / Ark / NovelAI / Fish / ElevenLabs / Hyper3D 都是这条 |
| 只有聚合能买 / 要 day-0 上线 / 冷启动想让平台扛 | **fal（或现有双轨）**（B 类） | Kling / Happy Horse / Hunyuan3D 现状；**合法聚合，不是灰色反代**       |
| 社区 checkpoint + LoRA 配方要忠实还原           | **Runner**（C 类）            | 自托管；「更好」是扩 workflow/checkpoint，不是换 fal 假装社区底模      |
| 未授权转发官方 key/账号的「中转站」             | **禁止**                      | ToS、稳定性、封号、无法 BYOK 审计                                      |

推论（避免反复重开这个话题）：

- ~~**不要**为「去掉中转」再造第三条字节通道——fal + 火山 Ark 双轨够了~~ **本条已被现实推翻（2026-08-24 记录）**：BytePlus（字节国际线）adapter 已于 2026-08-12 前后接入 registry 并在生产跑着，Seedance 2.5 现为 **fal / 火山 / BytePlus 三轨**（三轨定位见上方速览表；BytePlus 是海外正解，不是 fal 的替身）。当时反对的理由（多一个 adapter 的运维面）被三站 key 互不通用、海外线需独立通道的事实压过。保留原句划掉而非删除，防止下一轮有人按旧结论把 BytePlus 当「违规第三通道」提退役。
- **不要**为「全部原生」拆散统一的 fal 队列与 credit 抽象——代价是更多 adapter 与运维面。
- FLUX 走 fal 是合理默认；仅当 BFL 官方有明确价差或合规需求才开 `bfl` adapter spike。
- Kling 换原生 = **新 provider 工程**（区域/资质/API 形态都不同），不是改 endpoint 字符串。

## 逐 provider 现状速览

- **字节模型 2026-11-11 收成一个渠道**（owner 定，设计 [bytedance-channel](../design/bytedance-channel.md)）：fal 的 Seedream 5.0 Pro / Lite 与 Seedance 2.0 / 2.0 Fast / 2.5（含 reference）8 条进 `RETIRED_MODEL_IDS`，字节只走官方火山 / BytePlus。设置里只有一种「字节 key」，保存时按 `BYTEDANCE_ARK_ADAPTERS` 顺序打各站 `/models` 认站，内部仍存两种 adapter；两站都有 key 时 `UserApiKey.isDefault` 标默认（`pickDefaultApiKey`：标过的 › 最新）。目录在 `withProviderKeyCoverage` 里折两站（`foldBytedanceStations`）：同款（`X_VOLCENGINE` ↔ `X_BYTEPLUS`）只留默认站那条，单站型号照留；旧站 optionId 由 `findOptionById` / `findOptionByModelId` 落到同款。Seedream 路由权重与 bestFor 平移到两站 Pro / Lite。Worker 里 fal Seedance 的请求构造未删（不再有新请求走到）。

- **图片生成只留 GPT / Gemini / Seedream 三家（owner 2026-11-13）**：Recraft V4 Pro 进 `RETIRED_MODEL_IDS`（海报工作流推荐随之去掉）；Ideogram 4.5 改成 `imageKind: edit` + `requiresReferenceImage`——退出生成选择器，但精准编辑 / 局部重绘 / 物体替换仍走它，所以没进退役名单。NovelAI 与 LoRA Runner 是专门用途线，不在此列。fal 自此没有在架的图片生成型号。
- **FLUX 整条线 2026-11-02 下架**（owner：效果一般）：FLUX.2 Pro / Pro Edit / Flash、Kontext Max 进 `RETIRED_MODEL_IDS`，条目留着让旧作品能解析；3D 多视角默认改 GPT Image（现为 2.6 Flare）；商品 / 写实不再指定专门模型（owner 11-02：不要 Seedream 自动推荐）。画布编辑入口里的 FLUX 端点（`flux-pro/v1/fill` 局部重绘、物体替换的 kontext / flux-2-pro edit 执行 id）属编辑工具，没动。

| adapter           | 用途                                                                         | 错误/接入特点（已核验口径）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ----------------- | ---------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| openai            | 图（gpt-image-2.5 / 2.6 Flare / Sunburst）                                   | 参考图仅 JPEG/PNG/WebP；Worker 已迁移；adapter 无视频路径（Sora 仅存在于 types.ts fetchHeaders 契约注释，目录中无 Sora 模型）                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| gemini            | 图像（generateContent）+ Omni 1.1 视频（Interactions）                       | 视频已接 Worker：文字/参考图 → Files 轮询 → 带 key 下载 → R2；REST 从 steps 提取视频 URI，固定 Google 文件来源。应用与 Worker 须一同发布，真实生成未验证。                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| fal               | 图/视频/3D 最大聚合通道（queue submit/poll）                                 | 参考图 URL 必须直接可达；**部分视频 schema 未逐字段核验**（改前查模型页）；Worker 已迁移（图+视频+3D）。`fal.adapter.ts` 的 `submitModel3DToQueue`/`checkModel3DQueueStatus` 内联实现已整删（2026-08-25）——3D 提交侧对 FAL/Hyper3D Rodin 无条件短路进 Worker，legacy 内联任务早被 execution-sweeper 清空，`generate-3d.service.ts` 同步删掉了 PR3-α 的 mesh-first 分阶段调用                                                                                                                                                                                                                          |
| replicate         | 图（FLUX/SDXL LoRA 字段）                                                    | 结果下载需 bearer；Worker 已迁移                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| novelai           | 图（nai-diffusion-5 / 5-full-medium / 4.5）                                  | **BYOK-only**（无平台 key）。返回 ZIP 需解包；V5 payload 是 `params_version: 4` 且不发 `skip_cfg_above_sigma`；Worker 已迁移（t2i + 单图 img2img + **V5 遮罩重绘**）。2026-11-26 新增 V5 Full Medium Effort（`nai-diffusion-5-full-medium`，锁死 14 步 / Euler A / CFG Rescale 0 / Heavy UC，忽略自定义负面）。V5 发布当天无 Director / Vibe Transfer。**V4/4.5 多图 Director 模式随 src 死链删除，实现只存于 git 历史（worker 从未实现过它），能力已收 `maxReferenceImages:1`（`d2c664bd`）**。2026-09-20（进度表 26）补三颗控件 + inpaint，见下方「NovelAI V5 专属控件」节                          |
| pixai             | 暂时下架（Tsubaki.2 / Haruka v2 / Hoshino v2）                               | **BYOK-only**，A 类原生，**仅文生图**（无 i2i / 参考图 / 编辑 / 视频，能力表如实写 `maxReferenceImages: 0`）。队列型：`POST /v2/image/create` → `GET /v1/task/{id}` 轮询（⚠ 官方下限 1.5s/次；状态 waiting/running/completed/failed/cancelled）。**图不永久保留**——worker 拿到 `outputs.mediaUrls[0]` 立刻下载进 R2，⛔ 不存 PixAI 的临时 URL。账号级并发闸：同时最多 10 个 `waiting` 任务（running 不计），429 时给出这句话而不是「key 无效」。`batchSize` 官方收 1\|4，本仓只发 **1**（worker 图片结果契约是单张）；比例逐字透传（本仓 5 种是官方 11 种的子集）。**价目未核实**——见下方「未核实项」 |
| volcengine        | 图/视频国内直连（Ark，`ark.cn-beijing.volces.com/api/v3`）                   | 官方文档页需 JS 渲染，字段级改动去控制台 API Explorer / SDK 例子核；Worker 已迁移（图）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| byteplus          | 图/视频国际线（BytePlus ModelArk，`ark.ap-southeast.bytepluses.com/api/v3`） | 与 volcengine **同一份实现**（`byteplusAdapter = { ...volcengineAdapter, adapterType: BYTEPLUS }`），只换 adapterType / baseUrl / key 槽；账号与 key **与国内 Ark 不通用**。有平台 key（`BYTEPLUS_API_KEY`）。Worker 侧共用 `models/volcengine/video-request-builder.ts`（`isVolcEngineProviderId` 同时认 `byteplus`）                                                                                                                                                                                                                                                                                |
| minimax           | 视频（MiniMax-H3，国际站 `api.minimax.io/v2`）                               | 队列型 submit → poll；`generateImage()` 直接抛 400（**video only**）。轮询的 `status` 故意用 string 不用 `z.enum`——未文档化的中间态按「仍在排队」处理，不炸掉在飞的 poll。参考图/视频/音频上限 9 / 3 / 3 且总数 ≤12（超任一条 provider 返 400，发送前 clamp）。有平台 key（`MINIMAX_API_KEY`）；Worker 侧 `models/minimax/video-request-builder.ts`                                                                                                                                                                                                                                                   |
| minimax_cn        | 同上，国内站 `api.minimaxi.com/v2`（域名多一个 `i`）                         | 与 `minimax` 是同一份实现的两个 adapterType 标签；两站账号独立、**key 不可互换**，key 存储按 adapterType 分槽所以不能合成一个 config flag。平台 key 走 `MINIMAX_CN_API_KEY`                                                                                                                                                                                                                                                                                                                                                                                                                           |
| huggingface       | 图（Inference Providers）                                                    | 二进制响应；Worker 已迁移                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| fish_audio        | 音频 TTS（`s2.1-pro` / `s2.1-pro-free` / `drama-3`）                         | Owner 2026-09-06 选择双档，2026-10-23 加 Drama 3（$50 / 百万字节，11-12 前促销 $10）；均为 BYOK-only。付费档 $15 / 百万 UTF-8 字节，免费档 $0（Fair Use）。目录 ID 分别为 `fish-audio-s2-pro` / `fish-audio-s2-pro-free` / `fish-audio-drama-3`（同一 `/v1/tts`，只差 `model` 头）；单人、多人对话和音色卡沿用同一 API。                                                                                                                                                                                                                                                                              |
| elevenlabs        | 音频 SFX + **Music**（`eleven_text_to_sound_v3` / `music_v2_5`）             | 2026-06 后新增 adapter；同样**无 getSystemApiKey 平台 key 映射**（BYOK-only）。2026-11-26 SFX 升级至 `eleven_text_to_sound_v3` 并显式发送 `model_id`。⚠ 语音 `eleven_v3` 已 `available: false`（价高退役），别按「EL 是 TTS 供应商」排期                                                                                                                                                                                                                                                                                                                                                              |
| runner            | 图（Comfy Runner / Modal 上自托管 ComfyUI）                                  | **无 BYOK 槽**（`ADAPTER_KEY_HINTS` 写 `n/a (platform-managed)`，`AI_ADAPTER_TYPE_OPTIONS` 故意不含它）；无 key（Worker 持 Modal token）+ 月度限额。adapter 侧 `generateImage()` 只是契约占位，真实 submit/poll 在 Worker——细节见上方「Adapter 架构」与「Runner recipe contract」                                                                                                                                                                                                                                                                                                                     |
| （hyper3d_rodin） | 3D，不进 registry                                                            | Worker 直发                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| （deepseek）      | 文本 planner/助手                                                            | 不是 media adapter                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| （runway）        | 曾经的视频（gen4.5）                                                         | **2026-08-24 整删**（死执行链清理）：`runway.adapter.ts` 文件+registry 条目已删，`AI_ADAPTER_TYPE_OPTIONS`/`ADAPTER_CAPABILITIES` 等类型层记录按「退役≠删除」保留但已不可被新选中——目录从未有过一个 Runway 模型，`ACTIVE_API_KEY_ADAPTER_OPTIONS` 早已自动排除它                                                                                                                                                                                                                                                                                                                                      |

### OpenAI 图像参考传输（2026-09-26）

- 带参考图的生成使用 `/images/edits`，Worker 按输入顺序从自有 R2 读取原始字节并流式编码为 multipart `image[]`，不让 OpenAI 下载 CDN URL，也不压缩或删减参考图；外部参考仍由提交服务先归档。无参考图的 `/images/generations` 保持 JSON。
- 每张参考读取限时 30 秒；沿用单图 50 MB 输入限制，同时检查对象大小与实际流字节。读取失败会取消当前流及 provider 请求，保留参考序号与具体错误码，不原样重试输入错误；错误不包含参考 URL。上传中断前可能已经连接 provider。
- 官方依据：[OpenAI 多图编辑](https://developers.openai.com/api/docs/guides/image-generation)、[Cloudflare Request](https://developers.cloudflare.com/workers/runtime-apis/request/) 与 [Streams](https://developers.cloudflare.com/workers/runtime-apis/streams/)。

### fal · Kling O3 video-to-video/edit（2026-10-01 更新）

`fal-ai/kling-video/o3/{standard,pro,4k}/video-to-video/edit` 三条端点已进目录
（`KLING_O3_STANDARD_V2V_EDIT` / `KLING_O3_PRO_V2V_EDIT` / `KLING_O3_4K_V2V_EDIT`）。它们是**编辑**端点，
不是 O3 Pro 那条生成线的第三个 mode：输入必须带一段参考视频，产出是被改写的同一段
镜头。

- worker builder `buildKlingO3VideoEdit`（`workers/execution/src/providers/fal/video-request-builders.ts`）：
  body = `{ prompt, video_url, image_urls?, keep_audio? }`，其余字段 schema 里不存在
- 输入视频复用既有的 `videoUrls` 通道（不新造字段），只取第一条；prompt 若未出现
  `@VideoN` 自动前置 `Edit @Video1: `
- 发送契约 `referenceMode: 'video-edit'`，参数旋钮全 false；校验层与请求 Zod
  schema 都把参考视频列为必填
- 字段、限制与价格逐条见 model-catalog.md「视频」节
- 4K 为独立编辑条目与端点，输出固定 4K；standard/pro 保持跟随源片尺寸。4K 参考价 $0.42/s，生成端 4K 的路由规则见 [当前视频更新](model-catalog.md#当前视频更新2026-10-01)。
- ⚠ **未接 UI**，动作按钮在设计阶段 D4 之后另派；也**未做真实付费生成**

## 未决项（继承自 2026-06 核验，仍未解决）

- `UserApiKey` 未持久化 verificationStatus / lastVerifiedAt；`verifyApiKey()` 只有瞬时探测结果。
- `deleteApiKey()` 硬删；目标软删/tombstone 未实现。
- fish_audio / elevenlabs / rodin 无平台 key 映射（`getSystemApiKey()` 无对应 case；fish_audio 仅有 voice library 专用 key）。
- `ModelOption.cost` 是平台额度单位，**不是** provider 计费真值。
- LLM text 路由 fallback（用户 BYOK 优先 → 平台 Gemini）在扩画布 planner/助手用量前需复核。

## Runner recipe contract (2026-07-14)

- `AdvancedParams` uses `runnerSeed` as a decimal string so ComfyUI uint64 seeds are not rounded by JavaScript. The fork validates and converts it to a Python integer immediately before the official handler.
- Civitai sampler labels are normalized into explicit allowlisted `runnerSampler` / `runnerScheduler` values; the Worker validates both again. Exact `runnerWidth` / `runnerHeight` use source `meta.Size`, with Anima constrained to 512–1536 per side and multiples of 8.
- The LoRA workbench base selector has two Anima meanings: source checkpoint auto mode forwards the applied recipe's checkpoint; fixed Anima Base v1.0 ignores that override. SDXL Anima Pencil remains a separate incompatible family.
- The Runner accepts an empty LoRA list. Pure Anima Base generation therefore uses `UNETLoader → ModelSamplingAuraFlow` directly, without creating `LoraLoaderModelOnly` nodes.
- Optional `runnerUpscaler = 4x-AnimeSharp` adds `UpscaleModelLoader → ImageUpscaleWithModel` after VAE decode. The fork accepts only the pinned `Kim2091/AnimeSharp` file and verifies SHA-256 before caching it under `models/upscale_models/`.
- The runner fork keeps an 8GiB free-space reserve by evicting only managed dynamic `civitai-*`, `hf-*`, and `civitai-ckpt-*` files in LRU order. Unknown/manual/preloaded files are never eviction candidates. It persists a physical snapshot to `/runpod-volume/pixelvault-cache-manifest.json` and secret-free append-only events to `/runpod-volume/pixelvault-download-history.jsonl`.

## Hugging Face LoRA discovery (2026-07-14)

- `/api/lora-assets/huggingface` is a public **image-generation LoRA adapter** discovery endpoint, not a base-model catalog. The default feed spans all recognized image families; language-model, audio, video, ControlNet, IP-Adapter, T2I-Adapter, private, and gated repositories are excluded before import.
- Pagination follows Hugging Face's `Link: rel=next` cursor instead of slicing a fixed first result set. The UI exposes All / Anima / Illustrious / Pony / SDXL / Flux / SD 1.5 / Qwen Image / Z-Image / Other family filters and retains the cursor for back/forward navigation.
- Anima uses the Hub's exact `base_model:adapter:circlestone-labs/Anima` relation and also pins `circlestone-labs/Anima-Official-LoRAs`, whose card lacks a normal `lora` tag. Missing trigger metadata remains empty; repository names are never invented as trigger words.
- A repository may contain weights for several architectures. File-name metadata is used to refine the family per SafeTensors file; a family-filtered page exposes only matching files, and import persists the selected file's family instead of blindly reusing the repository-level family.
- Every accepted repository must expose a concrete SafeTensors file with a verified size. Files larger than 2 GiB are excluded, removing the 4.18 GB (3.90 GiB) `LyliaEngine/anima_baseV10` checkpoint that is incorrectly tagged as `lora` while retaining adapter weights.
- The client bypasses stale browser HTTP responses so a server-side reclassification is reflected immediately. Imported families without a compatible ANTEI base can be stored in My Library but are not presented as locally generatable. Base models remain owned by the separate Runner/base catalog.

### RunPod volume inventory (historical, verified 2026-07-14 — RunPod retired 2026-10-21)

- Volume `rk3t3mb1ko`, datacenter `US-CA-2`: 22 objects, 50,572,049,990 bytes (~47.09 GiB) via RunPod S3 API.
- Anima runtime is complete: `models/unet/anima-base-v1.0.safetensors`, `models/clip/qwen_3_06b_base.safetensors`, and `models/vae/qwen_image_vae.safetensors`.
- No `models/upscale_models/` directory existed at the last S3 inspection. The local Worker/fork now has a hash-pinned 4x-AnimeSharp download/workflow path, but it is not live until deployment and the first requesting job.
- Cached Civitai LoRAs by official model-version metadata:

| Base        | Version IDs and models                                                                                                    |
| ----------- | ------------------------------------------------------------------------------------------------------------------------- |
| Illustrious | `1463317` Enchanting Eyes; `2212079` Hands Illu; `2819970` Nivora; `2889186` Feranmut Proxy; `2933454` Silver Wolf LV.999 |
| Anima       | `2946543` Aemeath; `2982337` Denia; `3026574` Little Aemeath; `3042035` Xinyuehu; `3116881` Phrolova                      |

- Dynamic checkpoints: `2940478` Nova Anime XL IL v19.0 (Illustrious, checkpoints); `3108589` Anima Turbo v1.0 (currently in `models/checkpoints/`, not the Anima UNET path); `3107122` MiaoMiao Harem Anima 1.4 (in `models/unet/`). Do not expose Turbo as a fixed Anima option until it is in the UNET path or fixed selections can self-fetch.

## Source of Truth

- `src/constants/{providers,config,generation-errors,provider-capabilities}.ts` · `src/constants/models/`
- `src/services/providers/`（registry / types / adapter 实现——**adapter 名册与个数一律以 `registry.ts` 的 `PROVIDER_ADAPTERS` 为准**）· `src/services/{api-key-resolver,apiKey}.service.ts` · `src/services/image/generate-image.service.ts` · `src/services/llm-text.service.ts`（入口）+ `src/services/llm/`（各家实现，见 `docs/design/llm.md`）
- `src/lib/{errors,api-error-message,platform-keys}.ts`
- HF LoRA discovery: `src/features/lora/services/huggingface-lora.service.ts` · `src/app/api/lora-assets/huggingface/route.ts` · `src/features/lora/hooks/use-huggingface-lora-library.ts` · `src/constants/lora.ts`
- 历史详版（含 worker 迁移逐条清单）：`git show cddc4384:docs/integrations/providers.md`

## Last Verified

- Date: 2026-08-24 · Method: `registry.ts` 的 `PROVIDER_ADAPTERS` 逐条清点——**实到 13 个**（此前本文件写的 14 / 11 / 10 都已过期；14→13 是同日晚些时候死执行链清理整删 `runway` 造成的）；byteplus / minimax / minimax_cn 三行的通道、key 槽与错误处理读 `volcengine.adapter.ts`、`minimax.adapter.ts`、`src/lib/platform-keys.ts`、`src/constants/{providers,config}.ts` 核验，Worker 落点对照 `workers/execution/src/providers/`。仅核 adapter 名册与这三条的接入形状，**payload 字段级未重验**。
- Date: 2026-07-14 · Method: official Hub cursor response plus live local API page 1/page 2 and Anima-family requests; focused service/hook/component tests verify modality filtering, file-size hydration, cursor continuity, family switching, exact file import, and overflow containment.

- Date: 2026-07-10 · Method: registry（**当时** 10 adapter，名册已被上面 2026-08-24 条目取代）/ types 契约 / 错误码表与参考图分类正则读源码核验；BYOK 六步与 worker 边界沿用 2026-06-03 审计口径（当时对照过官方文档）。
- **payload 字段级事实一律以改动当时的官方文档为准**——本文件不承诺字段级新鲜度。
- Date: 2026-10-07 · Method: 先搜再画。image-generation / google-search / generate-content / Nano Banana 2.1 与 3 Pro Image 型号页 / API 条款逐页读取；请求与读回形状由 worker 单测覆盖（`workers/execution/src/index.test.ts`），交付链路由 `submit-image` / `execution-callback` / `execution-sweeper` 单测覆盖。**真实 API 未联调**。
- Date: 2026-09-20 · Method: 进度表 26。NovelAI 的 [qualitytags](https://docs.novelai.net/en/image/qualitytags/) / [undesiredcontent](https://docs.novelai.net/en/image/undesiredcontent/) / [textrendering](https://docs.novelai.net/en/image/textrendering/) / [inpaint](https://docs.novelai.net/en/image/inpaint/) 四页与 PixAI 的 [createImage](https://platform.pixai.art/en/docs/api-v2/image/createImage) / [quick start](https://platform.pixai.art/en/docs/quick-start/first-api-call) / models 三页逐条读取；registry 名册按 `PROVIDER_ADAPTERS` 重新清点，**实到 14 个**。⚠ NovelAI `ucPreset` 的数字含义与 inpaint 模型名的完整清单在官方页上**没有**，前者按「不猜」处理（改发标签串），后者只收了本轮要用的两个。PixAI **价目未核实、真实 API 未联调**。

## NovelAI V5 character composition (verified 2026-09-14)

- Image 内按 V5 Full / Curated 展开角色控件，默认普通生成；不属于 LoRA 权重。应用参数为 `advancedParams.novelAiLayout`：`positioning` 是 auto/manual，`characters` 包含独立 prompt、negativePrompt 和 0–1 的 position.x/y，最多 22 人。非 V5 请求拒绝此配置；多模型生成只发给支持模型。
- Worker 将角色顺序映射到 `v4_prompt.caption.char_captions` 与 `v4_negative_prompt.caption.char_captions`，每项为 `char_caption` 与 `centers: [{x,y}]`。仅 manual 开启 `use_coords`，`use_order=true`；无角色保持空数组。生成快照、Image 草稿及图库复用传递此配置，图库仍需选择对应模型，长参数沿用 URL 回填存在长度局限。
- 依据：[官方多人文档](https://docs.novelai.net/en/image/multiplecharacters/)、[V5 模型文档](https://docs.novelai.net/en/image/models/)。公开 Swagger 不含完整 V5 字段；映射补核官方 image 页所载 `2952-0b37f4043b37a3af.js` 客户端 serializer。客户端是实现证据，不是稳定 API 承诺。
- V5 支持自然语言；文字使用末尾 `Text:`，质量标签中的 `no text` 需要协调。现有增强器只输出 NovelAI 标签的规则尚待修正。透明背景属于提示词标签，不沿用 OpenAI `background` 字段。文字页和模型页对 Full 750 / Curated 374 的单位分别写 characters / tokens——**2026-09-20 起这两个数只作前端护栏**（计数器 + 明显越界时拒），⛔ 仍不当成 provider 的精确契约。
- [Precise Reference 文档](https://docs.novelai.net/en/image/precisereference/)当前针对 V4.5；[V5 发布公告](https://journal.novelai.net/image-generation-novelai-diffusion-v5-is-here-c2df7c6b8d2d/)中的 Vibe / Precise / Curated inpaint 发布状态不能替代当前 V5 支持证据。**Full inpaint 与质量标签 / UC 预设 / `Text:` 三颗控件已于 2026-09-20 接入（下一节）**；透明背景标签与助手角色结构仍未接入。

## NovelAI V5 专属控件与遮罩重绘（verified 2026-09-20，进度表 26）

三颗控件全部走第 11 项的**能力表派生**，⛔ UI 里没有模型名分支：

| 控件             | 能力键          | 官方口径                                                                                                                                                                                               | 发给 provider 的形状                                                                                                                                                                                                         |
| ---------------- | --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 质量标签         | `qualityToggle` | [qualitytags](https://docs.novelai.net/en/image/qualitytags/)：V5 Full 与 Curated 同串，Light = `, very aesthetic, amazing quality, no text`，Standard = `, very aesthetic, masterpiece, no text`      | ⚠ **不是 API 字段**，是追加到 prompt 末尾的标签串。payload 里的 `qualityToggle` 保持 `false`（与 NAI 网页端同做法）。**缺省档 `standard`（2026-11-17 起对齐官方网页端，之前是 off）**；框底下明示并可就地关，见文末 11-17 节 |
| UC 预设          | `ucPreset`      | [undesiredcontent](https://docs.novelai.net/en/image/undesiredcontent/)：Heavy / Light / Furry Focus / Human Focus / None，各自一串 UC 标签；**V4.5 Curated 没有 Furry Focus**；缺省 Heavy（11-17 起） | ⚠ 同样按标签串拼 —— 作为**前缀**接在用户自己的 UC 前面。payload 里那个数字 `ucPreset` 原样保持（V4/V5 发 4、V3 发 3，都是 None）：⛔ **数字档在各代之间的含义没有官方口径，社区 SDK 互相矛盾，不猜**                         |
| `Text:` 文字渲染 | `textRendering` | [textrendering](https://docs.novelai.net/en/image/textrendering/)：放 prompt **最末**，V5 支持 EN/JA/ZH                                                                                                | `prompt` → 质量标签 → `, Text: …`（所以质量标签先拼）。上限 Full 750 / Curated 374 只作护栏，见上一节的单位说明                                                                                                              |

- `Text:` 与 Light 质量标签仅限 V5；V4.5 也支持标准质量标签（2026-09-21 补核，见下节）。`ucPreset` 挂在 adapter 默认。服务端按逐模型能力声明校验，不支持的值返回 400。
- **遮罩重绘（inpaint）**：NovelAI 的 infill 是**换模型 + 换 action**，不是加参数。`model` 换成 `nai-diffusion-5-full-inpainting`，`action` 换成 `infill`，`mask` 是与底图同规格的黑白 PNG（白 = 重画），并发 `add_original_image: true`。**V5 Curated 没有自己的 inpaint 模型，回落 `nai-diffusion-4-5-curated-inpainting`**（2026-10-23 按网页端改正，之前误配成 4-5-full）；V4.5 Full / Curated 各走自己的 `-inpainting`——界面上说出这句话（`StudioInpaintMaskChip`），⛔ 不让用户以为重绘还跑在 Curated 上。
- 遮罩传输：客户端画布导出的是 data URL，`submit-image.service` 在建 job 之前把它换成 R2 的 http URL，之后才进 DB 与 worker（worker 解不了 `data:`，而 DB 里也不该躺几十 KB 的 base64）。前置校验：恰好 1 张参考图，且模型在能力表里声明了 `inpaint`。
- 画板复用编辑域那块 `StudioInpaintEditor`（画笔 / 拉框 / 橡皮 / 撤销 / 清空，导出与源图**逐像素同尺寸**的黑白 PNG），生成工作台把它那条重绘指令关掉 —— 那一枪的提示词就是工作台里那条。⛔ 没做羽化 / 反选 / 图层。

## NovelAI 官方标签建议（verified 2026-09-21）

- Source：[官方 Swagger](https://image.novelai.net/docs/doc.json) 的 `GET /ai/generate-image/suggest-tags`。参数 `model`、`prompt` 必填；`lang` 支持 `en` / `jp`，默认 `en`。文档声明 Bearer API key；本仓服务端使用用户自己的 NovelAI key，不把密钥交给浏览器，不走平台线路。
- Method：读取公开契约并对官方端点实际查询 `model=nai-diffusion-5-curated&prompt=denia&lang=en`；本地标签台通过已登录用户的服务端代理再次验收。实际响应是 `{tags: [{tag, count, confidence}, ...]}`（Swagger 的 `tags` schema 漏标了数组）；两条 Denia 候选分别为 `denia (breakdown) (wuthering waves)` / `denia (wuthering waves)`，当次均为 `count=10000, confidence=0`。不将这些数值解释为训练样本数、角色准确率或效果保证。
- 桌面与手机的正负标签栏、角色标签编辑共用官方补全。支持现有 V4.5 / V5 的 Full / Curated；多选时查询首个已选 NAI 型号并明确显示型号。保留官方顺序与标签拼写，不混入本地热度圆点。其余模型继续使用本地词库。
- 输入至少 2 字符、最多 200 字符，250ms 防抖；换词、换模型或失焦时取消旧请求并隐藏旧结果。无 key、上游失败、空结果均有明确状态，仍可手动输入；不悄悄改用本地推荐，不自动重试限流。查询不发生成请求、不扣本站生成额度。
- Denia：官网与本站固定 seed 对照均生成错误的棕色短发角色；接入补全只解决标签查询，尚未解决角色外观准确性。未追加付费出图。

## NovelAI 统一领域核与 V4.5/V5 多图精确参考（Slice 0 + Slice 1 · verified 2026-11-26）

- **核验来源与方法**：2026-11-26 直接读取 `https://novelai.net/image` 线上前端包模块 `39706` / `425888` / `108295`（`22-cczt97ry1s.js`）、`67314` / `137319` / `702572`（`25cwtvjq3zt3k.js`）、`589161` / `134691`（`2s4lj3fycctfh.js`）、`09aajvaad_e63.js`、`3dms8oifrwsnc.js` 原文确认线格式与各型号能力矩阵（客户端实证，不靠猜测）。
- **单一真相表 `NOVELAI_GENERATION_CONTRACT`**（`src/constants/novelai.ts`）：统一声明五档在架模型（V4.5 Full / Curated、V5 Full / Full Medium / Curated）的角色上限与定位形态、画中文字上限、inpaint 映射与回落、Medium Effort 锁参以及精确参考契约（`kinds` / `strength` / `fidelity` / `supportsPreferSameOutfit` / `canCombineWithInpaint` / `supportsMultiCharacter` / `preprocessMode` / `maxCount: 16` / `wireVerified`）。UI、卡片总线、服务端校验、Execution Worker 与 `model-strengths` 同读此表。
- **底图轨与精确参考轨彻底解耦**：删除旧平铺字段 `novelAiReferenceMode`、`preciseReferenceStrength`、`preciseReferenceFidelity`（无兼容层）。`referenceImages[0]` 永远纯指画布底图（img2img / infill），精确参考迁入 `advancedParams.novelAi.preciseReferences[]`（`NovelAiSpecSchema`，`src/types/novelai.ts`，上限 16 张），支持多图叠加且可与底图 `img2img` 同时生效。
- **V4.5 vs V5 实证线格式差异**：
  - **V4.5 Full / Curated（`wireVerified: true`）**：`kinds: ['character', 'style', 'character&style']`；`strength` 0–1（步进 `0.05`）、`fidelity` 0–1（发送 `1 - fidelity`）；`charRefInpainting: true`（可叠加 `infill`）；`supportsMultiCharacter: false`；预处理走 3 档黑边 `contain` 分桶（`1024×1536` / `1536×1024` / `1472×1472`，最小线性比例差）；支持 Vibe Transfer（`vibetransfer: true`）。
  - **V5 Full / Curated（`wireVerified: true`）**：`kinds: ['character', 'style', 'character&style', 'outfit']`；`strength` 0–5（步进 `0.05`，原值直发 `director_reference_strength_values`）；无 fidelity 控件，**`director_reference_secondary_strength_values` 固定发 `0`（不省略）**；`director_reference_descriptions[].caption.base_caption` 精确映射：`outfit` → `"costume"`、`style` → `"style"`、`character`（Prefer same outfit 关/开）→ `"character"` / `"character_mainoutfit"`、`character&style`（Prefer same outfit 开/关）→ `"character&style"` / `"character&style_anyoutfit"`；**`charRefInpainting: false`（不与 `infill` 叠加）**；支持多角色叠加；预处理走官方 **97 档约 1MP 分桶 + `cover` 缩放居中裁切**（最小对数比例差，无黑边）；⚠ **V5 线上客户端 `vibetransfer: false`（暂不支持 Vibe Transfer）**。
  - **V5 Full Medium（`preciseReference: null`）**：官方客户端明确禁用 Medium 精确参考（挂精确参考会强制切回 High Effort `nai-diffusion-5-full`），故本仓在中档上不开放精确参考。
- **预处理与角色卡总线**：`uploadNovelAiPreciseReferencesIfNeeded`（`src/services/image/generate-image.service.ts`）按目标型号走 V4.5 三档黑边或 V5 97 档 `cover+crop` 落 R2（已在自有 R2 且命中目标桶的无转向 PNG 直接复用），作品快照与重混只存稳定 R2 URL；`compileImageOutlet`（`src/lib/card-bus-compile.ts`）直接将角色卡槽按 `role`（`identity`/`faceCloseup` → `character`、`costume` → `outfit`、`style` → `style`）编入独立精确参考轨（自动模式每人仅取首张主图防静默烧 Anlas，显式挑图逐槽映射）。
- 状态：Slice 0 线格式实证与 Slice 1 V4.5/V5 双代际内核、分桶预处理、Worker 多图组装及单测/集成测试已全部就绪；**上线前需同步部署新版 Execution Worker**，真机付费出图验收待部署或本地实测进行。

## NovelAI 多人互动与台词实测（2026-10-07）

- Sources：[Multiple Characters](https://docs.novelai.net/en/image/multiplecharacters/)（`source#` / `target#` / `mutual#` 写在各自角色栏；整体写人数与场景，角色栏写 `girl` 不写 `1girl`；不摆位时按角色栏顺序站）、[Text Rendering](https://docs.novelai.net/en/image/textrendering/)（`Text:` 放整体最末、多段空一行；整体里补 `text, english text`；质量标签含 `no text`，字出不来时要关；V4 / V4.5 只认英文且 ≤118 字，V5 Curated ≤374、Full ≤750）、[V5 发布公告](https://journal.novelai.net/image-generation-novelai-diffusion-v5-is-here-c2df7c6b8d2d/)（网页端引号里的字会自动生成 `Text:` 段 —— 那是网页端行为，API 要自己拼；漫画页靠自然语言描述版式和 / 或摆角色）。
- Method：owner 授权 8 张付费生成，V5 Full · 1024×1024 · 23 步 · Euler a · CFG 7 · seed 20261007，两人（金发红裙 / 黑短发蓝外套），图在 owner 图库。整体里的称呼句与多段 `Text:` 界面单行输入写不出，那几张在已登录页面里直接 POST `/api/studio/generate`（同一会话、同一参数，只改被测项）。
- 结论：① 不摆位时**角色栏顺序 = 从左到右**（对调顺序后左右也对调，2/2）。② 台词在整体里**按位置称呼**（`The girl on the right says "…" and the girl on the left replies "…"` + 末尾 `Text:` 两段）3/3 落对人，包括说话顺序与左右相反、中文（自动竖排气泡）；**按长相称呼**（`The black-haired girl says…`）0/1，字只按 `Text:` 顺序从左往右排；`Text:` 写进各自角色栏 1/1 落对，但那张字序恰与左右一致、区分力弱。③ `source#headpat` / `target#headpat` 方向正确 1/1。④ 质量标签 Standard（含 `no text`）开着时两段短台词照样画出（1/1）；不写字时背景会冒乱码字母，`no text` 有用。⑤ 官方联想（suggest-tags，免费）认识 `english text`、`chinese text`、`korean text`、`speech bubble`，没有 `japanese text`。
- 未验证：三人以上的位置称呼；漫画页同一人出现在多格（`v4_prompt.caption.char_captions[].centers` 是数组，能否放多点无官方说明）；样本量小，只当方向依据。标签台的翻译规则见 [图片工作台 · NAI 位置关系与台词](pages/studio-image-workbench.md#2026-10-07--nai-位置关系与台词c舞台预演owner-已确认)。

## NovelAI 请求体对齐网页端（2026-10-23）

- Source：[NAI Launcher](https://github.com/Aaalice233/Aaalice_NAI_Launcher) `lib/core/network/request_builders/nai_image_request_builder.dart` 与 `api_constants.dart`（照网页端逐字段复刻）。Method：读源码对字段，本地请求测试；未做同种子出图对比。
- 改动：所有模型 `params_version: 4`；预设改发 `ucPresetId`（none / heavy / light / humanFocus / furryFocus）+ `tag_hint_uc_preset`（0 / 2 / 3 / 4 / 5）与 `qualityPresetId` + `tag_hint_qt`（0 none · 1 standard · 3 light），⛔ 不再发数字 `ucPreset` / `qualityToggle`——标签串照旧由我们拼进 prompt / 负面；V4+ 发 `autoSmea: false`、不发 `sm` / `sm_dyn`；Euler A 配 karras 加 `deliberate_euler_ancestral_bug: false` + `prefer_brownian: true`；`image_format: 'png'`、`legacy_uc: false`、顶层 `use_new_shared_trial: true`；带底图 `extra_noise_seed = seed - 1`、img2img `color_correct: false`；重绘发 `inpaintImg2ImgStrength: 1`。
- 精确参考：`director_reference_secondary_strength_values` = **1 − 保真度**（之前原样发，滑块是反的）；描述带 `legacy_uc: false`；发 `normalize_reference_strength_multiple: true`。
- UC 预设文案逐代不同：V4.5 Full 的 light、V4.5 Curated 的 heavy / light / human 与 V5 不同，按模型取（`src/lib/novelai-compose.ts`）。
- V5 缺省 CFG 4、28 步（网页端；之前 7 / 23）。V4.5 仍是 5 / 28（网页端 23 步，未改）。
- 有意不同：重绘仍发 `add_original_image: true`（Launcher 在 infill 发 false，我们不在客户端合成，关掉会整张重画）。

## NovelAI 标签台对齐官方（2026-11-17）

- Sources：[Subscription](https://docs.novelai.net/en/subscription/)（Opus 免 Anlas = 单张 · ≤1024×1024 像素面积 · ≤28 步 · 不以别的图为底）、[FAQ](https://docs.novelai.net/en/faq/)（V5 在 Opus 下计入用量条）、[Precise Reference](https://docs.novelai.net/en/image/precisereference/)（每张 +5 Anlas）、[Quality Tags](https://docs.novelai.net/en/image/qualitytags/)、[Undesired Content](https://docs.novelai.net/en/image/undesiredcontent/)、[Strength & Noise](https://docs.novelai.net/en/image/strengthnoise)、NAI Launcher `image_params.dart` / `anlas_calculator.dart`。Method：读文档 + 本地定向单测；**未做真实出图**。
- **Opus 免费提示**：`getNovelAiOpusCost`（`src/constants/novelai.ts`）三态：`free`（文生图且在上述三条内）/ `usageLimited`（同条件但含 V5：不扣 Anlas、计入用量条）/ `metered`（挂底图——图生图、重绘、精确参考——或超规格）。⚠ Launcher 的计算器把图生图算免费，与官方订阅页冲突，按官方页。官方无公开价目表，不给估算数，只写「按 Anlas 计」。
- **重绘强度**：NAI 的图生图滑块是独立能力键 `img2imgStrength`（界面「重绘强度」，0.01–0.99，缺省 0.7 = 网页端缺省），**原样**发 `parameters.strength`，越大改得越多。⛔ 不再复用跨家共用的 `referenceStrength`（越高越像原图、发送时 1 − x）——那套语义 fal / replicate / HF / runner 照旧。存量 NAI 草稿里的 `referenceStrength` 由 `pruneIncompatibleCapabilityValues` 丢弃，落回 0.7，不做迁移/兼容层。
- **预设缺省**：质量标签缺省 Standard、UC 缺省 Heavy（`NOVELAI_DEFAULT_QUALITY_PRESET` / `NOVELAI_DEFAULT_UC_PRESET`，UI chip 的 `options[0]` 与 worker 的 `resolveNovelAi*Preset` 同源）。worker 删掉了用户看不见的负面兜底 `lowres, bad anatomy, bad hands, missing fingers, extra digit`。标签台正面 / 负面框底下由 `StudioTagPresetNote` 明说「会加什么」并给一键关掉（off / none）。
- **V4.5 Curated 无 Furry Focus**：能力表 `NOVELAI_V45_CURATED_UC_PRESET_OPTIONS` 去掉 furry，UC 文案表也不再展开 V5 那张；存量 furry 被 prune 后落回 Heavy。Launcher 在 V4+ 另有 Anime / Furry 数据集模式，本仓未实现。
- **配方导入**：目标是 NovelAI 时 `applyImageRecipe` 剥掉配方里已拼好的质量标签串（末尾或 `Text:` 前）与 UC 预设串（开头），开关拨到同一档；NovelAI 原图认不出 = 当时关着 → off / none；别家配方认不出不碰开关。步数 / CFG 按目标模型能力表夹紧、采样器只收它认的档、尺寸合法时精确保留 `novelAiWidth / novelAiHeight` 并同步最近比例（832×1216 → 9:16）。

## NovelAI 分辨率设置（2026-11-19）

- **数据与校验**：`AdvancedParamsSchema` 新增成对可选字段 `novelAiWidth` / `novelAiHeight`（整数、64 的倍数、单边 64–2048、总像素 `≤ 3,145,728`；常量与解析集中在 `src/constants/novelai.ts`）。未填时退回 `NOVELAI_IMAGE_DIMENSIONS[aspectRatio]`；切到非 NovelAI 模型由 `pruneIncompatibleCapabilityValues` 自动丢弃；仅改 `aspectRatio` 时 `SET_ASPECT_RATIO` 清空旧像素对以防双源漂移。
- **预设与 UI**：工作台（`StudioSpecChip`）与画布图片节点（`ImageFrameChip` / `MobileNodeSheet`）共用 `NovelAiSpecBody`——四档分段条（Small / Normal / Large / Wallpaper，切档位保持当前横/竖/方方向）+ 方向按钮 + 常驻「宽 ⇄ 高」自定义输入与实时 Opus 计费提示（超 `1024×1024` 明示「按 Anlas 计」不弹确认）。
- **图生图 / 遮罩重绘 / Worker**：图生图缩放（`novelAiImg2ImgSize`）与 Worker 请求体（`workers/execution/src/providers/novelai/image.ts`）同读 `resolveNovelAiDimensions`；遮罩重绘（`inpaintMask`）由服务端读底图文件头宽高锁回原尺寸（UI 同步置灰锁定），防止底图、遮罩与 `parameters.width/height` 错位。⚠ 上线前需同步部署 Execution Worker；真实高分出图尚未联调。

## NovelAI V5 / V4.5 Vibe Transfer 实时核验（2026-11-27）

- Source / Method：浏览器直查 `https://novelai.net/image` 线上 UI 与客户端已加载 JS bundle（只读、零出图）。
- **V5 全系不支持 Vibe Transfer**：`nai-diffusion-5-full`、`nai-diffusion-5-full-medium`、`nai-diffusion-5-curated`（及 `-inpainting`）能力表均为 `vibetransfer: false, encodedVibes: false`，侧栏 `Reference Images` 仅显示 `Image2Image` 与 `Precise Reference`（不显示 Vibe 卡片）。
- **V4.5 支持且与精确参考 / 局部重绘互斥**：`nai-diffusion-4-5-full` / `curated` 为 `vibetransfer: true, encodedVibes: true`；但只要挂有 ≥1 张精确参考（`hasCharacterReferences`）或处于遮罩重绘（`isInpainting`），网页端即自动隐藏并跳过 Vibe Transfer。
- **编码接口与计费**：`POST /ai/encode-vibe`（默认 `multipart/form-data`，字段 `image` / 可选 `mask` / JSON `request: { image, information_extracted, mask, model }`，响应为 binary Blob 转 base64 存为 `.naiv4vibe` 编码串）；首次编码未命中缓存时 **2 Anlas**，启用超过 4 张 Vibe 时第 5 张起每张额外 **+2 Anlas**（乘分辨率/张数系数）。本仓暂未在 Worker 中接入 `/ai/encode-vibe`。

## PixAI 接入（2026-09-20 暂时下架；历史契约已核实）

Owner 决定暂时移除 PixAI 接入。三个模型标记 unavailable 并加入既有退役名单：模型选择器、可用目录与新增 key 配置入口不再出现 PixAI，旧 DB 配置不能重新启用它；服务端拒绝三个型号及以 PixAI key 指定的自定义型号的新生成。已有 key、作品、模型标签和运行记录不删除，已提交任务的 Worker 处理保留。本轮未提交的 style / LoRA 架、链接输入与相关扩展已撤回；下方是历史契约，不代表当前产品入口。

- 端点：`POST https://api.pixai.art/v2/image/create`（⚠ v2）→ `GET https://api.pixai.art/v1/task/{id}`（⚠ v1，两代不同）。鉴权 `Authorization: Bearer <key>`。
- 请求体：`modelVersionId`（必填）· `prompt`（必填）· `negativePrompt` · `aspectRatio`（11 档，默认 `1:1`）· `size`（`1k`\|`1.5k`）· `mode`（**仅 Tsubaki**：lite/standard/pro/ultra）· `style`（仅 Tsubaki）· `batchSize`（1\|4）· `seed` · `loras`（≤5）· `sampling`（SDXL 档的扩散旋钮）· `promptHelper` · `callbackUrl`。
- 三个型号与 `modelVersionId`：Tsubaki.2 `1983308862240288769`（DiT）· Haruka v2 `1861558740588989558`（SDXL）· Hoshino v2 `1954632828118619567`（SDXL）。⚠ **beta API，版本号随发布会变**——目录里的 `externalModelId` 就是这串数字。
- 能力表：历史 adapter 默认含 `negativePrompt` / `seed` / `pixaiSize`；`guidanceScale` / `steps` 逐模型挂在 SDXL 两条上（Tsubaki 是 DiT，收的是 `mode` / `style`，不收扩散旋钮）。`maxReferenceImages: 0` 是如实声明。
- 健康检查打一个必定不存在的 task id，判据是「**不是 401/403、不是 5xx**」——PixAI 没有公开的 `/me` 或余额端点，⛔ 别改成 `response.ok`（好 key 也会被判成不可用）。

### PixAI 契约补核（verified 2026-09-20，当前不继续接入）

官方来源：[REST v2 createImage](https://platform.pixai.art/en/docs/api-v2/image/createImage)、[LoRA 使用与架构兼容](https://docs.pixai.art/docs/lora/lora-usage)、[公开 API 文档索引](https://platform.pixai.art/llms.txt)、[官方 JS SDK 查询定义](https://github.com/pixai-art/pixai-client-js/blob/main/graphql/query.graphql)。Method：读取官方正文及页面交付的完整请求 schema；旧记录漏读了折叠的 `style.oneOf` 和 `loras.items.properties`。

- `mode`：仅 Tsubaki.2 / .3，lite / standard / pro / ultra；`size`：1k / 1.5k。已有声明随模型下架而退出当前产品入口。
- `style`：Tsubaki 专属，收 `{type:'preset',key:枚举}` 或 `{type:'custom',custom:字符串}`。官方 schema 列出 35 个预设；本轮实现已按 owner 指令撤回。
- `loras`：最多 5 项，每项 `{modelId:string,weight?:number,triggerWords?:string}`；权重 0–1、默认 1，不发 triggerWords 时用版本默认触发词。`modelId` 实际是 PixAI LoRA 版本 ID（版本页 URL 最后一段），不是本仓 LoRA 资产 ID 或文件 URL。当前公开 REST 文档未发布列举/搜索接口，旧 SDK 的 GraphQL 查询不等于 REST v2 列表接口。
- 兼容性：Tsubaki.2 使用专属 LoRA，Haruka / Hoshino 使用 SDXL LoRA；不能凭 ID 声称已经验证架构兼容。网页默认权重或会员挂载数不覆盖 REST schema。
- 保留的既有执行契约：batchSize 只发 1；未改 promptHelper、比例、费用或平台回落策略。官方 sampling 的步数字段为 `steps`，既有 Worker 写 `samplingSteps`，未改动且不宣称联调通过。
- 未核实 API credits 价目与换算；未做真实付费生成。本轮取消接入不作已完成 PixAI 联调的记录。

## 图片专属能力核验（2026-09-18，进度表 61）

第 11 项把工作台「专属 chip 行」改成只从 `provider-capabilities.ts` 派生后，设计画板上四家模型的 9 颗专属 chip 逐颗对照一手 schema（OpenAI `/images/edits` 参考、Google image-generation 文档、fal OpenAPI、火山 Ark 图片生成 API）：

- **OpenAI**：`input_fidelity: "high" | "low"` 已接（能力键 `inputFidelity`，`select`，只在 `/v1/images/edits` 即带参考图时发）。**gpt-image-2.5 专属**——gpt-image-2 官方要求省略该参数（始终高保真处理输入）。
- **OpenAI `complexity`（2026-11-05）**：`low | medium | high`，**gpt-image-2.6 专属**，generations 与 edits 都收，缺省 high。能力表只在两条 2.6 override 声明 `complexityOptions`（`high` 排第一 → chip 缺省不发）；服务端值域校验让 2 / 2.5 上的任何值 400 在派发前；Worker 读 `advancedParams.complexity` 原样写进 JSON / multipart；改图走 `image-edit.service` 同样校验。⚠ 该服务的拒绝文案别写成「Unsupported image …」——`generation-errors` 的格式错正则会把它翻成「请转换图片格式」。改图缺省代发 `low`（`OPENAI_GPT_IMAGE_EDIT_COMPLEXITY_DEFAULT`，只对声明了 `complexityOptions` 的型号）。
- **OpenAI `safety_identifier`（2026-11-05）**：`src/lib/openai-safety-identifier.ts` 用 `sha256("antei:" + 内部 DB user id)`（恒 64 字，官方上限 128）；只给能力表声明 `acceptsSafetyIdentifier` 的型号（2.5 / 2.6——官方指南只点名这两代，gpt-image-2 未验证故不发，免得整条线路 400）。生成：`submit-image.service` 写进 `providerInput.safetyIdentifier`，Worker 原样写成 `safety_identifier`（JSON 与 multipart 同一份 body）。改图：`image-edit.service` 的三个公开函数必填 `userId`，`editImageWithOpenAI` 自己算。⛔ 别发原始 id / 邮箱 / Clerk id。
- **OpenAI `moderation_details`（2026-11-05）**：错误体 `error.moderation_details.{moderation_stage: input|output|unknown, categories[]}`。生成路径由 `execution-callback.service` 的 `moderationNote()` 落成 `[moderation: <stage> · <categories>]` 前缀；改图路径是原样错误体进 `SafetyFilterError`。两边都过 `moderationStageOf()`（`generation-errors.ts`）→ `errors.provider.moderationBlockedInput / Output`；`unknown` 或没有阶段 = 原来的泛化文案。官方建议主文案保持泛化，⛔ categories 不给用户看（只进日志 / 助手上下文）。
- **Gemini 3 Pro Image**：对话式改图 = 会话历史（`contents`），多图融合 = 多个 image part，角色 / 物体槽只是条数上限（≤5 角色 / ≤6 物体）且无标注机制——三者都**不是请求字段**，不进能力表。
- **fal `fal-ai/flux-2-pro{,/edit}`**：入参只有 `prompt · image_size · image_urls · seed · output_format · safety_tolerance · enable_safety_checker`；`@image1` 与 JSON prompt 都是提示词写法，**没有「图层」**。
- **Seedream 5.0 Pro（火山 Ark，文档 2026-09-09）**：支持 `layer_decomposition`（1 底图 + ≤16 张带 alpha 的 PNG 图层，任一图层失败整体报错）、`background: transparent | opaque`（仅 5.0 Pro · 图生图 · 单张透明通道输入 · 输出 png）、交互编辑（bbox）；**不支持**组图、联网搜索、流式输出。组图 `sequential_image_generation` + `max_images`（1–15，参考数 + 生成数 ≤15）只在 **5.0 Lite / 4.5 / 4.0**；`tools[].type = web_search` 只在 **5.0 Lite**。fal 侧 `bytedance/seedream/v5/pro/*` 无以上任一字段。
- **Seedream 5.5（两站，BytePlus 教程 2026-11-13）**：同 5.0 Pro 的出图接口与参数，参考图 ≤10、像素上限 2048²×1.05²（只给 2K）。透明底**文生图也行**、图生图收 ≤10 张且不要 alpha，所以能力表里 `background` 不依赖参考图；`layer_decomposition` 最多 99 层，靠 `layer_decomposition_options.max_images`（[2,100]，默认 30）控总数——worker 钉 17，保持 ≤16 层（回调 schema 与画布上限）。另有图层富文本 OCR（`text_recognition`），未接。
- 两颗真实参数已接（2026-09-18，进度表 62 · 63，owner 拍板）：能力表 override 只挂两条原生 5.0 Pro model id（火山 / BytePlus），校验层做前置，worker 不满足前置就不发字段。
  - `background: transparent`：仅图生图 · 只支持 1 张带透明通道的输入 · 输出默认 png 且**配 `output_format: jpeg` 会报错** → worker 把输出钉成 png。
  - `layer_decomposition: true`：仅单张待拆分图（多张报错）· 开了以后 `image` 必选 · 任一图层失败整体报错。响应 `data[]` 每项 `url / size / output_format` + `z_index`（底图固定 0，图层从 1 递增）/ `name` / `description` / `bounding_box`；`bounding_box.normalized` 是 **0–1000 整数**，两个数组都是 `[left, top, right, bottom]`；`output_format` 只控制底图，图层恒 png；此场景 `size` 默认 `auto`（可选 1K / 1.5K / 2K / auto），底图尺寸必须读响应。~~文档未写两颗互斥~~ **2026-12-11 更正：两颗互斥**——文档写明 `background` 在图层拆分里「Passing it causes an error」。生成服务拦 `layerDecomposition + background: transparent`（码 `layer_decomposition_excludes_transparent_background`，三语文案），worker 遇到这种组合只发图层拆分。
- **Seedream 出图请求体（2026-12-11 对照 [BytePlus 图片接口参数表](https://docs.byteplus.com/docs/en/modelark/image-generation-api.md) 更正，真实付费请求未验证）**：
  - 输入图字段是 **`image`**（`string | string[]`）。此前 worker 把参考图塞在 `content: [{type:'text'}, {type:'image_url'}]` 里——那是 **Seedance 视频任务**的格式，最早接入（`a1de9f96e`）时照视频接口推测、未核文档，合约测试还把它锁成了标准；后果是带参考图的 Seedream 请求里没有接口认得的输入图。现在一张发字符串、多张发数组（截到型号上限 10 / 14），无参考图不带该字段。
  - `output_format`：5.x 全系可选 png / jpeg，**5.0 Pro / Flash / Lite 缺省 jpeg**、5.5 缺省 png；4.x 只有 jpeg、无此字段。worker 对 5.x 一律钉 `png`（与 GPT / Gemini 同为无损归档；R2 键本来就是 `.png`）。
  - **不发** `n`（不是字段；5.x Pro / 5.5 只出单图）与 `guidance_scale`（4.x / 5.x 参数表里没有，是 3.0 的旋钮）。能力表随之删掉火山 / BytePlus 两站与 5.0 Pro / 5.5 override 上的 `guidanceScale` 滑杆（原默认 8.0）。旧草稿里残留的值服务端不拦、worker 不发。
  - `seed` 参数表里同样**没有**，暂留（能力表与 worker 都没动），等一次付费实测确认 5.x 是否生效再定去留。
  - `optimize_prompt_options.mode` 缺省 `standard`（质量档；5.0 Pro / 4.0 另有 `fast`），本仓不发 = 用 standard，⛔ 别改成 fast。
  - 待核：参数表写 5.5 显式 `WxH` 总像素上限 **8,294,400**（16:9 最大 3840×2160），与上一条「5.5 只给 2K、≤ 2048²×1.05²」冲突；worker 仍按 4,624,220 钳。放开 4K 档涉及价目，需实测 + owner 定。
  - 落库形状：底图 = `Generation` 本身；图层 = `GenerationLayer`（z_index ≥ 1），与 Generation 同事务写入；worker 先把每个图层传 R2（Ark URL 24 小时失效）再回调，回调契约加可选 `layers[]`（≤16）；`outputImageCount` = 底图 + 图层数，计费 `requestCount` 不变。

## Gemini 先搜再画（Google 搜索落地，verified 2026-10-07）

一手出处：[image-generation](https://ai.google.dev/gemini-api/docs/image-generation) · [google-search](https://ai.google.dev/gemini-api/docs/google-search) · [generate-content](https://ai.google.dev/api/generate-content)（`GoogleSearch.searchTypes`）· [Nano Banana 2.1 型号页](https://ai.google.dev/gemini-api/docs/models/gemini-nano-banana-2.1) · [API 条款](https://ai.google.dev/gemini-api/terms)。

- **只给 Nano Banana 3**（owner 2026-10-07 定在 2.1，12-24 随型号换到 3）：能力键 `supportsSearchGrounding`（`src/constants/models/image.ts`），读法 `supportsSearchGrounding(modelId)`。3 Pro Image 只支持网页搜索、不支持图片搜索，**不开**；其余图片型号没有这个工具。参数 `advancedParams.searchGrounding: true`，不支持的型号在 `submit-image.service.ts` 入口剥掉，⛔ 不报错。
- **请求形状**：`tools: [{ googleSearch: { searchTypes: { webSearch: {}, imageSearch: {} } } }]`，与 `contents` / `generationConfig` 同级（worker `buildGeminiImageRequestBody`）。
- **读回**：`candidates[].groundingMetadata`。网页块 `web.uri`（Google 跳转链）+ `web.title`（通常是域名）；图片块取出图所在网页 `image.sourceUri` + `title` + `domain`，⛔ 不取 `imageUri`（来源不显示缩略图）。按链接去重、顺序照 Google 给的。`searchEntryPoint.renderedContent` = 搜索建议 HTML，条款要求**原样展示**，放进 sandbox iframe（`SearchSuggestions.tsx`），链接新窗口打开。没有来源 = `empty`。
- **失败退回**：带搜索那一枪失败且不是 401 / 403 / 429 时，去掉 `tools` 再画一次，结果标 `error`（界面说「搜索没成功，按提示词照常画了」）；鉴权 / 额度错误换不搜也一样失败，原样报。
- **条款 → 不落库**：搜索结果与建议只能在出图当下给提交提示词的本人看，⛔ 不缓存、不存。交付路径：worker 在生成那一步里用 status 回调送 `data.searchGrounding`（⛔ 不进 step 返回值，Workflows 会把 step 输出存下来）→ 应用暂放在 `GenerationJob.externalRequestId` 的元数据里 → 发起者的状态轮询 `checkImageGenerationStatus` 取一次即清（`updateMany` 比对旧值）→ 没被取走的由 execution-sweeper 在 `SEARCH_GROUNDING_HANDOFF_MS`（10 分钟）后清掉；任务失败 / 取消时一并清。前端只放内存（图片台 RunItem、画布按节点的内存表），刷新即无。
- **落库的只有一个标记**：`Generation.searchGrounded`（默认 false，不回填）。条款同样不许把落地结果公开，所以 `searchGrounded` 的图**不能公开**：服务端 `getPublishBlockedErrorCode` → `SEARCH_GROUNDED_NOT_PUBLISHABLE`（`errors.generation.publish_blocked_search`），界面禁用发布并写原因。
- **未验证**：真实出图端到端（部署的 execution worker 要随应用一同发布）；`searchEntryPoint` 在图片模型上是否总会给出（没给就不显示建议条）。
