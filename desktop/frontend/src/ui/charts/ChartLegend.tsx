import type { ReactNode } from 'react'

/** 图表图例 */

export interface ChartLegendItem {
  label: string
  color: string
  icon?: ReactNode
  title?: string
}

export interface ChartLegendProps {
  items: ChartLegendItem[]
  className?: string
}

export function ChartLegend({ items, className }: ChartLegendProps) {
  return (
    <div className={`ui-chart-legend ${className ?? ''}`.trim()} role="list">
      {items.map((item, i) => (
        <div
          key={i}
          className="ui-chart-legend__item"
          role="listitem"
          title={item.title}
          aria-label={item.title}
        >
          <span className="ui-chart-legend__marker" style={{ backgroundColor: item.color }} />
          {item.icon}
          <span className="ui-chart-legend__label">{item.label}</span>
        </div>
      ))}
    </div>
  )
}
