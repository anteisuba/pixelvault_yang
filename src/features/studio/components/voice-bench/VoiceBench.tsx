'use client'

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react'
import { useTranslations } from 'next-intl'
import { animate, useReducedMotion } from 'motion/react'
import { toast } from 'sonner'

import { TTS_SPEED_RANGE, TTS_SPEED_STEPS } from '@/constants/audio-options'
import { VOICE_CUE_GROUPS } from '@/constants/chat-voice'
import { EASE_STANDARD, SHELL_MOTION } from '@/constants/motion'
import { AI_ADAPTER_TYPES } from '@/constants/providers'
import { ROUTES } from '@/constants/routes'
import { studioShellPullAnchorProps } from '@/constants/studio-shell'
import {
  STUDIO_OPERATOR_VOICE,
  type StudioOperatorVoiceModelId,
} from '@/constants/studio-operator-voice'
import {
  ArrowUp,
  ChevronDown,
  PencilLine,
  Play,
  Sparkles,
  Square,
} from '@/components/icons'
import {
  AvatarDisc,
  StudioOperatorAvatarSwitcher,
  StudioOperatorBenchDock,
} from '@/features/assistant'
import { studioOutlineChipClass } from '@/components/ui/chip'
import { QuickSetupDialog } from '@/components/business/studio-shared/setup/QuickSetupDialog'
import { StudioMobileChipRow } from '@/components/business/studio-shared/chrome/StudioMobileChipRow'
import { STUDIO_COMPOSER_CARD_RESPONSIVE_CLASS } from '@/components/business/studio-shared/chrome/studio-composer-card'
import { StudioStarterState } from '@/components/business/studio-shared/chrome/StudioStarterState'
import { VoicePickerDialog } from '@/components/business/voices/VoicePickerDialog'
import { StudioTemplateUndoToast } from '@/features/studio/components/templates/StudioTemplateUndoToast'
import { useVoiceBenchArrival } from '@/features/studio/components/voice-bench/use-voice-bench-arrival'
import {
  useVoiceBenchTempVoice,
  type VoiceBenchTempVoice,
} from '@/features/studio/components/voice-bench/use-voice-bench-temp-voice'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { EmptyState } from '@/components/ui/empty-state'
import {
  ResponsivePopover,
  ResponsivePopoverAnchor,
  ResponsivePopoverContent,
  ResponsivePopoverTrigger,
} from '@/components/ui/responsive-popover'
import { Spinner } from '@/components/ui/spinner'
import { Textarea } from '@/components/ui/textarea'
import { IconTooltip } from '@/components/ui/tooltip'
import { useAssistantPersona } from '@/hooks/use-assistant-persona'
import { useChatCharacters } from '@/hooks/use-chat-characters'
import { useErrorText } from '@/hooks/use-error-text'
import { Link } from '@/i18n/navigation'
import {
  playOperatorVoice,
  stopOperatorVoice,
  useOperatorVoice,
  usePlayingOperatorVoice,
} from '@/features/assistant/hooks'
import { usePersonaVoice } from '@/hooks/use-persona-voice'
import { useToastLift } from '@/hooks/use-toast-lift'
import { useVoiceBench, type VoiceBenchPending } from '@/hooks/use-voice-bench'
import {
  toVoiceBenchView,
  useReportVoiceBench,
} from '@/hooks/use-voice-bench-view'
import { rewriteVoiceBenchTextAPI } from '@/lib/api-client'
import { leadingVoiceCues, voiceCueIdsIn } from '@/lib/chat-voice'
import { cn } from '@/lib/utils'
import type { VoiceBenchLine } from '@/types/voice-bench'

/** 三档型号的文案键（和 `STUDIO_OPERATOR_VOICE.modelIds` 同序，和对话头语音条同一套）。 */
const MODEL_LABEL_KEYS = ['free', 'pro', 'drama'] as const

/** 起手屏三句台词（`VoiceBench.starterExamples.<id>`）。 */
const VOICE_STARTER_EXAMPLE_IDS = ['a', 'b', 'c'] as const

