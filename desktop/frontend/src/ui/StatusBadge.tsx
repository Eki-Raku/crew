/** StatusBadge 组件：紧凑状态徽标（图标+文字，无底无框）§0.6.0 */
import { StatusIcon, StatusType } from './StatusIcon'
import './ui.css'

export interface StatusBadgeProps {
  status: StatusType
  /** 是否显示文字标签 */
  showLabel?: boolean
  /** 自定义类名 */
  className?: string
}

const statusLabels: Record<StatusType, string> = {
  running: '在做',
  waiting: '等你',
  done: '完成',
  failed: '失败',
  unknown: '未知',
  idle: '空闲',
}

export function StatusBadge({ status, showLabel = true, className }: StatusBadgeProps) {
  const classes = ['ui-status-badge', className].filter(Boolean).join(' ')
  const label = statusLabels[status]

  return (
    <div className={classes}>
      <StatusIcon status={status} size={14} decorative={showLabel} />
      {showLabel && <span className="ui-status-badge__label">{label}</span>}
    </div>
  )
}
