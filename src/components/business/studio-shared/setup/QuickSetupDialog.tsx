'use client'

import { useState, useEffect, useRef, type FormEvent } from 'react'
import { Check, ExternalLink } from '@/components/icons'
import { useTranslations } from 'next-intl'

import {
  AI_ADAPTER_TYPES,
  API_KEY_PAGE_URLS,
  getDefaultProviderConfig,
  isBytedanceArkAdapter,
} from '@/constants/providers'
import { ROUTES } from '@/constants/routes'
import { API_KEY_ADAPTER_OPTIONS } from '@/constants/api-keys'
import { createApiKey, deleteApiKey } from '@/lib/api-client'
import { useApiKeysContext } from '@/contexts/api-keys-context'
import { useStudioFormOptional } from '@/contexts/studio-context'
import type { CreateApiKeyRequest } from '@/types'
import { BlurSwap } from '@/components/ui/blur-swap'
import { Button } from '@/components/ui/button'
import { studioOutlineChipClass } from '@/components/ui/chip'
import { FormDialog } from '@/components/ui/form-dialog'
import { Input } from '@/components/ui/input'
import { ResponsiveDialogFooter } from '@/components/ui/responsive-dialog'
import { Spinner } from '@/components/ui/spinner'
import { cn } from '@/lib/utils'
import { getBytedanceStationTwin } from '@/lib/bytedance-stations'
import { keyCheckReason } from '@/lib/key-check-reason'
import { useErrorText } from '@/hooks/use-error-text'

/** 同一个型号可以配哪几家的 key（弹窗顶上那一排）。 */
export interface QuickSetupChannelChoice {
  readonly id: string
  readonly label: string
  /** 已格式化的单价；查不到为 null。 */
  readonly price: string | null
}

interface QuickSetupDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Model ID that triggered the setup */
  modelId: string
  /** Display name of the model */
  modelLabel: string
  /**
   * Adapter type determines which provider guide to show. Stays the full
   * AI_ADAPTER_TYPES (not narrowed to the API-key-eligible subset) because
   * ~20 call sites across Studio/LoRA/Node already pass this from
   * StudioModelOption.adapterType, which is typed that way. Callers are
   * responsible for never opening this dialog for an adapter with no BYOK
   * path (RUNNER) — see LoraWorkbench.tsx's resolveBaseKeySetup, which
   * excludes RUNNER from ever needing setup in the first place.
   */
  adapterType: AI_ADAPTER_TYPES
  /** Option ID to auto-select after key creation */
  optionId: string
  /**
   * 命名框（第 3 步）的预填。默认 = `modelLabel`，所以现有调用方零改动。
   *
   * ⚠ 统一模型选择器传的是两件不同的事：标题读「设置 {渠道}」（`modelLabel` =
   * 渠道名，因为这一步配的是**这条渠道的 key**），命名框预填「型号 · 渠道」
   * （`labelDefault`，因为 key 列表里要认得出是哪个型号的哪条路）。⛔ 别把两处
   * 合回一个字符串 —— 画板 D2 ④ 上它们逐字不同。
   */
  labelDefault?: string
  /**
   * Invoked after the key has been created AND verified upstream. Pages that
   * live outside `<StudioProvider>` (e.g. image-edit task pages) should use
   * this to flip their picker selection — the optional Studio dispatch below
   * is a no-op for them since `useStudioFormOptional()` returns null. Studio
   * callers can leave this unset and rely on the dispatch alone.
   */
  onVerified?: (modelId: string, keyId: string) => void
  selectStudioModel?: boolean
  /**
   * 多厂商型号一家都没配时，让用户先挑**配哪一家**（owner 2026-10-15）。两条以上
   * 才画；当前那家由 `channelId` 说，换一家由宿主把 `modelId` / `adapterType` /
   * 标题一起换掉（弹窗本身不认识渠道）。
   */
  channelChoices?: readonly QuickSetupChannelChoice[]
  channelId?: string
  onChannelChange?: (channelId: string) => void
}

