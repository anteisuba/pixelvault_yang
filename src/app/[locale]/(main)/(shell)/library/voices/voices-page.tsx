import type { Metadata } from 'next'
import { getTranslations } from 'next-intl/server'

import type { AppLocale } from '@/i18n/routing'
import { VoicesPage } from '@/components/business/voices/VoicesPage'

interface VoicesRouteProps {
  params: Promise<{ locale: AppLocale }>
}

export async function generateMetadata({
  params,
}: VoicesRouteProps): Promise<Metadata> {
  const { locale } = await params
  const t = await getTranslations({ locale, namespace: 'Metadata' })
  return {
    title: t('voices.title'),
    description: t('voices.description'),
    robots: 'noindex, nofollow',
  }
}

export default function VoicesRoute() {
  return <VoicesPage />
}
