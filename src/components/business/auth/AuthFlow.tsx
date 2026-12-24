'use client'

import { useEffect, useRef, useState } from 'react'
import { useTranslations } from 'next-intl'

import {
  AUTH_SOCIAL_PROVIDERS,
  type AuthMethod,
  type AuthSocialProvider,
} from '@/constants/auth'
import { ROUTES } from '@/constants/routes'
import type { AuthErrorKey, EmailCodeAuth } from '@/hooks/use-email-code-auth'
import { Link } from '@/i18n/navigation'
import { cn } from '@/lib/utils'
import { AuthCodeInput } from '@/components/business/auth/AuthCodeInput'
import { AuthProviderLogo } from '@/components/business/auth/AuthProviderLogo'
import { EnvelopeSimple } from '@/components/icons'
import { Spinner } from '@/components/ui/spinner'

const MAIL_NOTE = 'auth-mail-note'
const SENT_TO = 'auth-sent-to'
const CODE_NOTE = 'auth-code-note'

interface AuthFlowProps {
  flow: EmailCodeAuth
  lastUsed: AuthMethod | null
  /** 门关好、正在用：焦点这时才落进来。 */
  active: boolean
  /** 她往哪看：0 = 门板左边，1 = 右边。 */
  onLook: (at: number) => void
}

/**
 * 门板上那一块：选方式 → 6 位验证码（`docs/references/pages/auth.md`）。
 *
 * 上次怎么进来的决定第一步长什么样：没来过 = 三家 + 邮箱；上次用某一家 = 那一家变成一颗
 * 大黑键，其余收成一排小键；上次用邮箱 = 邮箱框在最上面。
 */
export function AuthFlow({ flow, lastUsed, active, onLook }: AuthFlowProps) {
  const t = useTranslations('Auth')
  const [mailFirst, setMailFirst] = useState(false)
  /** 从「邮箱」键、「换邮箱」过来的：焦点落进邮箱框，已有的地址整段选中。 */
  const [focusMail, setFocusMail] = useState(false)
  const layout = !lastUsed
    ? 'new'
    : lastUsed === 'email' || mailFirst
      ? 'mail'
      : 'last'

  const pendingProvider = AUTH_SOCIAL_PROVIDERS.find(
    (p) => p.id === flow.pending,
  )
  const live = pendingProvider
    ? t('redirecting', { provider: pendingProvider.label })
    : flow.pending === 'email'
      ? t('sending')
      : flow.step === 'code' && flow.resent > 0 && flow.pending !== 'resend'
        ? t('resent', { email: flow.email.trim() })
        : ''

  return (
    <>
      {flow.step === 'start' ? (
        <StartStep
          key={layout}
          layout={layout}
          flow={flow}
          lastUsed={lastUsed}
          active={active}
          focusMail={focusMail}
          onLook={onLook}
          onMail={() => {
            setMailFirst(true)
            setFocusMail(true)
          }}
        />
      ) : (
        <CodeStep
          flow={flow}
          onLook={onLook}
          onChange={() => {
            setMailFirst(true)
            setFocusMail(true)
            flow.changeEmail()
          }}
        />
      )}
      {/* Clerk 的人机校验挂点：自建流程里注册那一下要它在 DOM 里。 */}
      <div id="clerk-captcha" className="captcha" />
      <p className="sr-only" role="status">
        {live}
      </p>
    </>
  )
}

function useErrorText() {
  const t = useTranslations('Auth')
  return (key: AuthErrorKey): string => {
    switch (key) {
      case 'emailInvalid':
        return t('errors.emailInvalid')
      case 'codeIncorrect':
        return t('errors.codeIncorrect')
      case 'codeExpired':
        return t('errors.codeExpired')
      case 'tooManyAttempts':
        return t('errors.tooManyAttempts')
      case 'providerUnavailable':
        return t('errors.providerUnavailable')
      case 'generic':
        return t('errors.generic')
    }
  }
}

interface StartStepProps extends Omit<AuthFlowProps, 'onLook'> {
  layout: 'new' | 'last' | 'mail'
  focusMail: boolean
  onLook: (at: number) => void
  onMail: () => void
}

