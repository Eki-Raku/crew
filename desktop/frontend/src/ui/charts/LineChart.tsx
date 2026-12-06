import { useMeasuredWidth } from './useMeasuredWidth'
import { estimateTextWidth } from './fitCenterLabel'
import { formatCompactCount } from '@/lib/format'
/** 折线图 / 迷你折线图（Sparkline）— 点数 < 2 → 空状态 */

export interface LineChartDataPoint {
  x: number | string
  y: number
  label?: string
}

export interface LineChartSeries {
  label: string
  color: string
  segments: LineChartDataPoint[][]
}

export interface LineChartProps {
  data?: LineChartDataPoint[]
  /** 多系列分段折线（支持断点/重置断线） */
  series?: LineChartSeries[]
  /** 固定 Y 轴范围 */
  yDomain?: [number, number]
  /** 固定 X 轴数值范围 */
  xDomain?: [number, number]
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
  /** 纵轴数值格式化（默认百分比；传 formatCompactCount 等可用于数量轴） */
  formatValue?: (n: number) => string
  className?: string
}

export function LineChart({
  data = [],
  series,
  yDomain,
  xDomain,
  width = '100%',
  height = 160,
  showGrid = true,
  showXAxis = false,
  showYAxis = false,
  color = 'var(--cw-accent)',
  emptyLabel = '数据不足',
  formatValue,
  className,
}: LineChartProps) {
  const [measureRef, measured] = useMeasuredWidth<HTMLDivElement>()
  const totalSeriesPoints = series
    ? series.reduce((sum, s) => sum + s.segments.reduce((acc, seg) => acc + seg.length, 0), 0)
    : data.length

  if (totalSeriesPoints < 2) {
    return (
      <div ref={measureRef} className={`ui-line-chart ui-line-chart--empty ${className ?? ''}`.trim()} style={{ height }}>
        <div className="ui-line-chart__empty-label">{emptyLabel}</div>
      </div>
    )
  }

  const allSeriesPoints = series ? series.flatMap((s) => s.segments.flat()) : []
  const yValues = series ? allSeriesPoints.map((d) => d.y) : data.map((d) => d.y)
  const yMin = yDomain ? yDomain[0] : Math.min(...yValues, 0)
  const yMax = yDomain ? yDomain[1] : (series ? Math.max(...yValues, 100) : Math.max(...yValues))
  const yRange = yMax - yMin || 1

  const yTickFontSize = 11
  const yTickAxisGap = 6
  const yTickOuterMargin = 6
  const yTickLabels = showYAxis
    ? Array.from({ length: 5 }, (_, i) => {
        const val = yMax - (yRange / 4) * i
        return formatValue ? formatValue(val) : `${Math.round(val)}%`
      })
    : []
  const maxYTickWidth = yTickLabels.length > 0
    ? Math.max(...yTickLabels.map((label) => estimateTextWidth(label, yTickFontSize)))
    : 0
  const leftPadding = showYAxis ? Math.ceil(maxYTickWidth) + yTickAxisGap + yTickOuterMargin : 16

  const padding = { top: 16, right: 16, bottom: showXAxis ? 32 : 16, left: leftPadding }
  const chartWidth = typeof width === 'number' ? width : Math.max(120, measured)
  const chartHeight = height
  const plotWidth = Math.max(1, chartWidth - padding.left - padding.right)
  const plotHeight = Math.max(1, chartHeight - padding.top - padding.bottom)

  const gridLines = showGrid ? Array.from({ length: 5 }, (_, i) => {
    const y = padding.top + (plotHeight / 4) * i
    return <line key={i} x1={padding.left} y1={y} x2={padding.left + plotWidth} y2={y} stroke="var(--cw-border)" strokeWidth="1" />
  }) : null

  const yAxisLabels = showYAxis ? yTickLabels.map((label, i) => {
    const y = padding.top + (plotHeight / 4) * i
    return (
      <text key={i} x={padding.left - yTickAxisGap} y={y + 4} textAnchor="end" fontSize={yTickFontSize} fill="var(--cw-text-3)">
        {label}
      </text>
    )
  }) : null

  if (series) {
    const xNumbers = allSeriesPoints.map((d) => (typeof d.x === 'number' ? d.x : Date.parse(String(d.x))))
    const xMin = xDomain ? xDomain[0] : Math.min(...xNumbers)
    const xMax = xDomain ? xDomain[1] : Math.max(...xNumbers)
    const xRange = xMax - xMin || 1

    const projectX = (xVal: number | string) => {
      const n = typeof xVal === 'number' ? xVal : Date.parse(String(xVal))
      return padding.left + ((n - xMin) / xRange) * plotWidth
    }
    const projectY = (yVal: number) =>
      padding.top + plotHeight - ((yVal - yMin) / yRange) * plotHeight

    return (
      <div ref={measureRef} className={`ui-line-chart ${className ?? ''}`.trim()} role="img" aria-label={`折线图，${formatCompactCount(totalSeriesPoints)} 个数据点`}>
        <svg width={chartWidth} height={chartHeight} viewBox={`0 0 ${chartWidth} ${chartHeight}`}>
          <title>{`折线图：${formatCompactCount(totalSeriesPoints)} 个数据点`}</title>
          {gridLines}
          {yAxisLabels}
          {series.map((s, sIdx) => (
            <g key={sIdx} data-series={s.label}>
              {s.segments.map((seg, segIdx) => {
                if (seg.length < 2) return null
                const pathD = seg
                  .map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${projectX(p.x)} ${projectY(p.y)}`)
                  .join(' ')
                return <path key={segIdx} d={pathD} fill="none" stroke={s.color} strokeWidth="2" />
              })}
              {s.segments.flat().map((p, pIdx) => (
                <circle key={pIdx} cx={projectX(p.x)} cy={projectY(p.y)} r="3" fill={s.color}>
                  {p.label && <title>{p.label}</title>}
                </circle>
              ))}
            </g>
          ))}
        </svg>
      </div>
    )
  }

  const xStep = plotWidth / (data.length - 1)
  const points = data
    .map((d, i) => {
      const x = padding.left + i * xStep
      const y = padding.top + plotHeight - ((d.y - yMin) / yRange) * plotHeight
      return `${x},${y}`
    })
    .join(' ')

  const pathD = `M ${points.replace(/,/g, ' ').replace(/ /g, ' L ')}`

  return (
    <div ref={measureRef} className={`ui-line-chart ${className ?? ''}`.trim()} role="img" aria-label={`折线图，${formatCompactCount(data.length)} 个数据点`}>
      <svg width={chartWidth} height={chartHeight} viewBox={`0 0 ${chartWidth} ${chartHeight}`}>
        <title>{`折线图：${formatCompactCount(data.length)} 个数据点，最小值 ${formatValue ? formatValue(yMin) : formatCompactCount(yMin)}，最大值 ${formatValue ? formatValue(yMax) : formatCompactCount(yMax)}`}</title>
        {gridLines}
        {yAxisLabels}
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
