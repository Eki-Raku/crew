/** 列表工具条 — 左侧分组/筛选，右侧计数与分段控件 */
import type { ReactNode } from 'react'

export interface ToolbarProps {
  /** 左侧插槽（分组/筛选） */
  filters?: ReactNode
  /** 右侧插槽（计数/分段控件） */
  actions?: ReactNode
  className?: string
}

export function Toolbar({ filters, actions, className }: ToolbarProps) {
  return (
    <div className={`ui-toolbar ${className ?? ''}`.trim()}>
      {filters && <div className="ui-toolbar__filters">{filters}</div>}
      {actions && <div className="ui-toolbar__actions">{actions}</div>}
    </div>
  )
}
