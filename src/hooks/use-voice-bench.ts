'use client'

import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react'
import { useAuth } from '@clerk/nextjs'
import { z } from 'zod'

import { GENERATION_POLL } from '@/constants/config'
import {
  SPEAK_SOURCE,
  STUDIO_OPERATOR_VOICE,
  VOICE_BENCH,
} from '@/constants/studio-operator-voice'
import type { VoiceBenchData } from '@/types/voice-bench'
import {
  checkAudioStatusAPI,
  getVoiceBenchAPI,
  speakAssistantReplyAPI,
} from '@/lib/api-client'
import {
  claimRemembered,
  forget,
  generationMemoryKey,
  remember,
} from '@/lib/generation-run-memory'
import {
  pollGenerationStatus,
  pollUnattended,
  type GenerationPollOutcome,
} from '@/lib/poll-generation-status'
import {
  getOperatorVoicePrefs,
  playOperatorVoice,
} from '@/features/assistant/hooks'

/** 还没念好的那一句（念好了就从素材库里读回来，换成真的那一行）。 */
export interface VoiceBenchPending {
  key: string
  text: string
  /**
   * `unbound` = 她还没嗓子（就地挑）；`needsKey` = 缺 Fish key（就地配）；
   * `unlisted` = 念好了（已计费）但重读的列表里还没有它 —— 留着这一行能放（`url`），⛔ 无声消失（11-17）。
   */
  status: 'pending' | 'failed' | 'unbound' | 'needsKey' | 'unlisted'
  /** 语速（配音台「语速」药丸）；不给 = 默认念法。重念沿用这一句当时的语速。 */
  speed?: number
  /** `unlisted` 时念好的那条音频。 */
  url?: string
}

/** 打了几行就是几句（一行一句），太长的截掉。 */
export function voiceBenchLines(text: string): string[] {
  return text
    .split(/\n+/)
    .map((line) => line.trim().slice(0, VOICE_BENCH.lineMaxChars))
    .filter(Boolean)
}

let pendingSeq = 0

/** 已经交出去、还没念好的那一句。 */
const RememberedLineSchema = z.object({
  id: z.string(),
  startedAt: z.number(),
  text: z.string(),
  speed: z.number().optional(),
})
type RememberedLine = z.infer<typeof RememberedLineSchema>

/**
 * 配音台（③）：台上那几句 = 素材库里她这副嗓子念过的音频（⛔ 另存台词表，用户 10-26）。
 * 念一句 = 派任务 → 等它好 → 重新读一遍列表、放刚念好的那条。想改哪句：↻ 放回输入框改了再念（新的一条，旧的留着）。
 *
 * `personaKey` 变了（换人 / 换嗓子）就重新读。还没念好就刷新 / 离开的那几句，回来接着等
 * （`generation-run-memory`，按账号和嗓子分开记），⛔ 自动放。
 * `tempVoiceCardId` = 本次的临时音色（声音库「用这副嗓子配音」/ 做同款带来的原音色）：台上读它念过的、
 * 念也用它（⛔ 改角色卡绑定）；不给 = 角色绑的那副。
 */
