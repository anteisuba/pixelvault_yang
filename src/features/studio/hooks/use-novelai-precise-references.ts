'use client'

import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { useTranslations } from 'next-intl'
import { toast } from 'sonner'

import { getModelById } from '@/constants/models'
import {
  NOVELAI_MAX_PRECISE_REFERENCES,
  getNovelAiPreciseReferenceAnlasCost,
  getNovelAiPreciseReferenceContract,
} from '@/constants/novelai'
import { CLIENT_UPLOAD_MAX_BYTES } from '@/constants/uploads'
import { useStudioForm } from '@/contexts/studio-context'
import { useStudioCharacterOutlet } from '@/features/studio/hooks/use-studio-character-outlet'
import { useStudioRunModels } from '@/hooks/use-studio-run-models'
import { uploadImageFileAPI } from '@/lib/api-client'
import { getApiErrorMessage } from '@/lib/api-error-message'
import { prepareImageUpload } from '@/lib/prepare-image-upload'
import { gateNonRasterInput } from '@/lib/svg-to-png-request'
import type { AdvancedParams } from '@/types'
import type { NovelAiPreciseReference } from '@/types/novelai'

function createPreciseRefId(): string {
  if (
    typeof crypto !== 'undefined' &&
    typeof crypto.randomUUID === 'function'
  ) {
    return crypto.randomUUID()
  }
  return `pref-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
}

/** 一张精确参考的身份：旧数据没有 id，用地址。 */
export const preciseReferenceKey = (ref: NovelAiPreciseReference): string =>
  ref.id ?? ref.url

/**
 * NovelAI 精确参考的那一份状态（住在 `advancedParams.novelAi`）与加 / 改 / 去的动作。
 * 「＋」菜单里的挑图页与输入卡里的那几行共用同一份 —— 由 `StudioTagsComposer` 调一次往下传，
 * ⛔ 两处各调（上传中、哪一行展开着会各记各的）。
 *
 * 类型枚举、强度上限、保真度、张数上限都按当前模型的契约来；`contract` 为 null = 这个模型不收。
 */
export function useNovelAiPreciseReferences() {
  const tImageUpload = useTranslations('ImageUpload')
  const tErrors = useTranslations('Errors')
  const { state, dispatch } = useStudioForm()
  const { runModels } = useStudioRunModels()
  const characterOutlet = useStudioCharacterOutlet()
  const [openKey, setOpenKey] = useState<string | null>(null)
  const [uploadingCount, setUploadingCount] = useState(0)

  const primaryModel = runModels[0]
  const contract = getNovelAiPreciseReferenceContract(
    primaryModel
      ? getModelById(primaryModel.modelId)?.externalModelId
      : undefined,
  )

  const refs: readonly NovelAiPreciseReference[] =
    state.advancedParams.novelAi?.preciseReferences ?? []
  const cardCount = characterOutlet.novelAiPreciseReferenceCount
  const count = refs.length + cardCount
  const max = contract?.maxCount ?? NOVELAI_MAX_PRECISE_REFERENCES
  const remaining = Math.max(0, max - count)
  const isFull = remaining === 0
  const hasInpaintConflict =
    typeof state.advancedParams.inpaintMask === 'string' &&
    count > 0 &&
    contract?.canCombineWithInpaint === false

  // 上传要好几秒：传完那一刻按**当时**的参数写回（`SET_ADVANCED_PARAMS` 是整体替换），
  // ⛔ 用开始上传时那一份会把这几秒里改的别的参数一起退回去。
  const paramsRef = useRef(state.advancedParams)
  useLayoutEffect(() => {
    paramsRef.current = state.advancedParams
  }, [state.advancedParams])

  const updateRefs = useCallback(
    (
      updater: (
        prev: readonly NovelAiPreciseReference[],
      ) => readonly NovelAiPreciseReference[],
    ) => {
      const params = paramsRef.current
      const next = [...updater(params.novelAi?.preciseReferences ?? [])].slice(
        0,
        NOVELAI_MAX_PRECISE_REFERENCES,
      )
      const nextParams: AdvancedParams = {
        ...params,
        novelAi:
          next.length > 0
            ? { ...params.novelAi, preciseReferences: next }
            : undefined,
      }
      if (!nextParams.novelAi) delete nextParams.novelAi
      dispatch({ type: 'SET_ADVANCED_PARAMS', payload: nextParams })
    },
    [dispatch],
  )

  const attachUrls = useCallback(
    (usable: readonly string[]) => {
      if (!contract || usable.length === 0) return
      let added: string | null = null
      updateRefs((prev) => {
        const next = [...prev]
        for (const url of usable) {
          if (next.length + cardCount >= max) break
          if (next.some((item) => item.url === url)) continue
          const id = createPreciseRefId()
          next.push({
            id,
            url,
            kind: 'character&style',
            strength: contract.strength.default,
            fidelity: contract.fidelity?.default ?? 1,
            preferSameOutfit: true,
            source: { type: 'user' },
          })
          added = id
        }
        return next
      })
      if (added) setOpenKey(added)
    },
    [cardCount, contract, max, updateRefs],
  )

  const addUrls = useCallback(
    (urls: readonly string[]) => {
      if (!contract) return
      // 矢量图先问要不要转成 PNG，转好了再挂。
      attachUrls(
        urls.filter(
          (url) =>
            url && !gateNonRasterInput({ url }, (png) => attachUrls([png.url])),
        ),
      )
    },
    [attachUrls, contract],
  )

  const uploadOne = useCallback(
    async (file: File) => {
      try {
        const maxMb = String(CLIENT_UPLOAD_MAX_BYTES / 1024 / 1024)
        const prepared = await prepareImageUpload(file, {
          maxBytes: CLIENT_UPLOAD_MAX_BYTES,
          messages: {
            compressing: tImageUpload('compressing'),
            compressed: ({ from, to }) =>
              tImageUpload('compressed', { from, to }),
            gifTooLarge: tImageUpload('gifTooLarge', { maxMb }),
            tooLarge: tImageUpload('tooLarge', { maxMb }),
          },
        })
        if (!prepared) return
        const response = await uploadImageFileAPI(prepared)
        if (response.success && response.data?.generation.url) {
          addUrls([response.data.generation.url])
        } else {
          toast.error(
            getApiErrorMessage(tErrors, response, tImageUpload('uploadFailed')),
          )
        }
      } catch {
        toast.error(tImageUpload('uploadFailed'))
      }
    },
    [addUrls, tErrors, tImageUpload],
  )

  /** 一张一张传，顺序跟着选的走；放不下的那几张不传、说一声（还在路上的也占名额）。 */
  const addFiles = useCallback(
    async (files: readonly File[]) => {
      const pictures = files.filter((file) => file.type.startsWith('image/'))
      const accepted = pictures.slice(
        0,
        Math.max(0, remaining - uploadingCount),
      )
      if (accepted.length < pictures.length)
        toast.error(tImageUpload('limitReached', { max }))
      if (accepted.length === 0) return
      setUploadingCount((current) => current + accepted.length)
      for (const file of accepted) {
        await uploadOne(file)
        setUploadingCount((current) => current - 1)
      }
    },
    [max, remaining, tImageUpload, uploadOne, uploadingCount],
  )

  const update = (
    key: string,
    patch: Partial<Omit<NovelAiPreciseReference, 'id' | 'url'>>,
  ) =>
    updateRefs((prev) =>
      prev.map((item) =>
        preciseReferenceKey(item) === key ? { ...item, ...patch } : item,
      ),
    )

  const remove = (key: string) => {
    updateRefs((prev) =>
      prev.filter((item) => preciseReferenceKey(item) !== key),
    )
    setOpenKey((current) => (current === key ? null : current))
  }

  return {
    contract,
    refs,
    count,
    max,
    remaining,
    isFull,
    /** V5：画了遮罩就用不上精确参考，这一次会忽略它们（也不收那份钱）。 */
    hasInpaintConflict,
    anlasCost:
      contract && !hasInpaintConflict
        ? getNovelAiPreciseReferenceAnlasCost(count)
        : 0,
    /** 还有几张在路上。 */
    uploadingCount,
    /** 哪一张展开着调（刚加进来的那张自动展开）。 */
    openKey,
    setOpenKey,
    addUrls,
    addFiles,
    update,
    remove,
  }
}

export type NovelAiPreciseReferencesState = ReturnType<
  typeof useNovelAiPreciseReferences
>
