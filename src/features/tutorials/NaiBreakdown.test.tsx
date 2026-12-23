import { fireEvent, render, screen, within } from '@testing-library/react'
import { expect, it } from 'vitest'

import zh from '@/messages/common/zh.json'
import { NaiBreakdown } from './NaiBreakdown'
import type { Pair } from './paired'

it('links pins, edits and the preview without mutating the NAI source or losing the demo', () => {
  const row: Pair = {
    model: 'nai-diffusion-v5-full',
    id: 'a'.repeat(20),
    file: 'test.jpg',
    title: 'Example',
    kind: 'image',
    evidence: 'prompt',
    source: 'https://example.com/',
    author: 'A',
    prompt: '1.5::indoors,cafe,::',
    action: false,
    nai: [
      { role: 'global', text: '1.5::indoors,cafe,::' },
      { role: 'character', text: 'girl, glasses', number: 1 },
    ],
  }
  const { container } = render(
    <NaiBreakdown
      labels={zh.Tutorials.nai}
      drafts={new Map()}
      row={row}
      samples={{ trio: 'trio.webp', paint: 'paint.webp' }}
      renderImage={(src) => <span>{src}</span>}
    />,
  )
  const button = (name: string) => screen.getByRole('button', { name })
  const art = within(container.querySelector<HTMLElement>('.nai-art')!)
  expect(art.queryByRole('button')).toBeNull()
  fireEvent.click(button('三人同框'))
  fireEvent.click(art.getByRole('button', { name: '角色 3' }))
  expect(screen.getByText('右边的马尾')).toBeInTheDocument()
  fireEvent.click(button('试改一处'))
  expect(screen.getByRole('textbox', { name: '角色 3' })).toHaveValue(
    'girl, black hair, braid, white hoodie',
  )
  expect(screen.getByRole('textbox', { name: '角色 2' })).toHaveValue(
    'girl, long silver hair, glasses, orange cardigan',
  )
  fireEvent.click(button('预览草稿 →'))
  expect(screen.getByText(/角色 3.*braid/)).toBeInTheDocument()
  fireEvent.click(button('当前作品'))
  expect(screen.getByLabelText('整体')).toHaveValue(row.prompt)
  fireEvent.click(button('三人同框'))
  expect(screen.getByRole('textbox', { name: '角色 3' })).toHaveValue(
    'girl, black hair, braid, white hoodie',
  )
})
