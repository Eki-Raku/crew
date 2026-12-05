import { createFixtureBridge } from './fixtureBridge'
import type { Task } from '@/features/types'

export function createDemoBridge() {
  const employee = { id: 'author', name: '林安', position_id: 'writer', channel_id: 'codex', model: 'demo', effort: '', instructions: '', enabled: true }
  const execution = { id: 'delivery', employee_id: employee.id, channel_id: 'codex', state: 'delivered', artifact: { id: 'report', version: 'v1' } }
  const base = { objective: '核对项目说明', acceptance: ['列出核对结果'] }
  const tasks: Task[] = [
    { ...base, id: 'review', title: '签收项目说明', state: 'awaiting_review', executions: [execution] },
    { ...base, id: 'retry', title: '修订项目说明', state: 'failed', executions: [{ ...execution, id: 'failed-run', state: 'failed', artifact: undefined }] },
    { ...base, id: 'queue', title: '整理交付目录', state: 'queued', executions: [] },
  ]
  return createFixtureBridge({
    projects: [{ id: 'demo', name: '演示项目', directory: '内存' }],
    channelsByProject: { demo: [{ id: 'codex', name: '演示渠道', enabled: true, provider: 'codex' }] },
    positionsByProject: { demo: [{ id: 'writer', name: '编辑' }] },
    employeesByProject: { demo: [employee, { ...employee, id: 'editor', name: '周宁' }] },
    tasksByProject: { demo: tasks },
    artifacts: { 'demo:review:delivery:report': '已核对项目说明，目标和验收条件齐全。' },
    casesByProject: { demo: [{ id: 'brief', title: '审查任务书', state: 'discussing', manager_id: 'editor', employee_ids: ['author'], brief: { name: '任务书.md', markdown: '请审查项目说明。' }, turns: [{ id: 'first', text: '请确认交付格式', action: 'discuss', reply: '是否使用 Markdown？', execution }] }] },
  })
}
