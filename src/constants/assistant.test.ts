import { describe, expect, it } from 'vitest'

import {
  ASSISTANT_FAST_TIER_MODEL_IDS,
  ASSISTANT_MEDIA_CAPABILITIES,
  ASSISTANT_MEDIA_UNSUPPORTED_ERRORS,
  ASSISTANT_VIDEO_TIERS,
  assistantAdapterSatisfiesVideoTier,
  assistantAdapterSupportsImage,
  assistantAdapterVideoTier,
  resolveAssistantFastModelId,
} from '@/constants/assistant'
import { LLM_TEXT_MODEL_IDS } from '@/constants/config'
import { AI_ADAPTER_TYPES } from '@/constants/providers'

/**
 * 能力矩阵三值化（AI 导演内核 · 切片 2 · §4.3）。
 *
 * 这套断言守的是**语义**而不是当前的值：`video` 从布尔变成
 * `'native' | 'frames' | false` 之后，「支持视频」这句话必须由调用方说清是哪一档。
 */
describe('ASSISTANT_MEDIA_CAPABILITIES 三值化', () => {
  it('Gemini = native（实测可用的那一条）', () => {
    expect(assistantAdapterVideoTier(AI_ADAPTER_TYPES.GEMINI, undefined)).toBe(
      ASSISTANT_VIDEO_TIERS.native,
    )
  })

  it('OpenAI = frames（能吃图但吃不了视频文件）', () => {
    expect(assistantAdapterVideoTier(AI_ADAPTER_TYPES.OPENAI, undefined)).toBe(
      ASSISTANT_VIDEO_TIERS.frames,
    )
  })

  it('看不了图的路由 = false', () => {
    for (const adapterType of [
      AI_ADAPTER_TYPES.VOLCENGINE,
      AI_ADAPTER_TYPES.BYTEPLUS,
    ]) {
      expect(assistantAdapterVideoTier(adapterType, undefined)).toBe(false)
    }
  })

  it('Claude 与 Grok 能看图 → 至少 frames（从前写着 false，与不变式自相矛盾）', () => {
    for (const adapterType of [
      AI_ADAPTER_TYPES.ANTHROPIC,
      AI_ADAPTER_TYPES.XAI,
    ]) {
      expect(assistantAdapterVideoTier(adapterType, undefined)).toBe(
        ASSISTANT_VIDEO_TIERS.frames,
      )
      expect(
        assistantAdapterSatisfiesVideoTier(
          adapterType,
          ASSISTANT_VIDEO_TIERS.native,
          undefined,
        ),
      ).toBe(false)
    }
  })

  it.each([undefined, LLM_TEXT_MODEL_IDS.DEEPSEEK_FLASH])(
    'DeepSeek 默认与 Flash 档能吃图但不冒充原生视频模型（%s）',
    (modelId) => {
      expect(
        assistantAdapterSupportsImage(AI_ADAPTER_TYPES.DEEPSEEK, modelId),
      ).toBe(true)
      expect(
        assistantAdapterVideoTier(AI_ADAPTER_TYPES.DEEPSEEK, modelId),
      ).toBe(ASSISTANT_VIDEO_TIERS.frames)
      expect(
        assistantAdapterSatisfiesVideoTier(
          AI_ADAPTER_TYPES.DEEPSEEK,
          ASSISTANT_VIDEO_TIERS.native,
          modelId,
        ),
      ).toBe(false)
    },
  )

  it('显式 DeepSeek V4 Pro 仍是纯文字档', () => {
    expect(
      assistantAdapterSupportsImage(
        AI_ADAPTER_TYPES.DEEPSEEK,
        LLM_TEXT_MODEL_IDS.DEEPSEEK_V4_PRO,
      ),
    ).toBe(false)
    expect(
      assistantAdapterVideoTier(
        AI_ADAPTER_TYPES.DEEPSEEK,
        LLM_TEXT_MODEL_IDS.DEEPSEEK_V4_PRO,
      ),
    ).toBe(false)
  })

  it('⚠ 不变式：能吃图 ⇔ 至少 frames（frames 档就是把视频降级成图）', () => {
    for (const [adapterType, capability] of Object.entries(
      ASSISTANT_MEDIA_CAPABILITIES,
    )) {
      expect(
        capability.video !== false,
        `${adapterType}：image=${String(capability.image)} 与 video=${String(capability.video)} 对不上`,
      ).toBe(capability.image)
    }
  })
})

