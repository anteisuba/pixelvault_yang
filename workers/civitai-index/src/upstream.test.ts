import { afterEach, describe, expect, it, vi } from 'vitest'

import { jsonResponse } from './test/fake-civitai'
import { civitaiUpstream, searchCivitaiLive } from './upstream'

const page = { items: [{ id: 1 }], metadata: { nextCursor: 'next|1' } }

function answer(response: () => Response) {
  const fetchMock = vi.fn<typeof fetch>(async () => response())
  vi.stubGlobal('fetch', fetchMock)
  return () => {
    const [url, init] = fetchMock.mock.calls[0] ?? []
    return { url: new URL(String(url)), init }
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('civitaiUpstream', () => {
  it('asks the public API without a key, for all LoRA types and adult models too', async () => {
    const sent = answer(() => jsonResponse(page))
    expect(await civitaiUpstream.newestPage('here|2')).toEqual({
      models: [{ id: 1 }],
      nextCursor: 'next|1',
    })
    const { url, init } = sent()
    expect(url.origin + url.pathname).toBe('https://civitai.com/api/v1/models')
    expect(url.searchParams.getAll('types')).toEqual(['LORA', 'LoCon', 'DoRA'])
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      sort: 'Newest',
      limit: '100',
      cursor: 'here|2',
      nsfw: 'true',
    })
    expect(init?.headers).toBeUndefined()
  })

  it('asks for popular models, known ids and live searches', async () => {
    let sent = answer(() => jsonResponse(page))
    await civitaiUpstream.popularPage('Month', null)
    expect(Object.fromEntries(sent().url.searchParams)).toMatchObject({
      sort: 'Most Downloaded',
      period: 'Month',
      limit: '50',
    })
    expect(sent().url.searchParams.has('cursor')).toBe(false)

    sent = answer(() => jsonResponse(page))
    await civitaiUpstream.modelsByIds([3, 5])
    expect(sent().url.searchParams.get('ids')).toBe('3,5')

    sent = answer(() => jsonResponse(page))
    await searchCivitaiLive('明日方舟', 24)
    expect(Object.fromEntries(sent().url.searchParams)).toMatchObject({
      query: '明日方舟',
      limit: '24',
      nsfw: 'true',
    })
  })

  it('reads Retry-After as seconds or as a date', async () => {
    vi.useFakeTimers({ now: Date.parse('2026-12-23T19:00:00.000Z') })
    answer(() => jsonResponse({}, 429, { 'Retry-After': '90' }))
    await expect(civitaiUpstream.newestPage(null)).rejects.toMatchObject({
      waitMs: 90_000,
    })
    answer(() =>
      jsonResponse({}, 503, {
        'Retry-After': 'Wed, 23 Dec 2026 19:02:00 GMT',
      }),
    )
    await expect(civitaiUpstream.newestPage(null)).rejects.toMatchObject({
      waitMs: 120_000,
    })
  })

  it('says in plain words what went wrong', async () => {
    answer(() => jsonResponse({}, 429))
    await expect(civitaiUpstream.newestPage(null)).rejects.toThrow(
      'Civitai refused the newest LoRA list (HTTP 429)',
    )
    // 错误体会进报警 issue：不许它点名谁、不许带格式。
    answer(() => jsonResponse({ message: 'bad cursor `@someone`\n# hi' }, 400))
    await expect(civitaiUpstream.newestPage(null)).rejects.toThrow(
      'Civitai refused the newest LoRA list (HTTP 400: bad cursor someone hi)',
    )
    answer(() => new Response('<html>maintenance</html>'))
    await expect(civitaiUpstream.newestPage(null)).rejects.toThrow(
      /an answer we cannot read for the newest LoRA list/,
    )
    vi.stubGlobal('fetch', async () => {
      throw new Error('network down')
    })
    await expect(civitaiUpstream.newestPage(null)).rejects.toThrow(
      'Could not reach Civitai while reading the newest LoRA list: network down',
    )
  })

  it('calls a model gone only when Civitai says so', async () => {
    answer(() => jsonResponse({ error: 'No model with id 7' }, 404))
    expect(await civitaiUpstream.isGone(7)).toBe(true)
    answer(() => jsonResponse({ id: 7, mode: 'TakenDown' }))
    expect(await civitaiUpstream.isGone(7)).toBe(true)
    answer(() => jsonResponse({ id: 7, mode: null }))
    expect(await civitaiUpstream.isGone(7)).toBe(false)
    answer(() => new Response('Not found', { status: 404 }))
    await expect(civitaiUpstream.isGone(7)).rejects.toThrow(/without saying/)
    answer(() => jsonResponse({}, 500))
    await expect(civitaiUpstream.isGone(7)).rejects.toThrow('HTTP 500')
  })
})
