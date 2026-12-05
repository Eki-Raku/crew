/** StatusIcon 组件（§6.9） */
import { IconLoader, IconAlertCircle, IconCheck, IconX, IconHelpCircle, IconCircle } from './icons'
import './ui.css'

export type StatusType = 'running' | 'waiting' | 'done' | 'failed' | 'unknown' | 'idle'

export interface StatusIconProps {
  status: StatusType
  size?: 14 | 16
  decorative?: boolean
}

const statusLabels: Record<StatusType, string> = {
  running: '在做',
  waiting: '等你',
  done: '完成',
  failed: '失败',
  unknown: '未知',
  idle: '空闲',
}

export function StatusIcon({ status, size = 14, decorative = false }: StatusIconProps) {
  const className = `ui-status-icon ui-status-icon--${status}`
  const label = statusLabels[status]

  const iconProps = {
    size,
    className,
    ...(decorative ? { 'aria-hidden': true as const } : { 'aria-label': label }),
  }

  switch (status) {
    case 'running':
      return <IconLoader {...iconProps} />
    case 'waiting':
      return <IconAlertCircle {...iconProps} />
    case 'done':
      return <IconCheck {...iconProps} />
    case 'failed':
      return <IconX {...iconProps} />
    case 'unknown':
      return <IconHelpCircle {...iconProps} />
    case 'idle':
      return <IconCircle {...iconProps} />
  }
}