describe('assistantAdapterSatisfiesVideoTier —— 调用方必须说出要哪一档', () => {
  it('要 native 时只有 native 满足，frames 档不算数', () => {
    expect(
      assistantAdapterSatisfiesVideoTier(
        AI_ADAPTER_TYPES.GEMINI,
        ASSISTANT_VIDEO_TIERS.native,
        undefined,
      ),
    ).toBe(true)
    expect(
      assistantAdapterSatisfiesVideoTier(
        AI_ADAPTER_TYPES.OPENAI,
        ASSISTANT_VIDEO_TIERS.native,
        undefined,
      ),
    ).toBe(false)
  })

  it('要 frames 时两档都满足（native 看的东西严格更多）', () => {
    expect(
      assistantAdapterSatisfiesVideoTier(
        AI_ADAPTER_TYPES.OPENAI,
        ASSISTANT_VIDEO_TIERS.frames,
        undefined,
      ),
    ).toBe(true)
    expect(
      assistantAdapterSatisfiesVideoTier(
        AI_ADAPTER_TYPES.GEMINI,
        ASSISTANT_VIDEO_TIERS.frames,
        undefined,
      ),
    ).toBe(true)
  })

  it('一档都没有的路两种要求都不满足', () => {
    for (const tier of [
      ASSISTANT_VIDEO_TIERS.native,
      ASSISTANT_VIDEO_TIERS.frames,
    ]) {
      expect(
        assistantAdapterSatisfiesVideoTier(
          AI_ADAPTER_TYPES.DEEPSEEK,
          tier,
          LLM_TEXT_MODEL_IDS.DEEPSEEK_V4_PRO,
        ),
      ).toBe(false)
    }
  })
})

describe('ASSISTANT_MEDIA_UNSUPPORTED_ERRORS', () => {
  it('errorCode 与 i18nKey 一字未改（三语文案已在位，前端据此路由 QuickSetupDialog）', () => {
    expect(ASSISTANT_MEDIA_UNSUPPORTED_ERRORS.video).toMatchObject({
      code: 'ASSISTANT_VIDEO_UNSUPPORTED',
      httpStatus: 400,
      i18nKey: 'errors.assistant.videoUnsupported',
    })
    expect(ASSISTANT_MEDIA_UNSUPPORTED_ERRORS.image).toMatchObject({
      code: 'ASSISTANT_IMAGE_UNSUPPORTED',
      httpStatus: 400,
      i18nKey: 'errors.assistant.imageUnsupported',
    })
  })
})

describe('resolveAssistantFastModelId（同厂商快档，⛔ 跨厂商）', () => {
  it('目录内旗舰型号映射到同一厂商快档', () => {
    expect(
      resolveAssistantFastModelId(
        AI_ADAPTER_TYPES.OPENAI,
        LLM_TEXT_MODEL_IDS.OPENAI_GPT_6_2_SOL,
      ),
    ).toBe(ASSISTANT_FAST_TIER_MODEL_IDS[AI_ADAPTER_TYPES.OPENAI])
    expect(
      resolveAssistantFastModelId(
        AI_ADAPTER_TYPES.ANTHROPIC,
        LLM_TEXT_MODEL_IDS.CLAUDE_OPUS_5_5,
      ),
    ).toBe(ASSISTANT_FAST_TIER_MODEL_IDS[AI_ADAPTER_TYPES.ANTHROPIC])
    expect(
      resolveAssistantFastModelId(
        AI_ADAPTER_TYPES.GEMINI,
        LLM_TEXT_MODEL_IDS.GEMINI_4_NEON,
      ),
    ).toBe(ASSISTANT_FAST_TIER_MODEL_IDS[AI_ADAPTER_TYPES.GEMINI])
    expect(
      resolveAssistantFastModelId(
        AI_ADAPTER_TYPES.DEEPSEEK,
        LLM_TEXT_MODEL_IDS.DEEPSEEK_V4_PRO,
      ),
    ).toBe(ASSISTANT_FAST_TIER_MODEL_IDS[AI_ADAPTER_TYPES.DEEPSEEK])
    expect(
      resolveAssistantFastModelId(
        AI_ADAPTER_TYPES.XAI,
        LLM_TEXT_MODEL_IDS.XAI_GROK_4_7,
      ),
    ).toBe(ASSISTANT_FAST_TIER_MODEL_IDS[AI_ADAPTER_TYPES.XAI])
  })

  it('自定义代理型号不在目录内：原样保留，⛔ 擅自改名', () => {
    expect(
      resolveAssistantFastModelId(
        AI_ADAPTER_TYPES.OPENAI,
        'my-custom-proxy-model',
      ),
    ).toBe('my-custom-proxy-model')
  })
})
