import { describe, it, expect } from 'vitest'

import {
  GENERATION_ERROR_CODES,
  getGenerationErrorI18nKeyForCode,
  isGenerationRetryFutile,
  moderationStageOf,
  normalizeErrorCode,
  parseGenerationErrorCode,
} from './generation-errors'

describe('normalizeErrorCode', () => {
  it('maps backend SCREAMING_SNAKE codes to client codes', () => {
    // 大写 PROVIDER_TIMEOUT = 我们自己等到时限先停；厂商自己超时是 PROVIDER_UPSTREAM_TIMEOUT。
    expect(normalizeErrorCode('PROVIDER_TIMEOUT')).toBe(
      GENERATION_ERROR_CODES.GENERATION_WAIT_LIMIT,
    )
    expect(normalizeErrorCode('PROVIDER_UPSTREAM_TIMEOUT')).toBe(
      GENERATION_ERROR_CODES.PROVIDER_TIMEOUT,
    )
    expect(normalizeErrorCode('RATE_LIMIT_EXCEEDED')).toBe(
      GENERATION_ERROR_CODES.PROVIDER_RATE_LIMIT,
    )
    expect(normalizeErrorCode('SAFETY_FILTER_BLOCKED')).toBe(
      GENERATION_ERROR_CODES.CONTENT_FILTERED,
    )
    expect(normalizeErrorCode('FREE_LIMIT_EXCEEDED')).toBe(
      GENERATION_ERROR_CODES.INSUFFICIENT_CREDITS,
    )
    expect(normalizeErrorCode('INVALID_API_KEY')).toBe(
      GENERATION_ERROR_CODES.INVALID_API_KEY,
    )
    expect(normalizeErrorCode('MISSING_API_KEY')).toBe(
      GENERATION_ERROR_CODES.INVALID_API_KEY,
    )
    expect(normalizeErrorCode('UNSUPPORTED_MODEL')).toBe(
      GENERATION_ERROR_CODES.MODEL_UNAVAILABLE,
    )
  })

  it('passes through codes that are already client codes', () => {
    expect(normalizeErrorCode('provider_timeout')).toBe(
      GENERATION_ERROR_CODES.PROVIDER_TIMEOUT,
    )
    expect(normalizeErrorCode('content_filtered')).toBe(
      GENERATION_ERROR_CODES.CONTENT_FILTERED,
    )
  })

  it('returns null for generic/unmapped codes so message parsing can refine', () => {
    expect(normalizeErrorCode('PROVIDER_ERROR')).toBeNull()
    expect(normalizeErrorCode('VALIDATION_ERROR')).toBeNull()
    expect(normalizeErrorCode('SOMETHING_ELSE')).toBeNull()
  })

  it('returns null for empty input', () => {
    expect(normalizeErrorCode()).toBeNull()
    expect(normalizeErrorCode(undefined)).toBeNull()
    expect(normalizeErrorCode(null)).toBeNull()
    expect(normalizeErrorCode('')).toBeNull()
  })
})

