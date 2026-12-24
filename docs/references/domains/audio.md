# 音频域 — 业务与功能基准

> **沉淀说明**：本文 2026-09-01 由任务包 `audio-domain-design-2026-07.md`（原始拍板 2026-07-05）随 plans 全清沉淀而来，内容 1:1 平移（仅删除已失效的 svg 图解链接）；过程与背景见 git 历史。
> **本文是音频域的最新施工基准**，合并了方向调研与情绪控制专题（背景与来源见 audio-domain-direction-2026-07.md（已删，见 git 历史））。改音频相关的模型 / 服务 / UI 前先读本文。
> 视觉权力限定（2026-07-19）：本文保留音频业务、模型、数据和功能信息架构决策；下文基于旧双面模式的外观描述已经废止。未来 Audio 视觉需独立完成域定义、三个结构方向与关键切片确认，不能继承 Studio Image、Canvas 或旧暗面工作台皮肤。
> ⚠ 时效注记（2026-10-26）：对话式配音间（2026-08-29 起）已于 10-26 删除，见 §3.2；§4 的旧 UI 形态描述只作功能需求参考。

> ⛔ **配音间不挂统一助手**（owner 2026-09-19，D7 Q5 改口）。统一 dock 的宿主只有三处：工作台 · 画布 · LoRA 装配台（见 [`../pages/assistant-shell-v2.md`](../pages/assistant-shell-v2.md) §0「宿主范围」）。判据：台词与语气**本身就是配音间的主工作流**，不是「替你拧旋钮」的那只手；再套一层助手只会多出一条谁都不走的路。此前 D7 画板里那一帧「配音间壳」作废，⛔ 不要按它实现。`ASSISTANT_OPERATOR_DOMAINS` 里也没有 `audio` 域。

## 0. 拍板记录（owner，2026-07-05）

| #   | 决策       | 内容                                                                                                                               |
| --- | ---------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| A1  | 范围       | 做：**语音生成（升级）、音色固定（音色资产）、音乐生成、音效/视频配音、播客、长音频**。不做（现在）：实时 voice agents、DAW 式编辑 |
| A2  | 建模       | `audioKind ∈ {speech, sfx, music}` 是 `ModelOption` **属性**，不拆新 mode / 路由 / outputType                                      |
| A3  | 情绪默认档 | **有情绪意图（文本含行内标记或选了基调）→ Creative；无情绪 → Natural**。v3 映射 stability 0.0/0.5，Fish 映射 temperature 高/中     |
| A4  | 供应商     | 音乐、音效直连 ElevenLabs（Music API / SFX V2），复用现有 adapter 家族；MiniMax / 开源（ACE-Step）留远期                           |

## 1. 模型矩阵

`AUDIO_MODEL_OPTIONS`（`src/constants/models/audio.ts`）按 `audioKind` 扩展；每个新模型走 add-model checklist（enum + config + i18n×3 + adapter + tests）。

| audioKind | 模型                             | 状态      | 接口                           | cost（拍板点） | 备注                                                         |
| --------- | -------------------------------- | --------- | ------------------------------ | -------------- | ------------------------------------------------------------ |
| speech    | FISH_AUDIO_S2_PRO                | 已有      | fish `/v1/tts`                 | 2              | 行内 `[tag]` 自由词表、temperature 已暴露                    |
| speech    | ELEVENLABS_V3                    | 已有→升级 | `/v1/text-to-speech/{voiceId}` | 5              | 打开 stability 三档（现硬编码 0.5/style 0，见 §2.1）         |
| sfx       | ELEVENLABS_SFX_V2                | **新增**  | `POST /v1/sound-generation`    | 建议 3/变体    | ≤30s、可 loop、一次多变体；同步返回                          |
| music     | ELEVENLABS_MUSIC                 | **新增**  | Music API（compose）           | 建议 15–20/曲  | 官方计价 ~$0.80/min → ≤60s 先行、credit 拉开；商用许可最干净 |
| —（P2）   | video-to-sound                   | 后置      | ElevenLabs video-to-sound      | —              | 依赖视频输入管线，定位"无声视频补救"，不做主路径             |
| —（远期） | MiniMax Music 2.5 / ACE-Step 1.5 | 远期      | 火山/fal / RUNNER              | —              | 第二供应商与开源插座                                         |

