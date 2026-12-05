import { EmptyState, StatusBadge, StatusSquare } from '@/ui'
import type { SnapProject } from '@/frame/chrome'
import { deriveEmployeeStatus } from './employeeStatus'

export function EmployeesPage({ project, onSelectEmployee, selectedId }: {
  project?: SnapProject; onSelectEmployee?: (id: string) => void; selectedId?: string
}) {
  const people = project?.employees?.filter(person => person.enabled) ?? []
  return <div className="cw-shell__page-content"><div className="cw-shell__list-container">
    <h1 className="cw-shell__page-title">员工</h1>
    {!project ? <EmptyState message="未连接桌面宿主" /> : !people.length ? <EmptyState message="这个项目还没有员工" /> :
      <div className="cw-shell__employees-icon-list" aria-label="员工列表">{people.map(person => {
        const { status, statusLabel } = deriveEmployeeStatus(person, project)
        const position = project.positions?.find(p => p.id === person.positionId)
        const channel = project.channels.find(c => c.id === person.channelId)
        return <button key={person.id} className="cw-shell__employee-icon-item" aria-pressed={person.id === selectedId}
          onClick={() => onSelectEmployee?.(person.id)}>
          <StatusSquare employeeId={person.id} employeeName={person.name} status={status} size={16} />
          <span className="cw-shell__employee-icon-info"><strong className="cw-shell__employee-icon-name">{person.name}</strong>
            <span className="cw-shell__employee-icon-meta">{[position?.name ?? '未知岗位', channel?.name ?? '未知渠道', person.model ?? '未知模型'].join(' · ')}</span></span>
          <StatusBadge status={statusLabel === '空闲' ? 'idle' : status} />
        </button>
      })}</div>}
  </div></div>
}