describe('parseGenerationErrorCode', () => {
  it('classifies provider messages by content', () => {
    expect(parseGenerationErrorCode('AI provider timed out')).toBe(
      GENERATION_ERROR_CODES.PROVIDER_TIMEOUT,
    )
    expect(parseGenerationErrorCode('Model is experiencing high demand')).toBe(
      GENERATION_ERROR_CODES.PROVIDER_OVERLOADED,
    )
    expect(parseGenerationErrorCode('rate limit exceeded')).toBe(
      GENERATION_ERROR_CODES.PROVIDER_RATE_LIMIT,
    )
    expect(
      parseGenerationErrorCode('content blocked by the safety system'),
    ).toBe(GENERATION_ERROR_CODES.CONTENT_FILTERED)
  })

  it('returns UNKNOWN for unrecognized text', () => {
    expect(parseGenerationErrorCode('生成失败')).toBe(
      GENERATION_ERROR_CODES.UNKNOWN,
    )
    expect(parseGenerationErrorCode('')).toBe(GENERATION_ERROR_CODES.UNKNOWN)
  })

  it('never reports a size/memory failure as exhausted credits', () => {
    // 2026-08-24 回归：这两条真实的 Runner 失败曾被兜底正则里的「exceeded」判成
    // INSUFFICIENT_CREDITS →「今日免费生成次数已用完」，而当天免费额度一次都没用过。
    for (const message of [
      'WorkerProviderError: bad request: body: exceeded max body size of 10MiB',
      'Worker exceeded memory limit.',
    ]) {
      expect(parseGenerationErrorCode(message)).not.toBe(
        GENERATION_ERROR_CODES.INSUFFICIENT_CREDITS,
      )
    }
  })

  it('still classifies a real free-tier exhaustion by its backend code', () => {
    // 消息文本不再参与判定，但真正的额度耗尽走 code 映射，必须仍然准确。
    expect(normalizeErrorCode('FREE_LIMIT_EXCEEDED')).toBe(
      GENERATION_ERROR_CODES.INSUFFICIENT_CREDITS,
    )
    expect(normalizeErrorCode('RUNNER_MONTHLY_LIMIT_EXCEEDED')).toBe(
      GENERATION_ERROR_CODES.RUNNER_MONTHLY_LIMIT_EXCEEDED,
    )
  })

  describe('VolcEngine account inference limit (429 SetLimitExceeded)', () => {
    // 逐字取自库里的真实失败任务（2026-08-27，refs 为 null）。它同时含
    // "image"（我们自己的前缀）和 "Exceeded"，正好被 TOO_LARGE 吃掉，于是
    // 显示成「参考图文件过大」——而这次生成一张参考图都没放。
    const REAL_MESSAGE =
      'VolcEngine image generation failed (429): {"error":{"code":"SetLimitExceeded","message":"Your account [2124984845] has reached the set inference limit for the [doubao-seedream-5-0-pro] model, and the model service has been paused. To continue'

    it('classifies it as an account limit, not a reference-image problem', () => {
      expect(parseGenerationErrorCode(REAL_MESSAGE)).toBe(
        GENERATION_ERROR_CODES.PROVIDER_ACCOUNT_LIMIT_REACHED,
      )
    })

    it('wins over the generic 429 rate-limit rule', () => {
      // 二者对用户的指示相反：限流该等，这个等多久都没用。
      expect(parseGenerationErrorCode(REAL_MESSAGE)).not.toBe(
        GENERATION_ERROR_CODES.PROVIDER_RATE_LIMIT,
      )
    })

    it('still classifies a plain 429 as a rate limit', () => {
      expect(
        parseGenerationErrorCode('Provider returned 429 too many requests'),
      ).toBe(GENERATION_ERROR_CODES.PROVIDER_RATE_LIMIT)
    })

    it('does not fire on unrelated messages containing "exceeded"', () => {
      // 守住 2026-08-24 删掉的那条兜底不要以新形式回来。
      for (const message of [
        'WorkerProviderError: bad request: body: exceeded max body size of 10MiB',
        'Worker exceeded memory limit.',
        'rate limit exceeded',
      ]) {
        expect(parseGenerationErrorCode(message)).not.toBe(
          GENERATION_ERROR_CODES.PROVIDER_ACCOUNT_LIMIT_REACHED,
        )
      }
    })
  })

  describe('hasReferenceImage gating', () => {
    // 回归：Volcengine/Seedream 的请求里压根没带参考图，但 provider 报的是输出
    // 图 size/分辨率不合法，文案里照样含 "image"/"exceeds"/"resolution" 这类
    // 参考图规则也认的词，于是被错判成「参考图不合规」。这五条规则只有在调用方
    // 明确说「这次真的带了参考图」(hasReferenceImage !== false) 时才应该生效。
    const AMBIGUOUS_MESSAGES: Array<
      [string, ReturnType<typeof parseGenerationErrorCode>]
    > = [
      [
        'requested image size exceeds the maximum allowed dimensions',
        GENERATION_ERROR_CODES.REFERENCE_IMAGE_TOO_LARGE,
      ],
      [
        'the output resolution does not match a supported aspect ratio',
        GENERATION_ERROR_CODES.INVALID_REFERENCE_IMAGE_DIMENSIONS,
      ],
      [
        'unsupported image format for this request',
        GENERATION_ERROR_CODES.UNSUPPORTED_REFERENCE_IMAGE_FORMAT,
      ],
    ]

    it('still applies reference-image patterns when hasReferenceImage is true or omitted', () => {
      for (const [message, expectedCode] of AMBIGUOUS_MESSAGES) {
        expect(parseGenerationErrorCode(message)).toBe(expectedCode)
        expect(
          parseGenerationErrorCode(message, { hasReferenceImage: true }),
        ).toBe(expectedCode)
      }
    })

    it('skips reference-image patterns when the request had no reference image', () => {
      for (const [message] of AMBIGUOUS_MESSAGES) {
        expect(
          parseGenerationErrorCode(message, { hasReferenceImage: false }),
        ).not.toBe(AMBIGUOUS_MESSAGES.find(([m]) => m === message)?.[1])
      }
    })

    it('leaves non-reference-image classification untouched by the flag', () => {
      expect(
        parseGenerationErrorCode('rate limit exceeded', {
          hasReferenceImage: false,
        }),
      ).toBe(GENERATION_ERROR_CODES.PROVIDER_RATE_LIMIT)
    })
  })
})

