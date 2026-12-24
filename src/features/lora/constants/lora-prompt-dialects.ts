import {
  formatRunnerCheckpointSampling,
  getRunnerCheckpointById,
} from '@/constants/runner-checkpoints'
import type { LoraBaseFamily } from '@/features/lora/constants/lora-base-models'

/**
 * Per-family prompt dialect. One prompt style does not carry across families:
 * Pony collapses without its score prefix, Illustrious/SDXL read that same
 * prefix as noise, and FLUX wants natural-language sentences instead of a
 * Danbooru tag wall.
 *
 * The habits follow what real recipes do: 1,964 community recipes read off
 * Civitai on 2026-09-28 (one family at a time, see lora-assistant §6), plus
 * the model page where the family has one (Anima).
 *
 * Skeleton placeholders: `{trigger}` = the LoRA trigger word, `{subject}` /
 * `{style}` = the user's own content for that branch.
 */
export interface LoraPromptDialect {
  /** One short line naming this family's prompt habits, for the assistant state block. */
  fingerprint: string
  /** The order real recipes put things in — how the assistant writes and reverses a prompt here. */
  order: string
  skeleton: { subject: string; style: string }
  weightedParens: boolean
  negative: readonly string[]
  /**
   * The Runner settings to start from on this family, in the Runner's own
   * sampler / scheduler names. SDXL families read them off their default
   * checkpoint in `RUNNER_CHECKPOINTS` (⛔ never a second hand-written copy —
   * Pony once said euler_ancestral here while the checkpoint ran
   * dpmpp_2m_sde). `null` = no Runner base serves this family.
   */
  parameters: string | null
  forbidden: readonly { pattern: RegExp | string; why: string }[]
}

const SCORE_PREFIX_PATTERN = /\bscore_\d(?:_up)?\b/i

/** Pony writes its score tags with `_up`; Anima's own score tags have none. */
const PONY_SCORE_UP_PATTERN = /\bscore_\d_up\b/i

const TAG_ORDER =
  'quality tags → 1girl / 1boy / solo → character (series) → artist / style → appearance → clothing → expression → pose and gaze → framing → background → lighting'

/**
 * An SDXL family's Runner parameter line: its default checkpoint's own
 * sampling defaults (one table), then the size habit real recipes use.
 */
function sdxlRunnerParameters(checkpointId: string, size: string): string {
  const checkpoint = getRunnerCheckpointById(checkpointId)
  if (!checkpoint) throw new Error(`Unknown Runner checkpoint: ${checkpointId}`)
  return `${formatRunnerCheckpointSampling(checkpoint)}, ${size}`
}

const SDXL_PORTRAIT_OR_SQUARE = '832×1216 portrait or 1024×1024 square'

const SDXL_QUALITY_NEGATIVE = [
  'lowres',
  'worst quality',
  'low quality',
  'jpeg artifacts',
  'bad anatomy',
  'bad hands',
  'watermark',
  'signature',
] as const

const SDXL_FORBIDDEN = [
  {
    pattern: SCORE_PREFIX_PATTERN,
    why: 'score_9 / score_8_up prefixes are a Pony convention; other SDXL families read them as noise.',
  },
] as const

const SDXL_DIALECT: LoraPromptDialect = {
  fingerprint:
    'Danbooru tags, quality tags first, (tag:1.2) weighting, no score prefix',
  order: TAG_ORDER,
  skeleton: {
    subject:
      'masterpiece, best quality, {trigger}, {subject}, portrait, dynamic pose, soft cinematic lighting',
    style:
      'masterpiece, best quality, {trigger}, {style}, beautiful scenery, soft cinematic lighting, highly detailed',
  },
  weightedParens: true,
  negative: SDXL_QUALITY_NEGATIVE,
  parameters: sdxlRunnerParameters(
    'waiIllustriousSDXL_v150',
    SDXL_PORTRAIT_OR_SQUARE,
  ),
  forbidden: SDXL_FORBIDDEN,
}

/**
 * Plain SDXL 1.0 is not trained on Danbooru tags: real recipes on it split
 * between tag walls (anime fine-tunes) and a descriptive sentence (photos).
 */
const SDXL_BASE_DIALECT: LoraPromptDialect = {
  ...SDXL_DIALECT,
  fingerprint:
    'Danbooru tags for anime; for a photo a short descriptive sentence, then detail tags; (tag:1.2) weighting, no score prefix',
  order: `photo: "photo of …" sentence → subject and appearance → clothing → action → scene → light → 8k, highly detailed, sharp focus; anime: ${TAG_ORDER}`,
  parameters: sdxlRunnerParameters('sdXL_v10VAEFix', SDXL_PORTRAIT_OR_SQUARE),
}

