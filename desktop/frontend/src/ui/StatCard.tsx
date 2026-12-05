/** StatCard 组件：数字卡片（小标签/大数字/副标签/可选迷你图）§0.6.0 */
import { ReactNode } from 'react'
import './ui.css'

export interface StatCardProps {
  /** 小标签（上方） */
  label: string
  /** 大数字 */
  value: string | number
  /** 副标签（下方，紧凑写法）*/
  subtitle?: string
  /** 可选迷你图（占位，本期不实现）*/
  miniChart?: ReactNode
  /** 点击回调 */
  onClick?: () => void
  /** 自定义类名 */
  className?: string
}

export function StatCard({ label, value, subtitle, miniChart, onClick, className }: StatCardProps) {
  const classes = ['ui-stat-card', onClick && 'ui-stat-card--clickable', className]
    .filter(Boolean)
    .join(' ')

  const Tag = onClick ? 'button' : 'div'

  return (
    <Tag className={classes} onClick={onClick} type={onClick ? 'button' : undefined}>
      <div className="ui-stat-card__label">{label}</div>
      <div className="ui-stat-card__value">{value}</div>
      {subtitle && <div className="ui-stat-card__subtitle">{subtitle}</div>}
      {miniChart && <div className="ui-stat-card__chart">{miniChart}</div>}
    </Tag>
  )
}
