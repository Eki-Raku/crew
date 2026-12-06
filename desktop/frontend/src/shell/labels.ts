import type { EmployeeGroup } from '@/features/types'

/** 员工所属分组展示文案 */
export function groupLabel(group?: EmployeeGroup | null): string {
  if (group === 'management') return '管理组'
  if (group === 'execution') return '执行组'
  return '未知'
}

/** 按建议分组排序岗位：管理组在前、执行组在后 */
export function sortPositionsByDefaultGroup<T extends { default_group: EmployeeGroup }>(positions: readonly T[]): T[] {
  return [...positions].sort((a, b) => {
    if (a.default_group === b.default_group) return 0
    return a.default_group === 'management' ? -1 : 1
  })
}

/** 任务书状态标签映射 */
export function caseStateLabel(state: string): string {
  switch (state) {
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
