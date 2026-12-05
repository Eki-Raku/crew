import { useState } from 'react'
import { ActivityTime, EmptyState, FilterChips, GroupBySelect, GroupedList, SearchInput, StatusBadge, StatusSquare, Toolbar } from '@/ui'
import { channelQuotaText, type SnapProject } from '@/frame/chrome'
import { deriveEmployeeStatus } from './employeeStatus'

const groupOptions = [
  { value: 'none', label: '不分组' }, { value: 'project', label: '按项目' },
  { value: 'channel', label: '按渠道' }, { value: 'position', label: '按角色' },
]

export function EmployeesPage({ project, onSelectEmployee, selectedId, now = new Date() }: {
  project?: SnapProject; onSelectEmployee?: (id: string) => void; selectedId?: string; now?: Date
}) {
  const [group, setGroup] = useState('none')
  const [query, setQuery] = useState('')
  const [models, setModels] = useState(new Set<string>())
  const people = project?.employees?.filter(person => person.enabled) ?? []
  const chips = [...new Set(people.map(person => person.model || '未知'))].map(id => ({ id, label: id }))
  const filtered = people.filter(person => person.name.toLowerCase().includes(query.trim().toLowerCase())
    && (!models.size || models.has(person.model || '未知')))
  const groups = new Map<string, typeof people>()
  for (const person of filtered) {
    let label = '全部员工'
    if (group === 'project') label = project?.name || '未知'
    if (group === 'channel') label = project?.channels.find(c => c.id === person.channelId)?.name || '未知'
    if (group === 'position') label = project?.positions?.find(p => p.id === person.positionId)?.name || '未知'
    const items = groups.get(label)
    if (items) items.push(person)
    else groups.set(label, [person])
  }
  return <div className="cw-shell__page-content"><div className="cw-shell__list-container">
    <h1 className="cw-shell__page-title">员工</h1>
    {!project ? <EmptyState message="未连接桌面宿主" /> : <>
      <Toolbar filters={<>
        <GroupBySelect value={group} options={groupOptions} onChange={setGroup} />
        <SearchInput value={query} onChange={setQuery} placeholder="按名字搜索" />
        <FilterChips chips={chips} selected={models} onChange={setModels} />
      </>} actions={<span>{filtered.length} / {people.length}</span>} />
      <GroupedList groups={Array.from(groups, ([label, items]) => ({ key: label, label, items }))}
        className="cw-shell__employees-icon-list" emptyLabel={people.length ? '没有匹配的员工' : '这个项目还没有员工'}
        renderItem={person => {
          const { status, statusLabel, lastAt } = deriveEmployeeStatus(person, project)
          const position = project.positions?.find(p => p.id === person.positionId)
          const channel = project.channels.find(c => c.id === person.channelId)
          return <button className="cw-shell__employee-icon-item" aria-pressed={person.id === selectedId}
            onClick={() => onSelectEmployee?.(person.id)}>
            <StatusSquare employeeId={person.id} employeeName={person.name} status={status} size={16} />
            <span className="cw-shell__employee-icon-info"><strong className="cw-shell__employee-icon-name">{person.name}</strong>
              <span className="cw-shell__employee-icon-meta">{[position?.name || '未知', channel?.name || '未知', person.model || '未知'].join(' · ')}</span></span>
            <small>最近活动 <ActivityTime value={lastAt} /></small>
            <small>额度 {channel ? channelQuotaText(channel, now) : '未知'}</small>
            <StatusBadge status={statusLabel === '空闲' ? 'idle' : status} />
          </button>
        }} />
    </>}
  </div></div>
}
