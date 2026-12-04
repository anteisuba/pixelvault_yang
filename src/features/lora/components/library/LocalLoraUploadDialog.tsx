'use client'

import { useCallback, useId, useRef, useState } from 'react'
import { useTranslations } from 'next-intl'
import { toast } from 'sonner'

import { CheckCircle2, FileUp, Upload } from '@/components/icons'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { LiquidSegmented } from '@/components/ui/liquid-segmented'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { LORA_TOAST_DURATION_MS, LORA_WEIGHT_MAX_BYTES } from '@/constants/lora'
import {
  inspectLocalSafetensorsFile,
  type ParsedSafetensorsMetadata,
} from '@/features/lora/lib/safetensors-metadata'
import { useErrorText } from '@/hooks/use-error-text'
import { uploadLocalLoraWeightAPI } from '@/lib/api-client/lora-assets'
import { cn } from '@/lib/utils'
import type { LoraAssetRecord, LoraAssetType } from '@/types'

const LOCAL_LORA_BASE_MODEL_OPTIONS = [
  { value: 'Anima', labelKey: 'anima' },
  { value: 'Illustrious', labelKey: 'illustrious' },
  { value: 'Pony', labelKey: 'pony' },
  { value: 'SDXL 1.0', labelKey: 'sdxl' },
  { value: 'Z-Image', labelKey: 'zImage' },
  { value: 'Krea 2', labelKey: 'krea2' },
  { value: 'MOSS Image', labelKey: 'mossImage' },
  { value: 'MiniMax H3', labelKey: 'minimaxH3' },
  { value: 'Qwen', labelKey: 'qwen' },
  { value: 'Flux.1 D', labelKey: 'flux' },
  { value: 'SD 1.5', labelKey: 'sd15' },
] as const

const DEFAULT_BASE_MODEL = 'Anima'

function formatFileSize(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

interface LocalLoraUploadDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  onUploaded: (asset: LoraAssetRecord) => void
  onMountNow?: (asset: LoraAssetRecord) => void
}

/**
 * 本地 `.safetensors` LoRA 直传弹窗：
 *   1. 选文件瞬间在浏览器端只读前几 KB SafeTensors 头，自动填名称 / 底模 / 触发词并前置拦截坏文件；
 *   2. 点确认后浏览器直传 R2（真实上传进度），服务端按 Range 校验头并落入「自训」库；
 *   3. 上传完毕即可在 Modal Runner 直接挂载出图。
 */
