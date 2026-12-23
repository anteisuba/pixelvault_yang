'use client'

import * as Sentry from '@sentry/nextjs'
import { useEffect } from 'react'
import { usePathname } from 'next/navigation'

import { AlertTriangle } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { FONT_VARIABLE_CLASSES } from '@/i18n/fonts'
import { DEFAULT_LOCALE, isAppLocale, type AppLocale } from '@/i18n/routing'
import { isCodeDownloadError } from '@/lib/code-download-error'
import enMessages from '@/messages/global-error/en.json'
import jaMessages from '@/messages/global-error/ja.json'
import zhMessages from '@/messages/global-error/zh.json'

import './globals.css'

const GLOBAL_ERROR_COPY = {
  en: enMessages.GlobalError,
  ja: jaMessages.GlobalError,
  zh: zhMessages.GlobalError,
} satisfies Record<AppLocale, unknown>

function getLocaleFromPath(pathname: string | null): AppLocale {
  const localeCandidate = pathname?.split('/')[1] ?? DEFAULT_LOCALE
  return isAppLocale(localeCandidate) ? localeCandidate : DEFAULT_LOCALE
}

/**
 * 连根布局都坏了的最后一层：它顶替整张文档，所以样式、字体、语言自己带。
 * ⚠ 每个页面都会先下载这一份，⛔ 往里引大东西（文案单独放 `messages/global-error/`）。
 */
export default function GlobalError({
  error,
  retry,
}: {
  error: Error & { digest?: string }
  retry: () => void
}) {
  const locale = getLocaleFromPath(usePathname())
  const copy = GLOBAL_ERROR_COPY[locale]

  useEffect(() => {
    Sentry.captureException(error)
  }, [error])

  return (
    <html lang={locale} className={FONT_VARIABLE_CLASSES}>
      <body className="font-sans antialiased">
        <title>{copy.title}</title>
        <main className="flex min-h-svh items-center justify-center px-4 py-16">
          <EmptyState
            tone="error"
            icon={<AlertTriangle />}
            title={copy.title}
            description={copy.description}
            action={
              <Button
                className="rounded-full"
                onClick={() =>
                  isCodeDownloadError(error)
                    ? window.location.reload()
                    : retry()
                }
              >
                {copy.action}
              </Button>
            }
            secondaryAction={
              // 这里没有路由可用：整页打开首页。
              <Button asChild variant="secondary" className="rounded-full">
                <a href={`/${locale}`}>{copy.home}</a>
              </Button>
            }
          />
        </main>
      </body>
    </html>
  )
}
