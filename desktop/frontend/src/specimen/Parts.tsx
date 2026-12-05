/** 样板页可复用组件(Parts.tsx) — 壳、对比、各节全部复用这些组件 */
import { IconAlertCircle, IconCheck, IconHelpCircle, IconLoader, IconX } from './icons'
import type { EmployeeStatus } from './data'

/** 员工状态方块(16×16,角点6px,§3.4-①) */
export function EmployeeBadge({
  status,
  color,
  initial,
  size = 16,
}: {
  status: EmployeeStatus
  color: string
  initial: string
  size?: 16 | 24
}) {
  const dotSize = size === 16 ? 6 : 8
  const fontSize = size === 16 ? '11px' : '13px'

  return (
    <div
      className={`sp-employee-badge sp-employee-badge--${status}`}
      style={{
        position: 'relative',
        width: `${size}px`,
        height: `${size}px`,
        borderRadius: '4px',
        background: color,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        fontSize,
        fontWeight: 600,
        color: 'var(--cw-text)',
        flexShrink: 0,
      }}
      aria-label={`${initial} · ${status}`}
    >
      {initial}
      {status !== 'unknown' && (
        <span
          className={`sp-employee-dot sp-employee-dot--${status}`}
          style={{
            position: 'absolute',
            right: '-2px',
            bottom: '-2px',
            width: `${dotSize}px`,
            height: `${dotSize}px`,
            borderRadius: '50%',
            background: `var(--cw-status-${status})`,
            outline: '2px solid var(--cw-canvas)',
          }}
          aria-hidden="true"
        />
      )}
    </div>
  )
}

/** 四段阶段条(4×64,段高4,间距2,圆角2,§3.4-②) */
export function StageBar({
  current,
  status,
}: {
  current: number // -1未知 0沟通 1派发 2执行 3核验
  status: 'done' | 'running' | 'waiting' | 'failed'
}) {
  const stages = ['沟通', '派发', '执行', '核验']
  const segmentWidth = 14 // (64 - 3*2) / 4 = 14.5,取14让浏览器自己分配剩余0.5

  // 处理未知阶段
  if (current === -1) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '4px', flexShrink: 0 }}>
        <div style={{ display: 'flex', gap: '2px', width: '64px' }}>
          {stages.map((_, i) => (
            <div
              key={i}
              style={{
                width: `${segmentWidth}px`,
                height: '4px',
                borderRadius: '2px',
                background: 'var(--cw-fill-selected)',
              }}
            />
          ))}
        </div>
        <div
          style={{
            fontSize: '11px',
            lineHeight: 1.3,
            color: 'var(--cw-text-3)',
            whiteSpace: 'nowrap',
            width: '96px',
            textAlign: 'right',
          }}
        >
          未知
        </div>
      </div>
    )
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '4px', flexShrink: 0 }}>
      <div style={{ display: 'flex', gap: '2px', width: '64px' }}>
        {stages.map((_, i) => {
          let bgColor = 'var(--cw-fill-selected)' // 未到段
          if (i < current) bgColor = 'var(--cw-text-2)' // 已完成段
          else if (i === current) bgColor = `var(--cw-status-${status})` // 当前段

          return (
            <div
              key={i}
              style={{
                width: `${segmentWidth}px`,
                height: '4px',
                borderRadius: '2px',
                background: bgColor,
              }}
            />
          )
        })}
      </div>
      <div
        style={{
          fontSize: '11px',
          lineHeight: 1.3,
          color: 'var(--cw-text-3)',
          whiteSpace: 'nowrap',
          width: '96px',
          textAlign: 'right',
        }}
      >
        {stages[current]} · {status === 'done' ? '完成' : status === 'failed' ? '失败' : status === 'waiting' ? '等你' : status === 'running' ? '在做' : '未知'}
      </div>
    </div>
  )
}

/** 「等谁」句式(§3.4-③) */
export function WaitingLine({
  employeeName,
  employeeColor,
  employeeInitial,
  isWaitingYou,
}: {
  employeeId: string
  employeeName: string
  employeeColor: string
  employeeInitial: string
  isWaitingYou: boolean
}) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '13px' }}>
      <IconAlertCircle size={14} style={{ color: isWaitingYou ? 'var(--cw-status-waiting)' : 'var(--cw-text)' }} />
      <span style={{ color: isWaitingYou ? 'var(--cw-status-waiting)' : 'var(--cw-text)' }}>等</span>
      {isWaitingYou ? (
        <span style={{ color: 'var(--cw-status-waiting)', fontWeight: 600 }}>你</span>
      ) : (
        <>
          <EmployeeBadge status="running" color={employeeColor} initial={employeeInitial} />
          <span>{employeeName}</span>
        </>
      )}
    </div>
  )
}

