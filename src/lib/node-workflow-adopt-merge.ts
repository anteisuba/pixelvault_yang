/**
 * 服务端项目名单 **合并**进本地快照（S11b）。
 *
 * ── 它补的是哪个洞 ──────────────────────────────────────────────────────
 * 服务端水化不能整份替换本地：首屏那一小段窗口（localStorage 已经读出来、`GET
 * /api/node-workflow/projects` 和要打开的那块还没回）里做的任何事都会被无声抹掉 ——
 * 建了三张卡、拖了一条线、改了个名，一回来全没了；更糟的是**当前项目会跳**到服务端
 * `lastActiveAt` 最新的那个，用户正在看的那张画布换成了另一张。
 *
 * ── 名单不带内容 ────────────────────────────────────────────────────────
 * 服务端名单只有名字、节点数和版本（`NodeWorkflowProjectSummary`），内容是**打开哪块取
 * 哪块**。所以合并之后本地只留三种：打开的那一块、有没存上去的改动的、窗口里新建的。
 * 其余的本地旧副本丢掉，打开它时取服务端最新的。
 *
 * ── 谁赢 ────────────────────────────────────────────────────────────────
 * 服务端仍然是**成员名单**的事实源（有哪些项目、叫什么顺序）；本地只在两种情况下
 * 顶掉某一个项目的 `state`：
 *
 *   1. 这个项目**在本会话、服务端水化之前被改过**（`editedBeforeHydration`）——
 *      那就是上面说的窗口，本地一定比服务端新，⛔ 不许用时间戳去赌；
 *   2. 本地 `updatedAt` **严格晚于**名单上那一版 —— 上一次会话写盘了但防抖的那次 PUT
 *      没发出去（关标签页 / 断网）。
 *
 * ⚠ **只读记录一律用服务端的**：v3 备份失败的项目进只读闸，本地那份 v4 是升级
 * 结果，让它顶上去等于绕过「备份不成功就不写」这条纪律。
 *
 * ⚠ **本地独有的项目只保留窗口里改过的那些**。理由是对称的：窗口里新建的项目是
 * 用户刚做的东西（localStorage 空的新浏览器就是这条路），不留就等于清空；而没被
 * 改过的本地独有项目多半是**在另一台设备上删掉了**的残留，留着会变成一张写不回
 * 服务端的僵尸卡。
 *
 * ⛔ 纯函数：不读时钟、不碰 storage、不发请求。
 */

import type {
  NodeWorkflowProjectSummary,
  NodeWorkflowProjectV4,
  NodeWorkflowStorageV4Snapshot,
} from '@/types/node-workflow'

export interface AdoptMergeInput {
  /** 合并前的本地快照（localStorage 水化 + 窗口里的改动）。 */
  readonly local: NodeWorkflowStorageV4Snapshot
  /** 服务端名单，顺序即服务端顺序（lastActiveAt 倒序）。 */
  readonly listed: readonly NodeWorkflowProjectSummary[]
  /** 当前登录用户 —— 本地快照不属于他时整份忽略。 */
  readonly ownerClerkId: string
  /** 本会话在服务端水化之前被改过的项目 id。 */
  readonly editedBeforeHydration: ReadonlySet<string>
}

/** 按 id 取回来的那一块：服务端那一份，**已经过 v3 → v4 升级**。 */
export interface OpenedServerProject {
  readonly project: NodeWorkflowProjectV4
  /** 备份 / 升级没成功。 */
  readonly readOnly: boolean
}

/** `undefined` = 读不出时间（坏数据 / 空串）——读不出就不许它赢。 */
function timeOf(value: string): number | undefined {
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : undefined
}

function localWins(
  local: NodeWorkflowProjectV4,
  listed: NodeWorkflowProjectSummary,
  editedBeforeHydration: ReadonlySet<string>,
): boolean {
  if (editedBeforeHydration.has(local.id)) return true
  const localAt = timeOf(local.updatedAt)
  const serverAt = timeOf(listed.updatedAt)
  if (localAt === undefined || serverAt === undefined) return false
  return localAt > serverAt
}

/**
 * 名单回来之后先打开哪一块。当前项目**不跳**：正开着的那块还在名单上就是它；开着的是
 * 窗口里新建的 → `null`（它的内容就在这边，没有东西要取）。
 */
export function pickProjectToOpen({
  local,
  listed,
  ownerClerkId,
  editedBeforeHydration,
}: AdoptMergeInput): NodeWorkflowProjectSummary | null {
  if (local.ownerClerkId === ownerClerkId) {
    const current = listed.find((p) => p.id === local.currentProjectId)
    if (current) return current
    if (editedBeforeHydration.has(local.currentProjectId)) return null
  }
  return listed[0] ?? null
}

/** 打开一块画布时摆哪一份：这边有没存上去的改动就摆这边的，否则摆服务端的。 */
export function resolveOpenedProject({
  local,
  listed,
  opened,
  editedBeforeHydration,
}: {
  /** 这边手上那份；没有就是 `undefined`。 */
  readonly local: NodeWorkflowProjectV4 | undefined
  readonly listed: NodeWorkflowProjectSummary
  readonly opened: OpenedServerProject
  readonly editedBeforeHydration: ReadonlySet<string>
}): NodeWorkflowProjectV4 {
  if (opened.readOnly || !local) return opened.project
  if (!localWins(local, listed, editedBeforeHydration)) return opened.project
  // ⚠ 只把**内容**留在本地这一侧（名字 / state / updatedAt）：`id` 与
  // `createdAt` 是服务端的身份，⛔ 不让本地那份把它们改写掉。
  return {
    ...opened.project,
    name: local.name,
    state: local.state,
    updatedAt: local.updatedAt,
  }
}

export function mergeAdoptedProjects({
  local,
  listed,
  ownerClerkId,
  editedBeforeHydration,
  opened,
}: AdoptMergeInput & {
  /** `pickProjectToOpen` 挑中的那一块；它说不用取时是 `null`。 */
  readonly opened: OpenedServerProject | null
}): NodeWorkflowStorageV4Snapshot {
  // 上一个账号留在这台机器上的快照 —— 一个字都不合并。
  const localProjects =
    local.ownerClerkId === ownerClerkId ? local.projects : []
  const listedById = new Map(listed.map((p) => [p.id, p]))

  const localOnly = localProjects.filter(
    (p) => !listedById.has(p.id) && editedBeforeHydration.has(p.id),
  )
  // 有没存上去的改动的：先留在这边，打开它的时候再推上去。
  const unsaved = localProjects.filter((p) => {
    const summary = listedById.get(p.id)
    return (
      summary !== undefined &&
      p.id !== opened?.project.id &&
      localWins(p, summary, editedBeforeHydration)
    )
  })
  const openedSummary = opened && listedById.get(opened.project.id)
  const shown =
    opened && openedSummary
      ? resolveOpenedProject({
          local: localProjects.find((p) => p.id === opened.project.id),
          listed: openedSummary,
          opened,
          editedBeforeHydration,
        })
      : null

  // ⛔ 停在一块还没取过内容的画布上：只能是刚打开的那块，或者本地独有的。
  const keepsCurrent = localOnly.some((p) => p.id === local.currentProjectId)

  return {
    ...local,
    ownerClerkId,
    currentProjectId: keepsCurrent
      ? local.currentProjectId
      : ((shown ?? localOnly[0])?.id ?? local.currentProjectId),
    projects: [...(shown ? [shown] : []), ...unsaved, ...localOnly],
  }
}
