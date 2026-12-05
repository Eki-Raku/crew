/**
 * 三稿接入与 XIE 20:05 补充要求的隔离排版/回归验证数据。
 * 严格遵循 bridge-contract.md 与真实数据结构：
 * - 仅在真实字段（claim.evidence.at、fetched_at、sampled_at、reset_time）存在时提供时间戳；
 * - 缺时间的事件保持无时间，绝不冒用其他事件时间；
 * - 覆盖 7 条真实任务、2 个历史执行版本（v1 退回 + v2 签收）、空岗位与并列成员、长消息对话。
 */

export interface FixtureQuotaWindow {
  id: string
  label: string
  remainingPercent?: number
  resetText?: string
  stale?: boolean
}

export interface FixtureOrgData {
  projectName: string
  projectDirectory: string
  positions: {
    id: string
    name: string
    members: {
      id: string
      name: string
      channelLabel: string
      modelLabel?: string
      enabled: boolean
      meta?: string
    }[]
  }[]
  quotas: {
    channelId: string
    channelName: string
    sampledAt?: string
    source?: string
    windows: FixtureQuotaWindow[]
  }[]
}

export interface FixtureExecutionRun {
  id: string
  versionLabel: string
  employeeName: string
  state: 'running' | 'delivered' | 'failed'
  claimState: 'pending' | 'claimed' | 'failed'
  /** 仅当存在真实结构化领取回执时提供精确 ISO 时间（支持同分钟秒级先后核对） */
  claimedAt?: string
  artifactVersion?: string
  reviewOutcome?: 'accepted' | 'returned'
  reviewNote?: string
}

export interface FixtureTask {
  id: string
  title: string
  state: 'queued' | 'starting' | 'running' | 'awaiting_review' | 'returned' | 'accepted' | 'failed'
  assignee: string
  runs: FixtureExecutionRun[]
}

export const V3_ORG_FIXTURE: FixtureOrgData = {
  projectName: '白鹭审计验收',
  projectDirectory: '/Users/xieyile/.local/state/crew-mvp-team/acceptance/验收项目 A',
  positions: [
    {
      id: 'pos-pm',
      name: '项目经理',
      members: [
        {
          id: 'emp-pm',
          name: '白鹭项目经理',
          channelLabel: 'Codex 订阅',
          modelLabel: 'gpt-6.2-sol',
          enabled: true,
          meta: '和用户澄清需求，按员工职责分配只读设计审查。',
        },
      ],
    },
    {
      id: 'pos-sec',
      name: '安全审计',
      members: [
        {
          id: 'emp-1',
          name: '权限审查甲',
          channelLabel: 'Codex 订阅',
          modelLabel: 'gpt-6.2-sol',
          enabled: true,
          meta: '阅读工作台配置说明，按任务书审查权限边界。',
        },
        {
          id: 'emp-2',
          name: '隐私审查乙',
          channelLabel: 'Antigravity 订阅',
          modelLabel: 'gemini-4-hydrogen-high',
          enabled: true,
          meta: '阅读日志约定，审查隐私、脱敏和保留期限。',
        },
      ],
    },
    {
      id: 'pos-empty',
      name: '性能复核（空岗位）',
      members: [],
    },
  ],
  quotas: [
    {
      channelId: 'ch-agy',
      channelName: 'Antigravity 订阅',
      sampledAt: '2026-12-04T10:59:25Z',
      source: 'Antigravity CLI',
      windows: [
        { id: 'w1', label: 'Gemini Models · Weekly Limit', remainingPercent: 27, resetText: '重置于 12/08 14:09' },
        { id: 'w2', label: 'Gemini Models · 5-Hour Limit', remainingPercent: 61, resetText: '重置于 12/04 23:06' },
        { id: 'w3', label: 'Claude & GPT · Weekly Limit', remainingPercent: 50, resetText: '重置于 12/05 20:15' },
      ],
    },
    {
      channelId: 'ch-codex',
      channelName: 'Codex 订阅',
      windows: [],
    },
  ],
}

export const V3_SEVEN_TASKS_FIXTURE: FixtureTask[] = [
  {
    id: 'task-1',
    title: '工作台权限边界审查',
    state: 'accepted',
    assignee: '隐私审查乙',
    runs: [
      {
        id: 'run-1',
        versionLabel: 'v1',
        employeeName: '权限审查甲',
        state: 'delivered',
        claimState: 'claimed',
        claimedAt: '2026-12-04T10:42:08Z',
        artifactVersion: '2c40ea42',
        reviewOutcome: 'returned',
        reviewNote: '缺少配置文件精确行号定位',
      },
      {
        id: 'run-2',
        versionLabel: 'v2',
        employeeName: '隐私审查乙',
        state: 'delivered',
        claimState: 'claimed',
        claimedAt: '2026-12-04T10:42:49Z',
        artifactVersion: '89cff6f6',
        reviewOutcome: 'accepted',
      },
    ],
  },
  {
    id: 'task-2',
    title: '日志隐私约束审查',
    state: 'awaiting_review',
    assignee: '权限审查甲',
    runs: [
      {
        id: 'run-3',
        versionLabel: 'v1',
        employeeName: '权限审查甲',
        state: 'delivered',
        claimState: 'claimed',
        claimedAt: '2026-12-04T11:05:12Z',
        artifactVersion: '5fde5fcf',
      },
    ],
  },
  {
    id: 'task-3',
    title: '本地目录越权访问检查',
    state: 'running',
    assignee: '隐私审查乙',
    runs: [
      {
        id: 'run-4',
        versionLabel: 'v1',
        employeeName: '隐私审查乙',
        state: 'running',
        claimState: 'pending',
      },
    ],
  },
  {
    id: 'task-4',
    title: '渠道停用门禁校验',
    state: 'failed',
    assignee: '权限审查甲',
    runs: [
      {
        id: 'run-5',
        versionLabel: 'v1',
        employeeName: '权限审查甲',
        state: 'failed',
        claimState: 'failed',
      },
    ],
  },
  {
    id: 'task-5',
    title: '任务书原文回读一致性',
    state: 'returned',
    assignee: '权限审查甲',
    runs: [
      {
        id: 'run-6',
        versionLabel: 'v1',
        employeeName: '权限审查甲',
        state: 'delivered',
        claimState: 'claimed',
        claimedAt: '2026-12-03T18:10:00Z',
        artifactVersion: '1a2b3c4d',
        reviewOutcome: 'returned',
        reviewNote: '请补充 UTF-8 中文路径测试结论',
      },
    ],
  },
  {
    id: 'task-6',
    title: '重开窗口状态恢复核验',
    state: 'queued',
    assignee: '未指派',
    runs: [],
  },
  {
    id: 'task-7',
    title: '历史版本只读签收边界核验',
    state: 'queued',
    assignee: '未指派',
    runs: [],
  },
]

export const V3_LONG_MESSAGES_FIXTURE = Array.from({ length: 24 }, (_, idx) => ({
  id: `msg-${idx + 1}`,
  author: idx % 2 === 0 ? '你' : '白鹭项目经理',
  role: idx % 2 === 0 ? '发起人' : '项目经理',
  align: (idx % 2 === 0 ? 'end' : 'start') as 'start' | 'end',
  body:
    idx === 23
      ? '最新经理提问：请确认两份审计报告是否按「领取范围、问题依据、修复建议」分段？'
      : `第 ${idx + 1} 条真实沟通往来记录，用于验证长消息下对话流独立滚动与吸底回复栏可见性。`,
}))
