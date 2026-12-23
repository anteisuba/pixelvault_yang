import { describe, expect, it } from 'vitest'

import { injectCivitaiToken } from './image-io'

describe('injectCivitaiToken', () => {
  it('adds the token to a Civitai download link', () => {
    expect(
      injectCivitaiToken('https://civitai.com/api/download/models/1', 'tok'),
    ).toBe('https://civitai.com/api/download/models/1?token=tok')
  })

  it.each([
    'https://notcivitai.com/api/download/models/1',
    'https://example.com/civitai.com/api/download/models/1',
    'https://civitai.com.example.com/api/download/models/1',
    'https://civitai.com@example.com/api/download/models/1',
    'http://civitai.com/api/download/models/1',
    'not a url',
  ])('leaves %s alone', (url) => {
    expect(injectCivitaiToken(url, 'tok')).toBe(url)
  })
})