const ROW_CLASS =
  'flex shrink-0 items-start gap-3 rounded-16 bg-muted px-3.5 py-3 transition-[background-color,box-shadow] duration-fast ease-standard motion-reduce:transition-none max-lg:bg-card max-lg:shadow-ring'

/** 一句台词的字：句首方括号语气收成精致等宽胶囊摆前面，正文照常。 */
function LineText({ text, muted }: { text: string; muted?: boolean }) {
  const { cues, rest } = leadingVoiceCues(text)
  return (
    <span
      className={cn(
        'min-w-0 flex-1 text-md leading-reading break-words',
        muted ? 'text-muted-foreground' : 'text-foreground',
      )}
    >
      {cues.length ? (
        <span className="mr-1.5 inline-flex flex-wrap items-center gap-1 align-baseline">
          {cues.map((cue, index) => (
            <span
              key={`${cue}-${index}`}
              className="inline-flex items-center rounded-sm bg-fill-strong px-1.5 py-0.5 font-mono text-2xs text-ink-2"
            >
              {cue}
            </span>
          ))}
        </span>
      ) : null}
      {rest}
    </span>
  )
}

/**
 * 配音台（③，样件 v5）：只配现在这一位（全局人设那个角色，用户 10-26）。
 * 顶上她 + 嗓子▾；中间一行一句（▶ 放 · ✎ 放回输入框）；底下写一句 · 情绪 · 型号 · 按她说 · 念。
 * 「按她说」（③-2a）改完回到输入框给你看，你再点念（⛔ 改完直接念，用户 10-26）。
 * 念好的音频照常进素材库；台上列的就是素材库里她这副嗓子念过的那些（⛔ 另存台词表）。
 */
