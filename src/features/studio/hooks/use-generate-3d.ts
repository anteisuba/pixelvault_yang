'use client'

import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react'
import { useAuth } from '@clerk/nextjs'
import { useTranslations } from 'next-intl'
import { toast } from 'sonner'
import { z } from 'zod'

import { GENERATION_POLL, VIDEO_GENERATION } from '@/constants/config'
import type { Generate3DRequest, GenerationRecord } from '@/types'
import { cancel3DAPI, check3DStatusAPI, submit3DAPI } from '@/lib/api-client'
import { getGenerationErrorMessage } from '@/lib/api-error-message'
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
import { useErrorText } from '@/hooks/use-error-text'

type Model3DStage =
  | 'idle'
  | 'queued'
  | 'generating'
  | 'mesh'
  | 'texture'
  | 'uploading'

interface UploadProgress {
  loaded: number
  total: number
}

interface UseGenerate3DReturn {
  isGenerating: boolean
  stage: Model3DStage
  elapsedSeconds: number
  error: string | null
  previewModelUrl: string | null
  /**
   * PR2-B2: temporary fal GLB URL surfaced during the `uploading` stage so
   * the UI can render the finished mesh before R2 ingest completes. Cleared
   * once the COMPLETED status arrives with the permanent R2 URL.
   */
  provisionalModelUrl: string | null
  uploadProgress: UploadProgress | null
  generatedGeneration: GenerationRecord | null
  generate: (params: Generate3DRequest) => Promise<void>
  /** 停下在跑的那个。回 `false` = 没停成（已提示），任务还在，台面照旧跟着。 */
  cancelRun: () => Promise<boolean>
  reset: () => void
}

/** 混元 / TripoSR / Rodin 都要 1–3 分钟以上，6 秒问一次够用。 */
const POLL_INTERVAL_MS = 6_000

const RememberedModelJobSchema = z.object({
  id: z.string(),
  startedAt: z.number(),
  /** 「先出白模」的第一步：出好了也留着，等用户接着上贴图或另起一个。 */
  meshFirst: z.boolean(),
  settled: z.boolean().optional(),
})
type RememberedModelJob = z.infer<typeof RememberedModelJobSchema>

interface ModelRun {
  controller: AbortController
  /** 任务号还没到时是空的。 */
  job: RememberedModelJob | null
}

/** 停下跟着的那一圈时为什么停：自己点了停，还是离开了这一页（任务照跑，要记着）。 */
type StopReason = 'cancel' | 'leave' | 'reset'

/**
 * 3D 生成台：交上去 → 跟到有结局。查进度查不到不算失败，只有服务端说失败才算；刷新、去别的
 * 页再回来都接着看（`generation-run-memory`）。
 *
 * `showLastMesh` = 台面空着时把上回出好、还没上贴图的白模放回来；从素材库点进来看别的
 * 模型时不放。
 */
