'use client'

import { memo, useCallback, useEffect, useState } from 'react'
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from 'cmdk'
import { ImageIcon, Film, Search, Cpu } from '@/components/icons'
import { useTranslations } from 'next-intl'

import { useApiKeysContext } from '@/contexts/api-keys-context'
import { useStudioForm } from '@/contexts/studio-context'
import { useImageModelOptions } from '@/hooks/use-image-model-options'
import { isMissingKeyModelOption } from '@/hooks/use-split-model-options'
import { useVideoModelOptions } from '@/hooks/use-video-model-options'
import { getTranslatedModelLabel } from '@/lib/model-options'
import { getProviderLabel } from '@/constants/providers'
import { ROUTES } from '@/constants/routes'
import {
  LORA_WORKBENCH_SEARCH_PARAM,
  LORA_WORKBENCH_SECTIONS,
} from '@/constants/lora'
import { useRouter } from '@/i18n/navigation'
import { DialogTitle } from '@/components/ui/dialog'
import { QuickSetupDialog } from '@/components/business/studio-shared/setup/QuickSetupDialog'

/**
 * StudioCommandPalette — Cmd+K command palette for quick actions.
 * Switch models, change modes, toggle panels, and search history.
 */
export const StudioCommandPalette = memo(function StudioCommandPalette() {
  const [open, setOpen] = useState(false)
  const router = useRouter()
  const { state, dispatch } = useStudioForm()
  const { modelOptions: imageModelOptions } = useImageModelOptions()
  const { modelOptions: videoModelOptions } = useVideoModelOptions(
    state.selectedOptionId ?? '',
  )
  const { hasLoaded: keysLoaded } = useApiKeysContext()
  const t = useTranslations('StudioCommandPalette')
  const tModels = useTranslations('Models')
  const modelOptions =
    state.outputType === 'video' ? videoModelOptions : imageModelOptions
  const [keySetupOption, setKeySetupOption] = useState<
    (typeof modelOptions)[number] | null
  >(null)

  // Listen for Cmd+K / Ctrl+K
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing) return
      if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
        e.preventDefault()
        setOpen((v) => !v)
      }
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [])

  /**
   * 没配 key 的模型先不选中：就地弹 QuickSetupDialog，验证通过才选上（硬规则 8，
   * owner 2026-10-07：一律就地弹窗，⛔ 跳 /settings/keys）。
   * key 名单还没回来时不知道缺不缺 —— 照常选（同选择器）。
   */
  const selectModel = useCallback(
    (option: (typeof modelOptions)[number]) => {
      setOpen(false)
      if (isMissingKeyModelOption(option, keysLoaded)) {
        setKeySetupOption(option)
        return
      }
      dispatch({ type: 'SET_OPTION_ID', payload: option.optionId })
    },
    [dispatch, keysLoaded],
  )

  const switchMode = useCallback(
    (mode: 'image' | 'video') => {
      dispatch({ type: 'SET_OUTPUT_TYPE', payload: mode })
      setOpen(false)
    },
    [dispatch],
  )

  return (
    <>
      <CommandDialog
        open={open}
        onOpenChange={setOpen}
        label={t('label')}
        className="studio-command-dialog"
      >
        {/* Radix Dialog requires a DialogTitle for screen readers; the
            visible UI already shows the input placeholder, so the title is
            visually hidden. */}
        <DialogTitle className="sr-only">{t('label')}</DialogTitle>
        <CommandInput placeholder={t('searchPlaceholder')} />
        <CommandList>
          <CommandEmpty>{t('empty')}</CommandEmpty>

          {/* Mode switching */}
          <CommandGroup heading={t('groups.mode')}>
            <CommandItem
              onSelect={() => switchMode('image')}
              className="studio-command-item"
            >
              <ImageIcon className="size-4 text-muted-foreground" />
              <span>{t('commands.imageMode')}</span>
              {state.outputType === 'image' && (
                <span className="ml-auto text-2xs text-primary">
                  {t('active')}
                </span>
              )}
            </CommandItem>
            <CommandItem
              onSelect={() => switchMode('video')}
              className="studio-command-item"
            >
              <Film className="size-4 text-muted-foreground" />
              <span>{t('commands.videoMode')}</span>
              {state.outputType === 'video' && (
                <span className="ml-auto text-2xs text-primary">
                  {t('active')}
                </span>
              )}
            </CommandItem>
          </CommandGroup>

          <CommandSeparator />

          {/* Models */}
          {modelOptions.length > 0 && (
            <CommandGroup heading={t('groups.models')}>
              {modelOptions.map((opt) => {
                const label = getTranslatedModelLabel(tModels, opt.modelId)
                const provider = getProviderLabel(opt.providerConfig)
                const isActive = opt.optionId === state.selectedOptionId
                return (
                  <CommandItem
                    key={opt.optionId}
                    value={`${label} ${opt.keyLabel ?? ''} ${provider}`}
                    onSelect={() => selectModel(opt)}
                    className="studio-command-item"
                  >
                    <Search className="size-4 text-muted-foreground" />
                    <span>{label}</span>
                    <span className="text-2xs text-muted-foreground">
                      {opt.keyLabel
                        ? `${opt.keyLabel} · ${provider}`
                        : provider}
                    </span>
                    {isActive && (
                      <span className="ml-auto text-2xs text-primary">
                        {t('active')}
                      </span>
                    )}
                  </CommandItem>
                )
              })}
            </CommandGroup>
          )}

          {/* 「面板」组已删（2026-08-23 切片 A）：组里唯一一项是「切换高级设置」，
              而那个面板整条退役了 —— 留着就是个空开关。 */}

          <CommandSeparator />

          {/* Tools */}
          <CommandGroup heading={t('groups.tools')}>
            <CommandItem
              onSelect={() => {
                setOpen(false)
                // 训练只有一个入口：训练页（owner 2026-11-11，⛔ 再开弹窗）
                router.push(
                  `${ROUTES.STUDIO_LORA}?${LORA_WORKBENCH_SEARCH_PARAM}=${LORA_WORKBENCH_SECTIONS.TRAIN}`,
                )
              }}
              className="studio-command-item"
            >
              <Cpu className="size-4 text-muted-foreground" />
              <span>{t('commands.trainLora')}</span>
            </CommandItem>
          </CommandGroup>
        </CommandList>
      </CommandDialog>

      {keySetupOption ? (
        <QuickSetupDialog
          open
          onOpenChange={(next) => {
            if (!next) setKeySetupOption(null)
          }}
          modelId={keySetupOption.modelId}
          modelLabel={getTranslatedModelLabel(tModels, keySetupOption.modelId)}
          adapterType={keySetupOption.adapterType}
          optionId={keySetupOption.optionId}
        />
      ) : null}
    </>
  )
})
