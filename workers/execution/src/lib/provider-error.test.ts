import { describe, expect, it } from 'vitest'

import { createProviderResponseError } from './provider-error'

const classify = async (status: number, body: unknown, provider = 'openai') =>
  (
    await createProviderResponseError(
      typeof body === 'string'
        ? new Response(body, { status })
        : Response.json(body, { status }),
      { provider, phase: 'generate_image', fallbackMessage: 'Request failed.' },
    )
  ).errorCode

const error = (message: string, code?: string) => ({ error: { message, code } })

describe('服务商失败归类', () => {
  it.each([
    [
      403,
      error(
        'Country, region, or territory not supported',
        'unsupported_country_region_territory',
      ),
    ],
    [400, error('User location is not supported for the API use.')],
  ])('地区不开放（HTTP %i）不说成 key 无效', async (status, body) => {
    expect(await classify(status, body)).toBe('region_not_supported')
  })

  it('403 只在正文提到 key / 鉴权时才算 key 无效', async () => {
    expect(await classify(403, error('Your API key was revoked.'))).toBe(
      'invalid_api_key',
    )
    expect(
      await classify(
        403,
        error('Your organization must be verified to use this model.'),
      ),
    ).toBe('unknown')
    expect(await classify(403, '<html>Forbidden</html>')).toBe('unknown')
    expect(await classify(401, '')).toBe('invalid_api_key')
  })

  it('5xx 正文里写着真原因的按原因算，没写的才算繁忙', async () => {
    expect(await classify(500, error('Rejected by the safety system.'))).toBe(
      'content_filtered',
    )
    expect(await classify(503, error('Insufficient balance.'))).toBe(
      'provider_insufficient_balance',
    )
    expect(
      await classify(503, error('The model is temporarily unavailable.')),
    ).toBe('provider_overloaded')
    expect(await classify(502, '')).toBe('provider_overloaded')
  })

  it('账号自己设的用量上限不算限流', async () => {
    expect(
      await classify(
        429,
        error(
          'Your account has reached the set inference limit, and the model service has been paused.',
          'SetLimitExceeded',
        ),
        'volcengine',
      ),
    ).toBe('provider_account_limit_reached')
    expect(await classify(429, error('Too many requests.'))).toBe(
      'provider_rate_limit',
    )
  })

  it('里层的 error.code 也算数', async () => {
    expect(
      await classify(
        400,
        error(
          'The request failed because the input text was rejected.',
          'InputTextSensitiveContentDetected',
        ),
        'volcengine',
      ),
    ).toBe('content_filtered')
  })

  it('提到 download / fetch 不等于参考图打不开：交给 App 判', async () => {
    expect(
      await classify(400, error('Failed to download the requested file.')),
    ).toBe('unknown')
  })
})
