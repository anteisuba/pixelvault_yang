'use client'

import { useState } from 'react'
import { useTranslations } from 'next-intl'

import { AI_ADAPTER_TYPES } from '@/constants/providers'
import {
  STUDIO_OPERATOR_VOICE,
  type StudioOperatorVoiceModelId,
} from '@/constants/studio-operator-voice'
import { ChevronDown, Play, Square, Volume2, VolumeX } from '@/components/icons'
import { QuickSetupDialog } from '@/components/business/studio-shared/setup/QuickSetupDialog'
import { VoicePickerDialog } from '@/components/business/voices/VoicePickerDialog'
import { LiquidSegmented } from '@/components/ui/liquid-segmented'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import {
  playOperatorVoice,
  retryOperatorReply,
  stopOperatorVoice,
  useOperatorVoice,
  usePlayingOperatorVoice,
} from '@/features/assistant/hooks/use-operator-voice'
import { usePersonaVoice } from '@/hooks/use-persona-voice'
import { cn } from '@/lib/utils'
import type { StudioOperatorMessageVoice } from '@/types/studio-assistant-operator'

/** 三档型号的文案键（和 `STUDIO_OPERATOR_VOICE.modelIds` 同序）。 */
const MODEL_LABEL_KEYS = ['free', 'pro', 'drama'] as const

function voiceModelKeyOf(modelId: StudioOperatorVoiceModelId) {
  const index = STUDIO_OPERATOR_VOICE.modelIds.indexOf(modelId)
  return MODEL_LABEL_KEYS[index >= 0 ? index : 0]!
}

/**
 * 对话头那颗 🔊（样件 v5）：关着是一颗圆键，开着拉长成墨蓝的「语音」胶囊。
 * 手机全屏聊天（`mobilePopover`）：语音开着时不占顶栏下方整行，点亮后轻点弹出紧凑浮层调开关 / 音色 / 档位。
 * 只有换成了某个角色才有（默认助手没有嗓子）。
 */
