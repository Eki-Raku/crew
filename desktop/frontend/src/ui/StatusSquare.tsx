/** StatusSquare 组件（§3.4-①，员工状态方块） */
import './ui.css'

export type StatusType = 'running' | 'waiting' | 'done' | 'failed' | 'unknown' | 'idle'

export interface StatusSquareProps {
  employeeId: string
  employeeName: string
  status: StatusType
  size?: 16 | 24
}

const statusLabels: Record<StatusType, string> = {
  running: '在做',
  waiting: '等你',
  done: '完成',
  failed: '失败',
  unknown: '未知',
  idle: '空闲',
}

// 员工身份色 8 色哈希映射（§6.19）
const employeeColors = [
  'var(--ui-id-1)', // #d9d3f0
  'var(--ui-id-2)', // #cfe0f2
  'var(--ui-id-3)', // #d5eadb
  'var(--ui-id-4)', // #f1e3c6
  'var(--ui-id-5)', // #f0d6d0
  'var(--ui-id-6)', // #d8e6e9
  'var(--ui-id-7)', // #e6dcec
  'var(--ui-id-8)', // #e2e2de
]

function hashEmployeeId(id: string): number {
  let hash = 0
  for (let i = 0; i < id.length; i++) {
    hash = (hash << 5) - hash + id.charCodeAt(i)
    hash = hash & hash
  }
  return Math.abs(hash) % employeeColors.length
}

export function StatusSquare({ employeeId, employeeName, status, size = 16 }: StatusSquareProps) {
  const colorIndex = hashEmployeeId(employeeId)
  const color = employeeColors[colorIndex]
  const initial = employeeName.charAt(0).toUpperCase()
  const statusLabel = statusLabels[status]
  const ariaLabel = `${employeeName} · ${statusLabel}`

  const className = [
    'ui-status-square',
    size === 24 ? 'ui-status-square--24' : '',
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <div className={className} style={{ background: color }} aria-label={ariaLabel}>
      {initial}
      {status !== 'idle' && (
        <span className={`ui-status-square__dot ui-status-square__dot--${status}`} aria-hidden="true" />
      )}
    </div>
  )
}
