'use client'

import type { ComponentProps } from 'react'

import { RouteErrorState } from '@/components/business/RouteErrorState'
import { StudioLibraryOverlay } from '@/components/business/studio/shell/StudioLibraryOverlay'
import { usePathname } from '@/i18n/navigation'
import { shellOverlayFromPath } from '@/lib/studio-shell-route'

/**
 * 库（或我的主页）没打开：错误留在库这一层，外壳、对话和底下的台都不动。
 * ⚠ 必须包 `StudioLibraryOverlay`：外壳只画叠层落点上的库，直接画在 `children` 里看不见。
 */
export function LibraryRouteErrorState(
  props: ComponentProps<typeof RouteErrorState>,
) {
  const overlay = shellOverlayFromPath(usePathname())
  if (!overlay) return <RouteErrorState {...props} />
  return (
    <StudioLibraryOverlay category={overlay}>
      <RouteErrorState {...props} />
    </StudioLibraryOverlay>
  )
}
