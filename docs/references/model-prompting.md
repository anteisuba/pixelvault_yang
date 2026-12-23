# 各模型提示词写法 — model-prompting.md

> 定位：每个模型的提示词该怎么写——官方现行说法、代码里现在怎么写、两者的差距。**每月更新一次**，和 [`model-catalog.md`](model-catalog.md) 的月审同一次做；每月要重看哪些页面见文末「每月复查清单」。
> **Source of Truth**：写法常量 `src/constants/model-strengths.ts` · `src/constants/model-strengths.media.ts` · `src/constants/seedance-prompt-plan.ts` · `src/features/lora/constants/lora-prompt-dialects.ts`；本文档只记「官方怎么说、差在哪」。
> **Last Verified**：2026-12-23（官方页面当天读取；读到的是网页抓取的摘要，没有跑真实生成来验证）

## 一句话结论

各模型的写法在代码里已经有一份逐型号的表（`src/constants/model-strengths.ts` 和 `model-strengths.media.ts`，每条带来源链接），大部分和官方现行说法一致；这次对出 6 处已经过时或与官方相反的地方，最重的三处是 Seedream 的「有负向提示词」、Seedance 2.5 沿用 2.0 的符号表、Kling 多镜头其实是请求参数而不是写在提示词里。

## 怎么查的

1. 阵容读 `src/constants/models/{enum,image,video,audio}.ts`，以 `available: true` 为准。
2. 应用里的写法读：
   - `src/constants/model-strengths.ts`（图片，逐型号 `enhanceHint` / `editHint` / `negativePrompt`）
   - `src/constants/model-strengths.media.ts`（视频、音频）
   - `src/constants/seedance-prompt-plan.ts`（Seedance 控制规则）
   - `src/constants/cinematic-grammar.ts`（不分模型的镜头语法与视频写法）
   - `src/features/lora/constants/lora-prompt-dialects.ts`（LoRA 各底模家族）
   - `src/features/assistant/skills/builtin/`（助手技能：`tag-model-prompts`、`seedance-prompts`、`reference-roles` 等）
3. 这些提示在哪里生效：助手系统提示（`src/features/assistant/prompt.ts`、`src/features/assistant/services/assistant-v3-guides.service.ts`）、提示词增强（`src/services/kernel/prompt-enhance.service.ts`）、意图编译（`src/services/kernel/prompt-compiler.service.ts`）。
4. 官方页面用网页抓取读，抓取工具返回的是摘要，不是全文。标了「复核」的结论是用第二次定向提问确认过的；没标的只读了一遍。
5. 下列页面里有写给 AI 代理的文字，全部没有照做：ElevenLabs 文档页顶部要求代理运行 `npx -y @elevenlabs/cli@latest feedback docs …`；Fish Audio 文档页要求代理改用站内搜索接口；Google AI Studio 文档页有一段「AI Agent Context」列出代理安装说明和 MCP 服务；Hugging Face 模型页有「把这些提示词贴给你的编码代理」；Sand AI 指南和火山 Seedance 指南各推荐安装一个技能包。

---

## 图片

### 1. GPT Image（`gpt-image-2` · `2.5-flare/sunburst` · `2.6-flare/sunburst`，OpenAI 直连）

**官方怎么说**

- 现在有专门的提示词指南：<https://developers.openai.com/api/docs/guides/image-prompting>（无日期），覆盖 2.6 和 2.5。
- 八条原则：先说清结果（主体、用途、构图、比例）；格式随意（段落、带标签的分节、类 JSON、标签都行，挑好维护的）；写看得见的细节；写清人物和动作；文字要逐字给；改图时把「改什么」和「不动什么」分开；给每张参考图编号并说明用途；一次只改一处并重申关键约束。
- 复杂请求建议按「Scene / Subject / Details / Constraints」分节写。
- 图中文字：放进引号，写位置、字体、出现几次；生僻词或品牌名可逐字母拼；加「no extra text」；小字、密集信息用 medium 或 high 画质。
- 改图：写「change only X」，列出必须保留的东西，结尾「Do not change anything else」；连续改图时每轮重复保留清单。
- 多图：按序号和角色指代，如「Place the dog from the second image into the setting of image 1」。
- 约束可以直接写否定句：「No watermarks, no logos」「Do not add new elements or text」。没有单独的负向提示词字段。
- 参数：`quality` 六档（auto/low/medium/high/xhigh/max）；`complexity` 三档，默认 high，定向改图从 low 起；自定义尺寸为 16 的倍数、比例 1:3 到 3:1。
- 生图指南 <https://developers.openai.com/api/docs/guides/image-generation>（无日期）：蒙版「entirely prompt-based」，不保证贴合形状；新接入用 2.6；`gpt-image-2` 归在「Earlier GPT Image models」，没有标弃用。
- 两页都没写提示词字数上限。

**现在代码里怎么写**

- `src/constants/model-strengths.ts` 的五条 OpenAI 条目，来源只引了生图指南，没引提示词指南。
- `gpt-image-2` 那条最细（引号或大写、Image 1 / Image 2、蒙版靠提示词、结尾 Do not change anything else）。
- 2.5 / 2.6 四条各只有两三句，Flare 和 Sunburst 的区别只体现在措辞上。
- `complexity` 已接：`src/constants/provider-capabilities.ts`（改图默认 low）。
- `maxPromptChars: 32_000`（`src/constants/models/image.ts`）——这次读的两页都没写这个数，未核实。

**差距**

- 现役主力（2.6）的提示反而比旧型号薄：没有「文字写位置、字体、出现次数」「no extra text」「每轮重复保留清单」。
- 代码写「describe the wanted result, not the unwanted one」，官方示例却直接写否定约束；说法偏严，会让助手把用户要排除的东西改写得绕。

**建议改一处**：把 2.5 / 2.6 四条换成同一段共用写法（分节 Scene / Subject / Details / Constraints + 文字规则 + 改图保留清单），来源改引提示词指南。

### 2. Gemini 图片（`gemini-3-pro-image` · `gemini-3.1-flash-lite-image` · `gemini-nano-banana-2.1`，Google 直连）

**官方怎么说**

