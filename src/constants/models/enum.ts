/**
 * Supported AI model identifiers: single source of truth for every place the
 * platform references a built-in model. Keep entries grouped by output type
 * and update the corresponding option file plus i18n when changing this enum.
 */
export enum AI_MODELS {
  // Image models
  GEMINI_FLASH_IMAGE = 'gemini-3.1-flash-image-preview',
  OPENAI_GPT_IMAGE_2 = 'gpt-image-2',
  OPENAI_GPT_IMAGE_25_FLARE = 'gpt-image-2.5-flare',
  OPENAI_GPT_IMAGE_25_SUNBURST = 'gpt-image-2.5-sunburst',
  OPENAI_GPT_IMAGE_26_FLARE = 'gpt-image-2.6-flare',
  OPENAI_GPT_IMAGE_26_SUNBURST = 'gpt-image-2.6-sunburst',
  FLUX_2_PRO = 'flux-2-pro',
  /** FLUX.2 Pro multi-reference edit endpoint (image_urls + prompt). */
  FLUX_2_PRO_EDIT = 'flux-2-pro-edit',
  FLUX_2_FLASH = 'flux-2-flash',
  FLUX_LORA = 'flux-lora',
  GEMINI_PRO_IMAGE = 'gemini-3-pro-image-preview',
  IDEOGRAM_3 = 'ideogram-3',
  IDEOGRAM_45 = 'ideogram-4.5',
  SEEDREAM_45 = 'seedream-4.5',
  /** Seedream 4.5 via VolcEngine (火山方舟) direct API — cn region. */
  SEEDREAM_45_VOLCENGINE = 'seedream-4.5-volcengine',
  /** Seedream 5.0 Pro — flagship successor to 4.5 (fal, no `fal-ai/` prefix). */
  SEEDREAM_50_PRO = 'seedream-5.0-pro',
  /** Seedream 5.0 Lite — value tier with web-search-grounded prompts. */
  SEEDREAM_50_LITE = 'seedream-5.0-lite',
  /**
   * Seedream 5.0 **base** via VolcEngine (火山方舟) direct API — cn region.
   * ⚠ This is `doubao-seedream-5-0-260128`, NOT the Pro tier. It is the id
   * that carries 组图生成 (group/multi-image output); the Pro below does not.
   */
  SEEDREAM_50_VOLCENGINE = 'seedream-5.0-volcengine',
  /**
   * Seedream 5.0 **Pro** via VolcEngine — the native counterpart to the
   * fal-routed SEEDREAM_50_PRO, which fal resells at ~1.6× ($0.0675 vs 火山's
   * 0.30 元 ≈ $0.042 for the same ≤236万像素 tier; fal's 1536² boundary and
   * 火山's 236万像素 are the same 2.36M-pixel line).
   *
   * ⚠ Not a superset of the base entry above — Pro does 单图生成 only and
   * drops 组图生成, so both ids stay in the catalog.
   */
  SEEDREAM_50_PRO_VOLCENGINE = 'seedream-5.0-pro-volcengine',
  /**
   * Seedream 5.0 Lite via VolcEngine — native counterpart to the fal-routed
   * SEEDREAM_50_LITE above. fal resells the same model at $0.035/image against
   * 火山's 0.22 元 (~$0.031), so the direct line is the cheaper one.
   * See docs/references/model-pricing.md.
   */
  SEEDREAM_50_LITE_VOLCENGINE = 'seedream-5.0-lite-volcengine',
  /**
   * Seedream 5.0 **Pro** via BytePlus ModelArk — 火山方舟's international
   * station (ap-southeast-1). Additive third channel alongside fal and the
   * cn-region 火山 entries, per owner's 2026-06-16 "additive 多版本" call:
   * one entry per channel, region shown via `getAdapterRegion`.
   *
   * ⚠ BytePlus prefixes this id `dola-`, not cn's `doubao-` and not the
   * `dreamina-` that its own Seedance ids use. Date suffix matches cn.
   * Verified 2026-08-28 against the BytePlus Model list.
   */
  SEEDREAM_50_PRO_BYTEPLUS = 'seedream-5.0-pro-byteplus',
  /**
   * Seedream 5.0 Lite via BytePlus ModelArk.
   *
   * ⚠ Unlike Pro above, the Lite/base ids carry **no vendor prefix at all**
   * on BytePlus — it is plain `seedream-5-0-lite-260128`. Do not "normalize"
   * it to `dola-`/`doubao-`; that id does not exist on that station.
   * The only Seedream also served from eu-west-1 (Pro is ap-southeast only).
   */
  SEEDREAM_50_LITE_BYTEPLUS = 'seedream-5.0-lite-byteplus',
  /**
   * Seedream 5.5 — released 2026-11-09, on both 字节 stations as a twin pair
   * (火山 `doubao-seedream-5-5-261028` · BytePlus `dola-seedream-5-5-261028`).
   * Single-image only like 5.0 Pro; adds transparent output for text-to-image
   * and up to 99 layers in layer decomposition.
   */
  SEEDREAM_55_VOLCENGINE = 'seedream-5.5-volcengine',
  SEEDREAM_55_BYTEPLUS = 'seedream-5.5-byteplus',
  /** Nano Banana 2 Lite — ultra-low-latency Gemini image tier. */
  GEMINI_FLASH_LITE_IMAGE = 'gemini-3.1-flash-lite-image',
  /** Nano Banana 2.1 — GA 2026-10-06, Google's successor to 3.1 Flash Image. */
  GEMINI_NANO_BANANA_21 = 'gemini-nano-banana-2.1',
  /** Nano Banana 3 — GA 2026-12-08, takes over from 2.1 at the same price. */
  GEMINI_NANO_BANANA_3 = 'gemini-nano-banana-3',
  NOVELAI_V45_FULL = 'nai-diffusion-4-5-full',
  NOVELAI_V45_CURATED = 'nai-diffusion-4-5-curated',
  NOVELAI_V5_FULL = 'nai-diffusion-5-full',
  NOVELAI_V5_FULL_MEDIUM = 'nai-diffusion-5-full-medium',
  NOVELAI_V5_CURATED = 'nai-diffusion-5-curated',
  // PixAI（BYOK，文生图）。⚠ 枚举值是我们的稳定 id，发给 provider 的是
  // `externalModelId` 那串 modelVersionId —— 后者随 PixAI 发布会变。
  PIXAI_TSUBAKI_2 = 'pixai-tsubaki-2',
  PIXAI_HARUKA_V2 = 'pixai-haruka-v2',
  PIXAI_HOSHINO_V2 = 'pixai-hoshino-v2',
  ILLUSTRIOUS_XL = 'illustrious-xl',
  ANIMA_PENCIL_XL = 'anima-pencil-xl',
  RECRAFT_V4_PRO = 'recraft-v4-pro',
  FLUX_KONTEXT_MAX = 'flux-kontext-max',
  /** Comfy Runner (Modal) — faithful WAI-Illustrious recipe clone. */
  ILLUSTRIOUS_RECIPE_CLONE = 'illustrious-recipe-clone',
  /** Comfy Runner — RIN Flanime Illustrious v5.0 (flat anime; downloaded on first use). */
  RIN_FLANIME_ILLUSTRIOUS_RUNNER = 'rin-flanime-illustrious-runner',
  /** Comfy Runner (Modal) — Anima Pencil-XL (Replicate has no live endpoint). */
  ANIMA_PENCIL_XL_RUNNER = 'anima-pencil-xl-runner',
  /** Comfy Runner (Modal) — Pony Diffusion V6 XL, runner-only (no hosted endpoint). */
  PONY_DIFFUSION_V6 = 'pony-diffusion-v6',
  /** Comfy Runner (Modal) — plain SDXL 1.0, faithful recipe clone path. */
  SDXL_10_RUNNER = 'sdxl-10-runner',
  /** Comfy Runner (Modal) — Anima (Cosmos-Predict2 DiT), its own Qwen-Image workflow. */
  ANIMA_DIT_RUNNER = 'anima-dit-runner',
  /** Comfy Runner — Anima Turbo v1.1 (step-distilled; the pure-base default). */
  ANIMA_TURBO_RUNNER = 'anima-turbo-runner',
  /** Comfy Runner — Z-Image Turbo (Tongyi-MAI, step-distilled, Apache-2.0). */
  Z_IMAGE_TURBO_RUNNER = 'z-image-turbo-runner',
  /** Comfy Runner — Krea 2 Turbo (12B DiT, step-distilled; Krea 2 Community License). */
  KREA2_TURBO_RUNNER = 'krea2-turbo-runner',
  /** Comfy Runner — MOSS Image SFT (OpenMOSS 5B DiT, Qwen3.5-9B + FLUX.2 VAE, Apache-2.0). */
  MOSS_IMAGE_SFT_RUNNER = 'moss-image-sft-runner',
  QWEN_IMAGE_21_RUNNER = 'qwen-image-2.1-runner',

