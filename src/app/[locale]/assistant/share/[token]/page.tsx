import type { Metadata } from 'next'
import { getTranslations } from 'next-intl/server'

import { SITE_NAME } from '@/constants/config'
import type { AppLocale } from '@/i18n/routing'
import { AssistantShareView } from '@/components/business/AssistantShareView'

interface AssistantSharePageProps {
  params: Promise<{ locale: AppLocale; token: string }>
}

export async function generateMetadata({
  params,
}: AssistantSharePageProps): Promise<Metadata> {
  const { locale } = await params
  const t = await getTranslations({
    locale,
    namespace: 'Metadata.assistantShare',
  })
  return {
    title: `${t('title')} — ${SITE_NAME}`,
    robots: 'noindex, nofollow',
  }
}

export default async function AssistantSharePage({
  params,
}: AssistantSharePageProps) {
  const { locale, token } = await params
  const t = await getTranslations({
    locale,
    namespace: 'Metadata.assistantShare',
  })
  return (
    <AssistantShareView
      token={token}
      labels={{
        title: t('title'),
        user: t('user'),
        assistant: t('assistant'),
        expiredTitle: t('expiredTitle'),
        expiredHint: t('expiredHint'),
      }}
    />
  )
}