- 文档已搬家：<https://ai.google.dev/gemini-api/docs/image-generation> 301 到 <https://aistudio.google.com/docs/image-generation>（无日期）。
- 型号表：Nano Banana 3（`gemini-nano-banana-3`）、2.1、2 Lite、2、Pro，外加旧版 2.5。Imagen 已下线。
- 写法：把场景描述清楚，越具体越可控。给了分场景模板（写实、贴纸插画、带字图、产品图、留白构图、分格漫画）。
- 改图模板：「Using the provided image, change only the [X] to [Y]. Keep everything else in the image exactly the same.」多图合成要说清每张图取什么。
- 六条最佳实践：写得非常具体；说明用途；小步迭代；复杂场景分步写；「语义负向」（正面描述想要的，不写排除）；用摄影术语控制镜头。
- 参考图上限：Nano Banana 3 / 2.1 / 3.1 Flash Image 是「最多 10 张物体 + 4 张人物」，共 14；Gemini 3 Pro Image 是物体 6、人物 5、风格 3。
- Nano Banana 2 Lite：「Not optimized for multiple reference inputs or multi-turn sequential editing」。
- 语言：最佳表现的语言列表里有 zh-CN。
- 没有负向提示词字段。比例和尺寸是请求参数。

**现在代码里怎么写**

- `src/constants/model-strengths.ts` 的 `GEMINI_PROMPT_FORMULA`：叙述段落而非逗号清单、正面描述、比例是参数、多图说清各自贡献、改图结尾「Do not change any other elements.」。
- 各型号补一句：Pro 写了 6/5/3，Nano Banana 2.1 只写「up to 14」，Lite 写「便宜档，写一个清楚的场景」并且有 `editHint`。

**差距**

- 基本一致。
- 2.1 没写 10 物体 + 4 人物的分法，助手可能给它塞 5 个以上人物参考。
- Lite 没写「不适合多参考和连续改图」，还配了改图提示。
- Nano Banana 3 官方已列出，目录里没有（阵容问题，不在本次范围）。

**建议改一处**：给 Lite 那条加一句「多张参考或连续改图换 2.1 / Pro」，2.1 补上 10 + 4。

### 3. Seedream（5.0 / 5.0 Pro / 5.0 Lite / 5.5，火山方舟与 BytePlus）

**官方怎么说**

- 《Seedream 4.0-5.0 提示词指南》<https://docs.volcengine.com/docs/82379/1829186>（更新 2026.12.21）：
  - 用简洁连贯的自然语言写「主体 + 行为 + 环境」，再补风格、色彩、光影、构图。
  - 改图用简洁明确的指令，避免指代不清的代词，要保留的部分明说。
  - 多图用「图一」「图二」指代，如「将图一的主体替换为图二的主体」。
  - 要渲染的文字放进双引号。
  - 组图用「一系列」「一套」「组图」或直接写数量触发。
- 图片生成 API <https://docs.volcengine.com/docs/82379/1541523>（更新 2026.12.21，复核）：
  - 「所有模型均支持中英文提示词」；5.5 / 5.0-pro / 5.0-flash 另支持日语等十余种语言。
  - 「中文提示词不超过 300 字，英文提示词不超过 600 词」。
  - **全页没有 `negative_prompt` 参数**（分两段读，两段都没有）。
  - 组图参数 `sequential_image_generation` 的支持模型只写了 Seedream-4.0。
  - 参考图：5.5 / 5.0-pro / 5.0-flash 最多 10 张，4.0 最多 14 张。
  - 页面出现的型号名是 5.5、5.0-pro、5.0-flash、4.0；没有出现 5.0-lite。
  - 5.5 的示例提示词用 `<bbox>left top right bottom</bbox>` 标文字和物体的位置。
- BytePlus 的 5.5 教程 <https://docs.byteplus.com/en/docs/modelark/seedream-5-5>（更新 2026-12-21）只抓到标题，正文没读到。

**现在代码里怎么写**

- `src/constants/model-strengths.ts` 的 `SEEDREAM_PROMPT_SYNTAX`：中英都行、约 300 字以内、主体 + 动作 + 环境再接镜头光线风格、文字放英文双引号、组图写数量，最后一句是「A negative prompt field exists here: fill it with plain nouns and short phrases.」
- 所有 Seedream 条目 `negativePrompt: 'supported'`。
- 5.0 基础款那条写「the entry that still does 组图生成」。
- 实际请求：`workers/execution/src/providers/volcengine/image.ts` 只发 `model / prompt / size / response_format / watermark / image / output_format`，不发负向；`src/constants/provider-capabilities.ts` 里火山和 BytePlus 也没有 `negativePrompt` 这项控件。

**差距**

- **负向提示词**：官方没有这个字段，Worker 不发，界面也没有，但写法表告诉助手「这里有负向字段」。助手会把要排除的东西写进一个不存在的格子，等于丢掉。
- 多图指代（图一 / 图二）没教。
- `<bbox>` 定位没教（只在 API 示例里见到，没读到成文规则）。
- 组图：官方 API 页现在只把组图挂在 4.0 名下，与「5.0 基础款做组图」对不上；5.0 基础款和 5.0-lite 的型号在该页没出现。这一条需要 owner 或下次月审对着模型列表页确认，我没法单凭这一页下结论。

**建议改一处**：把所有 Seedream 条目改成 `negativePrompt: 'unsupported'`，删掉那句「有负向字段」，换成「要排除的东西写进正文，要保留的部分明说」。

### 4. NovelAI（V4.5 Full / Curated · V5 Full / Full Medium / Curated，官方直连）

**官方怎么说**（docs.novelai.net，各页无日期）

- 模型页 <https://docs.novelai.net/en/image/models>：V5 Full / Curated 是最新；V5 支持自然语言、多语言提示词（含日语）、透明底、最多 22 人、英日中文字渲染、单图漫画。提示词容量 Full 约 1471 token、Curated 约 703。V4.5 约 512 T5 token，不支持日文等多数 Unicode 字符。
- 强调语法 <https://docs.novelai.net/en/image/strengthening-weakening>：`{}` 每层 ×1.05，`[]` 每层 ÷1.05；数值写法 `1.5::rain, night ::`，用不带数字的 `::` 收尾；数值强调 V4 起，负数强调 V4.5 起。
- 多角色 <https://docs.novelai.net/en/image/multiplecharacters>：人数标签（2girls）写在基础提示词，角色格里只写 girl / boy / other；V4 / V4.5 自定义位置限 5×5 格；互动用 `source#` / `target#` / `mutual#`，官方自己说「is not always reliable」；`|` 写法和角色格不能同时用。
- 文字 <https://docs.novelai.net/en/image/textrendering>：加 `text, english text` 标签，基础提示词最末尾写 `Text: …`，后面不能再跟任何内容；V4 / V4.5 只画英文，118 字符内；V5 Curated 374、V5 Full 750；质量标签里的 `no text` 会挡住短文字。
- 质量标签 <https://docs.novelai.net/en/image/qualitytags>：全部加在**末尾**。V5 标准是「, very aesthetic, masterpiece, no text」；V4.5 Full 是「, location, very aesthetic, masterpiece, no text」。
- 标签页 <https://docs.novelai.net/en/image/tags>：推荐顺序「1boy, 1girl, characters, series, everything else in any order」；数据集前缀（`fur dataset`、`background dataset`）要放基础提示词最开头；V5 独有复杂度标签（low complexity … ultra complexity）等。

