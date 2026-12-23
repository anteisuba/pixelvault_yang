import { describe, expect, it } from 'vitest'

import { NODE_STUDIO_WORKFLOW_STORAGE } from '@/constants/node-studio'
import type {
  NodeV4,
  NodeWorkflowProjectSummary,
  NodeWorkflowProjectV4,
  NodeWorkflowStateV4,
  NodeWorkflowStorageV4Snapshot,
} from '@/types/node-workflow'

import {
  mergeAdoptedProjects,
  pickProjectToOpen,
  resolveOpenedProject,
  type AdoptMergeInput,
} from './node-workflow-adopt-merge'

const OWNER = 'user_owner'

function stateWith(nodeIds: readonly string[]): NodeWorkflowStateV4 {
  const nodes: NodeV4[] = nodeIds.map((id) => ({
    id,
    position: { x: 0, y: 0 },
    data: {
      kind: 'text',
      subtype: 'script',
      name: id,
      status: 'idle',
      createdAt: '2026-09-10T00:00:00.000Z',
      body: '',
    },
  }))
  return { version: 4, nodes, edges: [] }
}

function project(
  id: string,
  updatedAt: string,
  nodeIds: readonly string[] = [],
): NodeWorkflowProjectV4 {
  return {
    id,
    name: id,
    createdAt: '2026-09-01T00:00:00.000Z',
    updatedAt,
    state: stateWith(nodeIds),
  }
}

function snapshot(
  currentProjectId: string,
  projects: readonly NodeWorkflowProjectV4[],
  ownerClerkId = OWNER,
): NodeWorkflowStorageV4Snapshot {
  return {
    version: NODE_STUDIO_WORKFLOW_STORAGE.version,
    ownerClerkId,
    currentProjectId,
    projects: [...projects],
  }
}

/** 服务端名单上的一行：只有版本，没有内容。 */
function listed(id: string, updatedAt: string): NodeWorkflowProjectSummary {
  return {
    id,
    name: id,
    createdAt: '2026-09-01T00:00:00.000Z',
    updatedAt,
    nodeCount: 1,
  }
}

const EMPTY = new Set<string>()

function input(
  overrides: Pick<AdoptMergeInput, 'local' | 'listed'> &
    Partial<AdoptMergeInput>,
): AdoptMergeInput {
  return {
    ownerClerkId: OWNER,
    editedBeforeHydration: EMPTY,
    ...overrides,
  }
}

/** 取回来的那一块（服务端那份的唯一节点叫 `server`）。 */
function opened(id: string, updatedAt: string, readOnly = false) {
  return { project: project(id, updatedAt, ['server']), readOnly }
}

const nodeIds = (item: NodeWorkflowProjectV4 | undefined) =>
  item?.state.nodes.map((node) => node.id)

describe('pickProjectToOpen', () => {
  const server = [
    listed('p1', '2026-09-10T09:00:00.000Z'),
    listed('p2', '2026-09-10T08:00:00.000Z'),
  ]

  it('正开着的那块还在名单上：就是它，⛔ 不跳到最近打开的那块', () => {
    const local = snapshot('p2', [project('p2', '2026-09-10T08:00:00.000Z')])
    expect(pickProjectToOpen(input({ local, listed: server }))?.id).toBe('p2')
  })

  it('开着的是窗口里新建的：没有东西要取', () => {
    const local = snapshot('fresh', [
      project('fresh', '2026-09-10T09:00:00.000Z', ['a']),
    ])
    expect(
      pickProjectToOpen(
        input({
          local,
          listed: server,
          editedBeforeHydration: new Set(['fresh']),
        }),
      ),
    ).toBeNull()
  })

  it('开着的那块名单上没有、也没动过：打开最近的一块', () => {
    const local = snapshot('ghost', [
      project('ghost', '2026-09-09T00:00:00.000Z', ['x']),
    ])
    expect(pickProjectToOpen(input({ local, listed: server }))?.id).toBe('p1')
  })

  it('上一个账号留下的快照不算数', () => {
    const local = snapshot(
      'p2',
      [project('p2', '2026-09-10T08:00:00.000Z')],
      'user_someone_else',
    )
    expect(pickProjectToOpen(input({ local, listed: server }))?.id).toBe('p1')
  })
})

