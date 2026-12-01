import { describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))

import { isCraftOnlyMemoryText } from '@/constants/assistant-memory'
import type { AssistantMemory } from '@/types/assistant-memory'

import {
  memoryVectorNamespace,
  selectThreeTierMemories,
} from './assistant-memory-vector.service'

function mem(
  id: string,
  extra: Partial<AssistantMemory> = {},
): AssistantMemory {
  return {
    id,
    scope: 'global',
    kind: 'fact',
    source: 'assistant',
    text: `memory ${id}`,
    projectId: null,
    projectName: null,
    characterCardId: null,
    characterName: null,
    pinned: false,
    expiresAt: null,
    dormant: false,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...extra,
  }
}

describe('assistant-memory-vector pure helpers', () => {
  it('routes character memories to card-<id> and global/project memories to user-<id>', () => {
    expect(memoryVectorNamespace('u-1', null)).toBe('user-u-1')
    expect(memoryVectorNamespace('u-1', 'c-9')).toBe('card-c-9')
  })

  it('detects craft-only aesthetic and procedural prefixes across zh/en/ja', () => {
    expect(isCraftOnlyMemoryText('审美：偏好柔和逆光')).toBe(true)
    expect(isCraftOnlyMemoryText('经验：改发色时同时降参考图强度')).toBe(true)
    expect(isCraftOnlyMemoryText('Taste: low saturation film look')).toBe(true)
    expect(isCraftOnlyMemoryText('Lesson: lower denoise on portrait')).toBe(
      true,
    )
    expect(isCraftOnlyMemoryText('好み：淡い水彩タッチ')).toBe(true)
    expect(isCraftOnlyMemoryText('教訓：参照強度を下げると安定')).toBe(true)
    expect(isCraftOnlyMemoryText('养了一只叫土豆的橘猫')).toBe(false)
  })

  it('merges pinned + semantic + recent with dedupe and fills unused quota from recent', () => {
    const pinned = [mem('p1', { pinned: true }), mem('p2', { pinned: true })]
    const semantic = [
      mem('p1', { pinned: true }),
      mem('s1'),
      mem('s2'),
      mem('s3'),
    ]
    const recent = [
      mem('r1'),
      mem('s2'),
      mem('r2'),
      mem('r3'),
      mem('r4'),
      mem('r5'),
    ]

    const picked = selectThreeTierMemories({
      pinned,
      semantic,
      recent,
      limit: 8,
      pinnedQuota: 4,
      semanticQuota: 4,
    })

    // p1, p2 (pinned) -> s1, s2, s3 (semantic, p1 deduped) -> r1, r2, r3 (recent fills to 8)
    expect(picked.map((m) => m.id)).toEqual([
      'p1',
      'p2',
      's1',
      's2',
      's3',
      'r1',
      'r2',
      'r3',
    ])
  })

  it('gracefully falls back to full recent list when semantic returns empty', () => {
    const recent = [mem('r1'), mem('r2'), mem('r3'), mem('r4')]
    const picked = selectThreeTierMemories({
      pinned: [],
      semantic: [],
      recent,
      limit: 4,
    })
    expect(picked.map((m) => m.id)).toEqual(['r1', 'r2', 'r3', 'r4'])
  })
})