**adapter 落点**：全部进 `elevenlabs.adapter.ts` 家族（新增 `generateSoundEffect` / `generateMusic` 能力方法，注册进 `providers/registry.ts` 能力矩阵）；缺 key 走 `QuickSetupDialog`（Hard Rule 8），外部调用包 `withRetry()` + circuit breaker。

## 2. 语音功能设计

### 2.1 情绪控制四层栈（核心升级）

现状根因与机制 ground truth 见 direction 文档 §5（已删，见 git 历史）。设计定案：

- **L1 表现力（响应度）**：统一三档旋钮「克制 / 自然 / 戏剧化」，用户不接触厂商参数。编译：v3 → stability 1.0 / 0.5 / 0.0；Fish → temperature 低 / 中 / 高。**默认档按 A3 自动**：检测到情绪意图 → 戏剧化（Creative），否则自然（Natural）；用户手动改档后以用户为准（会话内记忆）。
- **L2 行内情绪标记**：prompt 编辑器支持选区/光标插入 `[excited]` 类内联 token（可视化、可整体删除），交互复用 video cast 的 mention-input contentEditable 原子 token 方案。词表四类：情绪（excited/sad/angry/…）、语调（whispering/shouting/soft）、音效（laughing/sighing/gasping）、强调（emphasis）。编译：Fish 透传（自由词表，支持 `[slightly …]` 程度前缀）；v3 走白名单映射，未知词剔除并 surface；校验进 prompt-guard 家族。
- **全局基调 chips**（现有 6 枚保留）：语义收窄为"整段基调"，编译时**逐句句首**注入规范强词（词表替换：`whisper softly` → `[whispers]` 等），不再全文一枚。
- **L3 情绪导演**：一键"标注情绪"——台词交给文本模型（复用画布 assistant 路由），自动插行内 tag；`llm-output-validator` 校验**只加标记不改词**。播客对话稿生成时默认带情绪标注。
- **A/B 变体出纸**：同文本 1/2/4 变体并排试听（交互对齐图片 variant），情绪调参的感知基础。

### 2.2 播客 / 长音频（成品化管线）

- **剧本层**：复用两阶段剧本引擎的模式（大纲确认 → 对话稿确认，两道门），输出结构化对话稿：`{ speaker, text(含情绪标记), voiceCardId, 基调 }[]`。形态先做 双人对谈 + 单人朗读 两种。
- **合成层**：新编排 service（确定性代码，不是 LLM）：逐段 TTS（每段带 speaker 音色 + 情绪编译）→ 拼接 → 单条长音频落 R2 + 分段清单存 meta。轮询/失败恢复与 video 生成同构（分段粒度重试）。
- **长音频**：超出**该模型自己的**文本上限的纯朗读走同一分段管线（按章节切分），播客只是"多说话人版长音频"。
  - ⚠ **触发条件已改（L，2026-08-07）**：原文写的是「超 `TTS_MAX_TEXT_LENGTH`（5000）」，那个全局常量已退役——5000 是 ElevenLabs v3 的每请求上限，却被套在每个 provider 头上（Fish Audio 官方明写无上限，SFX / 音乐同样被误卡）。现在读 `resolveAudioTextLimit(model)`（`src/constants/models/audio.ts`）：`declared` = 厂商文档写明的上限（没写就是 undefined），`enforced` = declared 或 `AUDIO_PROMPT_PAYLOAD_MAX_CHARS`（payload 护栏，**不是能力值**）。
  - → 分段管线的门槛因此**按模型而不是按平台**：ElevenLabs v3 类（有 declared）在自己的数上分段；Fish 这种没有 declared 的，真正的墙是**合成耗时**（`timeoutMs`，Fish 现为 60s）而不是字数。**这堵墙在哪还没量过**——做 Phase E 第一件事（拼接 spike）时顺手量出来，再决定 Fish 线的分段阈值，别再拍一个数。
- **技术依赖（先验证）**：服务端音频拼接方案（ffmpeg 可用性 / 纯 MP3 帧级拼接）——Phase D 第一件事是本地 spike，不确定性要先暴露。

