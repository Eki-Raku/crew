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
