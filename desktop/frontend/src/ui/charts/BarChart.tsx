import { useMeasuredWidth } from './useMeasuredWidth'
import { estimateTextWidth } from './fitCenterLabel'
/** 柱状图 — 单系列、分组、堆叠三种；空数据 → 空状态；自动防标签溢出 */

export interface BarChartDataPoint {
  label: string
  value: number | number[]
  color?: string | string[]
  tooltip?: string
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
  formatValue?: (n: number) => string
  seriesLabels?: string[]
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
  formatValue,
  seriesLabels,
  className,
}: BarChartProps) {
  const [measureRef, measured] = useMeasuredWidth<HTMLDivElement>()
  if (data.length === 0) {
    return (
      <div ref={measureRef} className={`ui-bar-chart ui-bar-chart--empty ${className ?? ''}`.trim()} style={{ height }}>
        <div className="ui-bar-chart__empty-label">{emptyLabel}</div>
      </div>
    )
  }

  // 左侧留白按 y 轴最大刻度的文字宽度计算（不固定 48px）
  const yMaxForPad = data.reduce((m, d) => Math.max(m, typeof d.value === 'number' ? d.value : (variant === 'stacked' ? d.value.reduce((a, b) => a + b, 0) : Math.max(...d.value))), 0) || 1
  const halfLabel = Math.ceil(Math.max(...data.map((d) => estimateTextWidth(d.label, 11))) / 2)
  const padding = { top: 12, right: Math.max(8, halfLabel), bottom: 28, left: Math.max(showGrid ? Math.ceil(estimateTextWidth((formatValue ?? String)(Math.round(yMaxForPad)), 11)) + 14 : 8, halfLabel) }
  const chartWidth = typeof width === 'number' ? width : Math.max(120, measured)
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
  // 刻度取整：4 段，每段为 1/2/3/4/5×10^k，避免出现 7.5 被四舍五入成 8 这类假刻度
  {
    const raw = yMax / 4
    const mag = Math.pow(10, Math.floor(Math.log10(raw)))
    const step = ([1, 2, 2.5, 3, 4, 5, 10].map((m) => m * mag).find((v) => v >= raw && (mag >= 1 ? Number.isInteger(v) : true)) ?? 10 * mag)
    yMax = (raw < 1 ? 1 : step) * 4
  }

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
          {formatValue ? formatValue(value) : Number.isInteger(value) ? value : value.toFixed(1)}
        </text>
      </g>
    )
  }) : null

  // X 轴标签密度：按可用宽度计算步长，保证标签互不重叠（DESIGN §15A）
  const maxLabelWidth = Math.max(...data.map((d) => estimateTextWidth(d.label, 11))) + 6
  const labelStep = Math.max(1, Math.ceil((maxLabelWidth * data.length) / Math.max(1, plotWidth)))

  const bars = data.map((d, i) => {
    const x = padding.left + i * barGroupWidth + barPadding / 2
    const showLabel = i % labelStep === 0

    if (typeof d.value === 'number') {
      const barHeight = (d.value / yMax) * plotHeight
      const y = padding.top + plotHeight - barHeight
      const barColor = Array.isArray(d.color) ? d.color[0] : (d.color || color)
      return (
        <g key={i}>
          <rect x={x} y={y} width={barWidth} height={barHeight} fill={barColor} rx="2">
            <title>{`${d.label}: ${(formatValue ?? String)(d.value)}`}</title>
          </rect>
          {showLabel && (
            <text x={x + barWidth / 2} y={padding.top + plotHeight + 16} textAnchor="middle" fontSize="11" fill="var(--cw-text-2)">
              {d.label}
              {!showLabel && <title>{d.label}</title>}
            </text>
          )}
          {!showLabel && (
            <text x={x + barWidth / 2} y={padding.top + plotHeight + 16} textAnchor="middle" fontSize="11" fill="transparent" pointerEvents="none">
              <title>{d.label}</title>
            </text>
          )}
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
                <title>{d.tooltip ?? `${d.label} - ${seriesLabels?.[j] ?? `系列 ${j + 1}`}: ${(formatValue ?? String)(v)}`}</title>
              </rect>
            )
          })}
          {showLabel && (
            <text x={x + barWidth / 2} y={padding.top + plotHeight + 16} textAnchor="middle" fontSize="11" fill="var(--cw-text-2)">
              {d.label}
            </text>
          )}
          {!showLabel && (
            <text x={x + barWidth / 2} y={padding.top + plotHeight + 16} textAnchor="middle" fontSize="11" fill="transparent" pointerEvents="none">
              <title>{d.label}</title>
            </text>
          )}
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
              <title>{`${d.label} - ${seriesLabels?.[j] ?? `系列 ${j + 1}`}: ${(formatValue ?? String)(v)}`}</title>
            </rect>
          )
        })}
        {showLabel && (
          <text x={x + (barWidth * values.length) / 2} y={padding.top + plotHeight + 16} textAnchor="middle" fontSize="11" fill="var(--cw-text-2)">
            {d.label}
          </text>
        )}
        {!showLabel && (
          <text x={x + (barWidth * values.length) / 2} y={padding.top + plotHeight + 16} textAnchor="middle" fontSize="11" fill="transparent" pointerEvents="none">
            <title>{d.label}</title>
          </text>
        )}
      </g>
    )
  })

  return (
    <div ref={measureRef} className={`ui-bar-chart ${className ?? ''}`.trim()} role="img" aria-label={formatValue
        ? `柱状图，${data.length} 个数据点。 ${data.map(d => `${d.label}: ${[d.value].flat().map(formatValue).join('、')}`).join('。 ')}`
        : `柱状图，${data.length} 个数据点`}>
      <svg width={chartWidth} height={chartHeight} viewBox={`0 0 ${chartWidth} ${chartHeight}`}>
        <title>{`柱状图：${data.length} 个分类`}</title>
        {gridLines}
        {bars}
      </svg>
    </div>
  )
}