function StartStep({
  layout,
  flow,
  lastUsed,
  active,
  focusMail,
  onLook,
  onMail,
}: StartStepProps) {
  const t = useTranslations('Auth')
  const errorText = useErrorText()
  const mail = useRef<HTMLInputElement>(null)
  const last = useRef<HTMLButtonElement>(null)
  /** 大黑键上的焦点是我们自己放的：先不画焦点环，离开过一次再画。 */
  const [left, setLeft] = useState(false)
  const busy = flow.pending !== null || flow.succeeded
  const badMail = flow.error === 'emailInvalid'

  /* 老用户：焦点直接放在上次那种方式上，回车就进。触屏不碰邮箱框，免得一进来就弹键盘。 */
  useEffect(() => {
    if (!active || !flow.ready) return
    if (focusMail) {
      mail.current?.focus({ preventScroll: true })
      mail.current?.select()
    } else if (last.current) {
      last.current.focus({ preventScroll: true })
    } else if (layout === 'mail' && matchMedia('(pointer: fine)').matches) {
      mail.current?.focus({ preventScroll: true })
    }
  }, [active, flow.ready, focusMail, layout])

  /** 三家共用的那几样：按下的这颗转圈、留着焦点，别的真的锁住。 */
  const social = (provider: AuthSocialProvider) => {
    const on = flow.pending === provider.id
    return {
      type: 'button' as const,
      disabled: !flow.ready || (busy && !on),
      'aria-disabled': on || undefined,
      'aria-busy': on || undefined,
      onFocus: () => onLook(0.6),
      onPointerEnter: () => onLook(0.6),
      onClick: () => void flow.startSocial(provider),
      children: on ? (
        <Spinner className="logo" aria-hidden />
      ) : (
        <AuthProviderLogo provider={provider.id} />
      ),
    }
  }
  const way = (provider: AuthSocialProvider) => {
    const { children, ...props } = social(provider)
    const full = t('continueWith', { provider: provider.label })
    return (
      <button
        key={provider.id}
        {...props}
        className={cn(
          'way touch-target-y',
          flow.pending === provider.id && 'on',
        )}
        aria-label={full}
      >
        {children}
        <span className="name">{provider.label}</span>
        <span className="full">{full}</span>
      </button>
    )
  }
  const ways = AUTH_SOCIAL_PROVIDERS.filter(
    (p) => layout !== 'last' || p.id !== lastUsed,
  ).map(way)

  const form = (
    <form
      className={cn('mail', layout === 'mail' && 'first')}
      data-sending={flow.pending === 'email' || undefined}
      noValidate
      onSubmit={(event) => {
        event.preventDefault()
        void flow.submitEmail()
        if (!/\S+@\S+/.test(flow.email)) mail.current?.focus()
      }}
    >
      <div
        className={cn('field', flow.email.trim() && 'filled', badMail && 'bad')}
      >
        <input
          ref={mail}
          type="email"
          name="email"
          autoComplete="email"
          inputMode="email"
          enterKeyHint="go"
          autoCapitalize="none"
          spellCheck={false}
          placeholder={t('emailLabel')}
          aria-label={t('emailLabel')}
          aria-describedby={MAIL_NOTE}
          aria-invalid={badMail || undefined}
          value={flow.email}
          readOnly={flow.pending === 'email'}
          disabled={busy && flow.pending !== 'email'}
          onFocus={() => onLook(0.5)}
          onChange={(event) => {
            const next = event.target.value
            flow.setEmail(next)
            if (flow.error) flow.clearError()
            onLook(0.3 + Math.min(0.6, next.length / 30))
          }}
        />
        <button
          type="submit"
          className="go touch-target-y"
          disabled={!flow.ready || (busy && flow.pending !== 'email')}
          aria-busy={flow.pending === 'email' || undefined}
          aria-label={flow.pending === 'email' ? t('sending') : undefined}
        >
          {flow.pending === 'email' ? <Spinner aria-hidden /> : t('continue')}
        </button>
      </div>
      <p className="note bad" id={MAIL_NOTE} role="alert">
        {badMail ? errorText('emailInvalid') : null}
      </p>
    </form>
  )

  const lastProvider = AUTH_SOCIAL_PROVIDERS.find((p) => p.id === lastUsed)

  return (
    <div className={cn('step', busy && 'busy')}>
      <h2 className="what">
        {layout === 'new'
          ? t('subtitle')
          : layout === 'last'
            ? t('oneTap')
            : lastUsed === 'email'
              ? t('mailAgain')
              : t('byMail')}
      </h2>

      {layout === 'new' ? (
        <>
          <div className="ways all">{ways}</div>
          {form}
        </>
      ) : layout === 'mail' ? (
        <>
          {form}
          <div className="ways">{ways}</div>
        </>
      ) : lastProvider ? (
        <>
          <LastWay
            ref={last}
            label={
              flow.pending === lastProvider.id
                ? t('redirecting', { provider: lastProvider.label })
                : t('continueWith', { provider: lastProvider.label })
            }
            auto={!left}
            on={flow.pending === lastProvider.id}
            onBlur={() => setLeft(true)}
            {...social(lastProvider)}
          />
          <div className="ways">
            {ways}
            <button
              type="button"
              className="way touch-target-y"
              disabled={busy}
              onClick={onMail}
            >
              <EnvelopeSimple className="logo" aria-hidden />
              <span>{t('mail')}</span>
            </button>
          </div>
        </>
      ) : null}

      <p className="note bad" role="alert">
        {flow.error && !badMail ? errorText(flow.error) : null}
      </p>
      <p className="legal">
        {/* 新标签页：同一页里打开会把填了一半的邮箱、等着的验证码一起丢掉。 */}
        {t.rich('terms', {
          terms: (chunks) => (
            <Link href={ROUTES.TERMS} target="_blank" rel="noreferrer">
              {chunks}
            </Link>
          ),
          privacy: (chunks) => (
            <Link href={ROUTES.PRIVACY} target="_blank" rel="noreferrer">
              {chunks}
            </Link>
          ),
        })}
      </p>
    </div>
  )
}