## 3. 语音库设计（音色固定）

音色卡是音频域唯一的声音资产模型，也是"音色固定"的载体——一次获得、处处引用（Studio 语音 / 播客 speaker / 画布角色）。

- **来源枚举扩展**：`market`（Fish 公开库，已有）/ `cloned`（VoiceTrainer，已有）/ **`designed`（新：文字描述造音色，产物直接落卡）** / 临时 reference（已有，不落卡）。
- **情绪范围元数据（新）**：卡上标注该音色能驾驭的情绪档（如 平直旁白 vs 全情绪域），来源：市场标签 / 克隆样本分析 / 用户手标。UI 上用于：选卡时提示 + 情绪 token 超出范围时 soft warning（不阻断）。
- **情绪参考 donor**：现有 ad-hoc 参考音频明确双用途——克隆音色 or 借情绪基调（Fish 参考音频自带情绪）。上传时二选一标注用途。
- **克隆引导**：VoiceTrainer 上传页加提示——含情绪起伏的样本决定克隆音色的情绪上限（L0 地基）。
- **试听规范**：每张卡用统一试听句生成 中性 + 激动 + 耳语 三段缓存试听，选卡即可预判情绪表现（分摊成本：懒生成 + 缓存）。

### 3.1 音色库页 `/voices`（「声音」模块第 1 步，owner 2026-10-23）

- **一页管所有嗓子**：三个页签「我的收藏 · 我的克隆 · 找音色」，数据全走 `useVoiceLibrary` 内核（与画布 `VoiceSelector`、挑音色框同一份，收藏↔克隆仍只靠 `referenceAudioUrl` 分流）。页面 `components/business/voices/`，状态 `hooks/use-voices-page.ts`，导航「去处」里的「音色」。
- **卡上的管理**：改名 · 换头像（拖图 / 上传走 `POST /api/voice-cards/[id]/cover`，存到 `profiles/<userId>/voice-cover/`；从素材挑的图直接 PATCH `coverImage`）· 绑到角色（写角色卡 `voiceCardId`，一个角色只有一副嗓子）· 删除（软删，同时把绑着它的角色松开）。
- **头像规则只有一份**：`lib/voice-avatar.ts` —— 绑了角色用角色头像 → 没绑用音色自己的 → 都没有写名字首字。绑着角色时「换头像」置灰。
- 「挑音色」框 `voices/VoicePickerDialog.tsx`（ui-spec ㉔，声音库同一副骨架，照样能搜公共库、「我的克隆」第一格能克隆——owner 10-23 的两条照留）：对话里 🔊 换嗓子、配音间、角色的声音都弹它；手机换成底部抽屉 + 库的行（`voices/VoiceLibraryPhoneRow.tsx`），点一行就选上、点头像试听。

### 3.2 配音间聊天（2026-10-26 已删）

- 配音间的聊天房间（`/studio/audio`、`VoiceRoom` / `VoiceLine` 两张表、`/api/voiceroom/*`、左栏「聊天」键）**10-26 整块删掉**（owner：「直接删掉吧，基本都是我自己的，没关系」；不迁移、不备份，迁移 `20261026170000_drop_voice_rooms`）。和角色聊天并回首页对话（[`../assistant-next.md`](../assistant-next.md)「聊天并回对话」）：没开台时她用自己的口吻说、一行一个气泡，🔊 用她角色卡绑的嗓子念（`services/voice-speak.service.ts`）。
- 念出来的音频照旧是 Generation，留在素材库；头像规则（绑了角色挂角色的名字和头像）在 `speakWithVoiceCard` 里照旧。
- 原来的做法（班底、念台词、SSE 聊天、挂件、时限）看 git 历史。

### 3.3 配音台（③-1，2026-10-26）

