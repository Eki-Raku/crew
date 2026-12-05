/** WaitingLine 组件（§3.4-③，「等谁」句式） */
import { StatusSquare } from './StatusSquare'
import { IconAlertCircle } from './icons'
import './ui.css'

export interface WaitingLineProps {
  employeeId: string
  employeeName: string | null
  object: string
  isWaitingYou: boolean
}

export function WaitingLine({ employeeId, employeeName, object, isWaitingYou }: WaitingLineProps) {
  const displayName = employeeName || '未知'
  const className = isWaitingYou ? 'ui-waiting-line ui-waiting-line--waiting-you' : 'ui-waiting-line'

  return (
    <div className={className}>
      <IconAlertCircle size={14} />
      {isWaitingYou ? (
        <span style={{ fontWeight: 'var(--cw-weight-medium)' }}>等你</span>
      ) : (
        <>
          <span style={{ fontWeight: 'var(--cw-weight-medium)' }}>等</span>
          <StatusSquare
            employeeId={employeeId}
            employeeName={displayName}
            status="running"
            size={16}
          />
          <span style={{ color: 'var(--cw-text)' }}>{displayName}</span>
        </>
      )}
      <span style={{ color: 'var(--cw-text-3)' }}>·</span>
      <span style={{ color: isWaitingYou ? 'var(--cw-status-waiting)' : 'var(--cw-text)', fontWeight: 'var(--cw-weight-medium)' }}>
        {object}
      </span>
    </div>
  )
}
