import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const auth = vi.hoisted(() => ({
  isSignedIn: true as boolean | undefined,
}))

vi.mock('@sentry/nextjs', () => ({ captureException: vi.fn() }))
vi.mock('@clerk/nextjs', () => ({ useAuth: () => auth }))
vi.mock('next-intl', () => ({
  useTranslations: () => (key: string) => key,
}))

import { RouteErrorState } from './RouteErrorState'

// jsdom 的真 `location.reload` 只报「Not implemented」：换成只记次数的那一支，其余字段照旧。
const reload = vi.fn()
const realLocation = window.location
beforeEach(() => {
  auth.isSignedIn = true
  reload.mockClear()
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: Object.assign(new URL(realLocation.href), { reload }),
  })
})
afterEach(() => {
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: realLocation,
  })
})

describe('RouteErrorState', () => {
  it('uses the empty-state template with a red dot instead of a red block', () => {
    const { container } = render(
      <RouteErrorState error={new Error('boom')} retry={vi.fn()} />,
    )
    expect(screen.getByRole('heading', { name: 'title' })).toBeInTheDocument()
    expect(screen.getByTestId('empty-state-error-dot')).toBeInTheDocument()
    expect(container.querySelector('[data-tone="error"]')).not.toBeNull()
  })

  it('leads signed-in people to the studio and everyone else home', () => {
    const { rerender } = render(
      <RouteErrorState error={new Error('boom')} retry={vi.fn()} />,
    )
    expect(screen.getByRole('link', { name: 'studio' })).toHaveAttribute(
      'href',
      '/studio',
    )
    auth.isSignedIn = false
    rerender(<RouteErrorState error={new Error('boom')} retry={vi.fn()} />)
    expect(screen.getByRole('link', { name: 'home' })).toHaveAttribute(
      'href',
      '/',
    )
  })

  it('retry spins inside the button and asks Next to re-render the segment once', () => {
    const retry = vi.fn()
    render(<RouteErrorState error={new Error('boom')} retry={retry} />)
    const button = screen.getByRole('button', { name: 'retry' })
    fireEvent.click(button)
    fireEvent.click(button)
    expect(retry).toHaveBeenCalledTimes(1)
    expect(reload).not.toHaveBeenCalled()
    expect(button).toHaveAttribute('aria-busy', 'true')
    expect(button.querySelector('[data-slot="spinner"]')).not.toBeNull()
    // 加载中 2026-10-08：转圈时字换成「重试中」。
    expect(button).toHaveTextContent('retrying')
  })

  it('a failed code download reloads the page: re-rendering would replay the same failure', () => {
    const retry = vi.fn()
    const error = Object.assign(new Error('Failed to load chunk'), {
      name: 'ChunkLoadError',
    })
    render(<RouteErrorState error={error} retry={retry} />)
    const button = screen.getByRole('button', { name: 'retry' })
    fireEvent.click(button)
    fireEvent.click(button)
    expect(reload).toHaveBeenCalledTimes(1)
    expect(retry).not.toHaveBeenCalled()
    expect(button).toHaveTextContent('retrying')
  })

  it('a new error stops the spinner (the retry did not recover)', () => {
    const retry = vi.fn()
    const { rerender } = render(
      <RouteErrorState error={new Error('first')} retry={retry} />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'retry' }))
    rerender(<RouteErrorState error={new Error('second')} retry={retry} />)
    expect(screen.getByRole('button', { name: 'retry' })).not.toHaveAttribute(
      'aria-busy',
    )
  })
})
