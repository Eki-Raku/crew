import { formatEventTime, formatEventTimeDetail, formatEventTimeRaw } from '../app/time'

export interface ActivityTimeProps {
  /** 事件自身的 UTC RFC3339 时间；没有有效证据时不传 */
  at?: string | null
  /** true 为核对视图：显示日期、时分秒与时区 */
  detail?: boolean
  className?: string
}

/**
 * 跨页统一的活动时间显示（依据 advisory-input/时间显示组件.md 与 事件时间契约.md）。
 * - 普通视图：本机时区到分；今天显示 HH:mm，跨日带日期。
 * - 核对视图（detail）：日期 + 时分秒 + 时区，用于分辨同一分钟内的先后。
 * - 没有有效证据时不渲染任何时间，绝不借用其他事件的时间。
 * - 原始 UTC ISO 保留在 title 与 time.dateTime；显示精度不改变存储。
 * - 业务标签（交付于 / 退回登记 / 签收登记 / 采样）由调用方按真实来源决定，本组件不生成标签。
 */
export function ActivityTime({ at, detail = false, className }: ActivityTimeProps) {
  const raw = formatEventTimeRaw(at)
  const text = detail ? formatEventTimeDetail(at) : formatEventTime(at)
  if (!raw || !text) return null
  return (
    <time
      className={['cw-activity-time', className ?? ''].filter(Boolean).join(' ')}
      dateTime={raw}
      title={raw}
    >
      {text}
    </time>
  )
}
