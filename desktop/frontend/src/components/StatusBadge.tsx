import { Badge } from './Badge'
import type { BadgeTone } from './Badge'

/**
 * 任务/验收路径的通用状态词表。
 * 业务侧如需不同措辞，传 label 覆盖；如需新状态，用 tone 直通。
 */
export type WorkStatus =
  | 'draft'
  | 'ready'
  | 'dispatching'
  | 'running'
  | 'awaiting_signoff'
  | 'accepted'
  | 'returned'
  | 'failed'
  | 'cancelled'

export const STATUS_META: Record<WorkStatus, { label: string; tone: BadgeTone }> = {
  draft: { label: '草稿', tone: 'neutral' },
  ready: { label: '待派发', tone: 'info' },
  dispatching: { label: '派发中', tone: 'accent' },
  running: { label: '执行中', tone: 'accent' },
  awaiting_signoff: { label: '待签收', tone: 'warning' },
  accepted: { label: '已签收', tone: 'success' },
  returned: { label: '已退回', tone: 'danger' },
  failed: { label: '失败', tone: 'danger' },
  cancelled: { label: '已取消', tone: 'neutral' },
}

export function statusLabel(status: WorkStatus): string {
  return STATUS_META[status].label
}

export function statusTone(status: WorkStatus): BadgeTone {
  return STATUS_META[status].tone
}

export interface StatusBadgeProps {
  status: WorkStatus
  /** 覆盖默认中文措辞 */
  label?: string
  size?: 'sm' | 'md'
  className?: string
}

export function StatusBadge({ status, label, size = 'sm', className }: StatusBadgeProps) {
  const meta = STATUS_META[status]
  return (
    <Badge tone={meta.tone} size={size} dot className={className}>
      {label ?? meta.label}
    </Badge>
  )
}
