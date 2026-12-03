# MiniMax H3 自建 Modal Runner 设计稿

> 状态：**方向已定（2026-12-03）** · 当前阶段：**Step 0 Modal 探针 → 切片 1 → 切片 2**  
> 分支：`feat/minimax-h3-modal-runner`

## 1. 目标与定位

站内已有官方 MiniMax H3 API 与 MAGI-2（直连 BYOK）。自建 Modal `H3Runner` 不替代托管 API，而是补齐托管 API 无法提供的三件事：

1. **无审查社区融合底模 + 无审查文本编码器**（`Qwen3-VL-32B-Ultra-Heretic`）
2. **自定义 LoRA 挂载**（切片 1 全局挂载；切片 2 支持一采 / 二采独立槽位）
3. **双采潜空间放大 + 潜空间无损续拍**（复刻阿喵喵 & 熙云双采接续工作流核心算子，解决像素末帧续拍逐段劣化问题，并原生保留同步立体声音频）

**权限与成本护栏（owner 2026-12-03 定 · 方案 B）**：对所有注册用户开放少量体验额，经 `GenerationJob` 新增 `outputType` + `quotaUnits` 两列在 Postgres 事务锁内执行四道正交闸门——① 生图 Runner 桶（100/人/月、600/全站/月）与 H3 视频桶彻底隔离；② H3 按算力格扣额（480p = 1 格、Pass 2 精修 = 2 格、1080p 双采 = 3 格，7–10s 翻倍），每人 15 格/月 + 全站非管理员 25 格/天漏桶 & 200 格/月硬顶（`ADMIN_USER_IDS` 与 `H3_EXEMPT_USER_IDS` 豁免且不计入非管理员共享池），并设 `H3_PUBLIC_ENABLED=false` 应急一键退回仅管理员；③ H3 非管理员并发限 1 条/人、全站非管理员排队限 3 条；④ 全平台 AI 视频（含 BYOK）加 20 条/天、200 条/月防 R2 存储滥用上限。

---

## 2. 架构决策（方案 A · 已定）

### 2.1 隔离部署（零爆炸半径）

- 独立 Modal App：**`pixelvault-h3-runner`**（[`workers/runner-modal/h3_app.py`](../../workers/runner-modal/h3_app.py)），不改动现网出图 `pixelvault-runner`（`MainRunner` / `QwenRunner` / `Tagger`）。
- 独立 Modal Volume：**`pixelvault-h3-models`**，与 300GB 出图卷彻底隔离，防止 70GB+ 视频权重触发 LRU 洗掉 SDXL / Anima / MOSS 权重。
- 复用现有 Modal Secrets：`pixelvault-runner-token`（Bearer 鉴权）与 `pixelvault-runner`（`CIVITAI_KEY`）。
- GPU 与成本护栏：`gpu="H200:1"`（141GB 显存，加载约 51GB 权重后仍留 ~90GB，零卸载零分块）、`max_containers=1`、`scaledown_window=30`、`timeout=900`。
- GPU Snapshot：Step 0 **默认不开全权重 GPU Snapshot**，先实测干净冷启动与热容器耗时，再用真数据判断是否仅快照 ComfyUI 环境。

### 2.2 独立 ComfyUI 原生执行器（不走 RunPod 图片 handler）

- ComfyUI 钉死 **`v0.46.3`**（`cab5f4e13b83c58482cd514afb22ca925e117638`，原生含 `EmptyMiniMaxH3LatentAV` / `MiniMaxH3ReferenceToVideo` / `MiniMaxH3SigmaShift` / `BlockSparseAttention` / `LatentUpscaleModelLoader` / `CreateVideo` / `SaveVideo`）。
- 自定义节点仅安装 **`AraneaQwQ/ComfyUI-ximiao-H3-Toolbox`**（钉死 `fa0db970dbab529170dc9128012ceaeed0ca38a1`），仅在私有 Modal 容器构建时 `git clone` 原样安装，不向 ANTEI 仓库合入 GPLv3 代码。
- 去掉 `rgthree`、`Easy-Use`、`ReferenceHub`、`ReservedVRAM` 等 UI 节点，用纯代码直连 ComfyUI 原生节点 + Toolbox 无头算子：
  - `AmiaomiaoH3_TwoPassSigmas` / `AmiaomiaoH3_SecondPassPrepare`
  - `AmiaomiaoH3_MiniMaxH3MotionContextClipStream` / `Trim` / `SaveLatent` / `LoadLatent`
  - `AmiaomiaoH3_MiniMaxH3OverlapRestoreClipStream`