// 2026-08-29 owner 真机：作者在 Civitai 关掉下载的 LoRA，两条线都以 401 收场，
// 而 401 被通用规则说成「你的 API Key 无效或已过期」——把人送去查一把没坏的
// key。服务端现在在派发前就用 `usageControl` 判定并抛这个专用码，客户端必须
// 认得它，否则又落回那句假话。
describe('LORA_DOWNLOAD_DISABLED', () => {
  it('normalizes the backend code to its own client code, not invalid_api_key', () => {
    expect(normalizeErrorCode('LORA_DOWNLOAD_DISABLED')).toBe(
      GENERATION_ERROR_CODES.LORA_DOWNLOAD_DISABLED,
    )
    expect(normalizeErrorCode('LORA_DOWNLOAD_DISABLED')).not.toBe(
      GENERATION_ERROR_CODES.INVALID_API_KEY,
    )
  })

  it('resolves an i18n key of its own', () => {
    expect(
      getGenerationErrorI18nKeyForCode(
        GENERATION_ERROR_CODES.LORA_DOWNLOAD_DISABLED,
        'The creator disabled downloads for this LoRA on Civitai (Ananta).',
      ),
    ).toBe('errors.provider.loraDownloadDisabled')
  })
})

describe('LORA_EARLY_ACCESS & CIVITAI_TOKEN_INVALID', () => {
  it('normalizes LORA_EARLY_ACCESS and resolves its own i18n key', () => {
    expect(normalizeErrorCode('LORA_EARLY_ACCESS')).toBe(
      GENERATION_ERROR_CODES.LORA_EARLY_ACCESS,
    )
    expect(
      getGenerationErrorI18nKeyForCode(
        GENERATION_ERROR_CODES.LORA_EARLY_ACCESS,
        'This LoRA is in Early Access on Civitai.',
      ),
    ).toBe('errors.provider.loraEarlyAccess')
    expect(
      isGenerationRetryFutile(GENERATION_ERROR_CODES.LORA_EARLY_ACCESS),
    ).toBe(true)
  })

  it('classifies Modal raw 403 Early Access text as LORA_EARLY_ACCESS, not INVALID_API_KEY', () => {
    const raw =
      'Runner image generation failed: RuntimeError: HTTP 403 downloading \'civitai-3497136.safetensors\' from https://civitai.com/api/download/models/3497136: {"error":"Early Access","deadline":"2026-12-09T09:21:56.490Z","message":"This asset is in Early Access."}'
    expect(parseGenerationErrorCode(raw)).toBe(
      GENERATION_ERROR_CODES.LORA_EARLY_ACCESS,
    )
  })

  it('separates CIVITAI_TOKEN_INVALID from generic INVALID_API_KEY', () => {
    expect(normalizeErrorCode('CIVITAI_TOKEN_INVALID')).toBe(
      GENERATION_ERROR_CODES.CIVITAI_TOKEN_INVALID,
    )
    expect(
      parseGenerationErrorCode('Civitai API token is invalid or expired.'),
    ).toBe(GENERATION_ERROR_CODES.CIVITAI_TOKEN_INVALID)
    expect(
      getGenerationErrorI18nKeyForCode(
        GENERATION_ERROR_CODES.CIVITAI_TOKEN_INVALID,
        'Civitai API token is invalid or expired.',
      ),
    ).toBe('errors.provider.civitaiTokenInvalid')
  })

  it('classifies Modal 401/403 Civitai LoRA download errors as LORA_UNREACHABLE', () => {
    expect(
      parseGenerationErrorCode(
        'Civitai rejected download for LoRA 3497136 (403 Forbidden).',
      ),
    ).toBe(GENERATION_ERROR_CODES.LORA_UNREACHABLE)
    expect(
      parseGenerationErrorCode(
        "Runner image generation failed: RuntimeError: HTTP 403 downloading 'civitai-42.safetensors' from https://civitai.com/api/download/models/42: Forbidden",
      ),
    ).toBe(GENERATION_ERROR_CODES.LORA_UNREACHABLE)
  })
})