  // Audio models
  /**
   * Stable catalog key for generation history and VoiceCards.
   * Execution uses the paid `s2.1-pro` tier (owner 2026-09-06).
   */
  FISH_AUDIO_S2_PRO = 'fish-audio-s2-pro',
  FISH_AUDIO_S2_PRO_FREE = 'fish-audio-s2-pro-free',
  /** Fish Audio Drama 3 —— 表现力档（owner 10-23「声音」模块）。 */
  FISH_AUDIO_DRAMA_3 = 'fish-audio-drama-3',
  ELEVENLABS_V3 = 'eleven-v3',
  ELEVENLABS_SFX_V2 = 'eleven-sfx-v2',
  /** ElevenLabs Music v2.5 — stable catalog ID for music generations. */
  ELEVENLABS_MUSIC_V2 = 'eleven-music-v2',

  // Video models
  HAPPYHORSE_10 = 'happyhorse-1.0',
  /**
   * Wan 3.0 via fal — Alibaba's Tongyi Wanxiang line, **not** a HappyHorse
   * successor. The two are separate Alibaba product lines (fal lists them as
   * distinct model families); adding Wan does not retire HappyHorse.
   *
   * Base = text-to-video + image-to-video (first frame, optional last frame).
   * `_REFERENCE` = the multimodal reference endpoint (images + video + audio +
   * document + webpage), same split as the Seedance pair.
   */
  WAN_30 = 'wan-3.0',
  WAN_30_REFERENCE = 'wan-3.0-reference',
  KLING_45_PREVIEW = 'kling-4-5-preview',
  KLING_V3_PRO = 'kling-v3-pro',
  /** Kling VIDEO 3.0 Omni Pro — element/video reference heavy workflows. */
  KLING_O3_PRO = 'kling-o3-pro',
  /**
   * Kling O3 **video-to-video / edit** —— 与上面那两条（t2v / i2v）是不同的端点族：
   * 输入必须带一段参考视频（`video_url`），prompt 里用 `@Video1` 指代它，产出是
   * 被改写过的**同一段镜头**。没有 duration / resolution / aspect_ratio 旋钮 ——
   * 全部跟随输入视频。因此它们是 `videoKind: 'edit'`，只归编辑入口，不进生成
   * 选择器（与图片侧 `imageKind: 'edit'` 同一处理）。
   */
  KLING_O3_STANDARD_V2V_EDIT = 'kling-o3-standard-v2v-edit',
  KLING_O3_PRO_V2V_EDIT = 'kling-o3-pro-v2v-edit',
  KLING_O3_4K_V2V_EDIT = 'kling-o3-4k-v2v-edit',
  LTX_23 = 'ltx-2.3',
  SEEDANCE_20 = 'seedance-2.0',
  SEEDANCE_20_FAST = 'seedance-2.0-fast',
  /** Reference-to-video endpoint; supports voice cloning via audio_urls. */
  SEEDANCE_20_REFERENCE = 'seedance-2.0-reference',
  SEEDANCE_20_FAST_REFERENCE = 'seedance-2.0-fast-reference',
  /** Seedance 2.0 variants via VolcEngine (火山方舟) direct API — cn region. */
  SEEDANCE_20_VOLCENGINE = 'seedance-2.0-volcengine',
  SEEDANCE_20_FAST_VOLCENGINE = 'seedance-2.0-fast-volcengine',
  SEEDANCE_20_REFERENCE_VOLCENGINE = 'seedance-2.0-reference-volcengine',
  SEEDANCE_20_FAST_REFERENCE_VOLCENGINE = 'seedance-2.0-fast-reference-volcengine',
  /** Seedance 2.0 variants via BytePlus ModelArk — international station. */
  SEEDANCE_20_BYTEPLUS = 'seedance-2.0-byteplus',
  SEEDANCE_20_FAST_BYTEPLUS = 'seedance-2.0-fast-byteplus',
  SEEDANCE_20_REFERENCE_BYTEPLUS = 'seedance-2.0-reference-byteplus',
  SEEDANCE_20_FAST_REFERENCE_BYTEPLUS = 'seedance-2.0-fast-reference-byteplus',
  VEO_31 = 'veo-3.1',
  /**
   * Gemini Omni Flash — video via the Interactions API, not generateContent.
   * Enum value deliberately omits `-preview`: the execution id carries it, so
   * the GA promotion becomes a one-line externalModelId change (see the
   * gemini-3-pro-image-preview shutdown for why this matters).
   */
  GEMINI_OMNI_FLASH = 'gemini-omni-flash',
  /**
   * MiniMax H3 (Hailuo successor) via MiniMax's own API. Two stations because
   * accounts and keys are not interchangeable between minimax.io (global) and
   * minimaxi.com (CN) — see the MINIMAX_CN adapter-type comment.
   *
   * Base = text/first-frame/last-frame; `_REFERENCE` = the multimodal
   * reference face (images + motion video + voice audio). Both hit the same
   * execution id `MiniMax-H3`; only the `content` array differs, exactly like
   * the Seedance VolcEngine variants.
   */
  /** Seedance 2.5 via fal.ai, VolcEngine China, and BytePlus international. */
  SEEDANCE_25 = 'seedance-2.5',
  SEEDANCE_25_REFERENCE = 'seedance-2.5-reference',
  SEEDANCE_25_VOLCENGINE = 'seedance-2.5-volcengine',
  SEEDANCE_25_REFERENCE_VOLCENGINE = 'seedance-2.5-reference-volcengine',
  SEEDANCE_25_BYTEPLUS = 'seedance-2.5-byteplus',
  SEEDANCE_25_REFERENCE_BYTEPLUS = 'seedance-2.5-reference-byteplus',
  MINIMAX_H3 = 'minimax-h3',
  MINIMAX_H3_REFERENCE = 'minimax-h3-reference',
  MINIMAX_H3_CN = 'minimax-h3-cn',
  MINIMAX_H3_REFERENCE_CN = 'minimax-h3-reference-cn',
  MINIMAX_H3_MAX_TURBO = 'minimax-h3-max-turbo',
  /**
   * Self-hosted MiniMax H3 via dedicated Modal H200 Runner (`pixelvault-h3-runner`).
   * Dual checkpoints: PRISM Uncensored (default primary, free pose/framing) and
   * Official Ref2VA (strict reference art/framing lock). Base = T2V / first+last
   * frame; `_REFERENCE` = 1–9 reference images via `MiniMaxH3ReferenceToVideo`.
   */
  MINIMAX_H3_PRISM_RUNNER = 'minimax-h3-prism-runner',
  MINIMAX_H3_PRISM_RUNNER_REFERENCE = 'minimax-h3-prism-runner-reference',
  MINIMAX_H3_OFFICIAL_RUNNER = 'minimax-h3-official-runner',
  MINIMAX_H3_OFFICIAL_RUNNER_REFERENCE = 'minimax-h3-official-runner-reference',
  /**
   * Sand AI MAGI-2 official direct BYOK via Ark-compatible API.
   * Base = T2V / first-frame / first+last-frame; `_REFERENCE` = multimodal
   * reference (up to 10 images / 5 videos / 5 audio clips, 20 total). Both hit
   * external model id `magi-2`; only the `content[]` role payload differs.
   */
  MAGI_2 = 'magi-2',
  MAGI_2_REFERENCE = 'magi-2-reference',

  // 3D models (image-to-3D)
  HUNYUAN3D_2_1 = 'hunyuan3d-2.1',
  HUNYUAN3D_V3 = 'hunyuan3d-v3',
  HUNYUAN3D_V31_PRO = 'hunyuan3d-v3.1-pro',
  TRELLIS_2 = 'trellis-2',
  TRIPOSR = 'triposr',
  RODIN_GEN_2_5 = 'rodin-gen-2.5',
}
