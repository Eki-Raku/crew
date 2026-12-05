/** 样板页占位数据 — 只用于展示真实组件,不编造数值 */

export type EmployeeStatus = 'running' | 'waiting' | 'done' | 'failed' | 'unknown'

export interface Employee {
  id: string
  name: string
  initial: string
  color: string // 员工身份方块底色(8种低饱和色之一)
  status: EmployeeStatus
}

export interface TaskRow {
  id: string
  title: string
  status: EmployeeStatus
  employeeId: string
  version: number
  time: string
  stage: -1 | 0 | 1 | 2 | 3 // -1未知 0沟通 1派发 2执行 3核验
  stageStatus: 'done' | 'running' | 'waiting' | 'failed'
}

export const employees: Employee[] = [
  { id: 'emp-a', name: '员工 A', initial: 'A', color: '#d9d3f0', status: 'running' },
  { id: 'emp-b', name: '员工 B', initial: 'B', color: '#f1e3c6', status: 'waiting' },
  { id: 'emp-c', name: '员工 C', initial: 'C', color: '#d5eadb', status: 'done' },
  { id: 'emp-d', name: '员工 D', initial: 'D', color: '#f0d6d0', status: 'failed' },
  { id: 'emp-e', name: '员工 E', initial: 'E', color: '#e2e2de', status: 'unknown' },
]

export const taskRows: TaskRow[] = [
  { id: 'task-1', title: '示例任务书 1', status: 'waiting', employeeId: 'emp-b', version: 2, time: '示例：2 分钟前', stage: 2, stageStatus: 'waiting' },
  { id: 'task-2', title: '示例任务书 2', status: 'running', employeeId: 'emp-a', version: 3, time: '示例：5 分钟前', stage: 2, stageStatus: 'running' },
  { id: 'task-3', title: '示例任务书 3', status: 'done', employeeId: 'emp-c', version: 1, time: '示例：昨天 18:00', stage: 3, stageStatus: 'done' },
  { id: 'task-4', title: '示例任务书 4', status: 'failed', employeeId: 'emp-d', version: 2, time: '示例：10 分钟前', stage: 2, stageStatus: 'failed' },
  { id: 'task-5', title: '示例任务书 5', status: 'unknown', employeeId: 'emp-e', version: 1, time: '未知', stage: 2, stageStatus: 'waiting' },
  { id: 'task-6', title: '示例任务书 6', status: 'waiting', employeeId: 'emp-b', version: 1, time: '示例：1 小时前', stage: 1, stageStatus: 'done' },
  { id: 'task-7', title: '示例任务书 7', status: 'running', employeeId: 'emp-a', version: 2, time: '示例：30 分钟前', stage: 2, stageStatus: 'running' },
  { id: 'task-8', title: '示例任务书 8', status: 'done', employeeId: 'emp-c', version: 4, time: '示例：昨天 20:00', stage: 3, stageStatus: 'done' },
  { id: 'task-9', title: '示例任务书 9', status: 'waiting', employeeId: 'emp-b', version: 1, time: '示例：15 分钟前', stage: 1, stageStatus: 'waiting' },
  { id: 'task-10', title: '示例任务书 10', status: 'unknown', employeeId: 'emp-e', version: 1, time: '未知', stage: -1, stageStatus: 'waiting' },
]

export const navItems = [
  { id: 'nav-overview', name: '总览', count: taskRows.filter((t) => t.status === 'waiting').length },
  { id: 'nav-tasks', name: '任务书', count: taskRows.length },
  { id: 'nav-team', name: '团队', count: employees.length },
  { id: 'nav-chats', name: '对话', count: 2 },
  { id: 'nav-delivery', name: '交付', count: taskRows.filter((t) => t.status === 'done').length },
]

/** 计算各项数量(由占位数据长度计算,不手写数字) */
export const counts = {
  waiting: taskRows.filter((t) => t.status === 'waiting').length,
  running: taskRows.filter((t) => t.status === 'running').length,
  done: taskRows.filter((t) => t.status === 'done').length,
  failed: taskRows.filter((t) => t.status === 'failed').length,
  unknown: taskRows.filter((t) => t.status === 'unknown').length,
  total: taskRows.length,
}
