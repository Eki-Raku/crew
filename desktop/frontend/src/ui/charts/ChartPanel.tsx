/** 图表面板 = Panel + 标题 + 右侧图例/分段控件插槽 */
import type { ReactNode } from 'react'
import { Panel } from '../Panel'

export interface ChartPanelProps {
  title: string
  /** 右侧插槽（图例或分段控件） */
  actions?: ReactNode
  children: ReactNode
  className?: string
}

export function ChartPanel({ title, actions, children, className }: ChartPanelProps) {
  return (
    <Panel className={className}>
      <div className="ui-chart-panel__header">
        <h3 className="ui-chart-panel__title">{title}</h3>
        {actions && <div className="ui-chart-panel__actions">{actions}</div>}
      </div>
      <div className="ui-chart-panel__body">{children}</div>
    </Panel>
  )
}
