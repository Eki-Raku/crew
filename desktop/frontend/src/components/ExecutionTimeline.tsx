import type { ReactNode } from 'react'
import { Badge } from './Badge'
import type { BadgeTone } from './Badge'

export type TimelineTone = BadgeTone

export interface ExecutionTimelineNode {
  id: string
  title: string
  actor?: string
  statusLabel: string
  tone: TimelineTone
  /** 非颜色状态符号，如 ✓ / ! / ● / ↻ */
  symbol?: string
  meta?: string
  detail?: ReactNode
  actions?: ReactNode
  active?: boolean
}

export interface ExecutionTimelineProps {
  items: ExecutionTimelineNode[]
  selectedId?: string
  onSelect?: (id: string) => void
  emptyTitle?: string
  emptyDescription?: string
  ariaLabel?: string
  className?: string
}

const DEFAULT_SYMBOL: Record<TimelineTone, string> = {
  neutral: '○',
  info: '●',
  accent: '▸',
  success: '✓',
  warning: '!',
  danger: '✕',
}

/**
 * 真实事件与版本执行轨迹：基于实际执行、领取回执、交付产物、退回与接续记录绘制纵向时间线；
 * 支持点选节点同步右栏详情，真实数据稀少时自然留空态，不伪造进度百分比。
 */
export function ExecutionTimeline({
  items,
  selectedId,
  onSelect,
  emptyTitle = '暂无执行轨迹',
  emptyDescription = '派发任务给执行员工后，领取、交付、退回与签收事件会按时间顺序记录在此。',
  ariaLabel = '执行与交付轨迹',
  className,
}: ExecutionTimelineProps) {
  if (items.length === 0) {
    return (
      <div className={['cw-timeline-empty', className ?? ''].filter(Boolean).join(' ')}>
        <div className="cw-timeline-empty__title">{emptyTitle}</div>
        <div className="cw-timeline-empty__desc">{emptyDescription}</div>
      </div>
    )
  }

  return (
    <ol className={['cw-timeline', className ?? ''].filter(Boolean).join(' ')} aria-label={ariaLabel}>
      {items.map((node, index) => {
        const isLast = index === items.length - 1
        const isSelected = selectedId !== undefined ? selectedId === node.id : Boolean(node.active)
        const interactive = typeof onSelect === 'function'

        const headerContent = (
          <>
            <div className="cw-timeline__head">
              {isSelected ? (
                <span className="cw-timeline__selected-mark" aria-hidden="true">
                  ▸
                </span>
              ) : null}
              <span className="cw-timeline__title">{node.title}</span>
              {node.actor ? <span className="cw-timeline__actor">{node.actor}</span> : null}
              <Badge tone={node.tone}>{node.statusLabel}</Badge>
            </div>
            {node.meta ? <div className="cw-timeline__meta">{node.meta}</div> : null}
          </>
        )

        return (
          <li
            key={node.id}
            className={[
              'cw-timeline__item',
              `cw-timeline__item--${node.tone}`,
              isSelected ? 'cw-timeline__item--active' : '',
            ]
              .filter(Boolean)
              .join(' ')}
            aria-current={isSelected ? 'step' : undefined}
          >
            <div className="cw-timeline__rail" aria-hidden="true">
              <span className="cw-timeline__marker">{node.symbol ?? DEFAULT_SYMBOL[node.tone]}</span>
              {!isLast ? <span className="cw-timeline__line" /> : null}
            </div>
            <div className="cw-timeline__content">
              {interactive ? (
                <button
                  type="button"
                  className="cw-timeline__select-btn"
                  aria-pressed={isSelected}
                  onClick={() => onSelect(node.id)}
                >
                  {headerContent}
                </button>
              ) : (
                headerContent
              )}
              {node.detail ? <div className="cw-timeline__detail">{node.detail}</div> : null}
              {node.actions ? <div className="cw-timeline__actions">{node.actions}</div> : null}
            </div>
          </li>
        )
      })}
    </ol>
  )
}