- 执行器（[`workers/runner-modal/h3/handler.py`](../../workers/runner-modal/h3/handler.py)）直连 ComfyUI `/prompt` + `/ws` + `/history`，支持：
  - 输入文件（参考图 / 参考音视频 / 上一段 Pass1 & Pass2 Latent）直接流式落盘至 `/comfyui/input/`，不经 base64 内存膨胀；
  - 实时 WebSocket 阶段上报（`downloading_models` → `pass1_sampling` → `upscaling_3d` → `pass2_sampling` → `decoding_video` → `uploading_output`）；
  - 多产物预签名直传 R2（`video.mp4` + `poster.jpg` + `pass1_latent.safetensors` + `pass2_latent.safetensors`），`finally` 清理临时文件。

### 2.3 钉死权重清单与自描述底模配方（2026-12-03 核验）

| 角色                       | 目录（`/runpod-volume/models/`） | 仓库 & Revision                                                                                            | 文件名                                                             | 大小     | SHA-256                                                            |
| -------------------------- | -------------------------------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ | -------- | ------------------------------------------------------------------ |
| 底模 1：写实无审查（默认） | `diffusion_models/`              | `OliviaRossi/Minimax-h3_Singularity-x-10Eros-Max_PRISM` @ `f35f94f7a09d48f637649f665a4d468784187468`       | `Minimax-h3_Singularity_x_10Eros-Max_PRISM_int8.safetensors`       | 18.89 GB | `a8023aa1770ffaf689e5141f655a0a4cd6688296f67fa01819d6f4b06a77f188` |
| 底模 2：官方参考一致性     | `diffusion_models/`              | `Comfy-Org/MiniMax-H3` @ `4b53a35191437de05370da548e59aeabe2a5a09a`                                        | `minimax_h3_ref2va_pruned_int8_convrot.safetensors`                | 19.53 GB | `9255f52b6677845ad238f20dfaafa94727053694127ab7f255c048f0f9365779` |
| 无审查文本编码器           | `text_encoders/`                 | `ethanfel/Qwen3-VL-32B-Ultra-Heretic-H3-ComfyUI-INT8-ConvRot` @ `e8967f6a39ea5b4939a1aff81be3e8706490c0e8` | `qwen3vl_32b_h3_ultra_uncensored_heretic_int8_convrot.safetensors` | 24.55 GB | `d84547412144b7c50a6ec77437a889b869d3ace88da77ef1775d3d2a4901c192` |
| Video VAE                  | `vae/`                           | `Comfy-Org/MiniMax-H3` @ `4b53a35191437de05370da548e59aeabe2a5a09a`                                        | `minimax_h3_video_vae_fp16.safetensors`                            | 4.85 GB  | `7c1f131492e7eddacaac9069a61b81bdd39de5cc96561e677c5eab1cdce5e522` |
| Audio VAE                  | `vae/`                           | `Comfy-Org/MiniMax-H3` @ `4b53a35191437de05370da548e59aeabe2a5a09a`                                        | `minimax_h3_audio_vae_fp32.safetensors`                            | 0.56 GB  | `8e505d95dd1561d47abd43d4238fd40d9bb1ae9e147ed0a4cba778d76ae4db48` |
| 加速 LoRA                  | `loras/`                         | `drbaph/MiniMax-H3-Turbo-Lora-ComfyUI` @ `bb2bc497cbaca89dadd0bcf1856eed4f8275be20`                        | `minimax_h3_turbo_v4_step600_ema_pruned_comfyui.safetensors`       | 0.58 GB  | `7098acf3ee75028fd9fcd948f50fcc8d995057fabb76f86bd3ca2c0ffc58e409` |
| 3D Latent Upscaler         | `latent_upscale_models/`         | `LBH-123-AI/Minimax_h3_latent_Upscaler` @ `85a0187096046badc0a71ab6bd6be182ab06c0f4`                       | `minimax_h3_latent_upscaler_3d_conv_v1_fp16.safetensors`           | 0.64 GB  | `043e5a48e161610ef6c3ea974645220354d06fa618abca15f76d084812eb55c2` |

