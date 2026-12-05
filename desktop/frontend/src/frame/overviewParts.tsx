import type { KeyboardEvent as ReactKeyboardEvent, ReactNode } from 'react'
import { formatEventTime, formatEventTimeDetail, sameMinute } from '@/app/time'
import type { TimePrecision } from '@/app/time'
import type { SnapExecution, SnapProject } from './chrome'
import { PHASES, latestOf, selectionKey, taskSource } from './overview'
import type { Phase, PhaseStatus, Scope, Selection, Tone, WorkRow } from './overview'

/** 总览三栏共用的上下文：当前项目、工作范围（左栏）与选中对象（右栏） */
export interface OverviewCtx {
  project: SnapProject
  now: Date
  scope: Scope
  selection?: Selection
  setScope: (scope: Scope) => void
  select: (selection?: Selection) => void
}

export function isSelected(ctx: OverviewCtx, key: string): boolean {
  return selectionKey(ctx.selection) === key
}

export function Chip({ tone, children }: { tone: Tone; children: ReactNode }) {
  return <span className={`ov-chip ov-chip--${tone}`}>{children}</span>
}

/** 容器内上下方向键在 [data-nav-item] 间移动，Home / End 到首尾 */
export function onNavKeys(event: ReactKeyboardEvent<HTMLElement>) {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
  const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[data-nav-item]'))
  const index = items.indexOf(document.activeElement as HTMLElement)
  if (items.length === 0 || (index < 0 && event.key !== 'Home' && event.key !== 'End')) return
  event.preventDefault()
  const next =
    event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? items.length - 1
        : event.key === 'ArrowDown'
          ? Math.min(items.length - 1, index + 1)
          : Math.max(0, index - 1)
  items[next]?.focus()
}

export function Section({
  title,
  count,
  action,
  children,
}: {
  title: string
  count?: number
  action?: ReactNode
  children: ReactNode
}) {
  return (
    <section className="ov-section" aria-label={title}>
      <div className="ov-section__head">
        <h3 className="ov-section__title">
          {title}
          {count !== undefined ? <span className="ov-section__count">{count}</span> : null}
        </h3>
        {action}
      </div>
      {children}
    </section>
  )
}

export function Facts({ rows }: { rows: { label: string; value: ReactNode }[] }) {
  const shown = rows.filter((r) => r.value !== null && r.value !== undefined && r.value !== '')
  if (shown.length === 0) return null
  return (
    <dl className="ov-facts">
      {shown.map((r) => (
        <div key={r.label} className="ov-facts__row">
          <dt>{r.label}</dt>
          <dd>{r.value}</dd>
        </div>
      ))}
    </dl>
  )
}

/** 正式版里这个对象能办的事；评审版只列出，不执行 */
export function RealActions({ items }: { items: string[] }) {
  if (items.length === 0) return null
  return (
    <div className="ov-real" role="note" aria-label="正式版可办">
      <div className="ov-real__head">
        正式版可办<span className="ov-real__edge">评审版不执行</span>
      </div>
      <ul className="ov-real__list">
        {items.map((i) => (
          <li key={i}>{i}</li>
        ))}
      </ul>
    </div>
  )
}

/** 文字链式按钮：在评审版内确实可达的位置或对象 */
export function LinkButton({ onClick, children, label }: { onClick: () => void; children: ReactNode; label?: string }) {
  return (
    <button type="button" className="ov-link" aria-label={label} onClick={onClick}>
      {children}
    </button>
  )
}

/** 同组里有两条落在同一分钟才到秒；跨日带日期 */
export function timeText(
  at: string | null | undefined,
  peers: (string | null | undefined)[],
  now: Date,
  precision?: TimePrecision,
): string | null {
  if (!at) return null
  const clash = peers.filter((p) => sameMinute(p, at)).length > 1
  return formatEventTime(at, { precision: precision ?? (clash ? 'second' : 'minute'), now })
}