/** 上次用的那一家：整行一颗黑键。 */
function LastWay({
  label,
  auto,
  on,
  children,
  ...props
}: React.ComponentProps<'button'> & {
  label: string
  auto: boolean
  on: boolean
}) {
  const t = useTranslations('Auth')
  return (
    <button
      {...props}
      className={cn('last touch-target-y', on && 'on', auto && 'auto')}
    >
      {children}
      <span className="txt">
        <span>{label}</span>
        <span className="tag">{t('lastUsed')}</span>
      </span>
    </button>
  )
}

function CodeStep({
  flow,
  onLook,
  onChange,
}: Pick<AuthFlowProps, 'flow' | 'onLook'> & { onChange: () => void }) {
  const t = useTranslations('Auth')
  const errorText = useErrorText()
  const locked = flow.pending === 'code' || flow.succeeded
  const wrong = flow.error === 'codeIncorrect' || flow.error === 'codeExpired'

  return (
    <div className="step">
      <h2 className="what sent">
        <span id={SENT_TO}>
          {t.rich('codeSentTo', {
            email: flow.email.trim(),
            to: (chunks) => <span className="to">{chunks}</span>,
            b: (chunks) => <b>{chunks}</b>,
          })}
        </span>{' '}
        <span className="to" aria-hidden>
          ·
        </span>{' '}
        <button
          type="button"
          className="link touch-target-y"
          disabled={locked}
          onClick={onChange}
        >
          {t('changeEmail')}
        </button>
      </h2>

      {/* 填满就自己提交，所以没有「验证」键：核对中、已登录写在格子下面那一行。 */}
      <AuthCodeInput
        label={t('codeLabel')}
        describedBy={`${SENT_TO} ${CODE_NOTE}`}
        invalid={wrong}
        errorSerial={flow.errorSerial}
        busy={locked}
        onComplete={(value) => void flow.verify(value)}
        onEdit={(length) => {
          flow.clearError()
          onLook(length * 0.16)
        }}
      />
      <p
        className={cn('note', flow.error && 'bad')}
        id={CODE_NOTE}
        role="alert"
      >
        {flow.error
          ? errorText(flow.error)
          : flow.succeeded
            ? t('signedIn')
            : flow.pending === 'code'
              ? t('verifying')
              : null}
      </p>
      <p className="again">
        {flow.pending === 'resend' ? (
          t('sending')
        ) : flow.resendIn > 0 ? (
          t('resendIn', { seconds: flow.resendIn })
        ) : (
          <>
            {t('resendPrompt')}{' '}
            <button
              type="button"
              className="link touch-target-y"
              disabled={locked}
              onClick={() => void flow.resend()}
            >
              {t('resend')}
            </button>
          </>
        )}
      </p>
    </div>
  )
}
