import 'server-only'

import {
  AUDIO_EXPRESSIVENESS,
  EXPRESSIVENESS_TO_ELEVENLABS,
} from '@/constants/audio-options'
import { AI_ADAPTER_TYPES } from '@/constants/providers'
import { safeFetch } from '@/lib/url-guard'

import {
  ProviderError,
  type HealthCheckInput,
  type HealthCheckResult,
  type ProviderAdapter,
  type ProviderAudioInput,
  type ProviderAudioResult,
} from '@/services/providers/types'

/**
 * ElevenLabs default voice ("Rachel") — used when the caller does not bind a
 * specific voice. ElevenLabs requires a voiceId in the path, so we cannot omit
 * it the way Fish Audio can.
 */
const ELEVENLABS_DEFAULT_VOICE_ID = '21m00Tcm4TlvDq8ikWAM'

/** Approximate MP3 bitrate for duration estimation (128 kbps ≈ 16000 B/s). */
const ELEVENLABS_MP3_BYTES_PER_SEC = 16000

const NO_VOCALS =
  /^(?:(?:purely )?instrumental(?: only)?|no (?:vocals|singing)|纯音乐|无人声|没有人声|不要人声|インストのみ|ボーカルなし|歌なし)$/i

/**
 * 整首都不要人声：单独成句（「Instrumental only.」），或只有一句时放在句尾
 * （「…，纯音乐」）。⛔ 不认夹在句子里的说法 ——「前奏纯音乐，然后女声进入」也会命中，
 * 而 `force_instrumental` 会把后面要的人声一起去掉。
 */
function asksForNoVocals(prompt: string): boolean {
  const sentences = prompt
    .split(/[.。!！;；\n]/)
    .map((sentence) => sentence.trim())
    .filter(Boolean)
  if (sentences.some((sentence) => NO_VOCALS.test(sentence))) return true
  if (sentences.length !== 1) return false
  const last = sentences[0].split(/[,，、]/).at(-1)
  return last !== undefined && NO_VOCALS.test(last.trim())
}

function buildVoiceSettings(
  input: ProviderAudioInput,
): Record<string, unknown> {
  // Expressiveness drives v3's emotion responsiveness: lower stability = more
  // reactive to `[tag]` cues, higher style = more delivery variation. Without
  // this, a fixed stability 0.5 / style 0 flattens every emotion tag.
  const tier = input.expressiveness ?? AUDIO_EXPRESSIVENESS.NATURAL
  const { stability, style } = EXPRESSIVENESS_TO_ELEVENLABS[tier]
  const voiceSettings: Record<string, unknown> = {
    stability,
    similarity_boost: 0.75,
    style,
    use_speaker_boost: true,
  }
  if (input.speed !== undefined) {
    voiceSettings.speed = input.speed
  }
  return voiceSettings
}

/**
 * ElevenLabs provider adapter — TTS (Text-to-Speech) only, eleven_v3 model.
 *
 * Synchronous API: POST /v1/text-to-speech/{voiceId} → raw audio bytes (no
 * JSON envelope). Auth header is `xi-api-key` (NOT Bearer). No image
 * generation support — ElevenLabs is audio-only.
 */
