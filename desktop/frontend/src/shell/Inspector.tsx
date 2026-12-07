import { useState } from 'react'
/** 新外壳 — 右栏 Inspector 组件（支持模块化任务/任务书/项目概况/主控上下文/员工/团队/岗位/渠道）*/
import { ActivityTime, Button, ChannelIcon, channelShortName, EmptyState, FactTable, InspectorSection, StatusSquare, formatCompactCount } from '@/ui'
import type { FactTableRow } from '@/ui'
import type { SnapChannel, SnapProject } from '@/frame/chrome'
import type { Channel, Employee, MasterOverview, Position, Project, Team } from '@/features/types'
import { latestOf, executionAt } from '@/frame/overview'
import { channelQuota } from '@/frame/chrome'
import type { Selection } from './ShellApp'
import {
  ModularCaseInspector,
  ModularTaskInspector,
  ProjectOverviewInspector,
} from '@/pages/projects/TaskDetailInspector'
import { MasterContextInspector } from '@/pages/conversations/MasterConversationView'
import { deriveEmployeeStatus } from './employeeStatus'
import { employeeGroup, groupLabel } from './labels'
import type { ActiveConversation, Page } from './LeftNav'

interface InspectorProps {
  project?: SnapProject
  projects?: Project[]
  positions?: Position[]
  employees?: Employee[]
  teams?: Team[]
  channels?: Channel[]
  overview?: MasterOverview | null
  selection: Selection
  projectViewMode?: 'matrix' | 'detail'
  activeConversation?: ActiveConversation
  pendingCount?: number
  onSelectTask?: (taskId: string) => void
  onOpenConversation?: (caseId: string) => void
  onEnterProject?: (projectId: string) => void
  onCreateProject?: () => void
  onCreateTask?: () => void
  onEditProject?: () => void
  onEditEmployee?: (employeeId: string) => void
  onEditPosition?: (positionId: string) => void
  onEditTeam?: (teamId: string) => void
  canWrite?: boolean
  activePage: Page
  inDesk?: boolean
}

export function Inspector({
  project,
  projects = [],
  positions = [],
  employees = [],
  teams = [],
  channels = [],
  overview,
  selection,
  projectViewMode = 'matrix',
  activeConversation = null,
  pendingCount,
  onSelectTask,
  onOpenConversation,
  onEnterProject,
  onCreateProject,
  onCreateTask,
  onEditProject,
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
    if (activePage === 'projects' && projectViewMode === 'matrix') return '点击任意项目卡片进入工作区'
    return '选中一项查看详情'
  }

  // 主控对话模式：右栏默认展示 4 模块全局上下文
  if (
    !selection &&
    (activePage === 'master' ||
      (activePage === 'conversations' && activeConversation?.kind === 'master'))
  ) {
    return (
      <MasterContextInspector
        projects={projects}
        teams={teams}
        overview={overview}
        pendingCount={pendingCount}
        onEnterProject={(pid) => onEnterProject?.(pid)}
        onCreateProject={onCreateProject}
        canWrite={canWrite}
      />
    )
  }

  // 管理维对话模式且未点选子任务：右栏默认展示当前管理对话对应任务的 4 模块详情
  if (
    !selection &&
    activePage === 'conversations' &&
    activeConversation?.kind === 'case' &&
    project
  ) {
    const activeCase = project.cases.find((c) => c.id === activeConversation.caseId)
    if (activeCase) {
      return (
        <ModularCaseInspector
          project={project}
          caseItem={activeCase}
          onSelectTask={onSelectTask}
        />
      )
    }
  }

  // 项目空间 L2 工作区未选中具体任务时：右栏展示 4 模块项目概况
  if (!selection && activePage === 'projects' && projectViewMode === 'detail' && project) {
    return (
      <ProjectOverviewInspector
        project={project}
        teams={teams}
        employees={employees}
        onCreateTask={onCreateTask}
        onEditProject={onEditProject}
        canWrite={canWrite}
      />
    )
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
    const alreadyInThisConv =
      activePage === 'conversations' &&
      activeConversation?.kind === 'case' &&
      activeConversation.caseId === caseItem.id
    return (
      <ModularCaseInspector
        project={project}
        caseItem={caseItem}
        onSelectTask={onSelectTask}
        onOpenConversation={alreadyInThisConv ? undefined : onOpenConversation}
      />
    )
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

  return (
    <ModularTaskInspector
      project={project}
      task={task}
      onOpenConversation={onOpenConversation}
    />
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
                  model={emp.model || undefined}
                  channelId={emp.channel_id}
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
          <StatusSquare
            employeeId={empId}
            employeeName={empName}
            model={empModel || undefined}
            provider={channel?.provider}
            channelId={empChannelId || undefined}
            status={empStatus}
            size={16}
          />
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
