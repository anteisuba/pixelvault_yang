import { fireEvent, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { message, renderWithApp } from '@/test/app-harness'

import { ProfileEditModal } from './ProfileEditModal'

// 只假边界：Clerk（弹窗里那颗「助手设置」带着它）。
vi.mock('@clerk/nextjs', () => ({
  useAuth: () => ({ userId: null, isSignedIn: false, isLoaded: true }),
  useUser: () => ({ user: null, isSignedIn: false, isLoaded: true }),
  useClerk: () => ({}),
}))

/** Clerk 自动画的那张默认头像：地址里带着 `type: default`。 */
const CLERK_DEFAULT_AVATAR = `https://img.clerk.com/${btoa(
  JSON.stringify({ type: 'default', iid: 'ins_1', rid: 'user_1' }),
)}`

function modal(open: boolean) {
  return (
    <ProfileEditModal
      open={open}
      onClose={() => {}}
      onSaved={() => {}}
      currentProfile={{
        username: 'aki',
        displayName: 'Aki',
        avatarUrl: CLERK_DEFAULT_AVATAR,
        bio: null,
        isPublic: true,
      }}
    />
  )
}

describe('ProfileEditModal', () => {
  it('头像和主页同一颗：Clerk 的默认小人不算图，写名字第一个字', () => {
    renderWithApp(modal(true))
    const avatar = screen
      .getByRole('button', { name: message('CreatorProfile.changeAvatar') })
      .querySelector('[data-profile-avatar]')
    expect(avatar).toHaveAttribute('data-profile-avatar', 'initial')
    expect(avatar).toHaveTextContent('A')
  })

  it('关了再开：没存的改动不留着，仍是页面上那一份', async () => {
    const { rerender } = renderWithApp(modal(true))
    const name = () =>
      screen.getByLabelText(message('CreatorProfile.displayName'))
    fireEvent.change(name(), { target: { value: '没存' } })
    rerender(modal(false))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    rerender(modal(true))
    expect(name()).toHaveValue('Aki')
  })
})
