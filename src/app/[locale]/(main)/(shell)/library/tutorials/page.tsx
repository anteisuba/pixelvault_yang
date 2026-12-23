import { Suspense } from 'react'
import { getTranslations } from 'next-intl/server'

import { StudioLibraryOverlay } from '@/components/business/studio/shell/StudioLibraryOverlay'
import { TutorialLibrary } from '@/features/tutorials'

export async function generateMetadata() {
  const t = await getTranslations('Navbar')
  return { title: t('links.tutorials'), robots: 'noindex, nofollow' }
}

export default function TutorialsPage() {
  return (
    <StudioLibraryOverlay category="tutorials">
      <Suspense>
        <TutorialLibrary />
      </Suspense>
    </StudioLibraryOverlay>
  )
}