> 每个底模在代码内自带配方（`needs_turbo_lora`、`turbo_strength`、`first_steps`、`second_steps`、`extra_steps`、`shift_video`、`shift_audio`），前台只选底模，不暴露易翻车的手调旋钮。

### 2.4 三种采样模式 & R2 存储生命周期

- **单采快抽（`pass1`）**：低分快速出片（如 768×448 / 124 帧），保存 MP4（永久）+ `pass1_latent.safetensors`（14 天）。
- **一键二采精修（`pass2_refine`）**：复用已有 `pass1_latent.safetensors`（`stock_format=True`）过 `3D Latent Upscaler` + 4 步精修，动作构图 100% 锁死，产出 1080p 成片 + `pass2_latent.safetensors`（14 天）。
- **直接双采（`two_pass`）**：一次跑完一采 + 3D 放大 + 二采，保存成片 + Pass1 & Pass2 Latent（14 天）。
- **Latent 指针零新表**：Latent 指针（`pass1LatentKey` / `pass2LatentKey` / `width` / `height` / `frames` / `checkpointId` / `expiresAt`）随 `providerMetadata` 写入现有 `Generation.snapshot.executionCallback.providerMetadata`；配额记账仅在 `GenerationJob` 做一次两列增量迁移（`20261203140000_generation_job_quota_units`：`outputType` + `quotaUnits`）。
- **R2 生命周期**：Latent 统一落 `runner-h3-latents/{userId}/{jobId}/`，配合 Cloudflare R2 14 天自动删除规则；过期后续拍自动降级回画布末帧图续拍。

---

## 3. 前端设计（已定 · 4 处极克制接入）

1. **模型选择（`MainModelPicker`）**：将 2 个 H3 底模注册为独立视频模型条目，默认对注册用户开放并在规格旁显示本次消耗与本月余量（`H3QuotaBadge`）；支持通过环境变量 `H3_PUBLIC_ENABLED=false` 随时一键退回仅管理员/白名单（服务端 `resolveGenerationRoute` 硬拦 403 + `GET /api/models` 过滤 + `X-ANTEI-H3-Public: 0` 前端显隐）。
2. **快抽 / 精修（`StudioSpecChip`）**：复用视频规格 chip 的清晰度分段，映射为 `快抽（单采）` / `精修（双采 1080p）`，零新增 chip。
3. **挂 LoRA（轻量 `LoRA` chip）**：仅选中 `supportsLora: true` 视频模型时在规格 chip 旁显示 1 颗 `LoRA` chip；点开可调权重并拉起现有 `LoraPickerDialog`（遵守 2026-10-25 约定：默认看全部，不锁底模，筛选条新增 `MiniMax H3`）。切片 2 为每条 LoRA 增加 `全程 / 仅一采 / 仅二采` 三态药丸。
4. **结果态动作（画法 1 · owner 已定）**：
   - **画布单采卡「一键精修」**：放入卡片顶部浮动工具条，紧挨黑胶囊「续拍」右侧（`续拍 · 精修 · 裁剪 · 抽帧 · 展开 · ⋯`）；仅未精修且 Latent 未过期的单采卡出现，精修完成后作为新版本落卡并自动消失。视频工作台则在结果操作条提供同名按钮。
   - **画布「续拍」自动升级（切片 2）**：父卡为 H3 且 Latent 未过期时自动走潜空间无损接续，在提示词栏 `slotRow` 提示并锁定画幅/分辨率/底模，提供一键「改用末帧续拍」解锁降级；过期则自动退回末帧续拍。

---

## 4. 交付切片

- **Step 0（当前）**：独立部署 `pixelvault-h3-runner` + CPU 卷预热脚本 + 真机探针脚本（对比 `PRISM` vs `官方 ref2va` + 实测双采与两段 Latent 接续 + 实测耗时与单价），向 owner 交付实片验收。
- **切片 1**：Execution Worker 接入 `runner` 视频驱动 + Next.js 目录 / `isAdmin` 门禁 / R2 预签名多产物 + 前端 4 处触点中的前 3 处及单采「一键精修」。
- **切片 2**：画布 & 剪辑台「续拍」自动潜空间接续 + `OverlapRestore` 锁帧 + 一采/二采独立 LoRA 槽 + 参考视频 / 参考音频（打通站内配音台音色）。
