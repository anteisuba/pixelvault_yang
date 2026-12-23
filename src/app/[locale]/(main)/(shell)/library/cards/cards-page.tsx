import type { Metadata } from 'next'
import { getTranslations } from 'next-intl/server'

import type { AppLocale } from '@/i18n/routing'
import { CardsPageContent } from '@/features/cards'

interface CardsPageProps {
  params: Promise<{ locale: AppLocale }>
}

export async function generateMetadata({
  params,
}: CardsPageProps): Promise<Metadata> {
  const { locale } = await params
  const t = await getTranslations({ locale, namespace: 'Metadata' })
  return {
    title: t('cards.title'),
    description: t('cards.description'),
    robots: 'noindex, nofollow',
  }
}

export default function CardsPage() {
  return <CardsPageContent />
}