export const LORA_PROMPT_DIALECTS: Record<LoraBaseFamily, LoraPromptDialect> = {
  flux: {
    fingerprint:
      'natural language in a few full sentences, no tag wall, no parenthesis weighting, no negative',
    order:
      'character trigger → medium and shot → subject and clothing → action and expression → scene → light and mood; a style trigger goes last',
    skeleton: {
      subject:
        '{trigger}, a photograph of {subject}, natural pose, soft cinematic lighting, richly detailed',
      style:
        '{trigger}, a wide scenic view rendered in {style}, soft cinematic lighting, richly detailed',
    },
    weightedParens: false,
    // FLUX.1-dev runs on distilled guidance, where a negative prompt does nothing.
    negative: [],
    parameters: null,
    forbidden: [
      {
        pattern: SCORE_PREFIX_PATTERN,
        why: 'score_9 / score_8_up prefixes are a Pony convention and do nothing on FLUX.',
      },
      {
        pattern: /\b(?:1girl|1boy|2girls|2boys|solo focus)\b/i,
        why: 'FLUX follows natural-language sentences; a Danbooru tag wall degrades prompt adherence.',
      },
      {
        pattern: /\([^)]*:\s*\d/,
        why: 'FLUX does not honour (tag:1.2) parenthesis weighting.',
      },
    ],
  },
  // Z-Image Turbo (Qwen3 text encoder, step-distilled): 250 real recipes (2026-09-28) —
  // median 114 words, 77% plain sentences, 9% Chinese; CFG 1 in 91%, negative empty in 77%.
  'z-image': {
    fingerprint:
      'a long natural-language description — several full sentences, often 80–150 words; English (Chinese also works); no tag wall, no quality prefix, no parenthesis weighting, no negative',
    order:
      'character trigger → an opening sentence naming the medium and shot → how many people, appearance, expression, action → clothing → style → composition → background → light; quality words, if any, go last',
    skeleton: {
      subject:
        '{trigger}, a close-up photograph of {subject} with a calm, natural expression; the shot is framed at eye level, soft window light falls across the face from one side, and the background fades into a gentle blur',
      style:
        '{trigger}, a wide scenic view rendered in {style}; the composition leads the eye to one clear focal point, the background is rich with atmospheric detail, and soft cinematic light shapes the whole scene',
    },
    weightedParens: false,
    // Z-Image Turbo runs at CFG 1, where ComfyUI skips the negative branch entirely.
    negative: [],
    parameters:
      'euler or res_multistep + simple, 9 steps (8–10), CFG 1, 832×1216 portrait',
    forbidden: [
      {
        pattern: SCORE_PREFIX_PATTERN,
        why: 'score_N tags are Pony and Anima conventions and do nothing on Z-Image.',
      },
      {
        pattern: /(?:^|,)\s*(?:very awa|newest|year 20\d\d)\s*(?=,|$)/i,
        why: 'very awa / newest / year tags are NoobAI and Anima conventions; Z-Image reads them as noise.',
      },
    ],
  },
  // Krea 2 Turbo (Qwen3-VL 4B text encoder, step-distilled): 298 real recipes (2026-10-07,
  // Civitai most-reacted SFW of the month) — median 130 words, 6% tag walls, 2% Chinese,
  // 4% parenthesis weights; CFG 1 in 82%, 8 steps in 53% (10 in 24%), negative empty in 73%.
  krea2: {
    fingerprint:
      'a long natural-language description — several full sentences, often 80–200 words, the style or medium usually named first; English; no tag wall, no parenthesis weighting, no negative',
    order:
      'style / medium sentence (with the style LoRA trigger) → subject, appearance, pose and expression → clothing → setting and background → light and color → camera or composition',
    skeleton: {
      subject:
        '{trigger}, a cinematic portrait of {subject}; the figure is lit by a soft key light from one side, the expression is calm and natural, and the background falls away into a gentle, out-of-focus blur',
      style:
        '{trigger}, a wide scene rendered in {style}; one clear focal point anchors the composition, atmospheric detail fills the background, and warm directional light shapes the forms',
    },
    weightedParens: false,
    // Krea 2 Turbo runs at CFG 1, where ComfyUI skips the negative branch entirely.
    negative: [],
    parameters: 'euler + simple, 8 steps (8–10), CFG 1, about 1 MP',
    forbidden: [
      {
        pattern: SCORE_PREFIX_PATTERN,
        why: 'score_N tags are Pony and Anima conventions and do nothing on Krea 2.',
      },
      {
        pattern: /(?:^|,)\s*(?:very awa|newest|year 20\d\d)\s*(?=,|$)/i,
        why: 'very awa / newest / year tags are NoobAI and Anima conventions; Krea 2 reads them as noise.',
      },
    ],
  },
  // MOSS Image SFT (OpenMOSS 5B DiT, Qwen3.5-9B text encoder, FLUX.2 VAE, Apache-2.0):
  // bilingual English/Chinese natural language, CFG 2.5 so negative prompts are active.
  'moss-image': {
    fingerprint:
      'natural-language sentences in English or Chinese describing subject, style, lighting, and exact quoted text; no tag wall, no score prefix, no parenthesis weighting',
    order:
      'style / medium + trigger → subject, appearance, pose and expression → clothing & props → setting and background → lighting, color palette and composition',
    skeleton: {
      subject:
        '{trigger}, a detailed portrait of {subject} with a calm natural expression, soft directional lighting, clean depth of field, and harmonious colors',
      style:
        '{trigger}, an evocative scene rendered in {style} with clear focal framing, rich atmospheric depth, and balanced natural light',
    },
    weightedParens: false,
    negative: ['worst quality', 'bad anatomy', 'watermark', 'jpeg artifacts'],
    parameters: sdxlRunnerParameters(
      'mossImageSft_bf16',
      'about 1 MP (16px aligned)',
    ),
    forbidden: [
      {
        pattern: SCORE_PREFIX_PATTERN,
        why: 'score_N tags are Pony and Anima conventions and do nothing on MOSS Image.',
      },
      {
        pattern: /(?:^|,)\s*(?:very awa|newest|year 20\d\d)\s*(?=,|$)/i,
        why: 'very awa / newest / year tags are NoobAI and Anima conventions; MOSS Image reads them as noise.',
      },
    ],
  },
  sdxl: SDXL_BASE_DIALECT,
  illustrious: SDXL_DIALECT,
  pony: {
    fingerprint: 'Danbooru tags, score prefix first and required',
    order:
      'score_9, score_8_up, score_7_up → source_anime (anime only) → rating_safe (or rating_questionable / rating_explicit) → 1girl / solo → character → appearance → clothing → expression → framing and pose → lighting → background',
    skeleton: {
      subject:
        'score_9, score_8_up, score_7_up, {trigger}, {subject}, portrait, dynamic pose, soft cinematic lighting',
      style:
        'score_9, score_8_up, score_7_up, {trigger}, {style}, beautiful scenery, soft cinematic lighting, highly detailed',
    },
    weightedParens: true,
    negative: ['score_6', 'score_5', 'score_4', ...SDXL_QUALITY_NEGATIVE],
    parameters: sdxlRunnerParameters('ponyDiffusionV6XL', '832×1216 portrait'),
    forbidden: [],
  },
  sd15: {
    ...SDXL_DIALECT,
    parameters: null,
    forbidden: [],
  },
  anima: {
    ...SDXL_DIALECT,
    parameters: sdxlRunnerParameters(
      'animaPencilXL_v500',
      SDXL_PORTRAIT_OR_SQUARE,
    ),
  },
  // The model page (Civitai 2458426) sets these habits: its own score_N tags,
  // `@` before an artist, weighting that needs more than SDXL's 1.2.
  'anima-dit': {
    fingerprint:
      'Danbooru tags in lowercase with spaces, quality tags first with score_N (no _up), @ before an artist name, (tag:1.3) to (tag:2) weighting — higher than on SDXL',
    order:
      'quality / year / safety tags → 1girl / 1boy → character → series → @artist → everything else; at least two plain sentences follow the tags — very short prompts are unstable',
    skeleton: {
      subject:
        'masterpiece, best quality, score_7, safe, {trigger}, {subject}, portrait, dynamic pose, soft cinematic lighting',
      style:
        'masterpiece, best quality, score_7, safe, {trigger}, {style}, beautiful scenery, soft cinematic lighting, highly detailed',
    },
    weightedParens: true,
    negative: [
      'worst quality',
      'low quality',
      'score_1',
      'score_2',
      'score_3',
      'artist name',
      'blurry',
      'jpeg artifacts',
      'chromatic aberration',
    ],
    parameters:
      'er_sde + simple (or euler_ancestral), 28–30 steps, CFG 4–5, 832×1216 portrait',
    forbidden: [
      {
        pattern: PONY_SCORE_UP_PATTERN,
        why: 'score_8_up is Pony syntax; Anima writes its score tags without _up (score_9, score_8, score_7).',
      },
    ],
  },
}

export function findForbiddenDialectHits(
  family: LoraBaseFamily,
  text: string,
): { pattern: string; why: string }[] {
  const dialect = LORA_PROMPT_DIALECTS[family]
  const hits: { pattern: string; why: string }[] = []

  for (const rule of dialect.forbidden) {
    const matched =
      typeof rule.pattern === 'string'
        ? text.toLowerCase().includes(rule.pattern.toLowerCase())
        : rule.pattern.test(text)
    if (!matched) continue
    hits.push({ pattern: String(rule.pattern), why: rule.why })
  }

  return hits
}