**现在代码里怎么写**

- `src/constants/model-strengths.ts`：`NOVELAI_PROMPT_SYNTAX` 加五条型号条目（标签为主、V5 可带短句、强调语法、22 人、`Text:` 放最后、质量串在末尾）。
- `src/features/assistant/skills/builtin/tag-model-prompts/references/novelai.md`（标注 2026-11-27 对过网页端）：最细的一份，含 Medium Effort、精确参考、漫画分格、容量和默认参数，并写明质量标签和 UC 预设由界面的开关加、不要手写。
- `TAG_BASED_GENERATION_PROMPT_RULE`（同在 `model-strengths.ts`，所有标签模型共用）：示例是「masterpiece, best quality, 1girl, …」，并写「tag vocabulary is English-normalised」。
- 合成层：`src/lib/novelai-compose.ts`（`english text` 标签、`Text:` 块、互动标签）。

**差距**

- 与官方一致度最高的一族。
- 共用规则的示例把质量词放在最前，而 NovelAI 官方放最后，且技能文件写了「不要手写质量标签」。同一轮系统提示里两句话打架。
- 官方说 V5 支持日语等多语言提示词；共用规则一律要求英文标签。对 V5 偏保守，不算错。

**建议改一处**：共用规则的示例去掉开头的质量词，改成「质量词按本模型自己的规则放」，让 NovelAI 的技能文件说了算。

### 5. LoRA 底模线（Comfy Runner 自托管）

**Anima（Cosmos-Predict2 DiT）—— 官方卡片已读**

- 来源：<https://huggingface.co/circlestone-labs/Anima>（无日期）。
- 标签小写、空格代替下划线（只有 score 标签带下划线）。
- 顺序：质量 / 年代 / 安全标签 → 1girl 等 → 角色 → 作品 → 画师 → 其余。
- 推荐正向前缀「masterpiece, best quality, score_7, safe,」；推荐负向「worst quality, low quality, score_1, score_2, score_3, artist name, blurry, jpeg artifacts, chromatic aberration」。
- 画师前必须加 `@`；权重有效但要比 SDXL 高，例「(chibi:2)」。
- 可以标签和句子混写，「Aim for at least 2 sentences」，极短提示词结果不稳。
- 30–50 步、CFG 4–5；Turbo 是 CFG 1、8–12 步。文字渲染差，只能写单词。
- Aesthetic 版建议正负向都别用 score 标签。
- 代码：`src/features/lora/constants/lora-prompt-dialects.ts` 的 `anima-dit` 与卡片基本逐条一致（负向少一个 chromatic aberration，步数写 28–30）。`model-strengths.ts` 的 `ANIMA_DIT_RUNNER` 条目较粗，没提 `@画师`、`score_7, safe`、空格代替下划线，文本编码器写成了「Qwen-Image」（卡片是 Qwen3 0.6B）。
- 差距：非 LoRA 台用的那条提示比 LoRA 台的薄。建议改一处：`ANIMA_DIT_RUNNER` 的提示直接复用 `anima-dit` 方言那几句。

**Z-Image Turbo —— 官方卡片只有参数，没有写法**

- 来源：<https://huggingface.co/Tongyi-MAI/Z-Image-Turbo>（论文 2025-11）。
- 8 步，「Guidance should be 0 for the Turbo models」，中英文字渲染强，示例是长段自然语言。没有成文的提示词规则。
- 代码：`z-image` 方言来自 2026-09-28 读的 250 条 Civitai 配方（长句、CFG 1、负向留空），与卡片的参数一致。
- 差距：无可对的官方写法；现有内容与卡片不冲突。不建议改。

**Qwen-Image 2.1 —— 官方 README 已读**

- 来源：<https://raw.githubusercontent.com/QwenLM/Qwen-Image-2.1/main/README.md>（权重 2026-09-20，Turbo 2026-10-09）。
- 示例都是长段自然语言，建议把短提示词扩写；文字放双引号。
- 透明底有固定句式：开头「This is an RGBA image with transparency.」，结尾「The image has alpha channel and the background is transparent.」。
- 最多 10 张参考图；原生 2K。Turbo 8 步、CFG 1。README 没讲负向和中英文差别。
- 代码：`model-strengths.ts` 的 `QWEN_IMAGE_21_RUNNER`（8 步 CFG 1、负向无效、中英文清楚描述、不加 SDXL / Pony 前缀）。`lora-prompt-dialects.ts` 里没有 qwen 这一族的方言。
- 差距：透明底句式没写。建议改一处：补上这两句固定句式（如果 Runner 工作流支持 RGBA 输出；我没查工作流）。

**Pony V6 XL —— 作者页已读（经 Civitai API）**

- 来源：<https://civitai.com/api/v1/models/257749>（无日期；网页版 403）。
- 模板「score_9, score_8_up, score_7_up, score_6_up, score_5_up, score_4_up, just describe what you want, tag1, tag2」。
- 来源标签 source_pony / source_furry / source_cartoon / source_anime；分级标签 rating_safe / rating_questionable / rating_explicit。
- 自然语言和标签都懂；「designed to not need negative prompts in most cases」；clip skip 2；Euler a、25 步。
- 代码：`PONY_DIFFUSION_V6` 条目与 `pony` 方言用三段式前缀（score_9, score_8_up, score_7_up）加来源标签，负向用 score_6 / 5 / 4；clip skip 2 在 `src/constants/runner-checkpoints.ts`。
- 差距：分级标签没写（想要全年龄图时 `rating_safe` 是官方给的手段）；作者说基本不需要负向，代码给了一串。三段式前缀是社区常用写法，不算错。建议改一处：补 `rating_safe` 一句。

**Illustrious 系 SDXL —— 没核实到成文写法**

- <https://huggingface.co/OnomaAIResearch/Illustrious-XL-v1.0> 只说「plain English descriptions, precise tags, or both」和原生 1536×1536；v2.0 卡片没有写法；官方用户指南页 <https://www.illustrious-xl.ai/updates/21> 抓到的是首页，没有正文。
- 代码：`SDXL_DIALECT`（质量词在前、`(tag:1.2)` 权重、不用 score 前缀）来自 Civitai 真实配方。
- 差距：无法对。标「未核实」。

