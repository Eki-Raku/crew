/** 员工状态推导（首页与团队页复用）*/
import type { SnapProject, SnapEmployee } from '@/frame/chrome'
import type { StageStatus } from '@/ui'
import { latestOf, executionAt } from '@/frame/overview'

export interface EmployeeStatusInfo {
  status: StageStatus
  statusLabel: string
  lastAt: string | null
}

/**
 * 推导员工当前状态：
 * - 执行中（starting/running）
 * - 等你签收（awaiting_review）
 * - 失败（failed/stopped）
 * - 已完成（accepted）
 * - 空闲（其他/无任务）
 */
export function deriveEmployeeStatus(
  employee: SnapEmployee,
  project: SnapProject
): EmployeeStatusInfo {
  // 找出该员工最近执行的任务
  const empTasks = project.tasks.filter((t) => {
    const latest = latestOf(t)
    return latest?.employeeId === employee.id || latest?.employee === employee.name
  })

  // 默认空闲
  let status: StageStatus = 'done'
  let statusLabel = '空闲'
  let lastAt: string | null = null

  if (empTasks.length > 0) {
    // 按时间排序，取最新
    const sortedTasks = empTasks.sort((a, b) => {
      const aAt = executionAt(latestOf(a))
      const bAt = executionAt(latestOf(b))
      if (!aAt) return 1
      if (!bAt) return -1
      return bAt.localeCompare(aAt)
    })

    const latestTask = sortedTasks[0]
    const latest = latestOf(latestTask)
    lastAt = executionAt(latest)

    if (latest?.state === 'starting' || latest?.state === 'running') {
      status = 'running'
      statusLabel = '执行中'
    } else if (latestTask.state === 'awaiting_review') {
      status = 'waiting'
      statusLabel = '等你签收'
    } else if (latestTask.state === 'failed' || latestTask.state === 'stopped') {
      status = 'failed'
      statusLabel = '失败'
    } else if (latestTask.state === 'accepted') {
      status = 'done'
      statusLabel = '已完成'
    }
  }

  return { status, statusLabel, lastAt }
}
