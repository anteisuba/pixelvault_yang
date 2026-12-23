import { describe, expect, it } from 'vitest'

import {
  isStorableMimeType,
  storableMimeType,
  storableMimeTypeOr,
} from './storable-mime'

describe('storableMimeType', () => {
  it.each([
    ['image/png', 'image/png'],
    ['IMAGE/JPEG', 'image/jpeg'],
    ['audio/webm;codecs=opus', 'audio/webm'],
    ['video/quicktime', 'video/quicktime'],
    ['audio/x-m4a', 'audio/x-m4a'],
    ['model/gltf-binary', 'model/gltf-binary'],
    ['application/octet-stream', 'application/octet-stream'],
    ['application/json; charset=utf-8', 'application/json'],
  ])('keeps %s', (input, stored) => {
    expect(storableMimeType(input)).toBe(stored)
  })

  it.each([
    'text/html',
    'Text/HTML; charset=utf-8',
    'application/xhtml+xml',
    'application/xml',
    'text/xml',
    'image/svg+xml',
    'audio/anything+xml',
    'text/javascript',
    'application/pdf',
    '',
  ])('refuses %s', (input) => {
    expect(isStorableMimeType(input)).toBe(false)
    expect(() => storableMimeType(input)).toThrow('Unsupported file type')
  })
})

it('falls back to the expected type when a provider reports something else', () => {
  expect(storableMimeTypeOr('image/webp; q=1', 'image/png')).toBe('image/webp')
  expect(storableMimeTypeOr('text/html', 'image/png')).toBe('image/png')
  expect(storableMimeTypeOr(null, 'image/png')).toBe('image/png')
})