export function VoiceBench() {
  const t = useTranslations('VoiceBench')
  const tv = useTranslations('StudioOperator.voice')
  const errText = useErrorText()
  const voice = usePersonaVoice()
  const { persona } = useAssistantPersona()
  // 本次的临时音色（声音库「用这副嗓子配音」/ 做同款带来的原音色）：念与台词都用它，⛔ 改角色卡绑定。
  const { tempVoice: rawTempVoice, setTempVoice } = useVoiceBenchTempVoice()
  // 就是角色绑的那副 = 不算临时（不摆那一行）。
  const tempVoice =
    rawTempVoice && rawTempVoice.id !== voice.voiceCardId ? rawTempVoice : null
  const bench = useVoiceBench(
    `${voice.characterCardId ?? ''}|${voice.voiceCardId ?? ''}`,
    tempVoice?.id,
  )
  const voiceName = tempVoice?.name ?? voice.voiceName
  const [bindingTemp, setBindingTemp] = useState(false)
  const bindTempVoice = async () => {
    if (!tempVoice || bindingTemp) return
    setBindingTemp(true)
    const bound = await voice.bind(tempVoice)
    setBindingTemp(false)
    if (bound) setTempVoice(null)
    else toast.error(t('tempVoiceBindFailed'))
  }
  const { modelId, setModel } = useOperatorVoice()
  const playingId = usePlayingOperatorVoice()
  const [draft, setDraft] = useState('')
  /** 语速（画布音频节点同三档 `TTS_SPEED_STEPS`）。 */
  const [speed, setSpeed] = useState<number>(TTS_SPEED_RANGE.default)
  /** 就地挑嗓子 / 配 key；`retryKey` = 弄好之后接着念的那一句。 */
  const [dialog, setDialog] = useState<{
    kind: 'voice' | 'key'
    retryKey?: string
  } | null>(null)
  const listRef = useRef<HTMLDivElement | null>(null)
  const inputRef = useRef<HTMLTextAreaElement | null>(null)
  const composerRef = useRef<HTMLFormElement>(null)
  useToastLift(composerRef)
  const [rewriting, setRewriting] = useState(false)
  const reduceMotion = useReducedMotion()

  const lines = bench.data?.lines ?? []
  const count = lines.length + bench.pending.length
  // 助手看得见配音台（11-17）：台词框 / 嗓子 / 档 / 语速 / 最近几句，发请求时现读。
  const benchView = useMemo(
    () =>
      toVoiceBenchView({
        voice: voiceName,
        model: modelId,
        speed,
        draft,
        recent: [
          ...(bench.data?.lines ?? []).map((line) => line.text),
          ...bench.pending.map((item) => item.text),
        ],
      }),
    [voiceName, modelId, speed, draft, bench.data, bench.pending],
  )
  useReportVoiceBench(benchView)
  // 新的一句挨着输入框：多了一句就滚到底。
  useEffect(() => {
    const list = listRef.current
    if (list) list.scrollTop = list.scrollHeight
  }, [count])

  const submit = () => {
    if (!draft.trim()) return
    // 1.0 = 默认念法：不带语速（和没有这颗药丸时一样）。
    void bench.speak(
      draft,
      speed === TTS_SPEED_RANGE.default ? undefined : speed,
    )
    setDraft('')
  }

  /** 改好放回输入框、光标落到最后，看一眼再念；字淡入（⛔ 直接换字，用户 10-27）。 */
  const fillDraft = (text: string) => {
    setDraft(text)
    requestAnimationFrame(() => {
      const input = inputRef.current
      if (!input) return
      input.focus()
      input.setSelectionRange(text.length, text.length)
      if (reduceMotion) return
      void animate(
        input,
        {
          opacity: [0, 1],
          filter: [`blur(${SHELL_MOTION.draftFillBlurPx}px)`, 'blur(0px)'],
        },
        { duration: SHELL_MOTION.draftFillS, ease: EASE_STANDARD },
      )
    })
  }

  /** 「语气」菜单挑了一个：`[标记]` 插到光标处（没点过输入框 = 插在最前面），光标落到它后面。 */
  const insertCue = (tag: string) => {
    const input = inputRef.current
    const cue = `[${tag}]`
    const start = input?.selectionStart ?? 0
    const end = input?.selectionEnd ?? start
    const next = draft.slice(0, start) + cue + draft.slice(end)
    setDraft(next)
    requestAnimationFrame(() => {
      if (!input) return
      input.focus()
      input.setSelectionRange(start + cue.length, start + cue.length)
    })
  }

  /**
   * 「做同款 / 使用模板」到达（`?remix=` / `?template=`，`use-voice-bench-arrival.ts`）：
   * 台词放进输入框、档位与语速照来源换上，输入框上沿亮同一条「已套用 · 撤销」。
   * 原来那副嗓子还在 = 当本次的临时音色带上（⛔ 改角色卡绑定）；已经不在了才说一句。
   */
  const [arrival, setArrival] = useState<{
    id: number
    name: string
    message?: string
    previous: {
      draft: string
      speed: number
      modelId: StudioOperatorVoiceModelId
      tempVoice: VoiceBenchTempVoice | null
    }
    undone: boolean
  } | null>(null)
  const arrivalCount = useRef(0)
  useVoiceBenchArrival((next) => {
    const previous = { draft, speed, modelId, tempVoice: rawTempVoice }
    fillDraft(next.text)
    if (next.modelId) setModel(next.modelId)
    if (next.speed !== null) setSpeed(next.speed)
    if (next.originalVoice) setTempVoice(next.originalVoice)
    else if (
      next.originalVoiceName &&
      next.originalVoiceName !== voice.voiceName
    )
      toast(t('arrivalVoiceGone', { voice: next.originalVoiceName }))
    arrivalCount.current += 1
    setArrival({
      id: arrivalCount.current,
      ...next.label,
      previous,
      undone: false,
    })
  })
  const undoArrival = () => {
    if (!arrival || arrival.undone) return
    setDraft(arrival.previous.draft)
    setSpeed(arrival.previous.speed)
    setModel(arrival.previous.modelId)
    setTempVoice(arrival.previous.tempVoice)
    setArrival({ ...arrival, undone: true })
  }

  const rewrite = async () => {
    const text = draft.trim()
    if (!text || rewriting) return
    setRewriting(true)
    const result = await rewriteVoiceBenchTextAPI({ text })
    setRewriting(false)
    if (result.success) fillDraft(result.data.text)
    else toast.error(errText.api(result, t('rewriteFailed')))
  }

  // 默认助手没有嗓子 —— 但带着临时音色来的照样能念（念的是那副，⛔ 去绑谁）。
  const noPersona =
    bench.data !== null && bench.data.characterCardId === null && !tempVoice
  // 一个角色都没有时「换一个角色」点开是空的：改带人去音色库挑一副（那里能「用这副嗓子配音」）。
  const characters = useChatCharacters(noPersona)
  const noCharacters =
    !characters.isLoading && characters.characters.length === 0

  return (
    <div
      data-testid="voice-bench"
      // 手机（<768）照图片 / 标签 / 视频台的手机骨架：灰底地台上「舞台一张白卡 + 输入框另一张白卡」
      // （owner 2026-10-04「像 PC 一样上下两张卡」）；桌面台面直接落在白板上（ui-spec §1「板里不再套卡」）。
      // ⚠ 两档只由 CSS 断点分（`max-lg:` / `lg:` = 768，与 `useIsMobile` 同界），⛔ 用 `useIsMobile()` 挑类：
      //   它首帧恒 false，手机上会先画一帧无卡的桌面样式再跳成有卡。
      // 手机地台灰与内距 / 行距同脊柱手机档（`--workbench-pad` / `--workbench-gap` = 10）。
      className="flex h-page min-h-0 w-full flex-col gap-2.5 p-3 max-lg:bg-surface-workbench lg:gap-3 lg:p-8"
    >
      {/* 靠左那一行（人设 · 音色 chip）：外壳「拉」时叠补偿平移（一般台的列是居中锚）。 */}
      <div
        data-bench-header
        {...studioShellPullAnchorProps('start')}
        className="flex h-9 shrink-0 items-center"
      >
        {voice.characterCardId ? (
          <button
            type="button"
            data-testid="voice-bench-voice"
            onClick={() => setDialog({ kind: 'voice' })}
            className={cn(
              studioOutlineChipClass,
              'max-w-80 pl-1 max-lg:bg-card max-lg:shadow-ring',
            )}
          >
            <span className="size-6 shrink-0">
              <AvatarDisc url={persona.avatarUrl} name={voice.personaName} />
            </span>
            <span className="truncate text-foreground">
              {voice.personaName}
            </span>
            <span className="truncate">{voiceName ?? tv('pickVoice')}</span>
            <ChevronDown className="size-3 shrink-0" aria-hidden />
          </button>
        ) : null}
      </div>

      {tempVoice ? (
        <TempVoiceNote
          voiceName={tempVoice.name}
          personaName={voice.characterCardId ? voice.personaName : null}
          binding={bindingTemp}
          onBind={() => void bindTempVoice()}
          onRevert={() => setTempVoice(null)}
        />
      ) : null}

      {noPersona ? (
        <div className="grid flex-1 place-items-center">
          {noCharacters ? (
            <EmptyState
              title={t('noCharacterTitle')}
              description={t('noCharacterBody')}
              action={
                <Button asChild>
                  <Link href={ROUTES.VOICES}>{t('goVoiceLibrary')}</Link>
                </Button>
              }
            />
          ) : (
            <EmptyState
              title={t('noPersonaTitle')}
              description={t('noPersonaBody')}
              action={
                <StudioOperatorAvatarSwitcher>
                  <Button>{t('switchPersona')}</Button>
                </StudioOperatorAvatarSwitcher>
              }
            />
          )}
        </div>
      ) : (
        <>
          <div
            ref={listRef}
            data-testid="voice-bench-lines"
            // 手机 S1：直接浮在暖石底上，每条台词自己是独立纯白卡片，不再外包一层大白框套娃。
            className="scrollbar-none flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto max-lg:min-w-0 lg:mb-4"
          >
            {bench.loading ? (
              <div className="grid flex-1 place-items-center">
                <Spinner size="md" />
              </div>
            ) : bench.error && !bench.data ? (
              <div className="grid flex-1 place-items-center">
                <EmptyState
                  tone="error"
                  title={t('loadFailed')}
                  action={
                    <Button onClick={() => void bench.refresh()}>
                      {t('retry')}
                    </Button>
                  }
                />
              </div>
            ) : lines.length === 0 && bench.pending.length === 0 ? (
              // 起手屏（共用一份）：点例子只把台词放进输入框，⛔ 直接念、⛔ 抢焦点。
              <StudioStarterState
                title={t('starterTitle')}
                description={t('starterDescription')}
                examples={VOICE_STARTER_EXAMPLE_IDS.map((id) => ({
                  id,
                  text: t(`starterExamples.${id}`),
                }))}
                onPickExample={setDraft}
              />
            ) : null}
            {lines.map((line) => (
              <BenchLineRow
                key={line.id}
                line={line}
                avatarUrl={persona.avatarUrl}
                name={voice.personaName}
                playing={playingId === line.id}
                onEdit={() => fillDraft(line.text)}
              />
            ))}
            {bench.pending.map((item) => (
              <PendingRow
                key={item.key}
                item={item}
                avatarUrl={persona.avatarUrl}
                name={voice.personaName}
                playing={playingId === item.key}
                onRetry={() => bench.retry(item.key)}
                onPickVoice={() =>
                  setDialog({ kind: 'voice', retryKey: item.key })
                }
                onSetupKey={() =>
                  setDialog({ kind: 'key', retryKey: item.key })
                }
              />
            ))}
          </div>

          <form
            ref={composerRef}
            data-testid="voice-bench-composer"
            onSubmit={(event) => {
              event.preventDefault()
              submit()
            }}
            // 外框与其它台同一份（ui-spec §9「输入框」）：手机是图片台手机输入卡那一副，≥768 换回桌面那副；
            // `pb-2` 只在手机生效（桌面被 `lg:p-4.5` 盖掉）。
            className={cn(
              'relative flex shrink-0 flex-col gap-2.5 pb-2',
              STUDIO_COMPOSER_CARD_RESPONSIVE_CLASS,
            )}
          >
            {arrival ? (
              <StudioTemplateUndoToast
                key={arrival.id}
                name={arrival.name}
                message={arrival.message}
                onUndo={undoArrival}
                onDismiss={() => setArrival(null)}
              />
            ) : null}
            <Textarea
              bare
              ref={inputRef}
              value={draft}
              readOnly={rewriting}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (
                  event.key === 'Enter' &&
                  !event.shiftKey &&
                  !event.nativeEvent.isComposing
                ) {
                  event.preventDefault()
                  submit()
                }
              }}
              aria-label={t('placeholder')}
              placeholder={t('placeholder')}
              className="max-h-40 min-h-14 resize-none leading-reading md:text-md"
            />
            <div className="flex min-w-0 items-center gap-2">
              <StudioMobileChipRow className="scrollbar-none -my-1 flex-1 gap-1 py-1 pr-1 lg:gap-1.5">
                <CueMenu
                  picked={voiceCueIdsIn(draft)}
                  onPick={insertCue}
                  composerRef={composerRef}
                />
                <ChipMenu
                  label={tv(
                    `models.${MODEL_LABEL_KEYS[STUDIO_OPERATOR_VOICE.modelIds.indexOf(modelId)] ?? 'free'}`,
                  )}
                  value={modelId}
                  onChange={(next) =>
                    setModel(next as StudioOperatorVoiceModelId)
                  }
                  options={STUDIO_OPERATOR_VOICE.modelIds.map((id, index) => ({
                    id,
                    label: tv(`models.${MODEL_LABEL_KEYS[index]}`),
                  }))}
                />
                <ChipMenu
                  testId="voice-bench-speed"
                  label={
                    speed === TTS_SPEED_RANGE.default
                      ? t('speed')
                      : `${t('speed')} ${speedLabel(speed)}`
                  }
                  value={String(speed)}
                  onChange={(next) => setSpeed(Number(next))}
                  options={TTS_SPEED_STEPS.map((step) => ({
                    id: String(step),
                    label: speedLabel(step),
                  }))}
                />
                <span className="hidden flex-1 lg:block" />
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  disabled={!draft.trim() || rewriting}
                  onClick={() => void rewrite()}
                  data-testid="voice-bench-rewrite"
                  className="touch-target-y shrink-0 max-lg:border-0 max-lg:bg-muted max-lg:px-2.5 max-lg:shadow-none"
                >
                  {rewriting ? <Spinner size="sm" /> : <Sparkles aria-hidden />}
                  {t('rewrite')}
                </Button>
              </StudioMobileChipRow>
              {/* 和对话输入框同一颗发送键（用户 10-27「换成通用的」），手机端恒钉在最右不挤出屏。 */}
              <IconTooltip label={t('speak')}>
                <Button
                  type="submit"
                  size="icon"
                  disabled={!draft.trim() || rewriting}
                  aria-label={t('speak')}
                  data-testid="voice-bench-speak"
                  className="lg:size-8"
                >
                  <ArrowUp aria-hidden />
                </Button>
              </IconTooltip>
            </div>
          </form>
        </>
      )}

      <VoicePickerDialog
        open={dialog?.kind === 'voice'}
        onOpenChange={(next) => {
          if (!next) setDialog(null)
        }}
        currentId={tempVoice?.id ?? voice.voiceCardId}
        onPick={(card) => {
          const retryKey = dialog?.retryKey
          void voice.bind(card).then((bound) => {
            if (!bound) return
            // 挑了就是绑到角色上的那副：临时那副让位。
            setTempVoice(null)
            if (retryKey) bench.retry(retryKey)
          })
        }}
      />
      {dialog?.kind === 'key' ? (
        <QuickSetupDialog
          open
          onOpenChange={(next) => {
            if (!next) setDialog(null)
          }}
          modelId={modelId}
          modelLabel={tv('provider')}
          adapterType={AI_ADAPTER_TYPES.FISH_AUDIO}
          optionId={`workspace:${modelId}`}
          selectStudioModel={false}
          onVerified={() => {
            const retryKey = dialog.retryKey
            setDialog(null)
            if (retryKey) bench.retry(retryKey)
          }}
        />
      ) : null}
      {/* 手机（<768）右上头像：配音台没有可改的表单，挂首页那张脸（没台规则），桌面由外壳那一栏挂。 */}
      <StudioOperatorBenchDock benchless />
    </div>
  )
}