export function StudioOperatorVoiceKey({
  mobilePopover = false,
}: {
  mobilePopover?: boolean
} = {}) {
  const t = useTranslations('StudioOperator.voice')
  const voice = usePersonaVoice()
  const { on, setOn, modelId, setModel } = useOperatorVoice()
  const [popoverOpen, setPopoverOpen] = useState(false)
  const [picking, setPicking] = useState(false)

  if (!voice.characterCardId) return null

  if (mobilePopover) {
    const shortTier = t(`shortModels.${voiceModelKeyOf(modelId)}`)
    if (!on) {
      return (
        <button
          type="button"
          data-testid="operator-voice-key"
          aria-pressed={false}
          aria-label={t('turnOn')}
          onClick={() => setOn(true)}
          className="touch-target grid size-8 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors duration-fast ease-standard hover:bg-surface-fill hover:text-foreground focus-visible:outline-none focus-visible:shadow-focus motion-reduce:transition-none"
        >
          <Volume2 className="size-4" aria-hidden />
        </button>
      )
    }

    return (
      <>
        <Popover open={popoverOpen} onOpenChange={setPopoverOpen}>
          <PopoverTrigger asChild>
            <button
              type="button"
              data-testid="operator-voice-key"
              aria-pressed={true}
              aria-label={t('controls')}
              className="touch-target flex h-8 shrink-0 items-center gap-1.5 rounded-full bg-muted/90 px-2.5 text-xs font-medium text-foreground ring-1 ring-inset ring-border/70 transition-colors duration-fast ease-standard hover:bg-fill-strong focus-visible:outline-none focus-visible:shadow-focus motion-reduce:transition-none"
            >
              <Volume2
                className="size-3.5 shrink-0 text-foreground/80"
                aria-hidden
              />
              <span className="leading-none">{shortTier}</span>
            </button>
          </PopoverTrigger>
          <PopoverContent
            align="end"
            sideOffset={8}
            data-testid="operator-voice-popover"
            className="w-64 space-y-2.5 p-3"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-2sm font-semibold text-foreground">
                {t('label')}
              </span>
              <button
                type="button"
                data-testid="operator-voice-turn-off"
                onClick={() => {
                  setPopoverOpen(false)
                  setOn(false)
                }}
                className="inline-flex h-7 items-center gap-1 rounded-full bg-muted px-2.5 text-2xs font-medium text-muted-foreground transition-colors duration-fast hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <VolumeX className="size-3.5" aria-hidden />
                {t('turnOff')}
              </button>
            </div>
            <button
              type="button"
              data-testid="operator-voice-pick"
              onClick={() => {
                setPopoverOpen(false)
                setPicking(true)
              }}
              className="touch-target-y flex h-9 w-full items-center justify-between gap-2 rounded-lg bg-muted px-3 text-2sm text-foreground transition-colors duration-fast ease-standard hover:bg-surface-fill focus-visible:outline-none focus-visible:shadow-focus motion-reduce:transition-none"
            >
              <span className="text-muted-foreground">{t('voiceLabel')}</span>
              <span className="flex min-w-0 items-center gap-1 font-medium">
                <span className="truncate">
                  {voice.voiceName ?? t('pickVoice')}
                </span>
                <ChevronDown
                  className="size-3 shrink-0 text-muted-foreground"
                  aria-hidden
                />
              </span>
            </button>
            <LiquidSegmented<StudioOperatorVoiceModelId>
              semantics="radio"
              size="row"
              fill
              ariaLabel={t('model')}
              value={modelId}
              onChange={setModel}
              items={STUDIO_OPERATOR_VOICE.modelIds.map((id, index) => ({
                value: id,
                label: t(`models.${MODEL_LABEL_KEYS[index]}`),
              }))}
              className="w-full"
            />
          </PopoverContent>
        </Popover>
        <VoicePickerDialog
          open={picking}
          onOpenChange={setPicking}
          onPick={(card) => void voice.bind(card)}
        />
      </>
    )
  }

  return (
    <button
      type="button"
      data-testid="operator-voice-key"
      aria-pressed={on}
      aria-label={on ? t('turnOff') : t('turnOn')}
      onClick={() => setOn(!on)}
      className={cn(
        'touch-target flex h-8 shrink-0 items-center gap-1.5 overflow-hidden rounded-full px-2 max-md:overflow-visible text-2sm transition-[width,background-color,color] duration-spring-expand ease-spring-expand focus-visible:outline-none focus-visible:shadow-focus motion-reduce:transition-none',
        on
          ? 'w-18 bg-primary text-primary-foreground max-md:w-8 @max-md/operator-head:w-8'
          : 'w-8 text-muted-foreground hover:bg-surface-fill hover:text-foreground',
      )}
    >
      <Volume2 className="size-4 shrink-0" aria-hidden />
      {/* 手机上、以及对话头窄于 28rem 时（外壳那一栏默认 400，用户 11-18：名字被挤成「Ae…」）
          开着只是一颗实心圆：拉长成胶囊会把顶栏的名字挤没（日文「おしゃべり」+「音声」）。 */}
      <span
        className={cn(
          'whitespace-nowrap transition-[opacity,transform] delay-75 duration-base ease-standard motion-reduce:transition-none max-md:hidden @max-md/operator-head:hidden',
          on ? 'opacity-100' : '-translate-x-1 opacity-0',
        )}
      >
        {t('label')}
      </span>
    </button>
  )
}

/**
 * 对话头下面那一条（开着语音才展开）：她在用声音说话 · 嗓子▾ · 免费 / Pro / Drama 3。
 */
