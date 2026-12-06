import { Button, ChannelIcon, channelShortName, DataTable, EmptyState, formatCompactCount, Panel, SettingsGroup, SettingsRow, StatusBadge, StatusSquare } from '@/ui'
import type { SnapProject } from '@/frame/chrome'
import { deriveEmployeeStatus } from './employeeStatus'
import { type WorkRow, unassigned } from './deskData'

export function TeamPage({ project, emptyProject, rows = [], onDesk, onSelectEmployee }: {
  project?: SnapProject; emptyProject?: boolean; rows?: WorkRow[]; onDesk?: (id: string) => void; onSelectEmployee?: (id: string) => void
}) {
  if (!project) {
    return emptyProject ? (
      <div className="cw-shell__page-content">
        <div className="cw-shell__list-container">
          <h1 className="cw-shell__page-title">团队</h1>
          <EmptyState title="本机还没有项目" message="创建或导入项目后，可在这里查看团队与岗位分工。" />
        </div>
      </div>
    ) : <EmptyState message="未连接桌面宿主" />
  }
  const employees = project.employees ?? []
  const managers = new Set(project.cases.map(c => c.managerId))
  const pending = rows.filter(row => row.pending)
  function entry(id: string) {
    return <span className="cw-shell__desk-entry"><Button size="sm" variant="secondary" onClick={() => onDesk?.(id)}>
      待办 {formatCompactCount(pending.filter(row => row.owner === id).length)}</Button></span>
  }
  return <div className="cw-shell__page-content"><div className="cw-shell__list-container">
    <h1 className="cw-shell__page-title">团队</h1>
    {!employees.some(person => person.enabled) && <EmptyState message="这个项目还没有员工" />}
    {project.positions?.map(position => {
      const members = employees.filter(e => e.positionId === position.id)
      const visible = members.filter(e => e.enabled)
      const management = members.some(e => managers.has(e.id)) || /项目经理|协调员/.test(position.name)
      return <section key={position.id} className="cw-shell__position">
        <SettingsGroup title={position.name + ' · ' + formatCompactCount(visible.length) + ' 人'}>{visible.map(person => {
          const { status } = deriveEmployeeStatus(person, project)
          const channel = project.channels.find(c => c.id === person.channelId)
          const channelFullName = channel?.name ?? '未知渠道'
          return <SettingsRow key={person.id} label="" className="cw-shell__member"><button onClick={() => onSelectEmployee?.(person.id)}>
            <StatusSquare employeeId={person.id} employeeName={person.name} status={status} size={16} />
            <strong>{person.name}</strong>{managers.has(person.id) && <span className="cw-shell__role-badge">项目经理</span>}
            <span className="cw-shell__member-status"><StatusBadge status={status} /></span>
            <span className="cw-shell__member-meta">
              <span className="cw-shell__channel-inline" title={channelFullName}>
                {channel && <ChannelIcon id={channel.id} provider={channel.provider} size={14} />}
                {channel ? channelShortName(channel) : '未知渠道'}
              </span>
              {' · '}
              {person.model ?? '未知模型'}
            </span>
          </button></SettingsRow>
        })}</SettingsGroup>{management && entry(position.id)}
      </section>
    })}
    {pending.some(row => row.owner === unassigned) && <section className="cw-shell__position">
      <SettingsGroup title="未归属管理岗"><SettingsRow label="归属原因">数据里没有负责的项目经理</SettingsRow></SettingsGroup>
      {entry(unassigned)}</section>}
    <Panel title="项目材料（只读）"><DataTable items={project.materials ?? []} aria-label="项目材料（只读）"
      getRowId={m => m.path} columns={[{ header: '路径', render: m => m.path, width: '2fr' },
        { header: '大小', render: m => m.bytes + ' 字节' }, { header: '版本', render: m => m.version.slice(0, 8) }]} />
      {!project.materials?.length && <p>暂无</p>}</Panel>
  </div></div>
}
