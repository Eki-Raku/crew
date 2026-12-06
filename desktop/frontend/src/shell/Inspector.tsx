import { Fragment, useState } from 'react'
/** 新外壳 — 右栏 Inspector 组件（支持任务、任务书、员工、团队、岗位、渠道）*/
import { ActivityTime, Button, ChannelIcon, channelShortName, EmptyState, FactTable, InspectorSection, StatusSquare, formatCompactCount } from '@/ui'
import type { FactTableRow, StatusType } from '@/ui'
import type { SnapChannel, SnapProject, SnapTask } from '@/frame/chrome'
import type { Channel, Employee, MasterOverview, Position, Team } from '@/features/types'
import { latestOf, executionAt, employeeOf } from '@/frame/overview'
import { channelQuota } from '@/frame/chrome'
import type { Selection } from './ShellApp'
import { CaseInspector } from './CaseInspector'
import { deriveEmployeeStatus } from './employeeStatus'
import { employeeGroup, groupLabel } from './labels'
import type { Page } from './LeftNav'

interface InspectorProps {
  project?: SnapProject
  positions?: Position[]
  employees?: Employee[]
  teams?: Team[]
  channels?: Channel[]
  overview?: MasterOverview | null
  selection: Selection
  onSelectTask?: (taskId: string) => void
  onEditEmployee?: (employeeId: string) => void
  onEditPosition?: (positionId: string) => void
  onEditTeam?: (teamId: string) => void
  canWrite?: boolean
  activePage: Page
  inDesk?: boolean
}

export function Inspector({
  project,
  positions = [],
  employees = [],
  teams = [],
  channels = [],
  overview,
  selection,
  onSelectTask,
  onEditEmployee,
  onEditPosition,
  onEditTeam,
  canWrite = true,
  activePage,
  inDesk,
}: InspectorProps) {
  // 根据页面和选中状态确定空状态文案
  const getEmptyMessage = () => {
    if (inDesk) return '选中一项待办查看详情'
    if (activePage === 'positions') return '选中一个岗位查看详情'
    if (activePage === 'team') return '选中团队或成员查看详情'
    if (activePage === 'employees') return '选中一位员工查看详情'
    if (activePage === 'master') return '选中团队或项目查看详情'
    return '选中一项查看详情'
  }

  if (!selection) {
    return (
      <div className="cw-shell__inspector-empty">
        <EmptyState message={getEmptyMessage()} />
      </div>
    )
  }

  if (selection.kind === 'position') {
    const pos = positions.find((p) => p.id === selection.id)
    if (!pos) {
      return (
        <div className="cw-shell__inspector-empty">
          <EmptyState message="该岗位已不存在或已被归档" />
        </div>
      )
    }
    return (
      <PositionInspector
        position={pos}
        employees={employees}
        teams={teams}
        canWrite={canWrite}
        onEditPosition={onEditPosition}
      />
    )
  }

  if (selection.kind === 'team') {
    const team = teams.find((t) => t.id === selection.id)
    if (!team) {
      return (
        <div className="cw-shell__inspector-empty">
          <EmptyState message="该团队已不存在或已被归档" />
        </div>
      )
    }
    return (
      <TeamInspector
        team={team}
        positions={positions}
        employees={employees}
        overview={overview}
        canWrite={canWrite}
        onEditTeam={onEditTeam}
      />
    )
  }

  if (selection.kind === 'employee') {
    const globalEmp = employees.find((e) => e.id === selection.id)
    const snapEmp = project?.employees?.find((e) => e.id === selection.id)
    if (!globalEmp && !snapEmp) {
      return (
        <div className="cw-shell__inspector-empty">
          <EmptyState message="该员工已被删除或不可访问" />
        </div>
      )
    }
    return (
      <EmployeeInspector
        project={project}
        employeeId={selection.id}
        globalEmployee={globalEmp}
        snapEmployee={snapEmp}
        positions={positions}
        teams={teams}
        channels={channels}
        onEditEmployee={onEditEmployee}
        onEditPosition={onEditPosition}
        canWrite={canWrite}
      />
    )
  }

  if (!project) {
    return (
      <div className="cw-shell__inspector-empty">
        <EmptyState message="没有可查看的对象" />
      </div>
    )
  }

  if (selection.kind === 'case') {
    const caseItem = project.cases?.find((c) => c.id === selection.id)
    if (!caseItem) {
      return (
        <div className="cw-shell__inspector-empty">
          <EmptyState message="该任务书已被删除或不可访问" />
        </div>
      )
    }
    return <CaseInspector project={project} caseItem={caseItem} onSelectTask={onSelectTask} />
  }

  if (selection.kind === 'channel') {
    const channel = project.channels?.find((c) => c.id === selection.id)
    if (!channel) {
      return (
        <div className="cw-shell__inspector-empty">
          <EmptyState message="该渠道已被删除或不可访问" />
        </div>
      )
    }
    return <ChannelInspector project={project} channel={channel} />
  }

  // kind === 'task'
  const task = project.tasks.find((t) => t.id === selection.id)
  if (!task) {
    return (
      <div className="cw-shell__inspector-empty">
        <EmptyState message="该任务已被删除或不可访问" />
      </div>
    )
  }

  return <TaskInspector project={project} task={task} />
}