/** 状态图标(14px) */
export function StatusIcon({ status, size = 14 }: { status: EmployeeStatus; size?: 14 | 16 }) {
  const colorVar = `var(--cw-status-${status})`
  const style = { color: colorVar }

  switch (status) {
    case 'running':
      return <IconLoader size={size} style={style} />
    case 'waiting':
      return <IconAlertCircle size={size} style={style} />
    case 'done':
      return <IconCheck size={size} style={style} />
    case 'failed':
      return <IconX size={size} style={style} />
    case 'unknown':
      return <IconHelpCircle size={size} style={style} />
  }
}

/** 任务行(单行40,双行56,§6.10 新结构) */
export function TaskRow({
  title,
  status,
  employeeColor,
  employeeInitial,
  employeeName,
  version,
  time,
  stage,
  stageStatus,
  isSelected,
  onClick,
  twoLine,
  waitingLine,
}: {
  title: string
  status: EmployeeStatus
  employeeColor: string
  employeeInitial: string
  employeeName?: string
  version: number
  time: string
  stage: number
  stageStatus: 'done' | 'running' | 'waiting' | 'failed'
  isSelected?: boolean
  onClick?: () => void
  twoLine?: boolean
  waitingLine?: React.ReactNode
}) {
  return (
    <button
      className="sp-list-row"
      role="option"
      aria-selected={isSelected}
      onClick={onClick}
      style={{
        display: 'flex',
        alignItems: twoLine ? 'flex-start' : 'center',
        gap: '8px',
        width: '100%',
        minHeight: twoLine ? '56px' : '40px',
        padding: '0 8px',
        borderRadius: '6px',
        background: isSelected ? 'var(--cw-fill-selected)' : 'transparent',
        fontWeight: isSelected ? 600 : 400,
        color: 'var(--cw-text)',
        fontSize: 'var(--cw-size-body)',
        lineHeight: 1.5,
        textAlign: 'left',
        cursor: 'pointer',
        border: 'none',
        boxSizing: 'border-box',
        transition: 'background var(--cw-motion-fast) var(--cw-motion-ease)',
      }}
      onMouseEnter={(e) => {
        if (!isSelected) e.currentTarget.style.background = 'var(--cw-fill-hover)'
      }}
      onMouseLeave={(e) => {
        if (!isSelected) e.currentTarget.style.background = 'transparent'
      }}
    >
      {twoLine ? (
        <>
          <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0, gap: '4px', paddingTop: '8px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <StatusIcon status={status} size={14} />
              <span style={{ flex: 1, minWidth: 0 }}>{title}</span>
            </div>
            <div style={{ fontSize: '12px', color: 'var(--cw-text-2)', display: 'flex', alignItems: 'center', gap: '8px' }}>
              {waitingLine}
              <span style={{ color: 'var(--cw-text-3)' }}>·</span>
              <span style={{ fontFamily: 'var(--cw-font-mono)', fontVariantNumeric: 'tabular-nums' }}>v{version}</span>
              <span style={{ color: 'var(--cw-text-3)' }}>·</span>
              <span>{time}</span>
            </div>
          </div>
          <div style={{ paddingTop: '8px', display: 'flex', alignItems: 'center', flexShrink: 0 }}>
            <StageBar current={stage} status={stageStatus} />
          </div>
        </>
      ) : (
        <>
          <StatusIcon status={status} size={14} />
          <span style={{ flex: '0 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{title}</span>
          <span style={{ fontSize: '12px', color: 'var(--cw-text-3)' }}>·</span>
          <EmployeeBadge status={status} color={employeeColor} initial={employeeInitial} />
          {employeeName && <span style={{ fontSize: '12px', color: 'var(--cw-text-2)' }}>{employeeName}</span>}
          <span style={{ fontSize: '12px', color: 'var(--cw-text-3)' }}>·</span>
          <span style={{ fontSize: '12px', color: 'var(--cw-text-2)', fontFamily: 'var(--cw-font-mono)', fontVariantNumeric: 'tabular-nums', flexShrink: 0 }}>v{version}</span>
          <span style={{ fontSize: '12px', color: 'var(--cw-text-3)' }}>·</span>
          <span style={{ fontSize: '12px', color: 'var(--cw-text-2)', flexShrink: 0 }}>{time}</span>
          <span style={{ marginLeft: 'auto', flexShrink: 0, display: 'flex' }}>
            <StageBar current={stage} status={stageStatus} />
          </span>
        </>
      )}
    </button>
  )
}