export function LocalLoraUploadDialog({
  open,
  onOpenChange,
  onUploaded,
  onMountNow,
}: LocalLoraUploadDialogProps) {
  const t = useTranslations('LoraWorkbench')
  const tu = useTranslations('LoraWorkbench.localUpload')
  const errText = useErrorText()
  const fileInputRef = useRef<HTMLInputElement>(null)
  const nameId = useId()
  const triggerId = useId()

  const [file, setFile] = useState<File | null>(null)
  const [parsed, setParsed] = useState<ParsedSafetensorsMetadata | null>(null)
  const [inspectError, setInspectError] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [baseModel, setBaseModel] = useState<string>(DEFAULT_BASE_MODEL)
  const [triggerWord, setTriggerWord] = useState('')
  const [loraType, setLoraType] = useState<LoraAssetType>('subject')
  const [dragging, setDragging] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [progress, setProgress] = useState(0)
  const [submitError, setSubmitError] = useState<string | null>(null)

  const reset = useCallback(() => {
    setFile(null)
    setParsed(null)
    setInspectError(null)
    setName('')
    setBaseModel(DEFAULT_BASE_MODEL)
    setTriggerWord('')
    setLoraType('subject')
    setDragging(false)
    setUploading(false)
    setProgress(0)
    setSubmitError(null)
    if (fileInputRef.current) fileInputRef.current.value = ''
  }, [])

  const handleOpenChange = useCallback(
    (next: boolean) => {
      if (uploading) return
      if (!next) reset()
      onOpenChange(next)
    },
    [onOpenChange, reset, uploading],
  )

  const handleSelectFile = useCallback(
    async (picked: File | null) => {
      setSubmitError(null)
      setInspectError(null)
      setParsed(null)
      if (!picked) {
        setFile(null)
        return
      }
      if (!picked.name.toLowerCase().endsWith('.safetensors')) {
        setFile(null)
        setInspectError(tu('errorOnlySafetensors'))
        return
      }
      if (picked.size <= 0 || picked.size > LORA_WEIGHT_MAX_BYTES) {
        setFile(null)
        setInspectError(tu('errorTooLarge'))
        return
      }

      try {
        const meta = await inspectLocalSafetensorsFile(picked)
        setFile(picked)
        setParsed(meta)
        setName(
          meta.suggestedName ?? picked.name.replace(/\.safetensors$/i, ''),
        )
        if (meta.suggestedBaseModel) {
          const matched = LOCAL_LORA_BASE_MODEL_OPTIONS.find(
            (opt) => opt.value === meta.suggestedBaseModel,
          )
          if (matched) setBaseModel(matched.value)
        }
        setTriggerWord(meta.suggestedTriggerWord ?? '')
      } catch {
        setFile(null)
        setInspectError(tu('errorInvalidSafetensors'))
      }
    },
    [tu],
  )

  const handleSubmit = useCallback(
    async (event: React.FormEvent) => {
      event.preventDefault()
      if (!file || !name.trim() || uploading) return
      setUploading(true)
      setProgress(0)
      setSubmitError(null)

      const result = await uploadLocalLoraWeightAPI({
        file,
        name: name.trim(),
        baseModelFamily: baseModel,
        triggerWord: triggerWord.trim(),
        type: loraType,
        onProgress: setProgress,
      })

      setUploading(false)
      if (!result.success || !result.data) {
        setSubmitError(errText.api(result, tu('errorUploadFailed')))
        return
      }

      const asset = result.data
      onUploaded(asset)
      toast.success(tu('successToast', { name: asset.name }), {
        duration: LORA_TOAST_DURATION_MS,
        ...(onMountNow
          ? {
              action: {
                label: tu('mountNow'),
                onClick: () => onMountNow(asset),
              },
            }
          : {}),
      })
      reset()
      onOpenChange(false)
    },
    [
      baseModel,
      errText,
      file,
      loraType,
      name,
      onMountNow,
      onOpenChange,
      onUploaded,
      reset,
      triggerWord,
      tu,
      uploading,
    ],
  )

  const canSubmit =
    Boolean(file) && Boolean(parsed) && name.trim().length > 0 && !uploading

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{tu('dialogTitle')}</DialogTitle>
          <DialogDescription>{tu('dialogDescription')}</DialogDescription>
        </DialogHeader>

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
          <input
            ref={fileInputRef}
            type="file"
            accept=".safetensors"
            className="hidden"
            onChange={(event) => {
              const picked = event.target.files?.[0] ?? null
              void handleSelectFile(picked)
            }}
          />

          <button
            type="button"
            disabled={uploading}
            onClick={() => fileInputRef.current?.click()}
            onDragOver={(event) => {
              event.preventDefault()
              if (!uploading) setDragging(true)
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(event) => {
              event.preventDefault()
              setDragging(false)
              if (uploading) return
              const dropped = event.dataTransfer.files?.[0] ?? null
              void handleSelectFile(dropped)
            }}
            className={cn(
              'touch-target-y flex w-full flex-col items-center justify-center gap-2 rounded-xl border border-dashed px-4 py-6 text-center transition-colors',
              dragging
                ? 'border-foreground bg-muted/70'
                : 'border-input bg-muted/35 hover:border-foreground/40 hover:bg-muted/55',
              uploading && 'pointer-events-none opacity-60',
            )}
          >
            {file && parsed ? (
              <>
                <div className="flex items-center gap-2 text-sm font-medium text-foreground">
                  <FileUp className="size-4 shrink-0" aria-hidden />
                  <span className="max-w-72 truncate">{file.name}</span>
                </div>
                <div className="flex flex-wrap items-center justify-center gap-1.5 text-2xs text-muted-foreground">
                  <span className="inline-flex items-center gap-1 text-foreground/80">
                    <CheckCircle2 className="size-3.5" aria-hidden />
                    {formatFileSize(file.size)}
                  </span>
                  {parsed.networkDim ? (
                    <span>· rank {parsed.networkDim}</span>
                  ) : null}
                  <span>
                    · {tu('tensorCount', { count: parsed.tensorCount })}
                  </span>
                  {parsed.suggestedBaseModel ? (
                    <span>
                      ·{' '}
                      {tu('detectedBase', { base: parsed.suggestedBaseModel })}
                    </span>
                  ) : null}
                </div>
                <span className="text-2xs text-muted-foreground underline underline-offset-2">
                  {tu('changeFile')}
                </span>
              </>
            ) : (
              <>
                <span className="grid size-9 place-items-center rounded-full bg-background shadow-ring">
                  <Upload className="size-4 text-foreground" aria-hidden />
                </span>
                <span className="text-sm font-medium text-foreground">
                  {tu('dropzoneTitle')}
                </span>
                <span className="text-2xs text-muted-foreground">
                  {tu('dropzoneHint')}
                </span>
              </>
            )}
          </button>

          {inspectError ? (
            <p role="alert" className="text-xs text-status-risk">
              {inspectError}
            </p>
          ) : null}

          <div className="grid gap-3.5 sm:grid-cols-2">
            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor={nameId}>{tu('nameLabel')}</Label>
              <Input
                id={nameId}
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder={tu('namePlaceholder')}
                disabled={uploading}
                maxLength={200}
                required
              />
            </div>

            <div className="space-y-1.5">
              <Label>{tu('baseModelLabel')}</Label>
              <Select
                value={baseModel}
                onValueChange={setBaseModel}
                disabled={uploading}
              >
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {LOCAL_LORA_BASE_MODEL_OPTIONS.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {t(`familyLabel.${option.labelKey}`)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label>{tu('typeLabel')}</Label>
              <LiquidSegmented
                ariaLabel={tu('typeLabel')}
                value={loraType}
                onChange={(value) => setLoraType(value)}
                disabled={uploading}
                fill
                items={[
                  { value: 'subject' as const, label: tu('typeSubject') },
                  { value: 'style' as const, label: tu('typeStyle') },
                ]}
              />
            </div>

            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor={triggerId}>{tu('triggerLabel')}</Label>
              <Input
                id={triggerId}
                value={triggerWord}
                onChange={(event) => setTriggerWord(event.target.value)}
                placeholder={tu('triggerPlaceholder')}
                disabled={uploading}
                maxLength={500}
              />
            </div>
          </div>

          {uploading ? (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-2xs text-muted-foreground">
                <span>
                  {progress < 100
                    ? tu('uploadingStatus')
                    : tu('verifyingStatus')}
                </span>
                <span className="font-mono tabular-nums">{progress}%</span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                <div
                  className="h-full rounded-full bg-foreground transition-[width] duration-150"
                  style={{ width: `${progress}%` }}
                />
              </div>
            </div>
          ) : null}

          {submitError ? (
            <p role="alert" className="text-xs text-status-risk">
              {submitError}
            </p>
          ) : null}

          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              disabled={uploading}
              onClick={() => handleOpenChange(false)}
            >
              {tu('cancel')}
            </Button>
            <Button type="submit" disabled={!canSubmit}>
              {uploading ? tu('submitting') : tu('submit')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