function TaskInspector({ project, task }: { project: SnapProject; task: SnapTask }) {
  const latest = latestOf(task)
  const employee = latest ? employeeOf(project, latest.employeeId) : undefined
  const at = executionAt(latest)

  // 结论推导
  let conclusion = latest ? '未知' : task.state === 'queued' ? '待派发' : '尚未执行'
  if (latest?.review) {
    conclusion = latest.review.outcome === 'accepted' ? '已签收' : '已退回'
  } else if (latest) {
    // 映射执行状态
    const stateMap: Record<string, string> = {
      starting: '启动中',
      running: '执行中',
      delivered: '已交付',
      awaiting_review: '待签收',
      failed: '失败',
      stopped: '已停止',
      unknown: '未知',
    }
    conclusion = stateMap[latest.state] ?? latest.state
  }

  // 获取岗位和渠道·模型信息
  const positionObj = employee ? project.positions?.find((p) => p.id === employee.positionId) : undefined
  const position = positionObj
    ? (employee?.group ? `${positionObj.name} · ${groupLabel(employee.group)}` : positionObj.name)
    : undefined
  const channel = employee ? project.channels.find((c) => c.id === employee.channelId) : undefined
  const channelModelValue = renderChannelModel(channel, employee?.model)

  const latestStatus: StatusType = !latest
    ? 'unknown'
    : latest.review
      ? latest.review.outcome === 'accepted'
        ? 'done'
        : 'waiting'
      : latest.state === 'delivered' || latest.state === 'awaiting_review'
        ? 'waiting'
        : latest.state === 'failed' || latest.state === 'stopped'
          ? 'failed'
          : latest.state === 'unknown'
            ? 'unknown'
            : 'running'

  const facts: FactTableRow[] = [
    {
      label: '谁',
      value: employee ? (
        <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
          <StatusSquare
            employeeId={employee.id}
            employeeName={employee.name}
            status={latestStatus}
            size={16}
          />
          <span>{employee.name}</span>
        </div>
      ) : latest ? (
        '未知'
      ) : (
        '尚未指派'
      ),
    },
    { label: '哪一版', value: latest ? `v${latest.ordinal}` : '尚未执行' },
    { label: '何时', value: at ? <ActivityTime value={at} /> : latest ? '未知' : '尚未执行' },
    { label: '结论', value: conclusion },
  ]

  // 添加岗位和渠道·模型（如果有）
  if (position) {
    facts.push({ label: '岗位', value: position })
  }
  if (channelModelValue) {
    facts.push({ label: '渠道·模型', value: channelModelValue })
  }

  // 获取关联的 Case（用于任务书名称与沟通记录）
  const relatedCase = task.caseId
    ? project.cases.find((c) => c.id === task.caseId)
    : project.cases.find((c) => c.assignmentTaskIds.includes(task.id))

  return (
    <div className="cw-shell__inspector-empty">
      {/* 头部 */}
      <div className="cw-shell__inspector-header">
        <div className="cw-shell__inspector-header-label">任务</div>
        <div className="cw-shell__inspector-header-title">
          {task.title}
        </div>
        {relatedCase && (
          <div className="cw-shell__inspector-header-sub" style={{ fontSize: '12px', color: 'var(--cw-text-3)', marginTop: '2px' }}>
            {relatedCase.title}
          </div>
        )}
      </div>

      {/* 事实表 */}
      <FactTable facts={facts} />

      {/* 折叠区块 1: 沟通记录 */}
      <InspectorSection title="沟通记录" defaultOpen={false}>
        {relatedCase && relatedCase.turns && relatedCase.turns.length > 0 ? (
          <div className="cw-shell__inspector-turn-text">
            {relatedCase.turns.slice(-5).map((turn, idx) => (
              <div key={turn.id} className="cw-shell__inspector-turn" style={{ borderBottom: idx < Math.min(5, relatedCase.turns!.length) - 1 ? '1px solid var(--cw-border)' : 'none' }}>
                <div className="cw-shell__inspector-turn-header">
                  {[
                    turn.at && <ActivityTime key="time" value={turn.at} />,
                    <span key="role" className="cw-shell__inspector-turn-role">{turn.reply ? '经理' : '你'}</span>
                  ].filter(Boolean).map((item, i) => (
                    <Fragment key={i}>{i > 0 && <span className="cw-shell__inspector-turn-sep">·</span>}{item}</Fragment>
                  ))}
                </div>
                <div className="cw-shell__inspector-turn-text">
                  {turn.reply ? turn.reply.substring(0, 60) + (turn.reply.length > 60 ? '…' : '') : turn.text.substring(0, 60) + (turn.text.length > 60 ? '…' : '')}
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="cw-shell__inspector-turn-text">暂无沟通记录</div>
        )}
      </InspectorSection>

      {/* 折叠区块 2: 执行版本 */}
      <InspectorSection title="执行版本" defaultOpen={true}>
        {task.executions && task.executions.length > 0 ? (
          <div className="cw-shell__inspector-timeline">
            {[...task.executions].reverse().map((exec, idx) => {
              const isLatest = idx === 0
              const emp = employeeOf(project, exec.employeeId)
              const time = executionAt(exec)

              // 状态推导
              let status: 'running' | 'waiting' | 'done' | 'failed' = 'running'
              let statusText = '执行中'
              if (exec.review) {
                status = exec.review.outcome === 'accepted' ? 'done' : 'waiting'
                statusText = exec.review.outcome === 'accepted' ? '已签收' : '已退回'
              } else if (exec.state === 'delivered' || exec.state === 'awaiting_review') {
                status = 'waiting'
                statusText = '待签收'
              } else if (exec.state === 'failed' || exec.state === 'stopped' || exec.state === 'unknown') {
                status = 'failed'
                statusText = '失败'
              }

              return (
                <div key={exec.id} className="cw-shell__inspector-timeline-node">
                  <div className="cw-shell__inspector-timeline-icon">
                    {emp ? (
                      <StatusSquare employeeId={emp.id} employeeName={emp.name} status={status} size={16} />
                    ) : (
                      <div style={{ width: '14px', height: '14px', borderRadius: '50%', background: 'var(--cw-fill-selected)' }} />
                    )}
                    {idx < task.executions!.length - 1 && (
                      <div className="cw-shell__inspector-timeline-line" />
                    )}
                  </div>
                  <div className="cw-shell__inspector-timeline-content">
                    <div className="cw-shell__inspector-timeline-row">
                      {[
                        <span key="v" className="cw-shell__inspector-timeline-title">v{exec.ordinal}</span>,
                        <span key="status">{statusText}</span>,
                        isLatest && <span key="latest" style={{ fontSize: '11px', color: 'var(--cw-text-3)' }}>最新</span>
                      ].filter(Boolean).map((item, i) => (
                        <Fragment key={i}>{i > 0 && <span className="cw-shell__meta-sep">·</span>}{item}</Fragment>
                      ))}
                    </div>
                    {time && (
                      <div className="cw-shell__inspector-timeline-time">
                        <ActivityTime value={time} />
                      </div>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        ) : (
          <div className="cw-shell__inspector-turn-text">暂无执行版本</div>
        )}
      </InspectorSection>

      {/* 折叠区块 3: 产物 */}
      <InspectorSection title="产物" defaultOpen={false}>
        {latest?.artifactVersion ? (
          <div className="cw-shell__inspector-turn-text">
            产物版本：{latest.artifactVersion}
          </div>
        ) : task.executions && task.executions.some((e) => e.artifactVersion) ? (
          <div className="cw-shell__inspector-turn-text">
            {task.executions
              .filter((e) => e.artifactVersion)
              .map((e) => `v${e.ordinal}: ${e.artifactVersion}`)
              .join(', ')}
          </div>
        ) : (
          <div className="cw-shell__inspector-turn-text">暂无产物</div>
        )}
      </InspectorSection>
    </div>
  )
}

function PositionInspector({
  position,
  employees,
  teams,
  canWrite,
  onEditPosition,
}: {
  position: Position
  employees: Employee[]
  teams: Team[]
  canWrite: boolean
  onEditPosition?: (positionId: string) => void
}) {
  const assigned = employees.filter((e) => e.position_id === position.id)
  const enabledCount = assigned.filter((e) => e.enabled).length
  const disabledCount = assigned.length - enabledCount
  const refTeams = teams.filter((t) => !t.archived && t.roles.some((r) => r.position_id === position.id))
  const promptLen = position.prompt.trim().length

  const facts: FactTableRow[] = [
    { label: '所属分组', value: groupLabel(position.group) },
    {
      label: '担任员工',
      value:
        disabledCount > 0
          ? `${formatCompactCount(enabledCount)} 人 · ${formatCompactCount(disabledCount)} 停用`
          : `${formatCompactCount(enabledCount)} 人`,
    },
    {
      label: '引用团队',
      value: refTeams.length > 0 ? refTeams.map((t) => t.name).join('、') : '未被团队引用',
    },
    {
      label: '提示词字数',
      value: promptLen > 0 ? `${formatCompactCount(promptLen)} 字` : '未填写',
    },
  ]

  return (
    <div className="cw-shell__inspector-empty">
      <div className="cw-shell__inspector-header">
        <div className="cw-shell__inspector-header-row">
          <div className="cw-shell__inspector-header-label">岗位</div>
          {onEditPosition && (
            <Button
              variant="ghost"
              size="sm"
              disabled={!canWrite}
              title={!canWrite ? '只读预览模式，无法修改' : undefined}
              onClick={() => onEditPosition(position.id)}
            >
              编辑岗位
            </Button>
          )}
        </div>
        <div className="cw-shell__inspector-header-title">{position.name}</div>
      </div>

      <FactTable facts={facts} />

      <InspectorSection title="岗位提示词" defaultOpen={true}>
        {position.prompt.trim() ? (
          <div className="cw-shell__inspector-prompt-body cw-shell__inspector-prompt-body--expanded">
            {position.prompt}
          </div>
        ) : (
          <div className="cw-shell__inspector-turn-text">未填写岗位提示词</div>
        )}
      </InspectorSection>

      <InspectorSection title="担任该岗位的员工" defaultOpen={true}>
        {assigned.length === 0 ? (
          <div className="cw-shell__inspector-turn-text">暂无员工担任该岗位</div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
            {assigned.map((emp) => (
              <div key={emp.id} style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px' }}>
                <StatusSquare
                  employeeId={emp.id}
                  employeeName={emp.name}
                  status={emp.enabled ? 'idle' : 'unknown'}
                  size={16}
                />
                <span>{emp.name}</span>
                {!emp.enabled && <span className="cw-shell__disabled-badge">已停用</span>}
              </div>
            ))}
          </div>
        )}
      </InspectorSection>
    </div>
  )
}

function TeamInspector({
  team,
  positions,
  employees,
  overview,
  canWrite,
  onEditTeam,
}: {
  team: Team
  positions: Position[]
  employees: Employee[]
  overview?: MasterOverview | null
  canWrite: boolean
  onEditTeam?: (teamId: string) => void
}) {
  const posMap = new Map(positions.map((p) => [p.id, p]))
  const empMap = new Map(employees.map((e) => [e.id, e]))
  const members = team.members.map((m) => empMap.get(m.employee_id)).filter((e): e is Employee => Boolean(e))
  const mgmtCount = members.filter((e) => employeeGroup(e, posMap) === 'management').length
  const execCount = members.filter((e) => employeeGroup(e, posMap) === 'execution').length
  const filledPos = new Set(members.filter((e) => e.enabled).map((e) => e.position_id))
  const vacantCount = team.roles.filter((r) => !filledPos.has(r.position_id)).length
  const ovTeam = overview?.teams.find((t) => t.id === team.id)

  const facts: FactTableRow[] = [
    { label: '管理组人数', value: `${formatCompactCount(mgmtCount)} 人` },
    { label: '执行组人数', value: `${formatCompactCount(execCount)} 人` },
    { label: '未填岗位空缺', value: formatCompactCount(vacantCount) },
    { label: '已绑定任务', value: formatCompactCount(ovTeam?.tasks.total ?? 0) },
    { label: '涉及项目数', value: formatCompactCount(ovTeam?.projects.length ?? 0) },
  ]

  const rolePositions = team.roles
    .map((r) => posMap.get(r.position_id))
    .filter((p): p is Position => p !== undefined && !p.archived)

  return (
    <div className="cw-shell__inspector-empty">
      <div className="cw-shell__inspector-header">
        <div className="cw-shell__inspector-header-row">
          <div className="cw-shell__inspector-header-label">团队</div>
          {onEditTeam && (
            <Button
              variant="ghost"
              size="sm"
              disabled={!canWrite}
              title={!canWrite ? '只读预览模式，无法修改' : undefined}
              onClick={() => onEditTeam(team.id)}
            >
              编辑团队
            </Button>
          )}
        </div>
        <div className="cw-shell__inspector-header-title">{team.name}</div>
      </div>

      <FactTable facts={facts} />

      <InspectorSection title="模板岗位清单" defaultOpen={true}>
        {rolePositions.length === 0 ? (
          <div className="cw-shell__inspector-turn-text">尚未配置模板岗位槽位</div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '12px' }}>
            {rolePositions.map((p) => {
              const filled = filledPos.has(p.id)
              return (
                <div key={p.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span>
                    {p.name} · {groupLabel(p.group)}
                  </span>
                  <span style={{ color: filled ? 'var(--cw-status-done)' : 'var(--cw-status-waiting)' }}>
                    {filled ? '已填充' : '空缺'}
                  </span>
                </div>
              )
            })}
          </div>
        )}
      </InspectorSection>
    </div>
  )
}

function EmployeeInspector({
  project,
  employeeId,
  globalEmployee,
  snapEmployee,
  positions,
  teams,
  channels,
  onEditEmployee,
  onEditPosition,
  canWrite = true,
}: {
  project?: SnapProject
  employeeId?: string
  globalEmployee?: Employee
  snapEmployee?: NonNullable<SnapProject['employees']>[number]
  positions: Position[]
  teams: Team[]
  channels: Channel[]
  onEditEmployee?: (employeeId: string) => void
  onEditPosition?: (positionId: string) => void
  canWrite?: boolean
}) {
  const [promptExpanded, setPromptExpanded] = useState(false)
  const snapEmp = snapEmployee ?? project?.employees?.find((e) => e.id === (globalEmployee?.id ?? employeeId))
  const empId = globalEmployee?.id ?? snapEmp?.id ?? ''
  const empName = globalEmployee?.name ?? snapEmp?.name ?? '未知'
  const empPosId = globalEmployee?.position_id ?? snapEmp?.positionId ?? ''
  const empChannelId = globalEmployee?.channel_id ?? snapEmp?.channelId ?? ''
  const empModel = globalEmployee?.model ?? snapEmp?.model ?? ''
  const empDuty = globalEmployee?.instructions ?? snapEmp?.duty ?? ''
  const empEnabled = globalEmployee?.enabled ?? snapEmp?.enabled ?? true

  const position =
    positions.find((p) => p?.id === empPosId) ??
    project?.positions?.find((p) => p?.id === empPosId)
  const empGroup = position?.group ?? snapEmp?.group
  const channel =
    channels.find((c) => c.id === empChannelId) ??
    project?.channels?.find((c) => c.id === empChannelId)

  const empTeams = teams.filter((t) => !t.archived && t.members.some((m) => m.employee_id === empId))

  const empTasks = (project?.tasks ?? []).filter((t) => {
    const latest = latestOf(t)
    return latest?.employeeId === empId || latest?.employee === empName
  })

  const sortedTasks = empTasks.sort((a, b) => {
    const aAt = executionAt(latestOf(a))
    const bAt = executionAt(latestOf(b))
    if (!aAt) return 1
    if (!bAt) return -1
    return bAt.localeCompare(aAt)
  })

  const latestTask = sortedTasks[0]
  const latestAt = latestTask ? executionAt(latestOf(latestTask)) : null
  const empStatus =
    snapEmp && project
      ? deriveEmployeeStatus(snapEmp, project).status
      : empEnabled
        ? 'idle'
        : 'unknown'

  const facts: FactTableRow[] = [
    {
      label: '岗位',
      value: position ? <span className="cw-shell__tag">{position.name}</span> : '未知',
    },
    {
      label: '所属分组',
      value: empGroup ? `${groupLabel(empGroup)}（来自岗位）` : '未知',
    },
    {
      label: '所属团队',
      value: empTeams.length > 0 ? empTeams.map((t) => t.name).join('、') : '未加入团队',
    },
    {
      label: '渠道·模型',
      value: renderChannelModel(channel, empModel) ?? '未知',
    },
    {
      label: '最近活动',
      value: latestAt ? <ActivityTime value={latestAt} /> : '未知',
    },
  ]

  const promptText = position?.prompt?.trim() ?? ''

  return (
    <div className="cw-shell__inspector-empty">
      <div className="cw-shell__inspector-header">
        <div className="cw-shell__inspector-header-row">
          <div className="cw-shell__inspector-header-label">员工</div>
          {onEditEmployee && (
            <Button
              variant="ghost"
              size="sm"
              disabled={!canWrite}
              title={!canWrite ? '只读预览模式，无法修改' : undefined}
              onClick={() => onEditEmployee(empId)}
            >
              编辑
            </Button>
          )}
        </div>
        <div className="cw-shell__inspector-header-title">
          <StatusSquare employeeId={empId} employeeName={empName} status={empStatus} size={16} />
          <span>{empName}</span>
          {!empEnabled && <span className="cw-shell__disabled-badge">已停用</span>}
        </div>
      </div>

      <FactTable facts={facts} />

      <InspectorSection
        title="岗位提示词"
        defaultOpen={true}
        action={
          position && onEditPosition ? (
            <Button
              variant="ghost"
              size="sm"
              disabled={!canWrite}
              title={!canWrite ? '只读预览模式，无法修改' : undefined}
              onClick={() => onEditPosition(position.id)}
            >
              编辑岗位
            </Button>
          ) : undefined
        }
      >
        {promptText ? (
          <div className="cw-shell__inspector-prompt">
            <div
              className={`cw-shell__inspector-prompt-body${promptExpanded ? ' cw-shell__inspector-prompt-body--expanded' : ''}`}
              title={promptText}
            >
              {promptText}
            </div>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setPromptExpanded((prev) => !prev)}
            >
              {promptExpanded ? '收起' : '展开全文'}
            </Button>
          </div>
        ) : (
          <div className="cw-shell__inspector-turn-text">该岗位未填写岗位提示词</div>
        )}
      </InspectorSection>

      <InspectorSection title="专属工作说明" defaultOpen={false}>
        {empDuty.trim() ? (
          <div className="cw-shell__inspector-prompt">
            <div className="cw-shell__inspector-prompt-body cw-shell__inspector-prompt-body--expanded">
              {empDuty}
            </div>
            <div className="cw-shell__inspector-turn-text">补充在岗位提示词之后</div>
          </div>
        ) : (
          <div className="cw-shell__inspector-turn-text">未填写</div>
        )}
      </InspectorSection>
    </div>
  )
}

function renderChannelModel(channel: SnapChannel | undefined, model: string | null | undefined) {
  if (!channel && !model) return null
  return (
    <span className="cw-shell__channel-model">
      {channel && (
        <span className="cw-shell__channel-inline" title={channel.name}>
          <ChannelIcon id={channel.id} provider={channel.provider} size={14} />
          {channelShortName(channel)}
        </span>
      )}
      {channel && model ? ' · ' : null}
      {model}
    </span>
  )
}

function ChannelInspector({
  channel,
}: {
  project: SnapProject
  channel: { id: string; name: string }
}) {
  const quota = channelQuota(channel as any, new Date())

  let statusText = '未知'
  if (quota) {
    if (quota.status === 'measured' && quota.windows.length > 0) {
      const w = quota.windows[0]
      statusText = `${w.label} 剩余 ${w.pct}%`
    } else if (quota.status === 'failed') {
      statusText = '读取失败'
    } else if (quota.status === 'stale') {
      statusText = '已过期'
    } else if (quota.status === 'estimated') {
      statusText = '仅有估算'
    } else if (quota.status === 'unsampled') {
      statusText = '未采样'
    }
  }

  const facts: FactTableRow[] = [
    { label: '额度状态', value: statusText },
    { label: '采样方式', value: '待接入' },
  ]

  return (
    <div className="cw-shell__inspector-empty">
      <div className="cw-shell__inspector-header">
        <div className="cw-shell__inspector-header-label">渠道</div>
        <div className="cw-shell__inspector-header-title">
          {channel.name}
        </div>
      </div>

      <FactTable facts={facts} />
    </div>
  )
}
