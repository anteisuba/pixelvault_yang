# 助手回复质量与拟人化升级（方案 B）

> 2026-12-01 owner 拍板 **方案 B（认知前哨 + 三层记忆 + L1/L2/L3 缓存洁癖 + 场景自适应）**，并授权「同一厂商内自动用快档」给前哨与后台辅助调用（绝不跨厂商、不碰别家 key）。

## 1. 目标与核心判断

ANTEI 的北极星是「一个有灵魂的 AI 助手，替你做创作，你随时能改」——不靠手动切换「聊天 / 工作」，在**同一段连续对话**里既能像熟人一样聊天，又能利落靠谱地查资料、写提示词和改台，且跨会话不失忆。

此前回复质量和拟人感上不去的根因不是缺模块，而是三层结构错配：

1. **首页路由短路 + 兜底漏字（两个线上真 Bug）**：
   - `HomeDraftBench` 恒带 `specs + count`，把 `onBench` 置为 `true` 导致首页 `chat = null`，整套角色聊天栈（心情、多气泡、见闻、故事摘要、角色记忆归属）全部停用；
   - 未挂小配方时纯 `home` 分支的 `renderBenchBody` 漏拼了 `CREATOR SAID: ${latestUserText}`。
2. **上下文与缓存互相打架**：
   - 易失的「脏页」（`learnedPhrases`、`journal`、`relationship`、`stickers`、`modelSection`）拼在 `system.creator` 里，一更新就炸穿整段 40 轮历史的 KV Cache；
   - 闲聊轮背着 1500+ 词全英文工单规章与 40 个模型的 `THE DRAFT` 表单，`nextStepHint` 又与角色口吻规则冲突。
3. **记忆有存无召 + 跨会话断层**：
   - 记忆注入只按 `updatedAt` 硬截 12 条（全局/角色/项目互相挤占），未复用已上线的 Cloudflare Vectorize；
   - 反思（30 句）与学口头禅（8 句）只按**单段对话**句数触发，短对话永远不成长；`loadAssistantLastTime` 未按角色隔离。

## 2. 架构设计（方案 B）

### 2.1 缓存分层（L1 / L2 / L3 + 脏页隔离）

- **L1 不可变前缀（`system.stable` + `system.creator`，Anthropic 断点 #1/#2）**：
  - 只放整段对话内逐字不变的内容：通用宪法、工具定义、角色不可变骨架（身份 / 性格 / 说话方式 / 口头禅 / 经历 / 边界 / 场景 / 开场白 / 示例 / 作者注）、创作者静态设置与常驻规矩。
  - ⛔ 禁止把 `learnedPhrases`、`journal`、`relationship`、`stickers`、`modelSection`、`TODAY`、记忆、摘要放进 L1。
- **L2 纯净对话工作集（`history`，Anthropic 断点 #3）**：
  - 双方说出口的干净对白，按 `historyBlockTurns = 8` 整块滑动。
- **L3 当轮动态胶囊（`openingUserMessage` 头部上下文块 + 纯净用户原话，Anthropic 断点 #4）**：
  - 开轮第 1 跳组装并冻结进 `NextTurnState`，本轮多步/接力逐字复用：
    - 时间与间隔感知（本地时段 + 距上次发言间隔）
    - 慢变热数据（关系现状、最新日记、学到的口头禅、表情包列表）
    - 按需语义/情景召回（记忆、跨会话情景、世界书、见闻、话题小结）
    - 按认知态投影的任务上下文（闲聊态零表单噪音；创作态才带台面/草稿 + 模型方言 + 审美词典）
    - 情绪潜台词（`chatReminder`）
- **缓存键与保留时长**：
  - `operatorCacheKey` 改为 `conversationId ?? workspaceKey ?? domain`；首跳生成后冻结进 `NextTurnState.cacheKey`，接力跳原样复用，消除首页多会话撞槽与首轮接力失效。
  - OpenAI 官方 Responses（GPT-6 系列）开启 `promptCacheOptions: { ttl: '30m' }`（最保守兜底接法不带，代理不带；SDK 确认旧 `promptCacheRetention` 在 GPT-6 上会被丢弃）。
  - Anthropic 首页角色聊天态对前三个长寿命断点（`stable` / `creator` / `historyEnd`）使用 `ttl: '1h'`，末条消息保持 `5m`（严格满足长 TTL 在前、短 TTL 在后的规范）。