export function StudioOperatorVoiceStrip() {
  const t = useTranslations('StudioOperator.voice')
  const voice = usePersonaVoice()
  const { on, modelId, setModel } = useOperatorVoice()
  const [picking, setPicking] = useState(false)
  const open = on && voice.characterCardId !== null
  /** 她还没绑嗓子：⛔ 说「在用声音说话」、⛔ 让声波跳（11-18：没选音色时那句话是假的）。 */
  const voiced = voice.voiceCardId !== null

  return (
    <div
      aria-hidden={!open}
      inert={!open}
      data-testid="operator-voice-strip"
      data-open={open}
      className="operator-voice-strip shrink-0"
    >
      {/* `@container/voice-strip`：按面板自己的宽收（外壳那一栏默认 400）。窄时那句话不写、
          嗓子键让宽；还放不下（长音色名 / 日文档位）就整条横着滚，⛔ 第三档被右边缘切掉（用户 11-18）。 */}
      <div className="@container/voice-strip">
        <div className="mx-4 mb-2 flex h-11 scrollbar-none items-center gap-2 overflow-x-auto rounded-full bg-primary/10 pr-1.5 pl-3 text-2sm">
          <span
            aria-hidden
            className="flex h-3.5 shrink-0 items-center gap-0.5 text-primary"
          >
            {['h-1.5', 'h-3', 'h-2', 'h-3.5', 'h-1.75'].map((height, index) => (
              <i
                key={height}
                className={cn(
                  'w-0.5 rounded-full bg-current',
                  height,
                  // 收着的时候不跳（⛔ 在看不见的地方一直转）。
                  open &&
                    voiced &&
                    (index % 2 === 0
                      ? 'animate-spinner-dot-1'
                      : 'animate-spinner-dot-2'),
                  'motion-reduce:animate-none',
                )}
              />
            ))}
          </span>
          {/* 手机上一行放不下这句 + 嗓子 + 三档（375 宽它被挤成 0）：顶上「语音」胶囊和跳动的声波
              已经说了在念，这句只在宽屏上写，嗓子键吃掉剩下的宽。 */}
          <span
            data-testid="operator-voice-status"
            className={cn(
              'min-w-0 flex-1 truncate max-md:hidden @max-lg/voice-strip:hidden',
              voiced ? 'text-foreground' : 'text-muted-foreground',
            )}
          >
            {voiced
              ? t('speaking', { name: voice.personaName })
              : t('noVoice', { name: voice.personaName })}
          </span>
          <button
            type="button"
            data-testid="operator-voice-pick"
            onClick={() => setPicking(true)}
            className="touch-target-y flex h-8 max-w-40 min-w-16 shrink items-center gap-1 rounded-full bg-card px-3 text-2sm text-foreground transition-colors duration-fast ease-standard hover:bg-surface-fill focus-visible:outline-none focus-visible:shadow-focus motion-reduce:transition-none max-md:max-w-none max-md:min-w-0 max-md:flex-1 max-md:justify-between @max-lg/voice-strip:max-w-none @max-lg/voice-strip:flex-1 @max-lg/voice-strip:justify-between"
          >
            <span className="truncate">
              {voice.voiceName ?? t('pickVoice')}
            </span>
            <ChevronDown className="size-3 shrink-0" aria-hidden />
          </button>
          <LiquidSegmented<StudioOperatorVoiceModelId>
            semantics="radio"
            size="row"
            fill
            ariaLabel={t('model')}
            value={modelId}
            onChange={setModel}
            items={STUDIO_OPERATOR_VOICE.modelIds.map((id, index) => ({
              value: id,
              label: t(`models.${MODEL_LABEL_KEYS[index]}`),
            }))}
            className="w-52 shrink-0 max-md:w-44"
          />
        </div>
      </div>
      <VoicePickerDialog
        open={picking}
        onOpenChange={setPicking}
        onPick={(card) => void voice.bind(card)}
      />
    </div>
  )
}

/**
 * 她那段话底下的一行（开着语音才有）：正在念 · ▶ 重听 / ■ 停 · 没念出来再念一次 ·
 * 缺嗓子就地挑 · 缺 key 就地配（Hard Rule 8）。
 */