export function useGenerate3D({
  showLastMesh,
}: {
  showLastMesh: boolean
}): UseGenerate3DReturn {
  const { userId } = useAuth()
  const memoryKey = generationMemoryKey('model3d', userId)
  const [isGenerating, setIsGenerating] = useState(false)
  const [stage, setStage] = useState<Model3DStage>('idle')
  const [elapsedSeconds, setElapsedSeconds] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [previewModelUrl, setPreviewModelUrl] = useState<string | null>(null)
  const [provisionalModelUrl, setProvisionalModelUrl] = useState<string | null>(
    null,
  )
  const [uploadProgress, setUploadProgress] = useState<UploadProgress | null>(
    null,
  )
  const [generatedGeneration, setGeneratedGeneration] =
    useState<GenerationRecord | null>(null)
  /** 在跑的那一轮（一次只有一轮，也就是生成键的锁）。 */
  const runRef = useRef<ModelRun | null>(null)
  /** 台面属于哪一轮：超过等待窗口才出完的，⛔ 盖掉后来那一轮的结果。 */
  const stageRunRef = useRef<ModelRun | null>(null)
  /** 离开这一页时中止。 */
  const visitRef = useRef(new AbortController())
  /** 台上那个白模对应的记录：接着上贴图或另起一个就不用再记。 */
  const meshJobIdRef = useRef<string | null>(null)
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const t = useTranslations('Model3DGenerate')
  const tCancel = useTranslations('GenerationCancel')
  const tErrors = useTranslations('Errors')
  const errText = useErrorText()

  const stopTimer = useCallback(() => {
    if (timerRef.current) clearInterval(timerRef.current)
    timerRef.current = null
  }, [])

  const clearStage = useCallback(() => {
    setError(null)
    setPreviewModelUrl(null)
    setProvisionalModelUrl(null)
    setUploadProgress(null)
    setGeneratedGeneration(null)
  }, [])

  const begin = useCallback(
    (startedAt: number, firstStage: Model3DStage) => {
      const run: ModelRun = { controller: new AbortController(), job: null }
      runRef.current = run
      stageRunRef.current = run
      clearStage()
      setIsGenerating(true)
      setStage(firstStage)
      const tick = () =>
        setElapsedSeconds(Math.floor((Date.now() - startedAt) / 1000))
      stopTimer()
      tick()
      timerRef.current = setInterval(tick, 1000)
      return run
    },
    [clearStage, stopTimer],
  )

  /** 台面放开：能再点生成。 */
  const finish = useCallback(() => {
    runRef.current = null
    stopTimer()
    setIsGenerating(false)
    setStage('idle')
    setProvisionalModelUrl(null)
    setUploadProgress(null)
  }, [stopTimer])

  const probe = useCallback(async (jobId: string) => {
    const response = await check3DStatusAPI(jobId)
    const data = response.data
    if (
      runRef.current?.job?.id === jobId &&
      (data?.status === 'IN_QUEUE' || data?.status === 'IN_PROGRESS')
    ) {
      if (data.previewModelUrl) setPreviewModelUrl(data.previewModelUrl)
      if (data.provisionalModelUrl) {
        setProvisionalModelUrl(data.provisionalModelUrl)
      }
      setUploadProgress(data.uploadProgress ?? null)
      if (data.stage) setStage(data.stage)
      else if (data.status === 'IN_PROGRESS') setStage('generating')
    }
    return response
  }, [])

  /** 有了结局。 */
  const settle = useCallback(
    (
      job: RememberedModelJob,
      outcome: Exclude<GenerationPollOutcome, { status: 'pending' }>,
      onStage: boolean,
    ) => {
      if (memoryKey) forget(memoryKey, job.id)
      if (outcome.status === 'failed') {
        if (outcome.cancelled) return
        const message = getGenerationErrorMessage(
          tErrors,
          outcome,
          t('errorFallback'),
        )
        if (onStage) setError(message)
        toast.error(message)
        return
      }
      if (onStage) {
        setGeneratedGeneration(outcome.generation)
        if (job.meshFirst && memoryKey) {
          remember(memoryKey, { ...job, settled: true })
          meshJobIdRef.current = job.id
        }
      }
      toast.success(t('toastSuccess'))
    },
    [memoryKey, t, tErrors],
  )

  const follow = useCallback(
    async (run: ModelRun, job: RememberedModelJob, waitFirst: boolean) => {
      run.job = job
      if (memoryKey) remember(memoryKey, job)
      const { signal } = run.controller
      const outcome = await pollGenerationStatus(job.id, probe, {
        maxAttempts: VIDEO_GENERATION.MAX_POLL_ATTEMPTS,
        intervalMs: POLL_INTERVAL_MS,
        fallbackError: '',
        startedAt: job.startedAt,
        waitFirst,
        signal,
        transientTolerance: GENERATION_POLL.BENCH_TRANSIENT_TOLERANCE,
      })
      if (signal.aborted) return
      finish()
      if (outcome.status !== 'pending') {
        settle(job, outcome, true)
        return
      }
      // 问不到 / 窗口用完都不是失败：台面先放开，隔得更久接着跟，直到服务端给出结局。
      toast.info(t('stillProcessing'))
      const late = await pollUnattended(job.id, probe, {
        signal: visitRef.current.signal,
      })
      if (late.status !== 'pending')
        settle(job, late, stageRunRef.current === run)
    },
    [finish, memoryKey, probe, settle, t],
  )

  /** 台上那个白模有了下文：不用再替他留着。 */
  const forgetMesh = useCallback(() => {
    if (memoryKey && meshJobIdRef.current) {
      forget(memoryKey, meshJobIdRef.current)
    }
    meshJobIdRef.current = null
  }, [memoryKey])

  const generate = useCallback(
    async (params: Generate3DRequest) => {
      if (runRef.current) return
      const startedAt = Date.now()
      const run = begin(startedAt, 'queued')
      const { signal } = run.controller
      const response = await submit3DAPI(params)
      const job = response.data && {
        id: response.data.jobId,
        startedAt,
        meshFirst: params.rodinMeshFirst === true,
      }

      if (signal.aborted) {
        if (!job) return
        const reason: StopReason = signal.reason
        if (reason === 'leave' && memoryKey) remember(memoryKey, job)
        if (reason !== 'cancel') return
        // 任务号到之前就点了停：到手立刻真停，没停成就放回台上接着跟。
        const stopped = await cancel3DAPI({ jobId: job.id })
        if (stopped.success) return
        toast.error(errText.api(stopped, tCancel('cancelFailed')))
        if (runRef.current || visitRef.current.signal.aborted) {
          if (memoryKey) remember(memoryKey, job)
        } else {
          void follow(begin(startedAt, 'generating'), job, true)
        }
        return
      }
      if (!response.success || !job) {
        finish()
        const message = getGenerationErrorMessage(
          tErrors,
          response,
          t('errorFallback'),
        )
        setError(message)
        toast.error(message)
        return
      }
      forgetMesh()
      setStage('generating')
      void follow(run, job, true)
    },
    [
      begin,
      errText,
      finish,
      follow,
      forgetMesh,
      memoryKey,
      t,
      tCancel,
      tErrors,
    ],
  )

  const cancelRun = useCallback(async () => {
    const run = runRef.current
    if (!run) return true
    if (run.job) {
      const response = await cancel3DAPI({ jobId: run.job.id })
      // 等答复的这一会儿它自己有了结局：结果已经在台上，⛔ 再说「已取消」。
      if (runRef.current !== run) return response.success
      if (!response.success) {
        toast.error(errText.api(response, tCancel('cancelFailed')))
        return false
      }
      if (memoryKey) forget(memoryKey, run.job.id)
    }
    run.controller.abort('cancel' satisfies StopReason)
    finish()
    return true
  }, [errText, finish, memoryKey, tCancel])

  const leave = useCallback(
    (reason: StopReason) => {
      runRef.current?.controller.abort(reason)
      stageRunRef.current = null
      finish()
      clearStage()
      setElapsedSeconds(0)
    },
    [clearStage, finish],
  )

  /** 换了来源图 / 清空：另起一个，之前的不再接着看（出完照样在素材库里）。 */
  const reset = useCallback(() => {
    const jobId = runRef.current?.job?.id
    if (memoryKey && jobId) forget(memoryKey, jobId)
    forgetMesh()
    leave('reset')
  }, [forgetMesh, leave, memoryKey])

  const resume = useEffectEvent(
    async (key: string, jobs: readonly RememberedModelJob[]) => {
      const [latest, ...older] = jobs
      older.forEach((job) => forget(key, job.id))
      if (!latest || runRef.current) return
      if (!latest.settled) {
        void follow(begin(latest.startedAt, 'generating'), latest, false)
        return
      }
      if (!showLastMesh) return
      const { data } = await check3DStatusAPI(latest.id)
      if (runRef.current || data?.status !== 'COMPLETED') return
      meshJobIdRef.current = latest.id
      setGeneratedGeneration(data.generation)
    },
  )

  useEffect(() => {
    const visit = new AbortController()
    visitRef.current = visit
    return () => {
      visit.abort()
      leave('leave')
    }
  }, [leave])

  useEffect(() => {
    // 登录状态还没读到时先不动：⛔ 把这一会儿里点的那一次清掉。
    if (!memoryKey) return
    let left = false
    void claimRemembered(memoryKey, RememberedModelJobSchema).then((jobs) => {
      if (!left) void resume(memoryKey, jobs)
    })
    return () => {
      left = true
      leave('leave')
    }
  }, [leave, memoryKey])

  return {
    isGenerating,
    stage,
    elapsedSeconds,
    error,
    previewModelUrl,
    provisionalModelUrl,
    uploadProgress,
    generatedGeneration,
    generate,
    cancelRun,
    reset,
  }
}