**同一条线上的公共问题**：`src/services/kernel/prompt-compiler.service.ts` 给所有标签模型统一加「masterpiece, best quality, highres」前缀，并把空格换成下划线。这与 Pony（要 score 前缀）、NovelAI（质量词在末尾）、Anima（要空格）都不符。它仍被 `/api/generation/compile` 和 `/api/generation/plan` 调用。

---

## 视频

### 6. Kling（V3 Pro · O3 Pro · O3 视频编辑三档，经 fal）

**官方怎么说**

- 《Kling VIDEO 3.0 Model User Guide》<https://kling.ai/quickstart/klingai-video-3-model-user-guide>（2026-02-06）：
  - 没有固定公式，示例是把场景、运镜、动作、台词写在一起的散文。
  - 多镜头要先打开「Multi-Shot」开关；关着就只出单镜头。自定义分镜写「Shot 1, …」，每镜时长单独设。
  - 台词写「说话人（语气）：」，如「Mom (softly, in a surprised tone):」。
  - 台词原生支持五种语言：中、英、日、韩、西；其他语言「the model will translate it into English」。方言和口音在提示词里标注。
  - 时长 3–15 秒。
- 《Kling VIDEO 3.0 Omni Model User Guide》<https://kling.ai/quickstart/klingai-video-3-omni-model-user-guide>（2026-02-06）：素材用 @ 名字调用（@Element1、@Image）；分镜示例「Shot 1 (2s): Wide shot, …」；不带视频时最多 7 张图或元素，带视频时合计 4 个。
- fal 的 V3 Pro 接口说明 <https://fal.ai/models/fal-ai/kling-video/v3/pro/text-to-video/api>（无日期，复核）：
  - `prompt` 和 `multi_prompt` 二选一。
  - `multi_prompt`：每镜一条提示词（最多 512 字符）加时长，总长不超过 15 秒，「Requires shot_type 'customize'」。
  - `shot_type` 取 customize 或 intelligent，默认 customize；intelligent 是「lets the model determine the shot structure from a single prompt」。
  - `negative_prompt` 默认「blur, distort, and low quality」，最多 2500 字符。
  - `generate_audio` 的说明写的是支持中英文语音，其他语言翻成英文——与 Kling 官方的五种语言不一致，以哪边为准我没法判断。
- fal 博客 <https://blog.fal.ai/kling-3-0-prompting-guide/>（2026-02-05）：最多六个镜头；台词用「[Black-suited Agent, raspy, deep voice]: "Don't move."」；先写动作再写台词；用「Immediately,」这类连接词切换说话人。

**现在代码里怎么写**

- `src/constants/model-strengths.media.ts` 的 `KLING_BASE_HINT`：中英散文、无固定顺序；多镜头「lives in one prompt」写成「Shot 1 (3s): … Shot 2 (2s): …」，最多六个；台词 `[Name, voice]: "line"`；上限 2500 字符。V3 有负向，O3 没有。
- 请求构造：`workers/execution/src/providers/fal/video-request-builders.ts` 的 `buildKlingV3Pro` 只发 `prompt / duration / generate_audio / aspect_ratio / negative_prompt / cfg_scale`，不发 `multi_prompt`，也不发 `shot_type`。

**差距**

- 多镜头：官方和 fal 都把它做成开关或参数。应用只在一条 `prompt` 里写「Shot 1 (3s)」，`shot_type` 留在默认的 customize 又没给 `multi_prompt`。fal 页面没说这种组合会怎样，所以「写了分镜标签就会切镜头」这句在 V3 上没有官方依据。O3 的官方示例确实用「Shot 1 (2s):」。
- 台词语言：没写五种语言的限制。让角色说其他语言会被翻成英文。
- 「英文台词除人名外小写」这句在这次读的三页里都没找到出处。

**建议改一处**：V3 Pro 写了多个镜头时发 `shot_type: 'intelligent'`（改动最小），或改发 `multi_prompt`；先用一次真实生成验证哪种真的切镜头。提示里同时补一句台词语言限制。

### 7. Seedance（2.0 / 2.0 fast / 2.5，火山方舟与 BytePlus；fal 条目已下架）

**官方怎么说**

- 《Doubao-Seedance-2.5 系列提示词指南》<https://docs.volcengine.com/docs/82379/2607689>（无日期，复核）：
  - 顺序：素材指代 → 一句话概述（主体 + 地点 + 事件 + 风格 + 特殊运镜）→ 按时间轴或镜头逐段写 → 结尾补贯穿全片的机位、环境、声音。
  - 「镜头 N」「0-3 秒」「[1s-4s]」都能用；2.0 只认镜头序号，2.5 认整数秒时间戳。
  - 素材按上传顺序编号，写法有「@图片4」「图 1 的侠客」「图片 1 使用音频 1 音色」等。
  - 台词：示例用中文引号，如「男主播：“大品牌轮胎，伴你安心出行。”」；要区分语气时按「角色台词（情绪）：内容」拆开写。`{}` 只出现在一个「优化前」的例子里，优化后去掉了。
  - **【】在模板里是分节标题**（「【视频约束】」「【场景设定】」「【统一风格与约束】」）。页面没有把任何符号定为保留字符。
  - 画面文字用中文引号并说明位置；要准确拼写就把文字做成图片当参考素材。
  - 负向用自然语言：「无 bgm」「不要字幕」「画面不显示字幕、文字或标牌」，同时建议「尽量使用正向描述」。背景音乐约束失效时，在开头和结尾各写一遍。
  - 已知问题：强烈情绪词会让眼睛发光；角色错位时按出场顺序上传素材；复杂任务拆成几个简单任务。
- 《Doubao-Seedance-2.0 系列提示词指南》<https://docs.volcengine.com/docs/ark/seedance-2-0-prompt-guide?lang=zh>（无日期）：
  - 进阶公式「精准主体 + 动作细节 + 场景环境 + 光影色调 + 镜头运镜 + 视觉风格 + 画质 + 约束条件」。
  - 「模型对精确时间（如 0–3 秒）的支持不稳定」。
  - **特殊字符规范表**：（）音乐、<> 音效、{} 台词、【】字幕。
  - 小语种台词要标语种：「用日语说道{こんにちは}」；台词避免中英混用。
  - 推荐总共 4–5 个素材，不建议用满；人物超过 4 个稳定性下降；每个镜头只用一种运镜。
- 视频生成 API <https://docs.volcengine.com/docs/82379/1520757>（更新 2026.12.22）：
  - 「中文提示词不超过 500 字，英文提示词不超过 1000 词」。
  - 2.5 / 2.6 系列除中英外支持日、韩、西、葡、印尼、马来、泰、阿、越；2.0 系列支持西、印尼、葡、日。
  - 没有负向参数。
  - **型号列表里已有 Seedance-2.6、2.6-flash、2.5-flash、2.0-mini。**
  - 2.6 的提示词指南页 <https://docs.volcengine.com/docs/ark/seedance-2-6-prompt-guide?lang=zh> 存在但正文没抓到。

