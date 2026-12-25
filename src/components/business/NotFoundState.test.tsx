import { existsSync } from 'node:fs'
import { join } from 'node:path'

import { screen } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { hydrateWithApp, message, renderWithApp } from '@/test/app-harness'

const auth = vi.hoisted(() => ({
  isSignedIn: true as boolean | undefined,
}))

vi.mock('@clerk/nextjs', () => ({ useAuth: () => auth }))
vi.mock('@/i18n/navigation', () => ({
  Link: (props: ComponentProps<'a'>) => <a {...props} />,
}))

import { NotFoundState } from './NotFoundState'

beforeEach(() => {
  auth.isSignedIn = true
})

describe('NotFoundState', () => {
  it('leads signed-in people back to the studio, without a red dot', () => {
    renderWithApp(<NotFoundState />)
    expect(
      screen.getByRole('link', { name: message('NotFound.backToStudio') }),
    ).toHaveAttribute('href', '/studio')
    expect(screen.queryByTestId('empty-state-error-dot')).toBeNull()
  })

  it('leads signed-out people to the home page', () => {
    auth.isSignedIn = false
    renderWithApp(<NotFoundState />)
    expect(
      screen.getByRole('link', { name: message('NotFound.backHome') }),
    ).toHaveAttribute('href', '/')
  })

  it('matches the server page when the sign-in state arrives before hydration', () => {
    auth.isSignedIn = undefined
    const mismatches = hydrateWithApp(<NotFoundState />, () => {
      auth.isSignedIn = false
    })
    expect(mismatches).toEqual([])
    expect(
      screen.getByRole('link', { name: message('NotFound.backHome') }),
    ).toHaveAttribute('href', '/')
  })

  // `@library` 那一格接住了 `/studio/*`，`children` 这一格也得接：缺一格 Next 就丢掉
  // 整条路由，认不出的台会掉回它自带的英文 404。
  it('answers unknown studio addresses in both slots of the shell', () => {
    const shell = join(process.cwd(), 'src/app/[locale]/(main)/(shell)')
    for (const slot of ['@library/studio', 'studio']) {
      expect(existsSync(join(shell, slot, '[...rest]/page.tsx'))).toBe(true)
    }
  })
})
