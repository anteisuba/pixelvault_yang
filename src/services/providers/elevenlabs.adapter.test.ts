import { afterEach, describe, it, expect, vi } from 'vitest'

import { AI_PROVIDER_ENDPOINTS } from '@/constants/config'
import { AI_MODELS, getExecutionModelId } from '@/constants/models'

vi.mock('server-only', () => ({}))

import { elevenLabsAdapter } from './elevenlabs.adapter'

afterEach(() => vi.unstubAllGlobals())

const BASE_AUDIO_INPUT = {
  prompt: 'Hello from ElevenLabs.',
  modelId: 'eleven_v3',
  providerConfig: {
    label: 'ElevenLabs',
    baseUrl: AI_PROVIDER_ENDPOINTS.ELEVENLABS,
  },
  apiKey: 'eleven-test-key',
  voiceId: 'voice-1',
}

function mockAudioFetch() {
  const mockFetch = vi.fn().mockResolvedValue(
    new Response(Uint8Array.from(Buffer.from('fake-mp3-bytes')), {
      status: 200,
      headers: { 'content-type': 'audio/mpeg' },
    }),
  )
  vi.stubGlobal('fetch', mockFetch)
  return mockFetch
}

function readVoiceSettings(mockFetch: ReturnType<typeof vi.fn>) {
  const init = mockFetch.mock.calls[0]?.[1] as RequestInit
  return JSON.parse(String(init.body)).voice_settings as {
    stability: number
    style: number
  }
}

describe('elevenLabsAdapter.generateAudio voice_settings', () => {
  it('maps the dramatic tier to low stability + higher style', async () => {
    const generateAudio = elevenLabsAdapter.generateAudio
    if (!generateAudio) throw new Error('ElevenLabs generateAudio missing')

    const mockFetch = mockAudioFetch()
    await generateAudio({ ...BASE_AUDIO_INPUT, expressiveness: 'dramatic' })

    expect(readVoiceSettings(mockFetch)).toMatchObject({
      stability: 0,
      style: 0.6,
    })
  })

  it('maps the restrained tier to high stability + zero style', async () => {
    const generateAudio = elevenLabsAdapter.generateAudio
    if (!generateAudio) throw new Error('ElevenLabs generateAudio missing')

    const mockFetch = mockAudioFetch()
    await generateAudio({ ...BASE_AUDIO_INPUT, expressiveness: 'restrained' })

    expect(readVoiceSettings(mockFetch)).toMatchObject({
      stability: 1,
      style: 0,
    })
  })

  it('falls back to the natural tier when expressiveness is absent', async () => {
    const generateAudio = elevenLabsAdapter.generateAudio
    if (!generateAudio) throw new Error('ElevenLabs generateAudio missing')

    const mockFetch = mockAudioFetch()
    await generateAudio(BASE_AUDIO_INPUT)

    expect(readVoiceSettings(mockFetch)).toMatchObject({
      stability: 0.5,
      style: 0.35,
    })
  })
})

