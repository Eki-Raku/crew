/** 图表图例 */

export interface ChartLegendItem {
  label: string
  color: string
}

export interface ChartLegendProps {
  items: ChartLegendItem[]
  className?: string
}

export function ChartLegend({ items, className }: ChartLegendProps) {
  return (
    <div className={`ui-chart-legend ${className ?? ''}`.trim()} role="list">
      {items.map((item, i) => (
        <div key={i} className="ui-chart-legend__item" role="listitem">
          <span className="ui-chart-legend__marker" style={{ backgroundColor: item.color }} />
          <span className="ui-chart-legend__label">{item.label}</span>
        </div>
      ))}
    </div>
  )
}
