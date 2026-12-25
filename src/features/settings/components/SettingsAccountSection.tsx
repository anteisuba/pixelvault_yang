'use client'

import { useState } from 'react'
import { useUser } from '@clerk/nextjs'
import { useTranslations } from 'next-intl'

import { ROUTES } from '@/constants/routes'
import { useErrorText } from '@/hooks/use-error-text'
import { useHasHydrated } from '@/hooks/use-has-hydrated'
import { useSignOut } from '@/hooks/use-sign-out'
import { closeAccountAPI, downloadAccountDataAPI } from '@/lib/api-client'
import { toastError } from '@/lib/toast'
import { cn } from '@/lib/utils'

import { buttonVariants } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import {
  FeedbackButton,
  useButtonFeedback,
} from '@/components/ui/feedback-button'
import { SettingsRow, SettingsRows } from '@/components/ui/settings-section'
import { Skeleton } from '@/components/ui/skeleton'

/** 正在做的时候键是停用的，但结果态要看得清：⛔ 跟着停用变淡。 */
const ROW_BUTTON_CLASS = cn(
  buttonVariants({ variant: 'secondary', size: 'sm' }),
  'coarse:h-11 data-[feedback]:opacity-100',
)

/** `/settings/account`：登录邮箱（只读）· 导出我的数据 · 注销账号。 */
export function SettingsAccountSection() {
  const t = useTranslations('Settings')
  const { user } = useUser()
  const hasHydrated = useHasHydrated()
  // 与服务端核对的是同一个邮箱（Clerk 的主邮箱）。
  const email = hasHydrated
    ? user?.primaryEmailAddress?.emailAddress
    : undefined

  return (
    <section>
      <h2 className="text-xl font-semibold max-lg:sr-only">
        {t('sections.account')}
      </h2>
      <SettingsRows className="mt-4 overflow-hidden rounded-16 border border-border/70 bg-card px-4 shadow-ring">
        <SettingsRow label={t('account.email')}>
          {email ? (
            <span className="break-all text-2sm text-muted-foreground">
              {email}
            </span>
          ) : (
            <Skeleton className="h-4 w-40 rounded-sm" />
          )}
        </SettingsRow>
        <ExportRow />
        <CloseRow email={email} />
      </SettingsRows>
    </section>
  )
}

function ExportRow() {
  const t = useTranslations('Settings.account')
  const errText = useErrorText()
  const { feedback, show, clear } = useButtonFeedback()

  const exportData = async () => {
    show({ label: t('exporting'), tone: 'progress' })
    const result = await downloadAccountDataAPI()
    if (result.success) {
      show({ label: t('exported') })
      return
    }
    clear()
    toastError(errText.api(result, t('exportFailed')))
  }

  return (
    <SettingsRow label={t('export')} description={t('exportHint')}>
      <FeedbackButton
        feedback={feedback}
        disabled={feedback?.tone === 'progress'}
        onClick={() => void exportData()}
        className={ROW_BUTTON_CLASS}
      >
        {t('exportAction')}
      </FeedbackButton>
    </SettingsRow>
  )
}

function CloseRow({ email }: { email: string | undefined }) {
  const t = useTranslations('Settings.account')
  const errText = useErrorText()
  const signOut = useSignOut()
  const [closing, setClosing] = useState(false)

  const closeAccount = async () => {
    if (!email) return
    setClosing(true)
    const result = await closeAccountAPI(email)
    if (!result.success) {
      setClosing(false)
      toastError(errText.api(result, t('closeFailed')))
      return
    }
    try {
      await signOut()
    } catch {
      // 登录已经在服务端删掉了，Clerk 退出时可能说找不到它：照样回首页。
    }
    window.location.assign(ROUTES.HOME)
  }

  return (
    <SettingsRow label={t('close')}>
      <ConfirmDialog
        trigger={
          // 邮箱还没读到就没有可核对的字：⛔ 先放开。
          <FeedbackButton
            feedback={
              closing ? { label: t('closing'), tone: 'progress' } : null
            }
            disabled={closing || !email}
            className={cn(
              ROW_BUTTON_CLASS,
              'text-destructive hover:text-destructive',
            )}
          >
            {t('closeAction')}
          </FeedbackButton>
        }
        title={t('closeDialog.title')}
        description={t('closeDialog.description')}
        confirmPhrase={email ?? ''}
        confirmPhraseLabel={t('closeDialog.phraseLabel', {
          email: email ?? '',
        })}
        cancelLabel={t('closeDialog.cancel')}
        confirmLabel={t('closeDialog.confirm')}
        onConfirm={() => void closeAccount()}
      />
    </SettingsRow>
  )
}