export function When({
  at,
  label,
  peers,
  now,
  precision,
}: {
  at?: string | null
  label?: string
  peers?: (string | null | undefined)[]
  now: Date
  precision?: TimePrecision
}) {
  const text = timeText(at, peers ?? [at], now, precision)
  if (!at || !text) return null
  return (
    <time className="ov-when" dateTime={at} title={formatEventTimeDetail(at) ?? undefined}>
      {label ? `${label} ${text}` : text}
    </time>
  )
}

/** 一次执行最近的有据事件：核验 > 交付 > 领取 */
export function runTime(run?: SnapExecution): { label: string; at: string } | null {
  if (!run) return null
  if (run.review?.at) return { label: run.review.outcome === 'accepted' ? '签收' : '退回', at: run.review.at }
  if (run.delivery?.at) return { label: '交付', at: run.delivery.at }
  if (run.claim?.at) return { label: '领取', at: run.claim.at }
  return null
}

export function rowTime(row: WorkRow) {
  return runTime(latestOf(row.task))
}

const STEP_WORD: Record<PhaseStatus, string> = { done: '已完成', active: '进行中', danger: '有失败', pending: '未开始' }
const STEP_MARK: Record<PhaseStatus, string> = { done: '✓', active: '●', danger: '!', pending: '○' }

export function PhaseSteps({ status, large = false }: { status: Record<Phase, PhaseStatus>; large?: boolean }) {
  return (
    <ol className={`ov-steps${large ? ' ov-steps--lg' : ''}`} aria-label="推进阶段">
      {PHASES.map((p) => (
        <li key={p.id} className={`ov-step ov-step--${status[p.id]}`} aria-label={`${p.label}：${STEP_WORD[status[p.id]]}`}>
          <span className="ov-step__mark" aria-hidden="true">
            {STEP_MARK[status[p.id]]}
          </span>
          {p.label}
        </li>
      ))}
    </ol>
  )
}

/** 一条派单 / 任务：标题、负责人、交付版本、状态、有据时间。点选后右栏显示该任务 */
export function WorkRowItem({
  ctx,
  row,
  peers,
  showSource = false,
  compact = false,
}: {
  ctx: OverviewCtx
  row: WorkRow
  peers: (string | null | undefined)[]
  showSource?: boolean
  compact?: boolean
}) {
  const key = `task:${row.task.id}`
  const t = rowTime(row)
  const time = t ? timeText(t.at, peers, ctx.now) : null
  const source = showSource ? taskSource(row.task) : null
  const who = row.employee ?? '未指派'
  const ver = row.version ? `v${row.version}` : null
  // 可访问名称与悬停提示始终带来源，键盘与读屏也能分辨同名任务
  const label = [row.task.title, taskSource(row.task), who, ver, row.state.word, t && time ? `${t.label} ${time}` : null]
    .filter(Boolean)
    .join(' · ')
  return (
    <li>
      <button
        type="button"
        className={`ov-row${compact ? ' ov-row--compact' : ''}`}
        data-nav-item
        data-key={key}
        aria-current={isSelected(ctx, key) ? 'true' : undefined}
        aria-label={label}
        title={label}
        onClick={() => ctx.select({ kind: 'task', id: row.task.id })}
      >
        <span className="ov-row__main">
          <span className="ov-row__title">{row.task.title}</span>
          {source ? <span className="ov-row__source">{source}</span> : null}
        </span>
        <span className="ov-row__who">{who}</span>
        <span className="ov-row__ver">{ver ?? ''}</span>
        <Chip tone={row.state.tone}>{row.state.word}</Chip>
        <span className="ov-row__time">
          {t && time ? (
            <time dateTime={t.at} title={formatEventTimeDetail(t.at) ?? undefined}>{`${t.label} ${time}`}</time>
          ) : null}
        </span>
      </button>
    </li>
  )
}
