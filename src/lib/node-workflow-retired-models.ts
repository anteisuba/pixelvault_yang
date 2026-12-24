import { getModelSuccessor } from '@/constants/models'
import type { NodeWorkflowStateV4 } from '@/types/node-workflow'

/**
 * 卡上存着的型号退役了 → 打开项目时换成接替它的那个（`getModelSuccessor`）。
 *
 * ⚠ 不换的表现：卡上还选着旧型号，一按生成就被服务端拒（`UNSUPPORTED_MODEL`），
 * 而选择器里已经没有这一行。没有接替者的退役型号原样留着，由用户自己换。
 * 没有要换的就返回同一个引用。
 */
export function replaceRetiredModels(
  state: NodeWorkflowStateV4,
): NodeWorkflowStateV4 {
  let changed = false
  const nodes = state.nodes.map((node) => {
    const data = node.data
    if (!('model' in data) || !data.model) return node
    const successor = getModelSuccessor(data.model.modelId)
    if (!successor) return node
    changed = true
    const { adapterType, providerConfig } = data.model
    return {
      ...node,
      data: {
        ...data,
        model: {
          optionId: `workspace:${successor}`,
          modelId: successor,
          adapterType,
          providerConfig,
        },
      },
    } as typeof node
  })
  return changed ? { ...state, nodes } : state
}
