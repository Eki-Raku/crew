import { useState } from 'react'
import { AGENDA_ORDER, type AgendaKind, type SnapEmployeeGroup } from '@/frame/chrome'
import { ActivityTime, DataTable, Panel, StatCard, StatusBadge } from '@/ui'
import { groupLabel } from './labels'
import { kindLabels, type WorkRow } from './deskData'

export function WorkStatus({ row }: { row: WorkRow }) {
  const status = ['failed','stopped'].includes(row.state) ? 'failed'
    : ['accepted','closed','dispatched'].includes(row.state) ? 'done'
    : ['starting','running','manager_running'].includes(row.state) ? 'running'
    : row.pending || row.state === 'queued' ? 'waiting' : 'unknown'
  return <span className="cw-shell__meta"><StatusBadge status={status} showLabel={false} />{row.label}</span>
}

export function ManagerDesk({ name, positionName, group, rows, selected, onSelect, onBack, orphan, snapshot }: {
  name: string; positionName?: string; group?: SnapEmployeeGroup; rows: WorkRow[]; selected?: WorkRow; onSelect: (row: WorkRow | undefined) => void
  onBack?: () => void; orphan: boolean; snapshot: boolean
}) {
  const [filter, setFilter] = useState<AgendaKind>()
  const pending = rows.filter(row => row.pending)
  const visible = rows.filter(row => row.pending ? !filter || row.pending === filter : row === selected)
  const hasExecutionReason = rows.some(row => row.unassignedReason === 'execution_group')
  const hasNoManagerReason = rows.some(row => row.unassignedReason !== 'execution_group')
  const orphanSubtitle = hasExecutionReason && !hasNoManagerReason
    ? '负责成员当前属于执行组'
    : hasExecutionReason && hasNoManagerReason
      ? '部分待办缺少负责的管理组成员，或负责成员当前属于执行组'
      : '数据里没有负责的管理组成员'
  return <div className="cw-shell__page-content"><div className="cw-shell__list-container"><div className="cw-shell__desk-heading">
      {onBack && <button type="button" className="cw-shell__desk-back" onClick={onBack}>← 团队</button>}
      <h1 className="cw-shell__page-title">{name} · 办理</h1>
      {!orphan && group && <span className="cw-shell__tag">{groupLabel(group)}</span>}
      {!orphan && positionName && <span className="cw-shell__tag">{positionName}</span>}
      {snapshot && <span className="cw-shell__meta cw-shell__desk-snapshot">只读快照</span>}
    </div>
    {orphan && <p className="cw-shell__desk-subtitle">{orphanSubtitle}</p>}
    <div className="cw-shell__home-stats-grid cw-shell__desk-stats">{AGENDA_ORDER.map(kind =>
      <StatCard key={kind} label={kindLabels[kind]} value={pending.filter(row => row.pending === kind).length}
        className={filter === kind ? 'cw-shell__filter-active' : undefined}
        onClick={() => { const next = filter === kind ? undefined : kind; setFilter(next)
          if (next && selected?.pending !== next) onSelect(undefined)
        }} />)}</div>
    <Panel title={filter ? kindLabels[filter] : '全部待办'}>
      <DataTable items={visible} getRowId={row => row.kind + ':' + row.id}
        selectedId={selected && selected.kind + ':' + selected.id} onRowClick={onSelect}
        emptyText="暂无待办"
        aria-label={group === 'execution' ? '员工待办' : '管理岗待办'} columns={[
          { header: '对象', render: row => row.title, width: '2fr' },
          { header: '类型', render: row => row.kind === 'case' ? '任务书' : '任务' },
          { header: '状态', render: row => <WorkStatus row={row} /> },
          { header: '执行员工', render: row => row.employee },
          { header: '版本', render: row => row.version ?? '未知' },
          { header: '时间', render: row => row.at ? <ActivityTime value={row.at} /> : <span title="创建于记录更新时间之前，没有可显示的时间">—</span> },
        ]} />
    </Panel></div></div>
}
