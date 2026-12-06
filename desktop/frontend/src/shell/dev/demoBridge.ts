import { createFixtureBridge } from './fixtureBridge'
import type { Task } from '@/features/types'

export function createDemoBridge() {
  const employee = {
    id: 'author',
    name: '林安',
    position_id: 'writer',
    group: 'execution' as const,
    channel_id: 'codex',
    model: 'demo',
    effort: '',
    instructions: '',
    enabled: true,
  }
  const manager = {
    ...employee,
    id: 'editor',
    name: '周宁',
    position_id: 'management',
    group: 'management' as const,
  }
  const architect = {
    ...employee,
    id: 'architect-emp',
    name: '陈实',
    position_id: 'architect',
    group: 'execution' as const,
  }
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
    positionsByProject: {
      demo: [
        {
          id: 'management',
          name: '项目经理',
          prompt: '负责需求澄清、范围收敛、任务拆解与交付验收',
          default_group: 'management',
        },
        {
          id: 'architect',
          name: '架构师',
          prompt: '负责系统边界、核心模块设计与接口契约评审',
          default_group: 'execution',
        },
        {
          id: 'writer',
          name: '编辑',
          prompt: '负责项目说明核对、文档修订与交付物整理',
          default_group: 'execution',
        },
      ],
    },
    employeesByProject: { demo: [employee, manager, architect] },
    tasksByProject: { demo: tasks },
    artifacts: { 'demo:review:delivery:report': '已核对项目说明，目标和验收条件齐全。' },
    casesByProject: { demo: [{
      id: 'production', title: '项目说明制作', state: 'dispatched', manager_id: 'editor', employee_ids: ['author'],
      brief: { name: '制作.md', markdown: '核对并修订说明。' }, turns: [],
      plan: { version: 1, trigger: 'user_instruction', objective: '核对说明', constraints: [], acceptance: [],
        assignments: tasks.slice(0, 2).map(task => ({ employee_id: 'author', task_id: task.id, title: task.title,
          scope: task.title, objective: task.objective, brief_excerpt: '', constraints: [], acceptance: task.acceptance })) },
    }, { id: 'brief', title: '审查任务书', state: 'discussing', manager_id: 'editor', employee_ids: ['author'], brief: { name: '任务书.md', markdown: '请审查项目说明。' }, turns: [{ id: 'first', text: '请确认交付格式', action: 'discuss', reply: '是否使用 Markdown？', execution }] }] },
  })
}