**现在代码里怎么写**

- `model-strengths.media.ts` 的 `SEEDANCE_COMMON`（2.0 和 2.5 共用）：顺序是全局一行 → 素材绑定 → 分镜 → 声音一行；「Write section names plainly (全局设定：) — never inside 【】 or <>」；保留字符（）音乐、<> 音效、{} 台词、【】字幕；每镜一个运镜；没有负向字段；500 字以内。
- 时间轴按代区分：2.0 认「镜头N」标签，2.5 认整数秒。素材在方舟写「图片1 / 视频1 / 音频1」。
- `src/constants/seedance-prompt-plan.ts` 的控制规则，以及技能文件 `skills/builtin/seedance-prompts/references/seedance-2-{0,5}.md`，内容相同。

**差距**

- 2.0 的规则（符号表、只认镜头序号、每镜一个运镜、500 字）与 2.0 官方指南一致。
- **2.5 沿用了 2.0 的符号表**。2.5 官方指南没有这张表：台词用引号加「角色（情绪）：」，【】当分节标题用。代码对 2.5 说「分节名绝不能放进【】」「台词用 {}」，与 2.5 官方模板相反。owner 9 月的拍摄记录可能是在 2.0 上得出的，2.5 上需要实测一次再定。
- 小语种台词要标语种（2.0 指南原话）代码里没有。站内常写日语台词，这条有用。
- 2.5 的顺序官方是「素材在最前」，代码是「全局一行在最前」。差别不大。
- 2.6 已上线，目录没有；2.6 的写法没核实到。

**建议改一处**：把 `SEEDANCE_COMMON` 里的符号那两句从共用段挪到 2.0 专用段，2.5 改成官方 2.5 的写法（台词用引号 + 角色（情绪）：，分节可用【】），并加一句「非中英文台词标明语种」。改前在 2.5 上各跑一条对照。

### 8. MiniMax H3（官方 API 全球站与国内站 · fal 的 Max Turbo · 自托管 PRISM 与 Official）

**官方怎么说**

- 开源仓库里的写作指南 <https://huggingface.co/MiniMaxAI/MiniMax-H3/blob/main/docs/VIDEO_PROMPT_WRITING_GUIDE_base_en.md>（无日期，提交约 5 个月前）：
  - 三个固定字段：`integrated_multimodal_description`（画面、动作、镜头、说话人、台词、画内声音的时间线）、`overall_soundscape`（1–4 句环境与动作声）、`non_diegetic_music`（1–3 句配乐，或 N/A）。
  - 第一个镜头写「[Shot 1]」不带时间；之后「[Shot 2] At 00:03.500, the camera cuts to...」，时间严格递增。
  - 说话人固定编号「(S1)」；台词放 `<d>` 标签并带语种，如「<d>[English] ...</d>」，原文逐字保留。画外音写「says in an off-screen voiceover」。
  - 画面文字放英文双引号，不翻译。
  - 运镜写进句子里，可加幅度和速度修饰（with small amplitude / at slow speed）。
  - 关键帧任务第一行是指令，图片写作 `<Picture 1>`。
  - 只有距离或角度小变化时，优先用运镜而不是切镜头。
- API 参考 <https://platform.minimax.io/docs/api-reference/video-generation-v2-create>（无日期）：
  - 提示词最长 7,000 字符，H3-Max 是 50,000。
  - 没有 `prompt_optimizer`；Max 和 Max-Turbo 有 `extra.prompt_expansion_mode`（disabled / balanced / quality）。
  - 首尾帧与参考不能混用；参考文件最多 12 个。时长 4–15 秒（Max 系 5–15）。`generate_audio` 默认开。没有负向参数。
  - 没有规定提示词里怎么指代素材，唯一的例子是「Voice timbre follows reference audio 1.」。
  - 型号列表里还有 H3-Highspeed、H3-Lite、H3-Max、H3-MG、H3-NC。

**现在代码里怎么写**

- `model-strengths.media.ts` 的 `MINIMAX_H3_HINT`：三个带标签的英文段、[Shot 1] 与带时间的 [Shot 2]、(S1) 与 `<d>[Chinese]原文</d>`、画面文字双引号、4–15 秒、7000 字符、素材写 Image 1 / Video 1 / Audio 1、首尾帧与参考不混用。
- 自托管四条写得很短，只有参考款提到 `<Picture 1>`。
- fal Max Turbo 那条写「fal performs balanced prompt expansion」。

**差距**

- API 款与官方一致。
- 自托管款跑的是同一套权重，但提示里没有三段格式，只说「用自然语言描述」。开源指南正是给这套权重写的。
- 素材指代：官方 API 页没有规定写法，代码的「Image 1」是合理约定，不是官方语法；开源指南用 `<Picture N>`。

**建议改一处**：自托管四条的提示复用 `MINIMAX_H3_HINT` 的三段格式（参考图改写成 `<Picture N>`）。

### 9. MAGI-2（Sand AI 官方直连）

**官方怎么说**

- 官方提示词指南 <https://sand.ai/resource/magi-2-prompt-guide/>（无日期，页脚 ©2026）：
  - 基础结构：参考说明（可选）→ 概述 → 事件顺序 → 画面与声音的连贯要求。
  - 进阶结构 12 节，从「参考素材与连贯」到「逐镜时间线」「声音与文字」「连贯检查」。
  - 时间线写法：「Shot 1 | 0–3 seconds | Getting ready to pay」；「At 3 seconds, hard cut to a low-angle medium shot.」；「Use 0.3 seconds of slow motion during the leap.」。时间码只用于执行，不会出现在画面上。
  - 时间线总长与所选时长不一致时，内容会被按比例压缩。
  - 参考图写作 `@Image1`、`@Image2`，与上传顺序一致；要说清取哪一部分（例如只取脸）。
  - 声音用散文写并挂在时间点上；持续的环境声只写一次。没有「Audio:」行这种语法。
  - 排除用平常话写：「No background music, dialogue, narration, subtitles, or watermark.」
  - 提示词最长 20,000 字符；提示词增强默认开；比例六种，含 21:9。
  - 常见失败：原地踏步配滚动背景、把整段视频加速来假装奔跑、每个镜头主体都钉在同一位置。
