/** StageBar 组件（§3.4-②，四段阶段条） */
import './ui.css'

export type StageStatus = 'running' | 'waiting' | 'done' | 'failed'

export interface StageBarProps {
  current: 0 | 1 | 2 | 3 | null
  status: StageStatus
}

const stages = ['沟通', '派发', '执行', '核验']

const statusLabels: Record<StageStatus, string> = {
  running: '在做',
  waiting: '等你',
  done: '完成',
  failed: '失败',
}

export function StageBar({ current, status }: StageBarProps) {
  if (current === null) {
    const ariaLabel = '阶段：未知'
    return (
      <div className="ui-stage-bar" aria-label={ariaLabel}>
        <div className="ui-stage-bar__segments">
          {stages.map((_, i) => (
            <div
              key={i}
              className="ui-stage-bar__segment"
              style={{ background: 'var(--cw-fill-selected)' }}
            />
          ))}
        </div>
        <div className="ui-stage-bar__label">未知</div>
      </div>
    )
  }

  const statusLabel = statusLabels[status]
  const ariaLabel = `阶段 ${current + 1}/4：${stages[current]}，${statusLabel}`

  return (
    <div className="ui-stage-bar" aria-label={ariaLabel}>
      <div className="ui-stage-bar__segments">
        {stages.map((_, i) => {
          let bgColor = 'var(--cw-fill-selected)' // 未到段
          if (i < current) {
            bgColor = 'var(--cw-text-2)' // 已完成段
          } else if (i === current) {
            bgColor = `var(--cw-status-${status})` // 当前段
          }

          return (
            <div
              key={i}
              className="ui-stage-bar__segment"
              style={{ background: bgColor }}
            />
          )
        })}
      </div>
      <div className="ui-stage-bar__label">
        {stages[current]} · {statusLabel}
      </div>
    </div>
  )
}