### 2.2 同厂商快档路由（owner 2026-12-01 授权）

- 仅在用户所选**同一厂商**内映射，且仅当主模型在目录 `NODE_STUDIO_ASSISTANT_ROUTE_MODELS` 内时生效（自定义代理型号原样保留），绝不跨厂商、不碰别家 key：
  - OpenAI → `gpt-6-luna`
  - Gemini → `gemini-3.8-flash`
  - DeepSeek → `deepseek-flash`
  - Anthropic → `claude-haiku-5-5`
  - xAI → `grok-4.7`
- 适用范围：认知前哨 / 心情规划（`planChatTurn`）、滑出窗口历史摘要、后台反思、学口头禅、轮末记忆抽取、口味提炼。

### 2.3 三层记忆（档案 / 情景 / 语义与程序）

1. **档案层（`p-user-profile`）**：共享「关于你的事实/禁忌」+ 每角色私有「她对你的印象、称呼、关系阶段」。
2. **情景层（跨会话连续感核心）**：按角色沉淀跨会话 Episode 摘要（日期、事件、情绪余波、未兑现约定）；`loadAssistantLastTime` 按角色隔离；反思与学口头禅改为按角色累计互动计数触发。
3. **语义与程序层**：`AssistantMemory` 与 `CharacterOuting` 小结接入已有 `workers/semantic-index`（`user-<id>` / `card-<id>`），高阈值（≥0.62）语义召回 + 钉选 + 近期组合注入；`tasteDistill` 产出的审美词典与踩坑经验单独标类，只在创作态注入。

### 2.4 轻认知前哨（System 1）与场景自适应

- 工作台上的明确表单微调走确定性直通，零延迟进入 `craft` 态；
- 其余对话由并发快档前哨（2.5s 超时降级）一次产出：
  - `intent`: `chat` / `lookup` / `craft` / `mixed`
  - `memoryQuery`: 针对「上次那个」类指代的语义检索重写词
  - `appraisal`（仅 `chat`）：结合时间间隔与近期情绪产出心情、态度立场、是否短回/已读不回（`full` / `brief` / `none`）
- 前哨**只裁剪 L3 上下文配比，绝不剥夺 L1 工具权限**（误判成 `chat` 时主模型仍可调工具懒挂草稿或开台）。
- 心情标签与原始分数（如 `别扭 (2/3)`）只作潜台词喂给主模型，⛔ 展示在「我的想法」面板中。

## 3. 分步切片

| 切片       | 范围                                                                                                                                                                                                              | 状态                                       |
| :--------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :----------------------------------------- |
| **切片 1** | 修两个线上真 Bug（纯首页漏 `latestUserText` + `HomeDraftBench` 短路 `chat`）+ 缓存脏页剥离（L1→L3）+ `cacheKey` 冻结 + OpenAI `30m` / Anthropic 聊天 `1h` TTL + 隐藏心情裸分 + 同厂商快档路由                     | 已完成（PR #502 已合入 `main`）            |
| **切片 2** | 跨会话连续感：落地 `p-user-profile` 两层档案（`AssistantPersona.userProfile` + 设置表单 + `assistant_setting` 读写）+ 跨会话 Episode 摘要 + 角色隔离 `lastTime` + 累计计数触发反思（每 20 句）与学说法（每 8 句） | 已完成（分支 `feat/assistant-quality-s2`） |
| **切片 3** | Vectorize 记忆与话题小结语义召回 + 记忆注入改为「钉选 + 语义 + 近期」+ 审美词典 / 踩坑经验仅创作态注入                                                                                                            | 待做                                       |
| **切片 4** | 升级 `planChatTurn` 为并发认知前哨（意图态 + Query Rewrite + 情绪潜台词 + 2.5s 降级）+ L3 按态投影 + 时间感（本地时刻与消息间隔）+ 首页默认纯聊懒挂草稿                                                           | 待做                                       |
| **切片 5** | 表达层打磨（化解 `nextStepHint` 与人设冲突、减少英文否定堆叠）+ 经 owner 授权后统一跑 68 题评测与真机回归                                                                                                         | 待做                                       |
