/** ActivityTime 组件（§6.14，复用 src/app/time.ts） */
import { formatEventTime } from '../app/time'
import './ui.css'

export interface ActivityTimeProps {
  value: string | null
  precision?: 'minute' | 'second'
}

export function ActivityTime({ value, precision = 'minute' }: ActivityTimeProps) {
  const formatted = formatEventTime(value, { precision })
  const displayValue = formatted || '未知'

  return (
    <time className="ui-activity-time" dateTime={value || undefined} title={value || undefined}>
      {displayValue}
    </time>
  )
}