- `/studio/audio` = 配音台（左栏「工作台」竖排第三颗，LoRA 后面），**只配当前人设那个角色**（owner 10-26「是」）；默认助手没嗓子 → 空态 + 换人；一个角色都没有时按钮改成「去音色库挑一副」（那里能「用这副嗓子配音」）。
- 台上那几句 = **素材库里她这副嗓子念过的音频**（`Generation.outputType = AUDIO` 且 `snapshot.voiceId` = 角色卡绑的音色，最近 60 条、旧的在前；`listVoiceBenchLines` → `GET /api/voice-bench`）。⛔ 另存台词表（owner 10-26 选「直接用素材库里的」），没念的草稿不留。
- 写 → 念：一行一句（每句 ≤500 字），「语气」药丸点开（浮层停在整张输入卡上面，⛔ 盖住正在写的台词）按 情绪 · 更多情绪 · 语气 · 音效 · 停顿 分组（Fish 官方标记表照抄，`VOICE_CUE_GROUPS`），点一个把 `[标记]` 插到光标处、句首句中都行（owner 10-27「情绪要齐」，替掉原来只加句首的 9 档情绪），再选型号（免费 / Pro / Drama 3，和对话 🔊 同一份设备偏好）；走 `POST /api/assistant/speak`（`speakAsPersona`），念好自动放一遍（「念」= 和对话同一颗黑圆发送键）。▶/■ 重放；✎ = 把那句放回输入框，改了再念一条新的（旧的留着）。
- 「按她说」（③-2a，10-27）：输入框里那几行用她的人设卡（说话方式 / 口头禅 / 学到的说法 / 和你的关系）改成她的口吻，走助手那一家（`resolveAssistantRoute`）；改完**回到输入框**给你看，⛔ 直接念（owner 10-27）。几行进几行出、句首 `[语气]` 原样留。`POST /api/voice-bench/rewrite` → `services/voice-bench-rewrite.service.ts`。头上 chip 点开换嗓子（`VoicePickerDialog`），缺 Fish key 就地 `QuickSetupDialog`。
- 代码：`features/studio/components/voice-bench/VoiceBench.tsx`、`hooks/use-voice-bench.ts`、`hooks/use-persona-voice.ts`。
- ③-2 其余：全部导出、助手写几句放到台上——owner 10-27「先不做」。默认助手挑声音 owner 10-27 也定不做。

### 3.3 素材库头像与 Fish 升级（「声音」模块第 3/4 步，owner 2026-10-23）

- 素材库音频卡头像按头像规则走（`speakWithVoiceCard`）；聊天语音仍自动入库，收藏键、说话人/类型筛选先不做；画布参考语音等到画布模块一起设计。
- **Drama 3** 进目录（`fish-audio-drama-3`），Worker 照常派（`FISH_AUDIO_SPEECH_MODEL_IDS`）。
- 对话里 🔊 的语音模型**记在浏览器里**（`STUDIO_OPERATOR_VOICE.storageKey`），第一次默认免费档。
- 聊天提示词：方括号提示句首句中都行；选 Drama 3 时再告诉 AI 可用中文提示与成对标签（`lib/chat-voice.ts` 的 `voiceCueRules`，标签表 `constants/chat-voice.ts`）。
- 念台词用 Drama 3 多人对白一次合成整段：施工单另记，以后做。

## 4. UI 功能需求（旧外观规则已退役）

本节只保留 audio kind、字段、状态和工作流等功能需求。segmented、chip、popover、卡片等形态是旧方案记录，不是未来视觉答案；进入视觉改版时以 `docs/brand-dna.md`、`docs/scenes/ui-page.md` 与新的 Audio 域/page 文档为准。

> ⚠ **kind 切换与音效参数的落地细则已被
> 2026-07-06 audio-kind UI review（已删，见 git 历史）
> 取代**（B3 首版全宽切换条被 owner 否决；新细则=切换器进工具栏行首紧凑 segmented、音效设置改锚定 popover）。

### 4.1 kind 切换（surface 不裂开）

`/studio/audio` 单路由内做二级 segmented「语音 / 音效 / 音乐」，位置在 dock 参数区顶（与 video workflow picker 同位）。切换只换 dock 面板与出纸形态，画布/历史/快捷键全共享。播客不是第四个 kind，是语音 kind 下的**工作流**（入口挂 StudioWorkflowPicker），因为它复用语音的全部资产与参数。

### 4.2 语音 kind

