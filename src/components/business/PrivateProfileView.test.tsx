import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { NextIntlClientProvider } from 'next-intl'

import { PrivateProfileView } from '@/components/business/PrivateProfileView'

const MESSAGES = {
  ImageDetail: { backToGallery: 'Back to gallery' },
  CreatorProfile: {
    privateProfile: 'This profile is private',
    privateProfileHint:
      'This user has set their profile to private. Their works are not visible.',
  },
}

describe('PrivateProfileView', () => {
  it('says the profile is private, without a name or a picture, and offers a way out', () => {
    render(
      <NextIntlClientProvider locale="en" messages={MESSAGES}>
        <PrivateProfileView />
      </NextIntlClientProvider>,
    )

    expect(screen.getByText('This profile is private')).toBeInTheDocument()
    expect(
      screen.getByText(MESSAGES.CreatorProfile.privateProfileHint),
    ).toBeInTheDocument()
    expect(screen.queryByRole('img')).not.toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: 'Back to gallery' }),
    ).toBeInTheDocument()
  })
})