export function StudioOperatorChatVoice({
  entryId,
  voice,
  compact = false,
}: {
  entryId: string
  voice: StudioOperatorMessageVoice
  /** 手机极简操作行模式：收成单颗裸图标，与其他操作排在同一行。 */
  compact?: boolean
}) {
  const t = useTranslations('StudioOperator.voice')
  const playing = usePlayingOperatorVoice() === entryId
  const persona = usePersonaVoice()
  const { modelId } = useOperatorVoice()
  const [dialog, setDialog] = useState<'voice' | 'key' | null>(null)
  const retry = () => retryOperatorReply(entryId)

  const action = compact
    ? 'touch-target-y inline-flex h-7 w-fit items-center gap-1 rounded-full border border-border bg-card px-2.5 text-2xs text-foreground transition-colors duration-fast ease-standard hover:bg-surface-fill focus-visible:outline-none focus-visible:shadow-focus motion-reduce:transition-none'
    : 'touch-target-y flex h-8 w-fit items-center gap-1 rounded-full border border-border bg-card px-3 text-2sm text-foreground transition-colors duration-fast ease-standard hover:bg-surface-fill focus-visible:outline-none focus-visible:shadow-focus motion-reduce:transition-none'

  return (
    <div
      data-testid="operator-chat-voice"
      data-status={voice.status}
      className={compact ? 'inline-flex items-center' : undefined}
    >
      {voice.status === 'pending' ? (
        <span
          title={t('pending')}
          aria-label={t('pending')}
          className={cn(
            'inline-flex h-8 items-center gap-1.5 text-2xs text-muted-foreground',
            compact ? 'px-1.5' : 'px-1',
          )}
        >
          <Volume2
            className={cn(
              'size-3.5',
              compact && 'animate-pulse motion-reduce:animate-none',
            )}
            aria-hidden
          />
          {compact ? null : t('pending')}
        </span>
      ) : voice.status === 'ready' ? (
        compact ? (
          <button
            type="button"
            aria-pressed={playing}
            aria-label={playing ? t('stop') : t('replay')}
            title={playing ? t('stop') : t('replay')}
            onClick={() =>
              playing
                ? stopOperatorVoice()
                : playOperatorVoice(entryId, voice.url)
            }
            className={cn(
              'touch-target inline-flex size-8 items-center justify-center rounded-full transition-colors duration-fast hover:bg-muted/70 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
              playing ? 'bg-muted text-foreground' : 'text-muted-foreground/70',
            )}
          >
            {playing ? (
              <Square className="size-3.5" aria-hidden />
            ) : (
              <Volume2 className="size-4" aria-hidden />
            )}
          </button>
        ) : (
          <button
            type="button"
            className={action}
            aria-pressed={playing}
            onClick={() =>
              playing
                ? stopOperatorVoice()
                : playOperatorVoice(entryId, voice.url)
            }
          >
            {playing ? (
              <Square className="size-3" aria-hidden />
            ) : (
              <Play className="size-3" aria-hidden />
            )}
            {playing ? t('stop') : t('replay')}
          </button>
        )
      ) : voice.status === 'unbound' ? (
        <button
          type="button"
          className={action}
          onClick={() => setDialog('voice')}
        >
          {t('pickVoice')}
        </button>
      ) : voice.status === 'needsKey' ? (
        <button
          type="button"
          className={action}
          onClick={() => setDialog('key')}
        >
          {t('setupKey')}
        </button>
      ) : (
        <button type="button" className={action} onClick={retry}>
          {t('failed')}
        </button>
      )}

      <VoicePickerDialog
        open={dialog === 'voice'}
        onOpenChange={(next) => setDialog(next ? 'voice' : null)}
        onPick={(card) =>
          void persona.bind(card).then((bound) => {
            if (bound) retry()
          })
        }
      />
      {dialog === 'key' ? (
        <QuickSetupDialog
          open
          onOpenChange={(next) => {
            if (!next) setDialog(null)
          }}
          modelId={modelId}
          modelLabel={t('provider')}
          adapterType={AI_ADAPTER_TYPES.FISH_AUDIO}
          optionId={`workspace:${modelId}`}
          selectStudioModel={false}
          onVerified={() => {
            setDialog(null)
            retry()
          }}
        />
      ) : null}
    </div>
  )
}