type SetupStep = 'guide' | 'verifying' | 'success' | 'error'

/** 比这还短的一定没粘贴完整。 */
const MIN_KEY_LENGTH = 10

/**
 * Narrows AI_ADAPTER_TYPES to the API-key-eligible subset CreateApiKeyRequest
 * expects. Should always be true here — this dialog only ever opens for
 * adapters with a BYOK path (see LoraWorkbench.tsx's resolveBaseKeySetup,
 * which keeps RUNNER — the one adapter with no BYOK path — from ever
 * reaching this dialog) — but the check keeps the createApiKey() call
 * type-safe without widening CreateApiKeyRequest itself.
 */
function isApiKeyEligibleAdapter(
  value: AI_ADAPTER_TYPES,
): value is CreateApiKeyRequest['adapterType'] {
  return (API_KEY_ADAPTER_OPTIONS as readonly AI_ADAPTER_TYPES[]).includes(
    value,
  )
}

/**
 * QuickSetupDialog — guides user to get an API key, verifies it, and
 * auto-selects the model. Flow: show guide link → user pastes key →
 * verify → auto-select model.
 *
 * ── Reuse pattern ─────────────────────────────────────────────────
 *
 * This dialog is the canonical "API key gate" UX (CLAUDE.md Hard Rule
 * #8). Any UI element that depends on a provider key MUST route the
 * no-key click through this dialog instead of going disabled. The
 * pattern is the same everywhere:
 *
 *   const [quickSetup, setQuickSetup] = useState<{
 *     open: boolean
 *     adapterType: AI_ADAPTER_TYPES
 *     modelId: string
 *     modelLabel: string
 *   } | null>(null)
 *
 *   <button
 *     onClick={() => {
 *       if (hasReplicateKey) {
 *         // ...normal action when key is present
 *       } else {
 *         setQuickSetup({
 *           open: true,
 *           adapterType: AI_ADAPTER_TYPES.REPLICATE,
 *           modelId: AI_MODELS.ILLUSTRIOUS_XL, // any image model on that adapter
 *           modelLabel: 'Replicate',
 *         })
 *       }
 *     }}
 *   >
 *     Replicate {!hasReplicateKey && <span>{t('configureApiKey')}</span>}
 *   </button>
 *
 *   {quickSetup && (
 *     <QuickSetupDialog
 *       open={quickSetup.open}
 *       onOpenChange={(open) =>
 *         setQuickSetup((prev) => (prev ? { ...prev, open } : prev))
 *       }
 *       modelId={quickSetup.modelId}
 *       modelLabel={quickSetup.modelLabel}
 *       adapterType={quickSetup.adapterType}
 *       optionId={`workspace:${quickSetup.modelId}`}
 *     />
 *   )}
 *
 * Notes for non-Studio callers: pass `onVerified` to receive the
 * (modelId, keyId) of the freshly-created key — this is the hook image-edit
 * task pages use to flip their picker selection. The Studio dispatch above
 * is a no-op there (the optional hook returns null outside the provider),
 * so non-Studio pages won't get spurious selection changes.
 *
 * Live consumers:
 * - `StudioLoraChip` — "switch to X" recommended-model button (Studio)
 * - `LoraTrainingForm` — Replicate / fal.ai provider buttons (Studio)
 * - `StudioPromptArea` — main model picker capsule (Studio)
 * - `EditTaskHeader` — image-edit task picker (non-Studio, uses onVerified)
 */