1. **prompt 区 = 情绪 token 编辑器**：正文中内联 token pill（点 × 删除）；选中文本或置光标后点情绪 chip 即插入。
2. **基调行**：现有 6 chips 保留 + 右侧「表现力」三档 segmented（克制/自然/戏剧化，默认按 A3 自动，自动态显示为高亮建议档）。
3. **音色行**：音色卡 chip（点开语音库面板）；播客工作流下变为 speaker 列表（每行 音色卡 + 基调）。
4. **出纸**：A/B 变体 ×1/×2/×4；音频出纸卡带波形 + 分段情绪标记高亮（长音频显示章节条）。

### 4.3 音效 / 音乐 kind

- **音效**：prompt + 时长（≤30s）+ loop 开关 + 变体数（默认 4，SFX API 原生多变体）；出纸为网格试听卡（hover 即播）。
- **音乐**：prompt + 时长（≤60s 先行）+ 器乐/人声开关；credit 高 → 生成按钮上明示 cost；歌词编辑后置。
- 两者产物都是音频资产，可被画布 video 节点作为音轨引用（与旁白 voice→video 同构）。

### 4.4 语音库面板

现有 voiceSelector / voiceTrainer 面板整合为一个库 surface：来源 tab（市场 / 我的 / 设计新音色）、卡片带情绪范围标签 + 三段试听、入口不变（dock 面板体系）。

## 5. 落地路线

| Phase                  | 内容                                                                          | 依赖 / 验证                                                                            |
| ---------------------- | ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| **A 情绪见效**（最小） | v3 stability 三档 + A3 默认逻辑；基调词表换规范强词 + 逐句注入；表现力三档 UI | 同文本三件对听（无标记 vs [excited]@Creative vs Fish [sobbing][whispering]）应明显可辨 |
| **B audioKind + 音效** | `audioKind` 建模（Zod/常量/过滤）→ SFX adapter + 音效 kind UI + 网格出纸      | 建模先行；SFX 出 4 变体、loop 可用                                                     |
| **C 音乐**             | Music API adapter + 音乐 kind UI + credit 定价                                | ≤60s；cost 明示                                                                        |
| **D 行内 token + A/B** | mention-input 复用 + per-provider 编译 + 校验；变体出纸                       | 编译产物 tag 落点正确（DevTools 查请求体）                                             |
| **E 播客 / 长音频**    | 拼接 spike → 编排 service → 两道门 UI + speaker 列表                          | 先证明拼接；分段重试可用                                                               |
| **F 音色经营**         | designed 造音色 + 情绪范围元数据 + 三段试听 + 克隆引导 + L3 情绪导演          | 选卡可预判情绪表现                                                                     |

B/C 可并行于 D；A 独立最先。每个 Phase 完成走 UI 确认阶梯（lint/build → visual.spec → token/a11y 断言 → 交互实跑）并逐项报告。

## 6. 边界与义务

- UI-only 切片不动 `src/app/api/**`、`prisma/**`、`src/services/**`；涉及 service 的切片（B/C/E）按 UI on Claude / 逻辑可走 Codex 的分工拆两半。
- 常量全进 `src/constants/`（情绪词表、kind 枚举、时长上限、credit）；Zod schema 同步 `src/types/`；i18n 三语必须同步。
- 所有新外部调用：`withRetry()` + circuit breaker + logger；LLM 产物（情绪导演、对话稿）过 `llm-output-validator`。
- credit 定价（sfx 3/变体、music 15–20/曲）是**建议值，上线前 owner 复核**。

## 7. 移动端等级（owner 2026-09-03 拍板，配方见 `../ui-defaults.md §6`）

- **降级**。配音台（③）在手机上：对话流占满，输入条固定底部，参数进底部抽屉；播放器控件命中区 44px。

## Last Verified

- 2026-10-27 · §3.3 配音台「情绪」改成分组「语气」菜单、插到光标处；对话气泡藏掉方括号语气（`withoutVoiceCues`）。
- 2026-10-27 · §3.3 加「按她说」，✎ 放回输入框替掉 ↻ 重录。
- 2026-10-26 · 新增 §3.3 配音台（③-1）。
- 2026-10-26 · §3.2 配音间聊天整块删除（聊天并回对话 ②c-3）。
- 2026-10-23 · 新增 §3.2 配音间聊天。
- 2026-10-23 · 新增 §3.1 音色库页 `/voices`。
- 2026-09-03 · 新增 §7 移动端等级。
