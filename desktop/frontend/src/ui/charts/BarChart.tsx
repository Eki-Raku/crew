/** 柱状图 — 单系列、分组、堆叠三种；空数据 → 空状态 */

export interface BarChartDataPoint {
  label: string
  value: number | number[]
  color?: string | string[]
}

export type BarChartVariant = 'single' | 'grouped' | 'stacked'

export interface BarChartProps {
  data: BarChartDataPoint[]
  /** 变体：单系列、分组、堆叠 */
  variant?: BarChartVariant
  /** 宽度 */
  width?: number | string
  /** 高度 */
  height?: number
  /** 是否显示网格线 */
  showGrid?: boolean
  /** 默认颜色 */
  color?: string
  /** 空状态文案 */
  emptyLabel?: string
  className?: string
}

export function BarChart({
  data,
  variant = 'single',
  width = '100%',
  height = 200,
  showGrid = true,
  color = 'var(--cw-accent)',
  emptyLabel = '暂无数据',
  className,
}: BarChartProps) {
  if (data.length === 0) {
    return (
      <div className={`ui-bar-chart ui-bar-chart--empty ${className ?? ''}`.trim()} style={{ height }}>
        <div className="ui-bar-chart__empty-label">{emptyLabel}</div>
      </div>
    )
  }

  const padding = { top: 16, right: 16, bottom: 40, left: 48 }
  const chartWidth = typeof width === 'number' ? width : 400
  const chartHeight = height
  const plotWidth = chartWidth - padding.left - padding.right
  const plotHeight = chartHeight - padding.top - padding.bottom

  // 计算最大值
  let yMax = 0
  data.forEach((d) => {
    if (typeof d.value === 'number') {
      yMax = Math.max(yMax, d.value)
    } else {
      const sum = variant === 'stacked' ? d.value.reduce((a, b) => a + b, 0) : Math.max(...d.value)
      yMax = Math.max(yMax, sum)
    }
  })
  yMax = yMax || 1

  const barGroupWidth = plotWidth / data.length
  const barPadding = barGroupWidth * 0.2
  const barWidth = (barGroupWidth - barPadding) / (variant === 'grouped' && Array.isArray(data[0]?.value) ? (data[0].value as number[]).length : 1)

  const gridLines = showGrid ? Array.from({ length: 5 }, (_, i) => {
    const y = padding.top + (plotHeight / 4) * i
    const value = yMax - (yMax / 4) * i
    return (
      <g key={i}>
        <line x1={padding.left} y1={y} x2={padding.left + plotWidth} y2={y} stroke="var(--cw-border)" strokeWidth="1" />
        <text x={padding.left - 8} y={y + 4} textAnchor="end" fontSize="11" fill="var(--cw-text-3)">
          {Math.round(value)}
        </text>
      </g>
    )
  }) : null

  const bars = data.map((d, i) => {
    const x = padding.left + i * barGroupWidth + barPadding / 2

    if (typeof d.value === 'number') {
      const barHeight = (d.value / yMax) * plotHeight
      const y = padding.top + plotHeight - barHeight
      const barColor = Array.isArray(d.color) ? d.color[0] : (d.color || color)
      return (
        <g key={i}>
          <rect x={x} y={y} width={barWidth} height={barHeight} fill={barColor} rx="2">
            <title>{`${d.label}: ${d.value}`}</title>
          </rect>
          <text x={x + barWidth / 2} y={padding.top + plotHeight + 16} textAnchor="middle" fontSize="11" fill="var(--cw-text-2)">
            {d.label}
          </text>
        </g>
      )
    }

    const values = d.value as number[]
    const colors = Array.isArray(d.color) ? d.color : values.map(() => color)

    if (variant === 'stacked') {
      let offsetY = plotHeight
      return (
        <g key={i}>
          {values.map((v, j) => {
            const barHeight = (v / yMax) * plotHeight
            offsetY -= barHeight
            const y = padding.top + offsetY
            const barColor = Array.isArray(colors) ? colors[j] : colors[0]
            return (
              <rect key={j} x={x} y={y} width={barWidth} height={barHeight} fill={barColor} rx="2">
                <title>{`${d.label} - 系列 ${j + 1}: ${v}`}</title>
              </rect>
            )
          })}
          <text x={x + barWidth / 2} y={padding.top + plotHeight + 16} textAnchor="middle" fontSize="11" fill="var(--cw-text-2)">
            {d.label}
          </text>
        </g>
      )
    }

    // grouped
    return (
      <g key={i}>
        {values.map((v, j) => {
          const barHeight = (v / yMax) * plotHeight
          const y = padding.top + plotHeight - barHeight
          const bx = x + j * barWidth
          const barColor = Array.isArray(colors) ? colors[j] : colors[0]
          return (
            <rect key={j} x={bx} y={y} width={barWidth} height={barHeight} fill={barColor} rx="2">
              <title>{`${d.label} - 系列 ${j + 1}: ${v}`}</title>
            </rect>
          )
        })}
        <text x={x + (barWidth * values.length) / 2} y={padding.top + plotHeight + 16} textAnchor="middle" fontSize="11" fill="var(--cw-text-2)">
          {d.label}
        </text>
      </g>
    )
  })

  return (
    <div className={`ui-bar-chart ${className ?? ''}`.trim()} role="img" aria-label={`柱状图，${data.length} 个数据点`}>
      <svg width={width} height={height} viewBox={`0 0 ${chartWidth} ${chartHeight}`}>
        <title>{`柱状图：${data.length} 个分类`}</title>
        {gridLines}
        {bars}
      </svg>
    </div>
  )
}