describe('elevenLabsAdapter.generateSoundEffect', () => {
  it('posts the SFX params to the sound-generation endpoint', async () => {
    const generateSoundEffect = elevenLabsAdapter.generateSoundEffect
    if (!generateSoundEffect) {
      throw new Error('ElevenLabs generateSoundEffect missing')
    }

    const mockFetch = mockAudioFetch()
    const result = await generateSoundEffect({
      prompt: 'thunder rumbling in the distance',
      modelId: getExecutionModelId(AI_MODELS.ELEVENLABS_SFX_V2),
      providerConfig: {
        label: 'ElevenLabs',
        baseUrl: AI_PROVIDER_ENDPOINTS.ELEVENLABS,
      },
      apiKey: 'eleven-test-key',
      durationSeconds: 5,
      loop: true,
      promptInfluence: 0.6,
    })

    const [url, init] = mockFetch.mock.calls[0] as [string, RequestInit]
    expect(url).toContain('/v1/sound-generation')
    expect(JSON.parse(String(init.body))).toEqual({
      text: 'thunder rumbling in the distance',
      model_id: 'eleven_text_to_sound_v3',
      duration_seconds: 5,
      loop: true,
      prompt_influence: 0.6,
    })
    expect(result.audioUrl).toMatch(/^data:audio/)
    // Explicit duration is echoed back rather than estimated from bytes.
    expect(result.duration).toBe(5)
  })

  it('omits duration/loop/influence when not provided', async () => {
    const generateSoundEffect = elevenLabsAdapter.generateSoundEffect
    if (!generateSoundEffect) {
      throw new Error('ElevenLabs generateSoundEffect missing')
    }

    const mockFetch = mockAudioFetch()
    await generateSoundEffect({
      prompt: 'glass shatter',
      modelId: getExecutionModelId(AI_MODELS.ELEVENLABS_SFX_V2),
      providerConfig: {
        label: 'ElevenLabs',
        baseUrl: AI_PROVIDER_ENDPOINTS.ELEVENLABS,
      },
      apiKey: 'eleven-test-key',
    })

    const init = mockFetch.mock.calls[0]?.[1] as RequestInit
    expect(JSON.parse(String(init.body))).toEqual({
      text: 'glass shatter',
      model_id: 'eleven_text_to_sound_v3',
    })
  })
})

describe('elevenLabsAdapter 的时限', () => {
  it.each(['generateAudio', 'generateSoundEffect', 'generateMusic'] as const)(
    '%s 把调用方给的时限交给请求',
    async (method) => {
      const mockFetch = mockAudioFetch()
      const { signal } = new AbortController()

      await elevenLabsAdapter[method]!({ ...BASE_AUDIO_INPUT, signal })

      expect((mockFetch.mock.calls[0]?.[1] as RequestInit).signal).toBe(signal)
    },
  )
})

describe('elevenLabsAdapter.generateMusic', () => {
  it.each([
    ['Warm lo-fi piano, 80 BPM. Instrumental only.', true],
    ['夜雨钢琴，80 BPM，纯音乐', true],
    ['雨の夜のピアノ。ボーカルなし。', true],
    ['Instrumental intro, then a woman sings: "Come home"', undefined],
    ['No vocals in the intro, then a full choir', undefined],
    ['纯音乐开场，然后女声进入', undefined],
  ])('整首不要人声时才保证纯音乐：%s', async (prompt, expected) => {
    const mockFetch = mockAudioFetch()
    await elevenLabsAdapter.generateMusic!({ ...BASE_AUDIO_INPUT, prompt })
    const [, init] = mockFetch.mock.calls[0] as [string, RequestInit]
    expect(JSON.parse(String(init.body)).force_instrumental).toBe(expected)
  })

  it('sends the upgraded catalog model to Compose and returns the audio', async () => {
    const generateMusic = elevenLabsAdapter.generateMusic
    if (!generateMusic) throw new Error('ElevenLabs generateMusic missing')

    const mockFetch = mockAudioFetch()
    const result = await generateMusic({
      ...BASE_AUDIO_INPUT,
      prompt: 'Instrumental jazz with piano and brushed drums',
      modelId: getExecutionModelId(AI_MODELS.ELEVENLABS_MUSIC_V2),
      durationSeconds: 30,
    })

    const [url, init] = mockFetch.mock.calls[0] as [string, RequestInit]
    expect(url).toBe(
      `${AI_PROVIDER_ENDPOINTS.ELEVENLABS}/v1/music?output_format=mp3_44100_128`,
    )
    expect(JSON.parse(String(init.body))).toEqual({
      prompt: 'Instrumental jazz with piano and brushed drums',
      model_id: 'music_v2_5',
      music_length_ms: 30_000,
    })
    expect(result).toMatchObject({
      audioUrl: `data:audio/mpeg;base64,${Buffer.from('fake-mp3-bytes').toString('base64')}`,
      duration: 30,
      format: 'mp3',
      sampleRate: 44100,
      requestCount: 1,
    })
  })
})