/**
 * 临时音色那一行（顶上 chip 下面）：这次用哪副嗓子念、它不是角色卡上绑的那副；
 * 两个动作：「绑到「角色」」（走 `usePersonaVoice().bind`，这才改卡）· 「换回原来的」（丢掉临时那副）。
 * 默认助手（没有角色）只能换回，⛔ 绑。
 */
function TempVoiceNote({
  voiceName,
  personaName,
  binding,
  onBind,
  onRevert,
}: {
  voiceName: string
  personaName: string | null
  binding: boolean
  onBind(): void
  onRevert(): void
}) {
  const t = useTranslations('VoiceBench')
  return (
    <div
      data-testid="voice-bench-temp-voice"
      role="status"
      // 头像飞到台左上角时和顶上那一行同一拍让位（左缘对齐）；`querySelector` 取的落点仍是顶上那一行（它在前）。
      data-bench-header
      {...studioShellPullAnchorProps('start')}
      className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 text-2sm text-muted-foreground"
    >
      <span className="min-w-0">
        {personaName
          ? t('tempVoiceNote', { voice: voiceName, persona: personaName })
          : t('tempVoiceNoteNoPersona', { voice: voiceName })}
      </span>
      <span className="flex items-center gap-1">
        {personaName ? (
          <Button
            type="button"
            size="xs"
            variant="secondary"
            disabled={binding}
            onClick={onBind}
          >
            {binding ? <Spinner size="sm" /> : null}
            {t('tempVoiceBind', { persona: personaName })}
          </Button>
        ) : null}
        <Button
          type="button"
          size="xs"
          variant="ghost"
          disabled={binding}
          onClick={onRevert}
        >
          {t('tempVoiceRevert')}
        </Button>
      </span>
    </div>
  )
}