// owner 2026-09-27：生成服务按型号 `maxPromptChars` 拦下的提示词要说人话 ——
// 此前卡片模式 / 画布 / 视频链路把 prompt-guard 的英文原话直接摆给用户。
describe('PROMPT_TOO_LONG', () => {
  const message = 'Prompt exceeds maximum length of 1000 characters (got 1234)'

  it('classifies the prompt guard rejection — with or without reference images', () => {
    expect(parseGenerationErrorCode(message)).toBe(
      GENERATION_ERROR_CODES.PROMPT_TOO_LONG,
    )
    expect(parseGenerationErrorCode(message, { hasReferenceImage: true })).toBe(
      GENERATION_ERROR_CODES.PROMPT_TOO_LONG,
    )
  })

  it('resolves an i18n key of its own', () => {
    expect(
      getGenerationErrorI18nKeyForCode(
        GENERATION_ERROR_CODES.PROMPT_TOO_LONG,
        message,
      ),
    ).toBe('errors.provider.promptTooLong')
  })
})

// GPT Image moderation_details（2026-11-05）：拦在出图前 / 出图后给不同的一句提示；
// 没有阶段时保持原来的泛化文案（官方建议主文案泛化）。
describe('CONTENT_FILTERED moderation stage', () => {
  it('reads the stage from the stored callback prefix and from the raw OpenAI body', () => {
    expect(moderationStageOf('[moderation: output · other] blocked')).toBe(
      'output',
    )
    expect(
      moderationStageOf(
        '{"error":{"code":"moderation_blocked","moderation_details":{"moderation_stage":"input","categories":["harassment"]}}}',
      ),
    ).toBe('input')
    expect(moderationStageOf('[moderation: unknown]')).toBeNull()
    expect(moderationStageOf('Your request was rejected')).toBeNull()
  })

  it('maps each stage to its own i18n key and keeps the generic fallback otherwise', () => {
    const code = GENERATION_ERROR_CODES.CONTENT_FILTERED
    expect(
      getGenerationErrorI18nKeyForCode(code, '[moderation: input · sexual]'),
    ).toBe('errors.provider.moderationBlockedInput')
    expect(
      getGenerationErrorI18nKeyForCode(code, '[moderation: output · other]'),
    ).toBe('errors.provider.moderationBlockedOutput')
    expect(getGenerationErrorI18nKeyForCode(code, 'safety system')).toBeNull()
  })
})

// 45 Runner 下载护栏（09-28）：fork / app 抛的固定英文要落到各自的码上，
// 不能被参考图或通用规则吃掉（原话里有 "image" / "free"）。
describe('Runner download guardrails', () => {
  it('classifies a published-checksum mismatch from the fork or the app', () => {
    expect(
      parseGenerationErrorCode(
        "ValueError: SHA-256 mismatch for 'civitai-ckpt-1.safetensors': expected aa, got bb",
        { hasReferenceImage: true },
      ),
    ).toBe(GENERATION_ERROR_CODES.RUNNER_DOWNLOAD_MISMATCH)
    expect(
      parseGenerationErrorCode(
        'SHA-256 mismatch: the LoRA downloaded from Civitai version 3 does not match the checksum its source publishes.',
      ),
    ).toBe(GENERATION_ERROR_CODES.RUNNER_DOWNLOAD_MISMATCH)
  })

  it('classifies a volume quota hit as storage full, never as a provider balance problem', () => {
    // 2026-09-27 生产原话（截断）：此前被 `quota.*exceeded` 说成「Agent Key 余额不足」。
    const message =
      'Runner image generation failed: {"error_type": "<class \'OSError\'>", "error_message": "[Errno 122] Disk quota exceeded", "error_traceback": "Traceback (most recent call last):\\n  File \\"/handler.py\\", line 218, in _download_to'
    expect(parseGenerationErrorCode(message)).toBe(
      GENERATION_ERROR_CODES.RUNNER_STORAGE_FULL,
    )
  })

  it('classifies a full Runner volume', () => {
    expect(
      parseGenerationErrorCode(
        'RuntimeError: Runner volume has insufficient free space after managed-cache eviction',
        { hasReferenceImage: true },
      ),
    ).toBe(GENERATION_ERROR_CODES.RUNNER_STORAGE_FULL)
  })
})

describe('isGenerationRetryFutile', () => {
  it('不给账户 / key 类失败重试，超时这类照旧可以', () => {
    expect(
      isGenerationRetryFutile(
        parseGenerationErrorCode(
          'NovelAI image generation failed (402): {"statusCode":402,"message":"Not enough Anlas and out of trial image generations. Required: 20, Available: 7"}',
        ),
      ),
    ).toBe(true)
    expect(
      isGenerationRetryFutile(GENERATION_ERROR_CODES.INVALID_API_KEY),
    ).toBe(true)
    expect(
      isGenerationRetryFutile(GENERATION_ERROR_CODES.PROVIDER_TIMEOUT),
    ).toBe(false)
    expect(isGenerationRetryFutile(null)).toBe(false)
  })
})

