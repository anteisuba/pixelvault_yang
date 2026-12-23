import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { renderSkill } from '@/features/assistant/skills'
import zh from '@/messages/common/zh.json'
import ja from '@/messages/common/ja.json'
import en from '@/messages/common/en.json'
import cards from './anime-styles.json'
import { StyleDeck } from './StyleDeck'
import { stylePrompts } from './style-prompts.mjs'
import { PairIndexSchema, type StyleLibrary } from './paired'

const labels = zh.Tutorials.styleBook
const photo = 'media/ab/' + 'ab'.repeat(32) + '.jpg'
const library: StyleLibrary = {
  images: Object.fromEntries(cards.map((c) => [c.id, photo])),
  works: [
    {
      key: 'rally',
      author: 'example',
      source: 'https://x.com/example/status/1234',
      model: 'Kling 4.5',
      kind: 'video',
      file: photo.replace('jpg', 'mp4'),
      poster: photo,
      style: 'shounen',
      text: 'example draft',
      evidence: 'rewrite',
      date: '2026-12-21',
      views: 1345,
      reposts: 12,
      likes: 90,
    },
  ],
}

it('matches every localized style to a single assistant reference and four distinct exercises', () => {
  const index = renderSkill('创作教程/references/styles.md')
  expect(new Set(cards.map((c) => c.id)).size).toBe(31)
  const prompts = new Set<string>()
  for (const c of cards) {
    const path = 'references/style-' + c.id + '.md'
    expect(index).toContain(path)
    const skill = renderSkill('创作教程/' + path)
    for (const name of [c.en, c.ja, c.zh]) expect(skill).toContain(name)
    const values = stylePrompts(c)
    expect(values.nai).toHaveLength(3)
    expect(Object.keys(values)).toEqual(['nai', 'gpt', 'kling', 'seedance'])
    for (const fields of Object.values(values)) {
      for (const field of fields) expect(skill).toContain(field)
      prompts.add(fields.join('\n'))
    }
    expect(skill).not.toContain('media/')
  }
  expect(prompts.size).toBe(124)
  for (const dict of [ja, en])
    expect(Object.keys(dict.Tutorials.styleBook)).toEqual(Object.keys(labels))
})

it('keeps edits scoped to card, model and field, and shows the actual clip separately', async () => {
  const copy = vi.fn().mockResolvedValue(undefined)
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText: copy },
    configurable: true,
  })
  const report = vi.fn(() => null)
  const { container } = render(
    <StyleDeck
      library={library}
      labels={labels}
      locale="zh"
      report={report}
      renderMedia={(r) => <span data-testid={r.kind}>{r.title}</span>}
    />,
  )
  expect(container.querySelectorAll('.sd-card')).toHaveLength(31)
  fireEvent.change(screen.getByRole('searchbox'), {
    target: { value: 'Dark Sakuga' },
  })
  expect(container.querySelectorAll('.sd-card')).toHaveLength(1)
  fireEvent.click(screen.getByRole('button', { name: /暗黑作画/ }))
  expect(screen.getAllByRole('textbox')).toHaveLength(3)
  fireEvent.change(screen.getByLabelText(labels.character), {
    target: { value: 'private draft' },
  })
  fireEvent.click(screen.getByText('GPT Image'))
  expect(screen.getByLabelText(labels.write)).toHaveValue(
    stylePrompts(cards[11]).gpt[0],
  )
  fireEvent.click(screen.getByText(labels.copy))
  expect(await screen.findByText(labels.copied)).toBeInTheDocument()
  expect(copy).toHaveBeenCalledWith(stylePrompts(cards[11]).gpt[0])
  fireEvent.click(screen.getByText('可灵'))
  expect(report).toHaveBeenLastCalledWith('dark-sakuga', 'Kling')
  fireEvent.click(screen.getByText('Seedance'))
  expect(screen.getByLabelText(labels.write)).toHaveValue(
    stylePrompts(cards[11]).seedance[0],
  )
  fireEvent.click(screen.getByText('NAI'))
  expect(screen.getByLabelText(labels.character)).toHaveValue('private draft')
  fireEvent.click(screen.getByText(labels.reset))
  expect(screen.getByLabelText(labels.character)).toHaveValue(
    stylePrompts(cards[11]).nai[1],
  )
  fireEvent.click(screen.getByText(/返回列表/))
  fireEvent.click(screen.getByText(/热门作品/))
  fireEvent.click(screen.getByRole('button', { name: /发球一瞬/ }))
  expect(screen.getByTestId('video')).toBeInTheDocument()
  expect(screen.getByLabelText(labels.rewrite)).toHaveValue('example draft')
  expect(screen.getByText('1,345')).toBeInTheDocument()
  fireEvent.click(screen.getByText(/相近画风/))
  expect(report).toHaveBeenLastCalledWith('shounen', 'NAI')
  expect(JSON.stringify(report.mock.calls)).not.toMatch(
    /private draft|example draft|media\//,
  )
  Reflect.deleteProperty(navigator, 'clipboard')
})

it('rejects nonlocal media and disguised source links', () => {
  const schema = PairIndexSchema.shape.styles
  expect(schema.safeParse(library).success).toBe(true)
  expect(
    schema.safeParse({ ...library, images: { x: '../image.jpg' } }).success,
  ).toBe(false)
  expect(
    schema.safeParse({
      ...library,
      works: [
        {
          ...library.works[0],
          source: 'https://x.com.evil.invalid/a/status/1',
        },
      ],
    }).success,
  ).toBe(false)
})