/**
 * 「语气」药丸（用户 10-27：情绪要齐）：点开按 情绪 · 更多情绪 · 语气 · 音效 · 停顿 分组，一组一排小药丸；
 * 点一个就插进台词、菜单收起。词表照 Fish 官方（`VOICE_CUE_GROUPS`）。
 * 药丸上显示台词里已经写了的语气（`picked`，从字里读出来的，11-17 真机「选了开心按钮还写着语气」）。
 */
function CueMenu({
  picked,
  onPick,
  composerRef,
}: {
  picked: readonly string[]
  onPick(tag: string): void
  composerRef: RefObject<HTMLFormElement | null>
}) {
  const t = useTranslations('VoiceBench')
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  // 语气要插进正在写的那句：浮层与药丸左缘对齐、停在整张输入卡上面，⛔ 贴着药丸把字盖住。
  const anchorRef = useRef({
    getBoundingClientRect: () => {
      const pill = triggerRef.current?.getBoundingClientRect() ?? new DOMRect()
      const card = composerRef.current?.getBoundingClientRect() ?? pill
      return new DOMRect(pill.left, card.top, pill.width, card.height)
    },
  })
  const label = picked.length
    ? picked.map((id) => t(`cues.${id}`)).join(' · ')
    : t('cue')
  return (
    <ResponsivePopover open={open} onOpenChange={setOpen}>
      <ResponsivePopoverAnchor virtualRef={anchorRef} />
      <ResponsivePopoverTrigger asChild>
        <button
          ref={triggerRef}
          type="button"
          data-testid="voice-bench-cues"
          data-picked={picked.length ? picked.join(' ') : undefined}
          aria-label={picked.length ? `${t('cue')} · ${label}` : undefined}
          className={cn(
            studioOutlineChipClass,
            'max-w-48 shrink-0 data-[state=open]:bg-fill-strong data-[state=open]:text-foreground',
            picked.length ? 'text-foreground' : null,
          )}
        >
          <span className="truncate">{label}</span>
          <ChevronDown className="size-3 shrink-0" aria-hidden />
        </button>
      </ResponsivePopoverTrigger>
      <ResponsivePopoverContent
        label={t('cue')}
        align="start"
        side="top"
        sideOffset={8}
        // 点完药丸焦点回到输入框，⛔ 被浮层抢走。
        onCloseAutoFocus={(event) => event.preventDefault()}
        className="flex max-h-(--radix-popover-content-available-height) w-96 max-w-(--radix-popover-content-available-width) flex-col gap-3 overflow-y-auto p-3"
        mobileClassName="flex flex-col gap-3.5 px-4 pt-2"
      >
        {VOICE_CUE_GROUPS.map((group) => (
          <section key={group.id} className="flex flex-col gap-1.5">
            <h3 className="text-2xs text-muted-foreground">
              {t(`cueGroups.${group.id}`)}
            </h3>
            <div className="flex flex-wrap gap-1.5">
              {group.cues.map((cue) => (
                <button
                  key={cue.id}
                  type="button"
                  onClick={() => {
                    onPick(cue.tag)
                    setOpen(false)
                  }}
                  className={cn(
                    studioOutlineChipClass,
                    'px-3 text-foreground coarse:h-11 coarse:px-3.5',
                  )}
                >
                  {t(`cues.${cue.id}`)}
                </button>
              ))}
            </div>
          </section>
        ))}
      </ResponsivePopoverContent>
    </ResponsivePopover>
  )
}

