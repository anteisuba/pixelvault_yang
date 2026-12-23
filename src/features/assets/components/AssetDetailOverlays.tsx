'use client'

import { useTranslations } from 'next-intl'

import { AssetSelectorDialog } from '@/features/assets/components/AssetSelectorDialog'
import type { AssetDetailActions } from '@/features/assets/hooks/use-asset-detail-actions'
import type { GenerationRecord } from '@/types'
import { SaveGenerationTemplateDialog } from '@/components/business/save-template/SaveGenerationTemplateDialog'

/**
 * 一张素材详情的两层弹出：存成模板与音频封面挑图。就地查看器与 `/assets/<id>` 整页共用，
 * 状态都在 `useAssetDetailActions` 里（公开范围是「发布」键上的菜单，见 `AssetPublishMenu`）。
 */
export function AssetDetailOverlays({
  generation,
  actions,
}: {
  generation: GenerationRecord
  actions: AssetDetailActions
}) {
  const t = useTranslations('AssetsPage')
  const {
    coverPickerOpen,
    setCoverPickerOpen,
    applyCover,
    recipeDialogOpen,
    setRecipeDialogOpen,
  } = actions

  return (
    <>
      <SaveGenerationTemplateDialog
        generation={generation}
        open={recipeDialogOpen}
        onOpenChange={setRecipeDialogOpen}
      />
      {generation.outputType === 'AUDIO' && (
        <AssetSelectorDialog
          open={coverPickerOpen}
          onOpenChange={setCoverPickerOpen}
          title={t('detailCoverDialogTitle')}
          description={t('detailCoverDialogDescription')}
          mediaType="image"
          onSelect={(image) => void applyCover(image.url)}
        />
      )}
    </>
  )
}
