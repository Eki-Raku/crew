import type { ReactNode } from 'react'

/** 三种工作模式：团队编排 / 经理对话 / 交付审阅。 */
export type WorkMode = 'arrange' | 'converse' | 'review'

export type WorkTone = 'neutral' | 'info' | 'accent' | 'success' | 'warning' | 'danger'

export interface WorkStatus {
  label: string
  tone?: WorkTone
  /** 非颜色状态符号，如 ✓ / ! / ● / ↻ */
  symbol?: string
}

export interface WorkAction {
  id: string
  label: string
  onRun: () => void | Promise<void>
  disabled?: boolean
  /** 禁用原因：作为按钮 title，并在主操作旁显示一行弱文字 */
  reason?: string
  busy?: boolean
  danger?: boolean
  /** 需要确认时由 ActionBar 弹确认框，确认后才调用 onRun */
  confirm?: { title: string; body?: ReactNode; confirmLabel?: string }
  shortcut?: 'mod+enter'
}

export interface ActionBarProps {
  status: WorkStatus
  /** 状态旁的单行上下文，如「白鹭项目经理 · 第 2 轮」 */
  context?: ReactNode
  primary?: WorkAction | null
  /** 最多 2 个，超出部分不渲染 */
  secondary?: WorkAction[]
  /** 输入区或内联展开区：对话输入框、退回原因、员工选择 */
  extra?: ReactNode
  placement?: 'top' | 'bottom'
}

export interface WorkspaceProps {
  mode: WorkMode
  /** review 模式左侧对象栏；其他模式忽略 */
  objects?: ReactNode
  objectsLabel?: string
  /** converse 模式头部（案件切换器 + StageTrack） */
  header?: ReactNode
  /** 本页唯一 ActionBar */
  action: ReactNode
  /** 主体：画布 / 对话流 / 时间线 */
  children: ReactNode
}

export interface InspectorFact {
  label: string
  value: ReactNode
}

export interface InspectorProps {
  /** 对象类型：「成员」「岗位」「执行版本」… */
  kind: string
  title: string
  /** 与中栏 ActionBar 同一对象时请省略，避免重复徽标 */
  status?: WorkStatus
  /** 关键事实，最多渲染 6 行 */
  facts?: InspectorFact[]
  children?: ReactNode
  /** 仅编辑态：保存 / 取消 */
  footer?: ReactNode
}

export interface InspectorSectionProps {
  title: string
  action?: ReactNode
  children: ReactNode
}

/** 顶栏待办跳转：只做导航，count 为 0 不渲染。 */
export interface HeaderJump {
  /** 'reply' | 'dispatch' | 'review' | 'failed' */
  id: string
  /** 「待回复」「待派发」「待签收」「失败」 */
  label: string
  count: number
  tone?: WorkTone
  /** 如「下一个：白鹭安全审计」 */
  title?: string
  onSelect: () => void
}

/** 底部状态栏只读读数；无数据的项由调用方省略。 */
export interface StatusReading {
  /** 'sync' | 'running' | 'quota' */
  id: string
  label: string
  value: ReactNode
  tone?: WorkTone
  /** 来源、采样时间等 */
  title?: string
}

export interface DisclosureProps {
  title: ReactNode
  meta?: ReactNode
  defaultOpen?: boolean
  children: ReactNode
}