- 发布文 <https://sand.ai/blog/magi-2>（2026-11-24）：最长 30 秒、1080p、25 fps，原生音画同出；参考最多 10 图 + 5 视频 + 5 音频。
- 开源预览版卡片 <https://huggingface.co/sand-ai/MAGI-2-preview>：训练用的说明文字「long and structured」，短提示词用不满它，建议先过一遍提示词增强。

**现在代码里怎么写**

- `model-strengths.media.ts` 的 `MAGI_2_HINT`：中英散文、最长 15,000 字符、按时间顺序写多镜头、「Close with an explicit Audio: line」、没有负向字段、素材写 Image 1 / Video 1 / Audio 1。
- `maxPromptChars: 15_000`（`src/constants/models/video.ts`）。`docs/references/providers.md` 写的比例是五种，没有 21:9。

**差距**

- 素材写法：官方是 `@Image1`，代码是「Image 1」。
- 「Audio:」收尾行来自第三方（Runware 的指南 <https://runware.ai/docs/models/sandai-magi-2/guides/prompting.md>），官方是把声音挂在时间点上。
- 时间线：官方有明确的逐镜格式和「At N seconds, hard cut…」，代码只说「按时间顺序」。
- 字符上限官方指南写 20,000，代码 15,000（Runware 也写 15,000）。接口实际限制是哪个没核实；代码取小的一边不会出错。

**建议改一处**：按官方指南重写 `MAGI_2_HINT`：`@Image1` 指代、「Shot N | 起–止 seconds | 小标题」时间线、声音跟着时间点写。

---

## 音频

### 10. ElevenLabs（音效 `eleven_text_to_sound_v3` · 音乐 `music_v2_5`；语音 `eleven_v3` 已下架）

**官方怎么说**

- 语音最佳实践 <https://elevenlabs.io/docs/best-practices/prompting/eleven-v3>（无日期）：页面现在讲 **Eleven v4（`eleven_v4`）** 和 v3，并推荐 v4。方括号音频标签（[laughs]、[whispers]、[sighs]）；省略号加停顿，大写加强调；v4 和 v3 都不支持 SSML 的 break 标签；多人对话按「Speaker 1: [excitedly] …」写。页面不再提稳定度滑块，也没写字符上限。
- 音效接口 <https://elevenlabs.io/docs/api-reference/text-to-sound-effects/convert>（无日期）：`model_id` 可选 v2（默认）或 v3；`duration_seconds` 0.5–30，不填由模型定；`prompt_influence` 0–1，默认 0.3；`loop` 布尔。没写文本上限。
- 音乐接口 <https://elevenlabs.io/docs/api-reference/music/compose>（无日期）：`prompt` 与 `composition_plan` 二选一；`music_length_ms` 3000–600000，只和 `prompt` 一起用；`force_instrumental`「guarantees that the generated song will be instrumental」，只和 `prompt` 一起用；`model_id` 默认 `music_v1`。没写 `prompt` 的字符上限。
- 音效和音乐的专门写法指南没找到：`…/prompting/sound-effects` 和 `…/prompting/eleven-music` 两个地址打开的都是语音那一页。语音页里只有一句相关的：复杂音效拆成小段分别生成再手工合成。

**现在代码里怎么写**

- `model-strengths.media.ts`：`ELEVENLABS_SFX_HINT`（描述声音本身：来源、材质、空间、话筒位置；用顺序词写序列；0.5–30 秒；`prompt_influence`；不用标签）、`ELEVENLABS_MUSIC_HINT`（4100 字符内；流派、情绪、配器、速度、年代；`prompt` 与 `composition_plan` 互斥；「Say "instrumental" explicitly」）、`ELEVENLABS_V3_HINT`（标签要可听见；不支持 SSML；「Tags only respond while stability sits on Creative or Natural」；5000 字符）。
- 应用不发 `force_instrumental`（全仓只在提示文字里出现「instrumental」）。

**差距**

- 参数范围与接口页一致。
- 纯音乐：官方有保证生效的 `force_instrumental`，应用靠提示词里写「instrumental」。
- 音乐 4100 字符、音效和音乐的具体写法（五个问题的顺序、话筒位置）在这次读到的官方页里没有出处，标「未核实」。
- 音效条目标题写「v2」，实际发的是 v3 型号（小事）。
- 语音：官方已到 v4；应用里语音款是下架状态，现在不影响。v3 那句「稳定度滑块」在现行页面找不到了。

**建议改一处**：用户要纯音乐时发 `force_instrumental: true`，不再只靠提示词。

### 11. Fish Audio（`s2.1-pro` · `s2.1-pro-free` · `drama-3`）

**官方怎么说**

- 情绪控制页 <https://docs.fish.audio/developer-guide/core-features/emotions>（无日期；<https://docs.fish.audio/api-reference/emotion-reference> 内容相同）：
  - S2 系（S2-Pro、S2.1-Pro）用方括号自由描述；S1 用圆括号固定标签，2026-12-31 退役。
  - S3 Pro 与 Drama 3 用同样的方括号，另加成对标签，只改它包住的词，例 `<whisper>Go on without me.</whisper>`。
  - 句子级情绪提示「usually work best at the beginning of sentences」；语气和音效可以放任意位置。
  - 每句一个主情绪，「Maximum of 3 combined emotions per sentence recommended」。
  - 音效后面跟对应的字，如 [laughing] 后写「Ha, ha, ha」；[sobbing] 这类是可选。
  - 停顿用 [break] 和 [long-break]。强调写在词前：「This is [emphasis] really important.」
  - 短文本里别堆标签；括号里的描述别太长。
- 型号页 <https://docs.fish.audio/developer-guide/models-pricing/models-overview>（无日期）：**`s3-pro` 是现行推荐款，`s3-pro-free` 是现行免费款；`s2.1-pro` 和 `s2-pro` 标为 Legacy**；`drama-3` 现行。
- Drama 3 七个成对标签的完整列表（whisper / emphasis / soft / fast / slow / stress / forceful）在官方这两页没列全，只在 ComfyUI 的合作文档 <https://docs.comfy.org/tutorials/partner-nodes/fishaudio/drama-3.md> 里见到（搜索结果摘要，没逐页读）。
- 多说话人的 `<|speaker:0|>` 写法在这次读的官方页里没出现。

**现在代码里怎么写**

- `model-strengths.media.ts`：`FISH_AUDIO_HINT`（提示词就是台词本身；方括号自由提示，可在句首或句中；音效后要跟字；多说话人 `<|speaker:0|>`；无字符上限）、`FISH_AUDIO_DRAMA_3_HINT`（方括号任意语言、七个成对标签、多说话人）。
- `ADAPTER_PROMPT_HINTS`（`model-strengths.ts`）里 Fish 那条写「use at most three in a script」。
- 停顿写的是 [pause]。

