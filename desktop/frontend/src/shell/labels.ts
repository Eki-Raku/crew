import type { PositionDimension } from '@/features/types'

/** 岗位维度展示文案 */
export function dimensionLabel(dimension?: PositionDimension | null): string {
  if (dimension === 'coordination') return '管理协调'
  if (dimension === 'execution') return '控制执行'
  return '未知'
}

/** 按维度排序岗位：管理协调在前、控制执行在后 */
export function sortPositionsByDimension<T extends { dimension: PositionDimension }>(positions: readonly T[]): T[] {
  return [...positions].sort((a, b) => {
    if (a.dimension === b.dimension) return 0
    return a.dimension === 'coordination' ? -1 : 1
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