describe('resolveOpenedProject', () => {
  const local = project('p1', '2026-09-10T10:00:00.000Z', ['local'])

  it('本地 updatedAt 更新时保留本地（上次防抖 PUT 没发出去）', () => {
    expect(
      nodeIds(
        resolveOpenedProject({
          local,
          listed: listed('p1', '2026-09-10T09:00:00.000Z'),
          opened: opened('p1', '2026-09-10T09:00:00.000Z'),
          editedBeforeHydration: EMPTY,
        }),
      ),
    ).toEqual(['local'])
  })

  it('服务端更新时以服务端为准', () => {
    expect(
      nodeIds(
        resolveOpenedProject({
          local,
          listed: listed('p1', '2026-09-10T11:00:00.000Z'),
          opened: opened('p1', '2026-09-10T11:00:00.000Z'),
          editedBeforeHydration: EMPTY,
        }),
      ),
    ).toEqual(['server'])
  })

  it('这边没有这块：就是服务端那份', () => {
    expect(
      nodeIds(
        resolveOpenedProject({
          local: undefined,
          listed: listed('p1', '2026-09-10T09:00:00.000Z'),
          opened: opened('p1', '2026-09-10T09:00:00.000Z'),
          editedBeforeHydration: EMPTY,
        }),
      ),
    ).toEqual(['server'])
  })

  it('只读记录（v3 备份失败）一律用服务端那份，本地顶不上去', () => {
    expect(
      nodeIds(
        resolveOpenedProject({
          local,
          listed: listed('p1', '2026-09-10T09:00:00.000Z'),
          opened: opened('p1', '2026-09-10T09:00:00.000Z', true),
          editedBeforeHydration: new Set(['p1']),
        }),
      ),
    ).toEqual(['server'])
  })

  it('id 与 createdAt 永远是服务端的身份，本地只贡献内容', () => {
    const shown = resolveOpenedProject({
      local: {
        ...local,
        createdAt: '1999-01-01T00:00:00.000Z',
        name: '本地改的名字',
      },
      listed: listed('p1', '2026-09-10T09:00:00.000Z'),
      opened: opened('p1', '2026-09-10T09:00:00.000Z'),
      editedBeforeHydration: EMPTY,
    })

    expect(shown.createdAt).toBe('2026-09-01T00:00:00.000Z')
    expect(shown.name).toBe('本地改的名字')
  })

  it('读不出时间戳时不许本地赢', () => {
    expect(
      nodeIds(
        resolveOpenedProject({
          local: project('p1', 'not-a-date', ['local']),
          listed: listed('p1', '2026-09-10T09:00:00.000Z'),
          opened: opened('p1', '2026-09-10T09:00:00.000Z'),
          editedBeforeHydration: EMPTY,
        }),
      ),
    ).toEqual(['server'])
  })
})

describe('mergeAdoptedProjects', () => {
  it('首屏窗口内建的节点活下来，当前项目不跳', () => {
    // 窗口里：localStorage 读出 p1 / p2，用户在 p2 上建了一张卡。
    const merged = mergeAdoptedProjects({
      ...input({
        local: snapshot('p2', [
          project('p1', '2026-09-10T09:00:00.000Z'),
          project('p2', '2026-09-10T09:00:01.000Z', ['just-made']),
        ]),
        listed: [
          listed('p1', '2026-09-10T09:00:00.000Z'),
          listed('p2', '2026-09-10T10:00:00.000Z'),
        ],
        editedBeforeHydration: new Set(['p2']),
      }),
      opened: opened('p2', '2026-09-10T10:00:00.000Z'),
    })

    expect(merged.currentProjectId).toBe('p2')
    expect(nodeIds(merged.projects.find((p) => p.id === 'p2'))).toEqual([
      'just-made',
    ])
  })

  it('窗口里新建的、服务端还没有的项目也留着，还停在它上面', () => {
    const merged = mergeAdoptedProjects({
      ...input({
        local: snapshot('fresh', [
          project('fresh', '2026-09-10T09:00:00.000Z', ['a']),
        ]),
        listed: [listed('p1', '2026-09-10T08:00:00.000Z')],
        editedBeforeHydration: new Set(['fresh']),
      }),
      opened: null,
    })

    // p1 没取过内容：⛔ 不拿一份空的顶在快照里。
    expect(merged.projects.map((p) => p.id)).toEqual(['fresh'])
    expect(merged.currentProjectId).toBe('fresh')
  })

  it('没被改过的本地独有项目不复活（多半是别的设备上删掉的）', () => {
    const merged = mergeAdoptedProjects({
      ...input({
        local: snapshot('ghost', [
          project('ghost', '2026-09-09T00:00:00.000Z', ['x']),
        ]),
        listed: [listed('p1', '2026-09-10T00:00:00.000Z')],
      }),
      opened: opened('p1', '2026-09-10T00:00:00.000Z'),
    })

    expect(merged.projects.map((p) => p.id)).toEqual(['p1'])
    expect(merged.currentProjectId).toBe('p1')
  })

  it('没打开的那些：有没存上去的改动的留着，旧副本丢掉', () => {
    const merged = mergeAdoptedProjects({
      ...input({
        local: snapshot('p1', [
          project('p1', '2026-09-10T08:00:00.000Z'),
          project('unsaved', '2026-09-10T10:00:00.000Z', ['mine']),
          project('stale', '2026-09-10T08:00:00.000Z', ['old']),
        ]),
        listed: [
          listed('p1', '2026-09-10T09:00:00.000Z'),
          listed('unsaved', '2026-09-10T09:00:00.000Z'),
          listed('stale', '2026-09-10T09:00:00.000Z'),
        ],
      }),
      opened: opened('p1', '2026-09-10T09:00:00.000Z'),
    })

    expect(merged.projects.map((p) => p.id)).toEqual(['p1', 'unsaved'])
    expect(nodeIds(merged.projects[1])).toEqual(['mine'])
  })

  it('上一个账号留下的本地快照一个字都不合并', () => {
    const merged = mergeAdoptedProjects({
      ...input({
        local: snapshot(
          'p1',
          [
            project('p1', '2026-09-10T10:00:00.000Z', ['other-user']),
            project('p9', '2026-09-10T10:00:00.000Z', ['other-user']),
          ],
          'user_someone_else',
        ),
        listed: [listed('p1', '2026-09-10T09:00:00.000Z')],
        editedBeforeHydration: new Set(['p1', 'p9']),
      }),
      opened: opened('p1', '2026-09-10T09:00:00.000Z'),
    })

    expect(merged.ownerClerkId).toBe(OWNER)
    expect(merged.projects.map((p) => p.id)).toEqual(['p1'])
    expect(nodeIds(merged.projects[0])).toEqual(['server'])
  })
})
