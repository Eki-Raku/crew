import type { PositionGroup } from '@/features/types'

/** 岗位/成员所属分组展示文案 */
export function groupLabel(group?: PositionGroup | null): string {
  if (group === 'management') return '管理组'
  if (group === 'execution') return '执行组'
  return '未知'
}

/** 按固定分组排序岗位：管理组在前、执行组在后 */
export function sortPositionsByGroup<T extends { group: PositionGroup }>(positions: readonly T[]): T[] {
  return [...positions].sort((a, b) => {
    if (a.group === b.group) return 0
    return a.group === 'management' ? -1 : 1
  })
}

/** 员工所属分组唯一事实源：严格从关联岗位读取 */
export function employeeGroup(
  employee: { position_id: string },
  positionsById: ReadonlyMap<string, { group: PositionGroup }>,
): PositionGroup | undefined {
  return positionsById.get(employee.position_id)?.group
}

/** 生效提示词：岗位提示词在前，专属工作说明补充在后 */
export function effectivePrompt(
  position: { prompt?: string } | undefined,
  employee: { instructions?: string },
): string {
  const parts = [position?.prompt?.trim() ?? '', employee.instructions?.trim() ?? ''].filter(Boolean)
  return parts.join('\n\n')
}

/** 任务书状态标签映射 */
export function caseStateLabel(state: string): string {
  switch (state) {
    case 'manager_running':
      return '负责人处理中'
    case 'discussing':
      return '沟通中'
    case 'ready_to_dispatch':
      return '待派发'
    case 'dispatched':
      return '已派发'
    case 'closed':
      return '已结束'
    default:
      return '状态未知'
  }
}

/** 任务状态标签映射 */
export function taskStateLabel(state: string): string {
  switch (state) {
    case 'queued':
      return '待派发'
    case 'starting':
      return '启动中'
    case 'running':
      return '执行中'
    case 'awaiting_review':
      return '待签收'
    case 'returned':
      return '已退回'
    case 'failed':
      return '失败'
    case 'stopped':
      return '已停止'
    case 'accepted':
      return '已签收'
    default:
      return '状态未知'
  }
}
