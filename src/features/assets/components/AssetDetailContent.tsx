'use client'

import { useState } from 'react'
import { useTranslations } from 'next-intl'

import { ArrowLeft } from '@/components/icons'
import { ROUTES } from '@/constants/routes'
import type { GenerationRecord, ProjectRecord } from '@/types'
import { AssetRecipe } from '@/features/assets/components/AssetRecipe'
import {
  ViewerMedia,
  viewerRatioOf,
} from '@/components/business/viewer/ViewerMedia'
import { Button } from '@/components/ui/button'
import { getAudioPreviewCandidates } from '@/features/assets/audio-preview'
import { Link, useRouter } from '@/i18n/navigation'
import { createProjectAPI } from '@/lib/api-client'
import { cn } from '@/lib/utils'

/** 大图上下让出的高（顶栏那一行 + 上下留白），整张在一屏里看得全。 */
const STAGE_CHROME_HEIGHT = '9rem'

/**
 * `/assets/<id>` 整页：左边大图、右边 340 的配方，与就地查看器同一套零件
 *（手机上下排）。只有本人打得开；要给别人看走配方里「⋯ → 复制链接」的公开地址。
 */
export function AssetDetailContent({
  generation: initialGeneration,
  folders,
}: {
  generation: GenerationRecord
  /** 这个用户的文件夹（「加入文件夹」面板列的就是它们）。 */
  folders: ProjectRecord[]
}) {
  const t = useTranslations('AssetsPage')
  const router = useRouter()
  const [generation, setGeneration] = useState(initialGeneration)
  /** 面板里「新建文件夹并放进去」建出来的。 */
  const [createdFolders, setCreatedFolders] = useState<ProjectRecord[]>([])
  const ratio = viewerRatioOf(generation)

  const createFolder = async (name: string) => {
    const response = await createProjectAPI({ name, parentId: null })
    if (!response.success || !response.data) return null
    const created = response.data
    setCreatedFolders((current) => [...current, created])
    return created
  }

  return (
    <div className="mx-auto w-full max-w-7xl py-4 md:px-5.5">
      <Button asChild variant="ghost" size="sm" className="max-md:ml-2">
        <Link href={ROUTES.ASSETS}>
          <ArrowLeft aria-hidden />
          {t('detailBackToAssets')}
        </Link>
      </Button>

      <div className="mt-4 flex flex-col gap-7 md:flex-row md:items-start">
        <div className="min-w-0 flex-1">
          <div
            className={cn(
              'relative mx-auto overflow-hidden md:rounded-12',
              generation.outputType === 'VIDEO' ? 'bg-foreground' : 'bg-muted',
            )}
            style={{
              aspectRatio: ratio,
              maxWidth: `calc((var(--screen-h, 100svh) - ${STAGE_CHROME_HEIGHT}) * ${ratio})`,
            }}
          >
            <ViewerMedia
              generation={generation}
              audioCoverUrl={
                generation.outputType === 'AUDIO'
                  ? getAudioPreviewCandidates(generation)[0]
                  : undefined
              }
            />
          </div>
        </div>

        <aside className="flex w-full shrink-0 flex-col gap-3.5 md:w-85">
          <h1 className="px-5 text-md font-semibold text-foreground">
            {t('viewer.title')}
          </h1>
          <AssetRecipe
            generation={generation}
            folders={[...folders, ...createdFolders]}
            onCreateFolder={createFolder}
            onLeave={(reason) => {
              // 做同款本来就换了路由；删掉之后退回素材库。
              if (reason === 'delete') router.push(ROUTES.ASSETS)
            }}
            onUpdated={(_id, patch) =>
              setGeneration((current) => ({ ...current, ...patch }))
            }
          />
        </aside>
      </div>
    </div>
  )
}