describe('REGION_NOT_SUPPORTED', () => {
  it.each([
    'OpenAI image generation failed (403): {"error":{"code":"unsupported_country_region_territory","message":"Country, region, or territory not supported"}}',
    'Gemini request failed (400): User location is not supported for the API use.',
    '401 Unauthorized: this service is not available in your region',
  ])('服务商说地区不支持时不怪 key：%s', (message) => {
    const code = parseGenerationErrorCode(message)

    expect(code).toBe(GENERATION_ERROR_CODES.REGION_NOT_SUPPORTED)
    expect(isGenerationRetryFutile(code)).toBe(true)
  })
})

describe('我们自己的等待上限不再被说成服务商超时', () => {
  it('worker 的固定原话认成 generation_wait_limit / account_queue_timeout', () => {
    expect(
      parseGenerationErrorCode(
        'Generation wait limit reached: ANTEI stopped waiting for fal; the provider may still be processing this job.',
      ),
    ).toBe(GENERATION_ERROR_CODES.GENERATION_WAIT_LIMIT)
    expect(
      parseGenerationErrorCode(
        'Account queue wait limit reached: too many generations were already running on this account, so this one was never sent to the provider.',
      ),
    ).toBe(GENERATION_ERROR_CODES.ACCOUNT_QUEUE_TIMEOUT)
  })

  it('Runner 窗口用完按开没开始分开认（errorCode 丢了也认原话）', () => {
    expect(
      parseGenerationErrorCode(
        'Runner job never started: it stayed queued for the whole wait window (cold start or no free GPU), so it was canceled.',
      ),
    ).toBe(GENERATION_ERROR_CODES.RUNNER_START_TIMEOUT)
    expect(
      parseGenerationErrorCode(
        'Runner job ran past the wait window after starting, so it was canceled.',
      ),
    ).toBe(GENERATION_ERROR_CODES.RUNNER_RUN_TIMEOUT)
    expect(normalizeErrorCode('runner_start_timeout')).toBe(
      GENERATION_ERROR_CODES.RUNNER_START_TIMEOUT,
    )
    expect(normalizeErrorCode('runner_run_timeout')).toBe(
      GENERATION_ERROR_CODES.RUNNER_RUN_TIMEOUT,
    )
  })

  it('errorCode 直接透传', () => {
    expect(normalizeErrorCode('generation_wait_limit')).toBe(
      GENERATION_ERROR_CODES.GENERATION_WAIT_LIMIT,
    )
    expect(normalizeErrorCode('account_queue_timeout')).toBe(
      GENERATION_ERROR_CODES.ACCOUNT_QUEUE_TIMEOUT,
    )
  })

  it('provider 自己的超时原话仍是 provider_timeout', () => {
    expect(parseGenerationErrorCode('Upstream request timed out')).toBe(
      GENERATION_ERROR_CODES.PROVIDER_TIMEOUT,
    )
  })
})

// 图层拆分与透明底互斥（Ark 图片接口文档 2026-12-11）：生成服务抛的固定英文
// 要落到自己的码和三语文案上，⛔ 不能被参考图规则或 unknown 吞掉。
describe('layer decomposition vs transparent background', () => {
  it('maps the validation message to its own code and i18n key', () => {
    const message =
      'Layer decomposition cannot be combined with a transparent background.'
    const code = parseGenerationErrorCode(message)
    expect(code).toBe(
      GENERATION_ERROR_CODES.LAYER_DECOMPOSITION_EXCLUDES_TRANSPARENT_BACKGROUND,
    )
    expect(getGenerationErrorI18nKeyForCode(code, message)).toBe(
      'errors.provider.layerDecompositionExcludesTransparentBackground',
    )
  })
})

describe('免费的 Gemini key 出图', () => {
  const raw = (limit: number) =>
    `You exceeded your current quota, please check your plan and billing details. Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: ${limit}, model: gemini-3-pro-image`
  const keyOf = (message: string) =>
    getGenerationErrorI18nKeyForCode(
      GENERATION_ERROR_CODES.PROVIDER_INSUFFICIENT_BALANCE,
      message,
    )

  it('上限是 0：说这把 key 不能出图，⛔ 说余额不足', () => {
    expect(keyOf(raw(0))).toBe('errors.provider.freeKeyNoImages')
  })

  it('有额度只是用完了：照旧', () => {
    expect(keyOf(raw(20))).toBe('errors.provider.insufficientBalance')
  })
})