export function useVoiceBench(personaKey: string, tempVoiceCardId?: string) {
  const [data, setData] = useState<VoiceBenchData | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState<VoiceBenchPending[]>([])
  const { userId } = useAuth()
  const memoryKey = generationMemoryKey(
    `voice:${personaKey}|${tempVoiceCardId ?? ''}`,
    userId,
  )
  /** 离开这一页时中止。 */
  const visit = useRef(new AbortController())
  useEffect(() => {
    const controller = new AbortController()
    visit.current = controller
    return () => controller.abort()
  }, [])
  /** 正在念的那几句：⛔ 连点两下「重试」念两遍、扣两次。 */
  const speaking = useRef(new Set<string>())
  /** 这一页跟着的任务：换回原来那副嗓子时 ⛔ 同一句再摆一行。 */
  const followed = useRef(new Set<string>())

  const refresh = useCallback(async (): Promise<VoiceBenchData | null> => {
    const result = await getVoiceBenchAPI(tempVoiceCardId)
    if (visit.current.signal.aborted) return null
    if (!result.success) {
      setError(result.error)
      return null
    }
    setData(result.data)
    setError(null)
    // 先前没在列表里的那几句，这回读到了就换成真的那一行。
    const listed = new Set(result.data.lines.map((line) => line.url))
    setPending((list) =>
      list.some((item) => item.url && listed.has(item.url))
        ? list.filter((item) => !(item.url && listed.has(item.url)))
        : list,
    )
    return result.data
  }, [tempVoiceCardId])

  useEffect(() => {
    void refresh()
  }, [personaKey, refresh])

  const patch = (key: string, next: Partial<VoiceBenchPending> | null) =>
    setPending((list) =>
      next === null
        ? list.filter((item) => item.key !== key)
        : list.map((item) => (item.key === key ? { ...item, ...next } : item)),
    )

  /** 这一句有了结局：念好了重新读一遍列表，`autoplay` 时放一遍。 */
  const settle = useCallback(
    async (
      key: string,
      outcome: GenerationPollOutcome,
      autoplay: boolean,
    ): Promise<void> => {
      if (visit.current.signal.aborted || outcome.status === 'pending') return
      if (outcome.status === 'failed') {
        patch(key, { status: 'failed' })
        return
      }
      const { url } = outcome.generation
      const fresh = await refresh()
      if (visit.current.signal.aborted) return
      // 念好就放一遍（和对话里 🔊 一样）；放的那一行按素材库里那条认。
      const line = fresh?.lines.find((entry) => entry.url === url)
      // 列表里找不到它（还没落库 / 读列表失败）：⛔ 删掉 —— 钱已经花了。留成能放的一行，下次读到再换。
      patch(key, line ? null : { status: 'unlisted', url })
      if (autoplay) playOperatorVoice(line?.id ?? key, url)
    },
    [refresh],
  )

  /**
   * 等它念好。问不到、等太久都不算没念出来（⛔ 标成失败招人再念一遍）：等待窗口用完就先让
   * 下一句开始，这一句隔得更久接着等。
   */
  const follow = useCallback(
    async (
      key: string,
      line: RememberedLine,
      { autoplay }: { autoplay: boolean },
    ): Promise<void> => {
      followed.current.add(line.id)
      if (memoryKey) remember(memoryKey, line)
      const settled = (outcome: GenerationPollOutcome, play: boolean) => {
        if (memoryKey && outcome.status !== 'pending') {
          forget(memoryKey, line.id)
        }
        return settle(key, outcome, play)
      }
      const outcome = await pollGenerationStatus(line.id, checkAudioStatusAPI, {
        maxAttempts: STUDIO_OPERATOR_VOICE.pollMaxTries,
        intervalMs: STUDIO_OPERATOR_VOICE.pollMs,
        fallbackError: '',
        startedAt: line.startedAt,
        waitFirst: autoplay,
        transientTolerance: GENERATION_POLL.BENCH_TRANSIENT_TOLERANCE,
        // 一句念完才提交下一句：切走也得接着问，不然后面几句都停在原地。
        askWhileHidden: true,
      })
      if (outcome.status !== 'pending') return settled(outcome, autoplay)
      void pollUnattended(line.id, checkAudioStatusAPI, {
        signal: visit.current.signal,
      }).then((late) => settled(late, false))
    },
    [memoryKey, settle],
  )

  const submitLine = useCallback(
    async (item: VoiceBenchPending) => {
      const startedAt = Date.now()
      const submitted = await speakAssistantReplyAPI({
        text: item.text,
        modelId: getOperatorVoicePrefs().modelId,
        ...(item.speed !== undefined ? { speed: item.speed } : {}),
        // 配音台念的台词是用户作品：素材库照常显示。
        source: SPEAK_SOURCE.VOICE_BENCH,
        ...(tempVoiceCardId ? { voiceCardId: tempVoiceCardId } : {}),
      })
      if (!submitted.success) {
        patch(item.key, {
          status:
            submitted.errorCode === 'MISSING_API_KEY'
              ? 'needsKey'
              : submitted.errorCode === 'ASSISTANT_VOICE_UNBOUND'
                ? 'unbound'
                : 'failed',
        })
        return
      }
      await follow(
        item.key,
        {
          id: submitted.data.jobId,
          startedAt,
          text: item.text,
          ...(item.speed !== undefined ? { speed: item.speed } : {}),
        },
        { autoplay: true },
      )
    },
    [follow, tempVoiceCardId],
  )

  const run = useCallback(
    async (item: VoiceBenchPending) => {
      if (speaking.current.has(item.key)) return
      speaking.current.add(item.key)
      try {
        await submitLine(item)
      } finally {
        speaking.current.delete(item.key)
      }
    },
    [submitLine],
  )

  const resume = useEffectEvent((lines: readonly RememberedLine[]) => {
    // 记的是新的在前；台上的顺序是先念的在上。
    const rows = lines
      .filter((line) => !followed.current.has(line.id))
      .reverse()
    if (rows.length === 0) return
    setPending((list) => [
      ...rows.map(
        ({ id, text, speed }): VoiceBenchPending => ({
          key: id,
          text,
          status: 'pending',
          ...(speed !== undefined ? { speed } : {}),
        }),
      ),
      ...list,
    ])
    for (const line of rows) void follow(line.id, line, { autoplay: false })
  })

  useEffect(() => {
    if (!memoryKey) return
    let left = false
    void claimRemembered(memoryKey, RememberedLineSchema).then((lines) => {
      if (!left) resume(lines)
    })
    return () => {
      left = true
    }
  }, [memoryKey])

  /** 念：打了几行就排几句，一句念完再念下一句（顺序就是台上的顺序）。 */
  const speak = useCallback(
    async (text: string, speed?: number) => {
      const items = voiceBenchLines(text).map(
        (line): VoiceBenchPending => ({
          key: `p${(pendingSeq += 1)}`,
          text: line,
          status: 'pending',
          ...(speed !== undefined ? { speed } : {}),
        }),
      )
      setPending((list) => [...list, ...items])
      for (const item of items) await run(item)
    },
    [run],
  )

  /** 没念出来那句再念一次（刚挑完嗓子 / 刚配好 key 也走它）。 */
  const retry = useCallback(
    (key: string) => {
      const item = pending.find((entry) => entry.key === key)
      if (!item) return
      patch(key, { status: 'pending' })
      void run({ ...item, status: 'pending' })
    },
    [pending, run],
  )

  return {
    data,
    error,
    loading: data === null && error === null,
    pending,
    speak,
    retry,
    refresh,
  }
}
