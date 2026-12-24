'use client'

import {
  StudioOperatorNoProfileHint,
  type StudioOperatorEmptyStateProps,
} from '@/features/assistant/components/operator/StudioOperatorEmptyState'
import { OPERATOR_OPENING_ATTR } from '@/features/assistant/components/operator/StudioOperatorSeatMotion'

/**
 * 首页中间那一组里的默认那句（owner 2026-12-24）：居中一行大字（ui-spec §4 `display`）、
 * ⛔ 头像。上下留白归 `operator-seat-center`，这里只管字。
 */
export function StudioOperatorHomeLine({
  face,
  persona,
}: StudioOperatorEmptyStateProps) {
  return (
    <div
      data-testid="operator-empty"
      {...{ [OPERATOR_OPENING_ATTR]: '' }}
      className="flex w-full flex-col items-center px-2 text-center"
    >
      <p
        data-testid="operator-empty-line"
        className="text-balance text-3xl font-semibold text-foreground"
      >
        {face.emptyLine}
      </p>
      {persona?.character && !persona.character.hasProfile ? (
        <StudioOperatorNoProfileHint character={persona.character} />
      ) : null}
    </div>
  )
}