export const elevenLabsAdapter: ProviderAdapter = {
  adapterType: AI_ADAPTER_TYPES.ELEVENLABS,

  async generateAudio(input: ProviderAudioInput): Promise<ProviderAudioResult> {
    const { prompt, modelId, providerConfig, apiKey, voiceId, sampleRate } =
      input

    const resolvedVoiceId = voiceId ?? ELEVENLABS_DEFAULT_VOICE_ID
    const outputFormat = 'mp3'
    const outputSampleRate = sampleRate ?? 44100

    const response = await safeFetch(
      `${providerConfig.baseUrl}/v1/text-to-speech/${resolvedVoiceId}?output_format=mp3_44100_128`,
      {
        method: 'POST',
        headers: {
          'xi-api-key': apiKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          text: prompt,
          model_id: modelId,
          voice_settings: buildVoiceSettings(input),
        }),
        signal: input.signal,
      },
    )

    if (!response.ok) {
      const detail = await response.text().catch(() => 'Unknown error')
      throw new ProviderError('ElevenLabs', response.status, detail)
    }

    const audioBuffer = await response.arrayBuffer()
    const estimatedDuration = Math.round(
      audioBuffer.byteLength / ELEVENLABS_MP3_BYTES_PER_SEC,
    )

    return {
      audioUrl: `data:audio/mpeg;base64,${Buffer.from(audioBuffer).toString('base64')}`,
      duration: estimatedDuration,
      format: outputFormat,
      sampleRate: outputSampleRate,
      requestCount: 1,
    }
  },

  async generateSoundEffect(
    input: ProviderAudioInput,
  ): Promise<ProviderAudioResult> {
    const {
      prompt,
      modelId,
      providerConfig,
      apiKey,
      durationSeconds,
      loop,
      promptInfluence,
      sampleRate,
    } = input

    const outputFormat = 'mp3'
    const outputSampleRate = sampleRate ?? 44100

    const body: Record<string, unknown> = {
      text: prompt,
      model_id: modelId,
    }
    if (durationSeconds !== undefined) body.duration_seconds = durationSeconds
    if (loop !== undefined) body.loop = loop
    if (promptInfluence !== undefined) body.prompt_influence = promptInfluence

    const response = await safeFetch(
      `${providerConfig.baseUrl}/v1/sound-generation?output_format=mp3_44100_128`,
      {
        method: 'POST',
        headers: {
          'xi-api-key': apiKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
        signal: input.signal,
      },
    )

    if (!response.ok) {
      const detail = await response.text().catch(() => 'Unknown error')
      throw new ProviderError('ElevenLabs', response.status, detail)
    }

    const audioBuffer = await response.arrayBuffer()
    const estimatedDuration =
      durationSeconds ??
      Math.round(audioBuffer.byteLength / ELEVENLABS_MP3_BYTES_PER_SEC)

    return {
      audioUrl: `data:audio/mpeg;base64,${Buffer.from(audioBuffer).toString('base64')}`,
      duration: estimatedDuration,
      format: outputFormat,
      sampleRate: outputSampleRate,
      requestCount: 1,
    }
  },

  /**
   * Music compose — POST /v1/music. Returns raw audio bytes (same pattern as
   * SFX). Pins model_id from the catalog execution id.
   */
  async generateMusic(input: ProviderAudioInput): Promise<ProviderAudioResult> {
    const {
      prompt,
      modelId,
      providerConfig,
      apiKey,
      durationSeconds,
      sampleRate,
    } = input

    const outputFormat = 'mp3'
    const outputSampleRate = sampleRate ?? 44100
    // API: music_length_ms 3000–600000 when using prompt; default ~30s if omitted.
    const musicLengthMs =
      durationSeconds != null
        ? Math.min(600_000, Math.max(3_000, Math.round(durationSeconds * 1000)))
        : 30_000

    const body: Record<string, unknown> = {
      prompt,
      model_id: modelId,
      music_length_ms: musicLengthMs,
      ...(asksForNoVocals(prompt) ? { force_instrumental: true } : {}),
    }

    const response = await safeFetch(
      `${providerConfig.baseUrl}/v1/music?output_format=mp3_44100_128`,
      {
        method: 'POST',
        headers: {
          'xi-api-key': apiKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
        signal: input.signal,
      },
    )

    if (!response.ok) {
      const detail = await response.text().catch(() => 'Unknown error')
      throw new ProviderError('ElevenLabs', response.status, detail)
    }

    const audioBuffer = await response.arrayBuffer()
    const estimatedDuration =
      durationSeconds ??
      Math.round(audioBuffer.byteLength / ELEVENLABS_MP3_BYTES_PER_SEC)

    return {
      audioUrl: `data:audio/mpeg;base64,${Buffer.from(audioBuffer).toString('base64')}`,
      duration: estimatedDuration,
      format: outputFormat,
      sampleRate: outputSampleRate,
      requestCount: 1,
    }
  },

  async healthCheck({
    apiKey,
    baseUrl,
    timeoutMs,
  }: HealthCheckInput): Promise<HealthCheckResult> {
    const start = Date.now()
    try {
      const response = await safeFetch(`${baseUrl}/v1/models`, {
        method: 'GET',
        headers: { 'xi-api-key': apiKey },
        signal: AbortSignal.timeout(timeoutMs),
      })
      const latencyMs = Date.now() - start
      if (response.ok) {
        return { status: 'available' as const, latencyMs }
      }
      return {
        status: 'unavailable' as const,
        latencyMs,
        error: `HTTP ${response.status}`,
      }
    } catch (err) {
      return {
        status: 'unavailable' as const,
        latencyMs: Date.now() - start,
        error: err instanceof Error ? err.message : String(err),
      }
    }
  },
}