/** `1.2` → `1.2×`（和画布音频节点的语速分段条同一种写法）。 */
const speedLabel = (step: number) => `${step.toFixed(1)}×`

/** 输入框底下的参数药丸（ui-spec ㉕）：点开一个单选菜单。 */
function ChipMenu({
  label,
  value,
  onChange,
  options,
  testId,
}: {
  label: string
  value: string
  onChange(next: string): void
  options: readonly { id: string; label: string }[]
  testId?: string
}) {
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          data-testid={testId}
          // 开着深一档（`studioOutlineChipOpenClass` 那一档）。
          className={cn(
            studioOutlineChipClass,
            'max-lg:px-2 data-[state=open]:bg-fill-strong data-[state=open]:text-foreground',
          )}
        >
          {label}
          <ChevronDown className="size-3" aria-hidden />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-36">
        <DropdownMenuRadioGroup value={value} onValueChange={onChange}>
          {options.map((option) => (
            <DropdownMenuRadioItem key={option.id} value={option.id}>
              {option.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function RowAvatar({ url, name }: { url: string | null; name: string }) {
  return (
    <span className="mt-0.5 size-8 shrink-0">
      <AvatarDisc url={url} name={name} />
    </span>
  )
}

function BenchLineRow({
  line,
  avatarUrl,
  name,
  playing,
  onEdit,
}: {
  line: VoiceBenchLine
  avatarUrl: string | null
  name: string
  playing: boolean
  onEdit(): void
}) {
  const t = useTranslations('VoiceBench')
  return (
    <div
      data-testid="voice-bench-line"
      data-playing={playing || undefined}
      className={cn(ROW_CLASS, playing && 'bg-card shadow-soft')}
    >
      <RowAvatar url={avatarUrl} name={name} />
      <LineText text={line.text} />
      <div className="mt-0.5 flex shrink-0 items-center gap-1.5">
        <Button
          type="button"
          variant="secondary"
          size="icon-sm"
          aria-label={playing ? t('stop') : t('play')}
          aria-pressed={playing}
          onClick={() =>
            playing ? stopOperatorVoice() : playOperatorVoice(line.id, line.url)
          }
        >
          {playing ? <Square weight="fill" /> : <Play weight="fill" />}
        </Button>
        <IconTooltip label={t('editLine')}>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={t('editLine')}
            onClick={onEdit}
          >
            <PencilLine />
          </Button>
        </IconTooltip>
      </div>
    </div>
  )
}

function PendingRow({
  item,
  avatarUrl,
  name,
  playing,
  onRetry,
  onPickVoice,
  onSetupKey,
}: {
  item: VoiceBenchPending
  avatarUrl: string | null
  name: string
  playing: boolean
  onRetry(): void
  onPickVoice(): void
  onSetupKey(): void
}) {
  const t = useTranslations('VoiceBench')
  const action = (label: string, onClick: () => void): ReactNode => (
    <Button size="sm" variant="secondary" onClick={onClick}>
      {label}
    </Button>
  )
  return (
    <div
      data-testid="voice-bench-pending"
      data-status={item.status}
      className={ROW_CLASS}
    >
      <RowAvatar url={avatarUrl} name={name} />
      <LineText text={item.text} muted />
      {item.status === 'pending' ? (
        <span className="flex items-center gap-1.5 text-2xs text-muted-foreground">
          <Spinner size="sm" />
          {t('pending')}
        </span>
      ) : item.status === 'unbound' ? (
        action(t('pickVoice'), onPickVoice)
      ) : item.status === 'needsKey' ? (
        action(t('setupKey'), onSetupKey)
      ) : item.status === 'unlisted' && item.url ? (
        // 念好了、已计费，只是素材库这回没读到它：能放，⛔ 无声消失（11-17）。
        <>
          <span className="shrink-0 text-2xs text-muted-foreground">
            {t('unlisted')}
          </span>
          {action(playing ? t('stop') : t('play'), () =>
            playing
              ? stopOperatorVoice()
              : playOperatorVoice(item.key, item.url!),
          )}
        </>
      ) : (
        action(t('failed'), onRetry)
      )}
    </div>
  )
}
