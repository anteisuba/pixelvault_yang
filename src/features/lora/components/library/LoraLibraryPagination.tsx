'use client'

import { ChevronLeft, ChevronRight } from '@/components/icons'
import { useFormatter, useTranslations } from 'next-intl'

import { Button } from '@/components/ui/button'

import { formatLibraryTotal } from './lora-library-filter-labels'

interface LoraLibraryPaginationProps {
  page: number
  total: number | null
  /** 总数是封顶数（Civitai 索引数到上限就停） */
  totalCapped?: boolean
  hasNextPage: boolean
  isBusy: boolean
  onPreviousPage: () => void
  onNextPage: () => void
}

// S1 统一外壳：civitai 的 CommunityPagination 和 HF 的 HuggingFacePagination
// 此前是两份几乎逐字相同的实现——收成一个，两个 tab 共用。
export function LoraLibraryPagination({
  page,
  total,
  totalCapped = false,
  hasNextPage,
  isBusy,
  onPreviousPage,
  onNextPage,
}: LoraLibraryPaginationProps) {
  const t = useTranslations('LoraWorkbench')
  const format = useFormatter()
  const pageStatus = total
    ? t('communityPageStatusKnown', {
        page,
        total: formatLibraryTotal(format, total, totalCapped),
      })
    : t('communityPageStatus', { page })

  return (
    <nav
      aria-label={pageStatus}
      className="flex w-full shrink-0 items-center justify-between gap-2"
    >
      <Button
        type="button"
        variant="secondary"
        size="sm"
        disabled={page <= 1 || isBusy}
        onClick={onPreviousPage}
      >
        <ChevronLeft aria-hidden />
        {t('communityPrevious')}
      </Button>

      <span
        className="min-w-0 truncate text-2sm text-muted-foreground"
        aria-live="polite"
      >
        {pageStatus}
      </span>

      <Button
        type="button"
        variant="secondary"
        size="sm"
        disabled={!hasNextPage || isBusy}
        onClick={onNextPage}
      >
        {t('communityNext')}
        <ChevronRight aria-hidden />
      </Button>
    </nav>
  )
}
