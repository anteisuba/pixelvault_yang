import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ExecutionEnv, WorkerVideoRunContext } from '../../index'
import { buildQueueMediaDriver, getQueueDriver } from '../queue-drivers'
import { buildKlingRequest, submitKlingQueue, pollKlingQueue } from './video'
const input: WorkerVideoRunContext['providerInput'] = {
  modelId: 'kling-4-5-preview',
  externalModelId: 'kling-4.5-preview',
  prompt: 'Slow pan',
  resolution: '480p',
  duration: 45,
  aspectRatio: '9:16',
  width: 480,
  height: 854,
}
const context: WorkerVideoRunContext = {
  runId: 'r',
  providerId: 'kling',
  outputType: 'VIDEO',
  workflowId: 'FAL_QUEUE',
  apiKeyId: 'key1',
  callbackUrl: 'https://app.test/cb',
  resolveKeyUrl: 'https://app.test/key',
  timeoutMs: 600000,
  pollIntervalMs: 3000,
  maxAttempts: 200,
  providerInput: input,
}
const env = {} as ExecutionEnv
const queue = {
  requestId: 'task1',
  statusUrl: 'https://not-kling.test',
  responseUrl: '',
}
afterEach(() => vi.unstubAllGlobals())
describe('Kling 4.5 official API', () => {
  it('sends text, first and last, and draft finish as three distinct contracts', () => {
    expect(buildKlingRequest(input)).toEqual({
      path: '/text-to-video/kling-4.5-preview',
      body: {
        prompt: input.prompt,
        settings: { duration: 45, resolution: '480p', aspect_ratio: '9:16' },
      },
    })
    const frames = {
      ...input,
      referenceImage: 'A',
      referenceImages: ['A', 'B'],
      klingPromptMode: 'precision' as const,
    }
    expect(buildKlingRequest(frames)).toEqual({
      path: '/image-to-video/kling-4.5-preview',
      body: {
        contents: [
          { type: 'prompt', text: input.prompt },
          { type: 'first_frame', url: 'A' },
          { type: 'last_frame', url: 'B' },
        ],
        settings: {
          duration: 45,
          resolution: '480p',
          prompt_mode: 'precision',
        },
      },
    })
    expect(buildKlingRequest({ ...frames, klingDraftId: 'video1' })).toEqual({
      path: '/draft-to-video/kling-4.5-preview',
      body: { draft_id: 'video1', settings: { resolution: '1080p' } },
    })
  })
  it('submits once with user key, polls the given task and keeps the output ID and expiry', async () => {
    expect(getQueueDriver('kling').submit).toBe(submitKlingQueue)
    expect(buildQueueMediaDriver(context).submitStep?.retries?.limit).toBe(0)
    const api = vi.fn()
    const expiresAt = '2027-01-01T00:00:00.000Z'
    for (const data of [
      { id: 'task1', status: 'submitted' },
      [{ id: 'task1', status: 'processing' }],
      [
        { id: 'other', status: 'failed' },
        {
          id: 'task1',
          status: 'succeeded',
          usage: { output_duration: 45 },
          outputs: [
            {
              type: 'video',
              url: 'https://cdn.test/out.mp4',
              id: 'video1',
              expires_at: Date.parse(expiresAt),
            },
          ],
        },
      ],
    ])
      api.mockResolvedValueOnce(Response.json({ code: 0, data }))
    vi.stubGlobal('fetch', api)
    await expect(
      submitKlingQueue({ ...context, useSystemKey: true }, 'key', env),
    ).rejects.toThrow()
    expect(api).not.toHaveBeenCalled()
    const q = await submitKlingQueue(context, 'key', env)
    expect(q.requestId).toBe('task1')
    expect(api.mock.calls[0][0]).toBe(
      'https://api-singapore.klingai.com/text-to-video/kling-4.5-preview',
    )
    expect(api.mock.calls[0][1].headers.Authorization).toBe('Bearer key')
    expect(await pollKlingQueue(queue, 'key', context)).toMatchObject({
      status: 'IN_PROGRESS',
    })
    expect(api.mock.calls[1][0]).toBe(
      'https://api-singapore.klingai.com/tasks?task_ids=task1',
    )
    expect(await pollKlingQueue(q, 'key', context)).toMatchObject({
      status: 'COMPLETED',
      artifactUrl: 'https://cdn.test/out.mp4',
      duration: 45,
      providerMetadata: {
        klingDraft: { id: 'video1', apiKeyId: 'key1', expiresAt },
      },
    })
  })
  it.each([
    [1002, 401, 'invalid_api_key'],
    [1101, 429, 'provider_insufficient_balance'],
    [1103, 403, 'kling_permission_denied'],
    [1301, 400, 'content_filtered'],
    [1303, 429, 'provider_rate_limit'],
    [1102, 200, 'provider_insufficient_balance'],
  ] as const)(
    'maps %i without copying raw errors',
    async (code, status, errorCode) => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () =>
          Response.json({ code, message: 'private prompt' }, { status }),
        ),
      )
      await expect(submitKlingQueue(context, 'key', env)).rejects.toMatchObject(
        { errorCode, message: expect.not.stringContaining('private prompt') },
      )
    },
  )
  it('never returns the wrong task', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json({
          code: 0,
          data: [{ id: 'other', status: 'succeeded' }],
        }),
      ),
    )
    await expect(pollKlingQueue(queue, 'key', context)).rejects.toThrow(
      'task ID',
    )
  })
})
