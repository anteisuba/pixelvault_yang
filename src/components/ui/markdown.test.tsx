import { render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { INITIAL_COMPONENTS, Markdown } from './markdown'

vi.mock('next-intl', () => ({
  useTranslations: () => (key: string) => key,
}))

const CDN = 'https://cdn.test'

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_STORAGE_BASE_URL', CDN)
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('Markdown pictures', () => {
  it('shows a picture from our own storage', () => {
    render(<Markdown>{`看这张 ![猫](${CDN}/generations/u1/cat.png)`}</Markdown>)

    expect(screen.getByRole('img', { name: '猫' })).toHaveAttribute(
      'src',
      `${CDN}/generations/u1/cat.png`,
    )
    expect(screen.queryByRole('link')).toBeNull()
  })

  it('turns a picture from any other site into a link that opens in a new tab', () => {
    const { container } = render(
      <Markdown>{'![示例图](https://example.com/a.png?x=1)'}</Markdown>,
    )

    expect(container.querySelector('img')).toBeNull()
    const link = screen.getByRole('link', { name: '示例图' })
    expect(link).toHaveAttribute('href', 'https://example.com/a.png?x=1')
    expect(link).toHaveAttribute('target', '_blank')
    expect(link).toHaveAttribute('rel', 'noopener noreferrer')
  })

  it('shows the address when the picture has no description', () => {
    render(<Markdown>{'![](https://example.com/a.png)'}</Markdown>)

    expect(
      screen.getByRole('link', { name: 'https://example.com/a.png' }),
    ).toBeInTheDocument()
  })

  it('keeps one link when such a picture is itself inside a link', () => {
    render(
      <Markdown>
        {'[![封面](https://example.com/a.png)](https://example.com/page)'}
      </Markdown>,
    )

    expect(screen.getAllByRole('link')).toHaveLength(1)
    expect(screen.getByRole('link', { name: '封面' })).toHaveAttribute(
      'href',
      'https://example.com/page',
    )
  })

  it('keeps only the words when the address cannot be opened', () => {
    const { container } = render(
      <Markdown>{'![说明](javascript:void0)'}</Markdown>,
    )

    expect(container.querySelector('a, img')).toBeNull()
    expect(container).toHaveTextContent('说明')
  })

  it('holds for callers that bring their own table, also while text is streaming', () => {
    const text = '![示例图](https://example.com/a.png)'
    const { container, rerender } = render(
      <Markdown
        components={{
          ...INITIAL_COMPONENTS,
          p: ({ children }) => <p>{children}</p>,
          img: ({ src }) => (
            // eslint-disable-next-line @next/next/no-img-element, jsx-a11y/alt-text
            <img src={src} />
          ),
        }}
      >
        {text}
      </Markdown>,
    )
    expect(container.querySelector('img')).toBeNull()

    rerender(
      <Markdown stream={{ text, now: 0, front: text.length, units: [] }}>
        {text}
      </Markdown>,
    )
    expect(container.querySelector('img')).toBeNull()
    expect(screen.getByRole('link', { name: '示例图' })).toBeInTheDocument()
  })
})

it('keeps parser data off inline code', () => {
  render(<Markdown>{'用 `1girl` 起头'}</Markdown>)

  expect(screen.getByText('1girl')).not.toHaveAttribute('node')
})