export function QuickSetupDialog({
  open,
  onOpenChange,
  modelId,
  modelLabel,
  labelDefault,
  adapterType,
  optionId,
  onVerified,
  selectStudioModel = true,
  channelChoices,
  channelId,
  onChannelChange,
}: QuickSetupDialogProps) {
  const [labelValue, setLabelValue] = useState('')
  const [keyValue, setKeyValue] = useState('')
  const [anthropicWorkspaceId, setAnthropicWorkspaceId] = useState('')
  const [step, setStep] = useState<SetupStep>('guide')
  const [errorMsg, setErrorMsg] = useState('')
  const { refresh, verify } = useApiKeysContext()
  // Optional so we don't crash on pages without StudioProvider (e.g.
  // /studio/lora — LoraTrainingForm shows this dialog from its provider
  // buttons). If null, we skip the auto-select dispatch; the page that
  // doesn't have the Studio form context doesn't care which model was
  // auto-picked anyway.
  const studioForm = useStudioFormOptional()
  const t = useTranslations('QuickSetup')
  const tCommon = useTranslations('Common')
  const errText = useErrorText()

  const keyAdapter = isApiKeyEligibleAdapter(adapterType) ? adapterType : null
  // 字节 key 哪站都能填、保存时认站；只有这个型号只在一站上时要说清是哪一站。
  const bytedanceStationOnly =
    isBytedanceArkAdapter(adapterType) && !getBytedanceStationTwin(modelId)
      ? adapterType
      : null
  const providerConfig = getDefaultProviderConfig(adapterType)
  const busy = step === 'verifying' || step === 'success'

  // Prefill the label with the model name so a user who doesn't care about
  // naming can just paste the key and click Verify. Reset every time the
  // dialog opens for a new model. Syncing local state to an `open` prop is
  // exactly the case React's set-state-in-effect rule disallows, but the
  // alternative (forcing the parent to key= the dialog on modelId) leaks
  // an implementation detail just to suppress a lint rule.
  useEffect(() => {
    if (!open) return
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLabelValue(labelDefault ?? modelLabel)
  }, [open, modelLabel, labelDefault])

  const fail = (message: string) => {
    setStep('error')
    setErrorMsg(message)
  }

  // 关掉弹窗 = 不等这一次了：key 照样存、照样验，但 ⛔ 再替她选上，也 ⛔ 接着做原来那件事。
  const attemptRef = useRef(0)

  const handleVerify = async () => {
    if (busy || !keyAdapter) return
    if (keyValue.trim().length < MIN_KEY_LENGTH) {
      fail(t('keyTooShort'))
      return
    }
    const attempt = ++attemptRef.current
    const dropped = () => attemptRef.current !== attempt
    setStep('verifying')
    setErrorMsg('')

    // Step 1: persist the key. createApiKey only stores it — the actual
    // upstream check happens in step 2.
    const created = await createApiKey({
      adapterType: keyAdapter,
      providerConfig: {
        ...providerConfig,
        ...(adapterType === AI_ADAPTER_TYPES.ANTHROPIC &&
        anthropicWorkspaceId.trim()
          ? { anthropicWorkspaceId: anthropicWorkspaceId.trim() }
          : {}),
      },
      modelId,
      label: labelValue.trim() || labelDefault || modelLabel,
      keyValue: keyValue.trim(),
    })

    if (!created.success || !created.data?.id) {
      if (!dropped()) fail(errText.api(created, t('saveFailed')))
      return
    }

    const keyId = created.data.id

    // Step 2: actually hit the provider to check the key works. Only flip
    // to "available" (green dot) once this passes — saving a bad key used
    // to leave the dot green until the next generation failed.
    const { status, error } = await verify(keyId)
    if (status !== 'available') {
      const reason = keyCheckReason(error)
      // 只有服务商明确不认的才删；断网、没钱、套餐不够都留着，再按一次就是重验
      // （同一型号再存一次是更新那一行，⛔ 多出一把）。
      if (reason === 'rejected') await deleteApiKey(keyId)
      await refresh()
      if (!dropped()) {
        fail(t(`failed.${reason}`, { provider: providerConfig.label }))
      }
      return
    }

    await refresh()
    if (dropped()) return
    setStep('success')
    // Auto-select the newly created key's model option (only when we're
    // inside a Studio provider tree — see useStudioFormOptional above).
    // The saved route option ID format is `key:<keyId>`.
    if (selectStudioModel) {
      studioForm?.dispatch({
        type: 'SET_OPTION_ID',
        payload: `key:${keyId}`,
      })
    }
    void optionId
    onVerified?.(modelId, keyId)
    setTimeout(() => {
      if (dropped()) return
      onOpenChange(false)
      setStep('guide')
      setKeyValue('')
      setAnthropicWorkspaceId('')
      setLabelValue('')
    }, 1500)
  }

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    // 弹窗常被别的表单里的组件打开：React 事件会顺着组件树冒上去，⛔ 把外面那张也提交了。
    event.stopPropagation()
    void handleVerify()
  }

  const clearError = () => {
    if (step === 'error') setStep('guide')
  }

  const handleClose = (v: boolean) => {
    if (!v) {
      attemptRef.current += 1
      setStep('guide')
      setKeyValue('')
      setAnthropicWorkspaceId('')
      setLabelValue('')
      setErrorMsg('')
    }
    onOpenChange(v)
  }

  return (
    <FormDialog
      open={open}
      onOpenChange={handleClose}
      title={t('title', { model: modelLabel })}
      description={t('description')}
      // 从按下的那颗键（「配置 / 换一把 / 再加一把」、选择器里没 key 的模型）长到正中。
      growFromPointer
    >
      <form
        noValidate
        onSubmit={handleSubmit}
        className="flex min-w-0 flex-col gap-4"
      >
        {channelChoices && channelChoices.length > 1 && onChannelChange ? (
          <div className="space-y-2">
            <p id="quick-setup-channel" className="text-2sm font-semibold">
              {t('channelPick')}
            </p>
            <div
              role="radiogroup"
              aria-labelledby="quick-setup-channel"
              className="flex flex-wrap gap-1.5"
            >
              {channelChoices.map((choice) => {
                const checked = choice.id === channelId
                return (
                  <button
                    key={choice.id}
                    type="button"
                    role="radio"
                    aria-checked={checked}
                    data-quick-setup-channel={choice.id}
                    disabled={busy}
                    onClick={() => {
                      if (checked) return
                      clearError()
                      onChannelChange(choice.id)
                    }}
                    className={cn(
                      'touch-target-y',
                      studioOutlineChipClass,
                      checked &&
                        'bg-foreground font-semibold text-background hover:text-background',
                    )}
                  >
                    {choice.label}
                    {choice.price ? (
                      <span
                        className={cn(
                          'font-mono text-2xs font-normal tabular-nums',
                          !checked && 'text-muted-foreground',
                        )}
                      >
                        {choice.price}
                      </span>
                    ) : null}
                  </button>
                )
              })}
            </div>
          </div>
        ) : null}

        {keyAdapter ? (
          <div className="flex flex-col items-start gap-2">
            <p className="text-2sm font-semibold">{t('step1')}</p>
            <Button asChild variant="secondary" size="sm">
              <a
                href={API_KEY_PAGE_URLS[keyAdapter]}
                target="_blank"
                rel="noopener noreferrer"
              >
                {providerConfig.label}
                <ExternalLink aria-hidden className="size-3.5" />
              </a>
            </Button>
            <p className="text-2xs text-muted-foreground">
              {t(`steps.${keyAdapter}`)}
            </p>
            {keyAdapter === AI_ADAPTER_TYPES.GEMINI ? (
              <p className="text-2xs text-foreground">{t('geminiFree')}</p>
            ) : null}
            {bytedanceStationOnly ? (
              <p className="text-2xs text-foreground">
                {t(`bytedanceStationOnly.${bytedanceStationOnly}`)}
              </p>
            ) : null}
          </div>
        ) : null}

        <div className="space-y-2">
          <label htmlFor="quick-setup-key" className="text-2sm font-semibold">
            {t('step2')}
          </label>
          <Input
            id="quick-setup-key"
            type="password"
            autoComplete="off"
            value={keyValue}
            onChange={(e) => {
              setKeyValue(e.target.value)
              clearError()
            }}
            placeholder={t('keyPlaceholder')}
            aria-describedby={
              step === 'error' ? 'quick-setup-error' : undefined
            }
            disabled={busy}
          />
        </div>

        {adapterType === AI_ADAPTER_TYPES.ANTHROPIC && (
          <div className="space-y-2">
            <label
              htmlFor="quick-setup-anthropic-workspace"
              className="text-2sm font-semibold"
            >
              {t('anthropicWorkspaceId')}
            </label>
            <Input
              id="quick-setup-anthropic-workspace"
              type="text"
              value={anthropicWorkspaceId}
              onChange={(event) => {
                setAnthropicWorkspaceId(event.target.value)
                clearError()
              }}
              placeholder="wrkspc_..."
              autoComplete="off"
              spellCheck={false}
              className="font-mono"
              disabled={busy}
            />
            <p className="text-2xs text-muted-foreground">
              {t('anthropicWorkspaceHint')}
            </p>
          </div>
        )}

        {/* Step 3: Custom label so the user can distinguish multiple keys
            that share the same provider (e.g. a personal + a work Gemini
            account). Defaults to the model name. */}
        <div className="space-y-2">
          <label htmlFor="quick-setup-label" className="text-2sm font-semibold">
            {t('step3')}
          </label>
          <Input
            id="quick-setup-label"
            type="text"
            value={labelValue}
            onChange={(e) => {
              setLabelValue(e.target.value)
              clearError()
            }}
            placeholder={t('labelPlaceholder')}
            disabled={busy}
            maxLength={64}
          />
        </div>

        {step === 'error' && (
          <p
            id="quick-setup-error"
            role="alert"
            className="text-2sm text-destructive"
          >
            {errorMsg}
          </p>
        )}

        {/* 结果写在键上（ui-defaults §7.1）：「检查中」转圈 → 「✓ 已保存」→ 弹窗自己关。
            字由糊变清换进来。键一直能按：没粘贴完整就在上面说一句，⛔ 灰着不说原因。 */}
        <ResponsiveDialogFooter className="mt-0 flex-col-reverse items-center gap-2 p-0 sm:flex-row">
          {/* ⚠ 故意是**不带语言前缀的 `<a>`**，不是 `@/i18n/navigation` 的
              `Link`：这个弹层被画布 / 选择器 / 助手面板等十来个组件间接引入，
              而 next-intl 的 `createNavigation` 在 vitest 里解析不了
              `next/navigation`，加它会让九个**与本页无关**的测试文件整体挂掉。
              未带前缀的路径由 next-intl 中间件按 NEXT_LOCALE 补全，落点一样。
              开新标签页：整页跳走会丢掉正在跑的图和没写完的提示词。 */}
          <a
            href={ROUTES.SETTINGS_KEYS}
            target="_blank"
            rel="noopener noreferrer"
            className="touch-target-y text-2xs text-muted-foreground transition-colors duration-fast hover:text-foreground sm:mr-auto"
          >
            {t('manageAllKeys')}
          </a>
          <Button
            type="button"
            variant="secondary"
            className="w-full sm:w-auto"
            onClick={() => handleClose(false)}
          >
            {tCommon('cancel')}
          </Button>
          <Button
            type="submit"
            disabled={busy}
            // 验证中 / 通过了：键上写的就是进展，⛔ 退成点不了的浅灰。
            className="w-full disabled:bg-primary disabled:text-primary-foreground sm:w-auto"
          >
            <BlurSwap swapKey={step} className="gap-2">
              {step === 'verifying' ? (
                <>
                  <Spinner size="sm" />
                  {t('checking')}
                </>
              ) : step === 'success' ? (
                <>
                  <Check className="size-4" aria-hidden />
                  {t('saved')}
                </>
              ) : (
                t('verify')
              )}
            </BlurSwap>
          </Button>
        </ResponsiveDialogFooter>
        <span role="status" aria-live="polite" className="sr-only">
          {step === 'verifying'
            ? t('checking')
            : step === 'success'
              ? t('saved')
              : ''}
        </span>
      </form>
    </FormDialog>
  )
}