**差距**

- 主体一致。
- 停顿标签官方是 [break] / [long-break]，代码写 [pause]。S2 是自由描述，[pause] 也许能用，但官方给的是另外两个。
- 「整段最多三个」比官方的「每句最多三个情绪组合」更严，长台词会被压得太平。
- 多说话人语法和七个成对标签这次没在官方页核实到。
- 型号：S2.1 Pro 已成旧款，S3 Pro 是现行款（阵容问题，交月审）。

**建议改一处**：停顿改写成 [break] / [long-break]，并把「整段三个」改成「每句一个主情绪」。

---

## 其他型号（简记）

- **Gemini Omni Flash**（`gemini-omni-1.1-flash`，在售）：官方页 <https://aistudio.google.com/docs/omni>（无日期，复核）写明 `<FIRST_FRAME>` `<LAST_FRAME>` `<IMAGE_REF_0>` `<VIDEO_REF_0>` 这些标记「are deprecated and unsupported in future models」，改为「Describe how each image or video should be used in natural language instead」；`gemini-omni-1.1-flash` 已弃用，请求转到 `gemini-omni-1.2-flash`。代码的 `GEMINI_OMNI_FLASH_HINT` 还在教助手写 `<IMAGE_REF_0>` 和 `<FIRST_FRAME>`，型号也还是 1.1。**这条是确定过时的**，应改成自然语言说明每张图的用途，并把型号换成 1.2。「只评估过英文」「[0-3s] 节拍」两句在现行页面没找到。
- **Wan 3.0**：官方指南 <https://help.aliyun.com/zh/model-studio/wan3-video-generation-prompt-guide>（无日期）与代码的 `WAN_30_HINT` 逐条对得上（第1个镜头[0-3秒]、角色说：“…”、画外音、无台词 / 无bgm、图1 / 视频1 / 音频1、负向清单、每段 2–5 秒）。无差距。
- **HappyHorse、Ideogram 4.5、Krea 2 Turbo、MOSS Image、Veo 3.1、LTX-2.3、FLUX 系、Recraft、PixAI**：这次没读官方页。后五类在目录里是下架状态。

---

## 汇总表

| 模型                      | 写法要点                                                                                                          | 官方页面                                                                       | 核实日期                 | 代码位置                                                        |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ------------------------ | --------------------------------------------------------------- |
| GPT Image 2 / 2.5 / 2.6   | 自然语言，可分节；文字放引号并写位置字体；改图写 change only + 保留清单；按序号指代多图；无负向字段，约束可直接写 | developers.openai.com/api/docs/guides/image-prompting                          | 2026-12-23               | `src/constants/model-strengths.ts`                              |
| Gemini 图片               | 叙述段落；正面描述；多图说清各取什么；2.1 是 10 物体 + 4 人物；Lite 不适合多参考                                  | aistudio.google.com/docs/image-generation                                      | 2026-12-23               | 同上 `GEMINI_PROMPT_FORMULA`                                    |
| Seedream 5.x              | 主体 + 行为 + 环境；中文 300 字内；多图写图一 / 图二；文字放双引号；**无负向字段**                                | docs.volcengine.com/docs/82379/1829186 · /1541523                              | 2026-12-23（页面 12-21） | 同上 `SEEDREAM_PROMPT_SYNTAX`                                   |
| NovelAI V4.5 / V5         | 标签为主，V5 可带短句；`1.3::tag ::`；质量词由界面加在末尾；`Text:` 放最后                                        | docs.novelai.net/en/image/ 各页                                                | 2026-12-23               | 同上 + `skills/builtin/tag-model-prompts/references/novelai.md` |
| Anima                     | 小写空格标签；masterpiece, best quality, score_7, safe；@画师；权重要更高；可混句子                               | huggingface.co/circlestone-labs/Anima                                          | 2026-12-23               | `src/features/lora/constants/lora-prompt-dialects.ts`           |
| Z-Image Turbo             | 长段自然语言；8 步；guidance 0                                                                                    | huggingface.co/Tongyi-MAI/Z-Image-Turbo（只有参数）                            | 2026-12-23               | 同上                                                            |
| Qwen-Image 2.1            | 长段自然语言；文字双引号；透明底固定句式；Turbo 8 步 CFG 1                                                        | github.com/QwenLM/Qwen-Image-2.1 README                                        | 2026-12-23               | `model-strengths.ts` `QWEN_IMAGE_21_RUNNER`                     |
| Pony V6 XL                | score 前缀 + source 标签 + rating 标签；基本不用负向；clip skip 2                                                 | civitai.com/api/v1/models/257749                                               | 2026-12-23               | `lora-prompt-dialects.ts` `pony`                                |
| Illustrious 系            | 标签或英文描述都行（官方只说到这）                                                                                | 未找到成文写法                                                                 | 未核实                   | `lora-prompt-dialects.ts` `SDXL_DIALECT`                        |
| Kling V3 / O3             | 散文；多镜头靠开关或 `multi_prompt`；台词「说话人（语气）：」；五种语言                                           | kling.ai/quickstart/klingai-video-3-model-user-guide（2026-02-06）· fal 接口页 | 2026-12-23               | `src/constants/model-strengths.media.ts` `KLING_*`              |
| Seedance 2.0              | 镜头1 / 镜头2 分镜，时间戳不稳；（）<>{}【】符号表；小语种标语种                                                  | docs.volcengine.com/docs/ark/seedance-2-0-prompt-guide                         | 2026-12-23               | 同上 + `src/constants/seedance-prompt-plan.ts`                  |
| Seedance 2.5              | 素材 → 概述 → 时间轴 → 结尾；整数秒时间戳；台词用引号；【】是分节标题                                             | docs.volcengine.com/docs/82379/2607689                                         | 2026-12-23               | 同上                                                            |
| MiniMax H3                | 三个固定字段；[Shot N] + 时间；(S1) + `<d>[语种]…</d>`；7000 字符                                                 | huggingface.co/MiniMaxAI/MiniMax-H3 写作指南 · platform.minimax.io 接口页      | 2026-12-23               | `model-strengths.media.ts` `MINIMAX_H3_HINT`                    |
| MAGI-2                    | 参考 → 概述 → 事件 → 连贯；`Shot 1 \| 0–3 seconds \| …`；`@Image1`；声音挂时间点                                  | sand.ai/resource/magi-2-prompt-guide/                                          | 2026-12-23               | 同上 `MAGI_2_HINT`                                              |
| ElevenLabs 音效 / 音乐    | 音效 0.5–30 秒、prompt_influence；音乐 prompt 与 plan 互斥、`force_instrumental`                                  | elevenlabs.io/docs/api-reference/…（只有接口页）                               | 2026-12-23               | 同上 `ELEVENLABS_*`                                             |
| Fish Audio S2.1 / Drama 3 | 提示词即台词；方括号自由提示；句首最稳；[break]；Drama 3 加成对标签                                               | docs.fish.audio/developer-guide/core-features/emotions                         | 2026-12-23               | 同上 `FISH_AUDIO_*`                                             |
| Gemini Omni Flash         | 用自然语言说明每个素材的用途；旧标记已弃用                                                                        | aistudio.google.com/docs/omni                                                  | 2026-12-23               | 同上 `GEMINI_OMNI_FLASH_HINT`                                   |
| Wan 3.0                   | 第1个镜头[0-3秒]；无台词 / 无bgm；图1 / 视频1 / 音频1；负向清单                                                   | help.aliyun.com/zh/model-studio/wan3-video-generation-prompt-guide             | 2026-12-23               | 同上 `WAN_30_HINT`                                              |

