import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { klingAdapter } from './kling.adapter'

vi.mock('server-only', () => ({}))
vi.mock('node:dns', () => ({
  promises: { lookup: async () => [{ address: '8.8.8.8', family: 4 }] },
}))

const fetchMock = vi.fn<typeof fetch>()
beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock.mockReset())
})
afterEach(() => {
  vi.unstubAllGlobals()
})

const check = () =>
  klingAdapter.healthCheck({
    modelId: 'kling-4.5-preview',
    apiKey: 'custom-test-key',
    baseUrl: 'https://unrelated.invalid',
    timeoutMs: 2000,
  })

it('verifies a Kling API Key only on the official task history endpoint', async () => {
  fetchMock.mockResolvedValueOnce(Response.json({ code: 0, data: [] }))
  expect(await check()).toMatchObject({ status: 'available' })
  expect(fetchMock).toHaveBeenCalledWith(
    'https://api-singapore.klingai.com/tasks',
    expect.objectContaining({
      method: 'POST',
      headers: expect.objectContaining({
        Authorization: 'Bearer custom-test-key',
      }),
    }),
  )
  const query = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))
  expect(query).toMatchObject({ limit: 1, cursor: '' })
  expect(Number(query.end_time) - Number(query.start_time)).toBe(60000)
})
it.each([401, 200])(
  'rejects credential errors with HTTP %i without returning the provider message',
  async (status) => {
    fetchMock.mockResolvedValueOnce(
      Response.json(
        { code: 1002, message: 'private provider response' },
        { status },
      ),
    )
    expect(await check()).toMatchObject({
      status: 'unavailable',
      error: 'Kling HTTP ' + status + ' (1002)',
    })
  },
)
