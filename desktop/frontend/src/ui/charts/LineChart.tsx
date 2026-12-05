import { useMeasuredWidth } from './useMeasuredWidth'
/** 折线图 / 迷你折线图（Sparkline）— 点数 < 2 → 空状态 */

export interface LineChartDataPoint {
  x: number | string
  y: number
  label?: string
}

export interface LineChartProps {
  data: LineChartDataPoint[]
  /** 宽度（默认 100%） */
  width?: number | string
  /** 高度 */
  height?: number
  /** 是否显示网格线 */
  showGrid?: boolean
  /** 是否显示 X 轴 */
  showXAxis?: boolean
  /** 是否显示 Y 轴 */
  showYAxis?: boolean
  /** 线条颜色 */
  color?: string
  /** 空状态文案 */
  emptyLabel?: string
  className?: string
}

export function LineChart({
  data,
  width = '100%',
  height = 160,
  showGrid = true,
  showXAxis = false,
  showYAxis = false,
  color = 'var(--cw-accent)',
  emptyLabel = '数据不足',
  className,
}: LineChartProps) {
  const [measureRef, measured] = useMeasuredWidth<HTMLDivElement>()
  if (data.length < 2) {
    return (
      <div ref={measureRef} className={`ui-line-chart ui-line-chart--empty ${className ?? ''}`.trim()} style={{ height }}>
        <div className="ui-line-chart__empty-label">{emptyLabel}</div>
      </div>
    )
  }

  const padding = { top: 16, right: 16, bottom: showXAxis ? 32 : 16, left: showYAxis ? 48 : 16 }
  const chartWidth = typeof width === 'number' ? width : Math.max(120, measured)
  const chartHeight = height
  const plotWidth = chartWidth - padding.left - padding.right
  const plotHeight = chartHeight - padding.top - padding.bottom

  const yValues = data.map((d) => d.y)
  const yMin = Math.min(...yValues, 0)
  const yMax = Math.max(...yValues)
  const yRange = yMax - yMin || 1

  const xStep = plotWidth / (data.length - 1)
  const points = data
    .map((d, i) => {
      const x = padding.left + i * xStep
      const y = padding.top + plotHeight - ((d.y - yMin) / yRange) * plotHeight
      return `${x},${y}`
    })
    .join(' ')

  const pathD = `M ${points.replace(/,/g, ' ').replace(/ /g, ' L ')}`

  const gridLines = showGrid ? Array.from({ length: 5 }, (_, i) => {
    const y = padding.top + (plotHeight / 4) * i
    return <line key={i} x1={padding.left} y1={y} x2={padding.left + plotWidth} y2={y} stroke="var(--cw-border)" strokeWidth="1" />
  }) : null

  return (
    <div ref={measureRef} className={`ui-line-chart ${className ?? ''}`.trim()} role="img" aria-label={`折线图，${data.length} 个数据点`}>
      <svg width={chartWidth} height={chartHeight} viewBox={`0 0 ${chartWidth} ${chartHeight}`}>
        <title>{`折线图：${data.length} 个数据点，最小值 ${yMin}，最大值 ${yMax}`}</title>
        {gridLines}
        <path d={pathD} fill="none" stroke={color} strokeWidth="2" />
        {data.map((d, i) => {
          const x = padding.left + i * xStep
          const y = padding.top + plotHeight - ((d.y - yMin) / yRange) * plotHeight
          return (
            <circle key={i} cx={x} cy={y} r="3" fill={color}>
              {d.label && <title>{d.label}</title>}
            </circle>
          )
        })}
      </svg>
    </div>
  )
}

export const Sparkline = LineChart