---

## 六处差距，按影响排

1. **Seedream 负向提示词**：官方无此字段、Worker 不发，写法表却说有。**2026-12-24 已改**：火山方舟 / BytePlus 直连的 8 条改成 `unsupported`，那句话换成「要排除的写进正文」；经 fal 的 3 条没核实端点，照旧。
2. **Seedance 2.5 符号**：2.5 官方模板与代码规则相反（【】、{}）。先实测，再把符号规则拆成 2.0 专用。
3. **Kling V3 多镜头**：是参数不是文字。验证后发 `shot_type` 或 `multi_prompt`。
4. **Gemini Omni Flash 标记**：官方已弃用，型号也已换代。
5. **MAGI-2 指代与时间线**：改用官方的 `@Image1` 和逐镜格式。
6. **GPT Image 2.5 / 2.6 提示太薄**：补文字规则、保留清单、约束可直写。

另有一处内部不一致，不涉及官方：`prompt-compiler.service.ts` 对所有标签模型用同一个质量前缀和下划线。

## 每月复查清单

现有的月审文档 `docs/references/model-catalog.md` 管「阵容怎么变」，上次全量日期是 2026-08-21。写法复查可以挂在同一次月审里，每个模型只看下面列的页面。

| 模型                         | 每月重看的页面                                                                                                                           | 算作「有变化」的情况                                                                           |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| GPT Image                    | developers.openai.com/api/docs/guides/image-prompting · /image-generation                                                                | 页面标题里的型号变了；八条原则增减；`quality` / `complexity` 档位变了；`gpt-image-2` 被标弃用  |
| Gemini 图片                  | aistudio.google.com/docs/image-generation                                                                                                | 型号表增减；参考图上限表变了；最佳实践或限制列表变了                                           |
| Seedream                     | docs.volcengine.com/docs/82379/1829186 · /1541523 · docs.byteplus.com/en/docs/modelark/seedream-5-5                                      | 页面「最近更新时间」变了；出现 `negative_prompt`；字数建议变了；组图支持的型号变了；型号名增减 |
| NovelAI                      | docs.novelai.net/en/image/ 下的 models · qualitytags · textrendering · strengthening-weakening · multiplecharacters · tags               | 出现新型号；质量串变了；文字长度或语言变了；人数上限变了                                       |
| Anima / Qwen-Image / Z-Image | 各自的 Hugging Face 卡片或 GitHub README                                                                                                 | 推荐前缀、负向、步数、CFG 变了；出了新版本                                                     |
| Pony / Illustrious           | civitai.com/api/v1/models/257749；Illustrious 官方站的用户指南                                                                           | 模板变了；找到了 Illustrious 的成文写法                                                        |
| Kling                        | kling.ai/quickstart 下两篇用户指南；fal 的 V3 与 O3 接口页                                                                               | 指南日期变了；`multi_prompt` / `shot_type` / `negative_prompt` 定义变了；台词语言增减          |
| Seedance                     | docs.volcengine.com/docs/82379/2607689 · /docs/ark/seedance-2-0-prompt-guide · /docs/ark/seedance-2-6-prompt-guide · /docs/82379/1520757 | 接口页更新时间变了；型号列表增减；符号约定或时间戳说明变了；字数建议变了                       |
| MiniMax H3                   | Hugging Face 仓库里的写作指南（看提交时间）；platform.minimax.io 接口页                                                                  | 三个字段名或标签语法变了；字符上限、时长、型号列表变了                                         |
| MAGI-2                       | sand.ai/resource/magi-2-prompt-guide/                                                                                                    | 结构、时间线写法、`@Image1` 写法、字符上限、比例变了                                           |
| ElevenLabs                   | elevenlabs.io/docs/best-practices/prompting/eleven-v3；音效与音乐两个接口页                                                              | 出现音效或音乐的专门写法页；参数范围或默认型号变了                                             |
| Fish Audio                   | docs.fish.audio 的 emotions 页与 models-overview 页                                                                                      | 型号状态变了（S2.1 退役日期）；标签规则变了；列出了成对标签全表                                |
| Gemini Omni / Wan 3.0        | aistudio.google.com/docs/omni；help.aliyun.com 的万相 3.0 指南                                                                           | 型号换代；标记或分镜写法变了                                                                   |

做法上两点：

- 多数页面没有日期，只有火山的页面标了「最近更新时间」。没日期的页面只能逐条对内容，每月把上表「算作有变化」那一列过一遍即可。
- 每条写法常量上方已有来源链接的注释。复查后在同一处补一行核实日期，下次就知道哪条多久没看过。

## 没能核实的

- Seedream 5.5 的专门教程（BytePlus 页只抓到标题）；`<bbox>` 的成文规则；5.0 基础款和 5.0-lite 型号现在是否还在、组图归谁。
- Seedance 2.6 的提示词指南（页面存在，正文没抓到）。
- Illustrious 的官方写法；Z-Image Turbo 的官方写法（卡片只有参数）。
- ElevenLabs 音效与音乐的专门写法页（没找到）；音乐 4100 字符上限的出处；v3 稳定度滑块那句的出处。
- Fish Audio 多说话人 `<|speaker:0|>` 语法与 Drama 3 七个成对标签的官方全表。
- Kling：在一条 `prompt` 里写「Shot 1 …」而不发 `shot_type` 时 fal 实际怎么处理；台词语言到底是五种还是两种；「英文台词小写」的出处。
- MAGI-2 接口的真实字符上限（官方指南 20,000，代码 15,000）。
- GPT Image `maxPromptChars: 32_000` 的出处。
- 所有结论都来自网页抓取的摘要，没有跑任何一次真实生成来验证。
