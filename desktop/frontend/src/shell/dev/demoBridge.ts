import {
  PRESET_AGILE_POSITIONS,
  createFixtureBridge,
  createPresetAgileTeam,
} from './fixtureBridge'
import type { AuditCase, Employee, Task, Team } from '@/features/types'

export function createDemoBridge() {
  const manager: Employee = {
    id: 'editor',
    name: '周宁',
    position_id: 'pos-sm',
    position_name: '项目经理（Scrum Master）',
    channel_id: 'codex',
    model: 'gpt-5.4',
    effort: '',
    instructions: '',
    enabled: true,
  }
  const architect: Employee = {
    id: 'architect-emp',
    name: '陈实',
    position_id: 'pos-arch',
    position_name: '架构师',
    channel_id: 'antigravity',
    model: 'gemini-4-neon-high',
    effort: '',
    instructions: '',
    enabled: true,
  }
  const backend: Employee = {
    id: 'author',
    name: '林安',
    position_id: 'pos-be',
    position_name: '后端开发',
    channel_id: 'codex',
    model: 'gpt-5.4',
    effort: '',
    instructions: '',
    enabled: true,
  }

  const agileTeam = createPresetAgileTeam()
  agileTeam.members = [
    { employee_id: manager.id, group: 'management' },
    { employee_id: architect.id, group: 'execution' },
    { employee_id: backend.id, group: 'execution' },
  ]

  const infraTeam: Team = {
    id: 'team-infra',
    name: '平台基础设施团队',
    description: '负责容器编排、CI/CD 流水线与系统可观测性建设',
    roles: [
      { position_id: 'pos-sm', group: 'management' },
      { position_id: 'pos-arch', group: 'execution' },
      { position_id: 'pos-ops', group: 'execution' },
    ],
    members: [
      { employee_id: manager.id, group: 'management' },
      { employee_id: architect.id, group: 'execution' },
    ],
  }

  const execution = {
    id: 'delivery',
    employee_id: backend.id,
    channel_id: 'codex',
    state: 'delivered',
    artifact: { id: 'report', version: 'v1' },
  }
  const base = { objective: '核对项目说明', acceptance: ['列出核对结果'] }
  const tasks: Task[] = [
    {
      ...base,
      id: 'review',
      binding: { kind: 'team', team_id: agileTeam.id, case_id: 'production' },
      case_id: 'production',
      case_title: '项目说明制作',
      case_version: 1,
      title: '签收项目说明',
      state: 'awaiting_review',
      executions: [execution],
    },
    {
      ...base,
      id: 'retry',
      binding: { kind: 'team', team_id: agileTeam.id, case_id: 'production' },
      case_id: 'production',
      case_title: '项目说明制作',
      case_version: 1,
      title: '修订项目说明',
      state: 'failed',
      executions: [{ ...execution, id: 'failed-run', state: 'failed', artifact: undefined }],
    },
    {
      ...base,
      id: 'queue',
      binding: { kind: 'employee', employee_id: architect.id },
      title: '梳理支付回调时序图',
      state: 'queued',
      executions: [],
    },
  ]

  const cases: AuditCase[] = [
    {
      id: 'production',
      created_at: '2026-12-04T03:00:00Z',
      updated_at: '2026-12-04T03:00:00Z',
      title: '项目说明制作',
      state: 'dispatched',
      binding: { kind: 'team', team_id: agileTeam.id },
      team_id: agileTeam.id,
      team_name: agileTeam.name,
      manager_id: manager.id,
      employee_ids: [backend.id],
      brief: { name: '制作.md', markdown: '核对并修订说明。' },
      turns: [],
      plan: {
        version: 1,
        trigger: 'user_instruction',
        objective: '核对说明',
        constraints: [],
        acceptance: [],
        assignments: tasks.slice(0, 2).map((task) => ({
          employee_id: backend.id,
          task_id: task.id,
          title: task.title,
          scope: task.title,
          objective: task.objective,
          brief_excerpt: '',
          constraints: [],
          acceptance: task.acceptance,
        })),
      },
    },
    {
      id: 'brief',
      created_at: '2026-12-05T02:10:00Z',
      updated_at: '2026-12-05T02:10:00Z',
      title: '审查任务书',
      state: 'discussing',
      binding: { kind: 'team', team_id: agileTeam.id },
      team_id: agileTeam.id,
      team_name: agileTeam.name,
      manager_id: manager.id,
      employee_ids: [backend.id],
      brief: { name: '任务书.md', markdown: '请审查项目说明。' },
      turns: [
        {
          id: 'first',
          text: '请确认交付格式',
          action: 'discuss',
          reply: '是否使用 Markdown？',
          execution,
        },
      ],
    },
    {
      id: 'solo-arch',
      created_at: '2026-12-05T06:40:00Z',
      updated_at: '2026-12-05T06:40:00Z',
      title: '系统边界梳理（单人）',
      state: 'discussing',
      binding: { kind: 'employee', employee_id: architect.id },
      manager_id: architect.id,
      employee_ids: [],
      brief: { name: '边界梳理.md', markdown: '请独立梳理网关与业务边界。' },
      turns: [
        {
          id: 'solo-turn-1',
          text: '请确认模块边界图格式',
          action: 'discuss',
          reply: '是否需要补充时序图？',
          execution: {
            id: 'solo-run-1',
            employee_id: architect.id,
            channel_id: 'codex',
            state: 'delivered',
          },
        },
      ],
    },
  ]

  return createFixtureBridge({
    projects: [{ id: 'demo', name: '演示项目', directory: '内存' }],
    channels: [
      { id: 'codex', name: 'Codex 订阅', enabled: true, provider: 'codex' },
      { id: 'antigravity', name: 'Antigravity 订阅', enabled: true, provider: 'antigravity' },
    ],
    positions: PRESET_AGILE_POSITIONS.map((p) => ({ ...p })),
    employees: [manager, architect, backend],
    teams: [agileTeam, infraTeam],
    tasksByProject: { demo: tasks },
    artifacts: { 'demo:review:delivery:report': '已核对项目说明，目标和验收条件齐全。' },
    casesByProject: { demo: cases },
  })
}
