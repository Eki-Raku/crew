/** 右栏模块化四分区 Inspector：任务详情（含「联络管理岗」直达对话入口）与项目概况 */
import { ActivityTime, Button, FactTable, InspectorSection, StatusBadge, StatusSquare, formatCompactCount } from '@/ui'
import type { FactTableRow, StatusType } from '@/ui'
import { MessageSquare } from '@/ui/icons'
import type { SnapCase, SnapProject, SnapTask } from '@/frame/chrome'
import type { Employee, Team } from '@/features/types'
import { employeeOf, executionAt, latestOf } from '@/frame/overview'
import { caseStateLabel, groupLabel, taskStateLabel } from '@/shell/labels'
import './ProjectSpace.css'

function caseBadgeStatus(state: string): StatusType {
  if (state === 'discussing' || state === 'ready_to_dispatch') return 'waiting'
  if (state === 'manager_running' || state === 'dispatched') return 'running'
  if (state === 'completed' || state === 'accepted') return 'done'
  if (state === 'failed') return 'failed'
  return 'unknown'
}

function taskBadgeStatus(state: string): StatusType {
  if (state === 'awaiting_review' || state === 'returned' || state === 'queued') return 'waiting'
  if (state === 'starting' || state === 'running') return 'running'
  if (state === 'accepted') return 'done'
  if (state === 'failed' || state === 'stopped') return 'failed'
  return 'unknown'
}

export function ModularCaseInspector({
  project,
  caseItem,
  onSelectTask,
  onOpenConversation,
}: {
  project: SnapProject
  caseItem: SnapCase
  onSelectTask?: (taskId: string) => void
  onOpenConversation?: (caseId: string) => void
}) {
  const isSolo = caseItem.binding?.kind === 'employee'
  const statusLabel = caseStateLabel(caseItem.state)
  const managerEmp = caseItem.managerId
    ? project.employees?.find((e) => e.id === caseItem.managerId)
    : undefined
  const managerPos = managerEmp
    ? project.positions?.find((p) => p.id === managerEmp.positionId)
    : undefined
  const managerText = managerEmp
    ? managerPos
      ? `${managerEmp.name} · ${managerPos.name}`
      : managerEmp.name
    : '未指定'

  const latestTurn = caseItem.turns?.at(-1)
  const lastTurnAt = latestTurn?.at ?? caseItem.lastTurn?.at

  const facts: FactTableRow[] = isSolo
    ? [
        { label: '模式', value: '单人任务' },
        { label: '执行员工', value: managerText },
        { label: '当前状态', value: statusLabel },
        { label: '方案版本', value: caseItem.planVersion !== null ? `v${caseItem.planVersion}` : '—' },
        { label: '最近更新', value: lastTurnAt ? <ActivityTime value={lastTurnAt} /> : '—' },
      ]
    : [
        { label: '指派团队', value: caseItem.teamName || '未指定团队' },
        { label: '管理负责人', value: managerText },
        { label: '当前状态', value: statusLabel },
        { label: '方案版本', value: caseItem.planVersion !== null ? `v${caseItem.planVersion}` : '—' },
        { label: '最近更新', value: lastTurnAt ? <ActivityTime value={lastTurnAt} /> : '—' },
      ]

  const assignments = (caseItem.assignmentTaskIds ?? [])
    .map((id) => project.tasks.find((t) => t.id === id))
    .filter((t): t is SnapTask => Boolean(t))

  const recentTurns = (caseItem.turns ?? []).slice(-3)
  const briefText = caseItem.brief?.markdown ?? ''

  return (
    <div className="cw-mod-inspector" aria-label="任务详情分区面板">
      {/* 模块 1：身份与主操作区 */}
      <section className="cw-mod-card cw-mod-card--hero" aria-label="任务身份与主操作">
        <div className="cw-mod-card__kicker">
          <span>{isSolo ? '单人任务' : '团队任务'}</span>
          <StatusBadge status={caseBadgeStatus(caseItem.state)} label={statusLabel} />
        </div>
        <h3 className="cw-mod-card__title">{caseItem.title}</h3>
        <div className="cw-mod-card__sub">所属项目：{project.name}</div>
        {onOpenConversation && (
          <div className="cw-mod-card__cta">
            <Button
              variant="primary"
              size="sm"
              onClick={() => onOpenConversation(caseItem.id)}
            >
              <MessageSquare size={14} />
              {isSolo ? '与该员工对话' : '联络管理岗 · 进入对话'}
            </Button>
          </div>
        )}
      </section>

      {/* 模块 2：核心事实区 */}
      <section className="cw-mod-card" aria-label="核心事实">
        <div className="cw-mod-card__section-title">核心事实</div>
        <FactTable facts={facts} />
      </section>

      {/* 模块 3：分工进度与交付产物区 */}
      <section className="cw-mod-card" aria-label="分工进度与产物">
        <div className="cw-mod-card__kicker">
          <span>{isSolo ? '交付进展' : '分工进度与产物'}</span>
          <span>{formatCompactCount(assignments.length)} 项</span>
        </div>
        {assignments.length === 0 ? (
          <div className="cw-mod-card__sub">暂无已拆分的分工子任务</div>
        ) : (
          <div className="cw-mod-subtask-list">
            {assignments.map((t) => {
              const latest = latestOf(t)
              const emp = latest ? employeeOf(project, latest.employeeId) : undefined
              return (
                <button
                  key={t.id}
                  type="button"
                  className="cw-mod-subtask-btn"
                  onClick={() => onSelectTask?.(t.id)}
                >
                  <div className="cw-mod-subtask-btn__left">
                    {emp && (
                      <StatusSquare
                        employeeId={emp.id}
                        employeeName={emp.name}
                        model={emp.model ?? undefined}
                        provider={project.channels.find((c) => c.id === emp.channelId)?.provider}
                        channelId={emp.channelId ?? undefined}
                        status={taskBadgeStatus(t.state)}
                        size={16}
                      />
                    )}
                    <span className="cw-mod-subtask-btn__title">{t.title}</span>
                  </div>
                  <StatusBadge status={taskBadgeStatus(t.state)} label={taskStateLabel(t.state)} />
                </button>
              )
            })}
          </div>
        )}
      </section>

      {/* 模块 4：上下文与历史引用区 */}
      <section className="cw-mod-card" aria-label="上下文与历史引用">
        <div className="cw-mod-card__section-title">上下文与历史引用</div>
        {recentTurns.length > 0 ? (
          <div>
            {recentTurns.map((turn) => (
              <div key={turn.id} className="cw-mod-turn-item">
                <div className="cw-mod-turn-item__meta">
                  {turn.reply ? (isSolo ? managerEmp?.name ?? '员工' : '管理负责人') : '你'}
                  {turn.at ? <> · <ActivityTime value={turn.at} /></> : null}
                </div>
                <div className="cw-mod-turn-item__body">
                  {(turn.reply || turn.text).slice(0, 90)}
                  {(turn.reply || turn.text).length > 90 ? '…' : ''}
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="cw-mod-card__sub">尚无沟通记录</div>
        )}
        {briefText && (
          <InspectorSection title={`任务书原文（${caseItem.brief?.name ?? 'Brief'}）`} defaultOpen={false}>
            <div className="cw-mod-turn-item__body" style={{ whiteSpace: 'pre-wrap' }}>
              {briefText.slice(0, 500)}
              {briefText.length > 500 ? '…' : ''}
            </div>
          </InspectorSection>
        )}
      </section>
    </div>
  )
}

export function ModularTaskInspector({
  project,
  task,
  onOpenConversation,
}: {
  project: SnapProject
  task: SnapTask
  onOpenConversation?: (caseId: string) => void
}) {
  const latest = latestOf(task)
  const employee = latest ? employeeOf(project, latest.employeeId) : undefined
  const at = executionAt(latest)
  const positionObj = employee ? project.positions?.find((p) => p.id === employee.positionId) : undefined
  const relatedCase = task.caseId
    ? project.cases.find((c) => c.id === task.caseId)
    : project.cases.find((c) => c.assignmentTaskIds.includes(task.id))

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
      label: '执行员工',
      value: employee ? (
        <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
          <StatusSquare
            employeeId={employee.id}
            employeeName={employee.name}
            model={employee.model ?? undefined}
            provider={project.channels.find((c) => c.id === employee.channelId)?.provider}
            channelId={employee.channelId ?? undefined}
            status={latestStatus}
            size={16}
          />
          <span>{employee.name}</span>
        </div>
      ) : (
        '尚未指派'
      ),
    },
    {
      label: '岗位',
      value: positionObj
        ? employee?.group
          ? `${positionObj.name} · ${groupLabel(employee.group)}`
          : positionObj.name
        : '—',
    },
    { label: '当前版本', value: latest ? `v${latest.ordinal}` : '尚未执行' },
    { label: '最近更新', value: at ? <ActivityTime value={at} /> : '—' },
    { label: '产物版本', value: latest?.artifactVersion ?? '暂无产物' },
  ]

  return (
    <div className="cw-mod-inspector" aria-label="子任务详情分区面板">
      {/* 模块 1：身份与主操作区 */}
      <section className="cw-mod-card cw-mod-card--hero">
        <div className="cw-mod-card__kicker">
          <span>{relatedCase ? '分工子任务' : '单人任务'}</span>
          <StatusBadge status={taskBadgeStatus(task.state)} label={taskStateLabel(task.state)} />
        </div>
        <h3 className="cw-mod-card__title">{task.title}</h3>
        {relatedCase && <div className="cw-mod-card__sub">所属任务：{relatedCase.title}</div>}
        {relatedCase && onOpenConversation && (
          <div className="cw-mod-card__cta">
            <Button
              variant="primary"
              size="sm"
              onClick={() => onOpenConversation(relatedCase.id)}
            >
              <MessageSquare size={14} />
              联络管理岗 · 进入对话
            </Button>
          </div>
        )}
      </section>

      {/* 模块 2：核心事实区 */}
      <section className="cw-mod-card">
        <div className="cw-mod-card__section-title">核心事实</div>
        <FactTable facts={facts} />
      </section>

      {/* 模块 3：执行版本与交付产物区 */}
      <section className="cw-mod-card">
        <div className="cw-mod-card__kicker">
          <span>执行版本与产物</span>
          <span>{formatCompactCount(task.executions?.length ?? 0)} 版</span>
        </div>
        {task.executions && task.executions.length > 0 ? (
          <div className="cw-mod-subtask-list">
            {[...task.executions].reverse().map((exec) => (
              <div key={exec.id} className="cw-mod-turn-item">
                <div className="cw-mod-turn-item__meta">
                  v{exec.ordinal} · {exec.review ? (exec.review.outcome === 'accepted' ? '已签收' : '已退回') : taskStateLabel(exec.state)}
                </div>
                <div className="cw-mod-turn-item__body">
                  {exec.artifactVersion ? `产物：${exec.artifactVersion}` : '尚无交付产物'}
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="cw-mod-card__sub">暂无执行记录</div>
        )}
      </section>

      {/* 模块 4：关联上下文 */}
      <section className="cw-mod-card">
        <div className="cw-mod-card__section-title">上下文与历史引用</div>
        <div className="cw-mod-card__sub">
          所属项目：{project.name}
          {relatedCase ? ` · 任务书「${relatedCase.title}」` : ''}
        </div>
      </section>
    </div>
  )
}

export function ProjectOverviewInspector({
  project,
  teams,
  employees,
  onCreateTask,
  onEditProject,
  canWrite,
}: {
  project: SnapProject
  teams: Team[]
  employees: Employee[]
  onCreateTask?: () => void
  onEditProject?: () => void
  canWrite: boolean
}) {
  const boundTeamIds = new Set(
    project.cases.map((c) => c.teamId).filter((id): id is string => Boolean(id)),
  )
  const activeTeams = teams.filter((t) => boundTeamIds.has(t.id))
  const empById = new Map(employees.map((e) => [e.id, e]))

  const childTaskIds = new Set(
    project.cases.flatMap((c) => c.assignmentTaskIds ?? []),
  )
  const standaloneTasksCount = project.tasks.filter(
    (t) => !t.caseId && !childTaskIds.has(t.id),
  ).length
  const subTasksCount = project.tasks.length - standaloneTasksCount
  const totalTopLevelTasks = project.cases.length + standaloneTasksCount

  const facts: FactTableRow[] = [
    { label: '工作目录', value: project.directory || '未配置' },
    { label: '全部任务', value: formatCompactCount(totalTopLevelTasks) },
    { label: '分工子任务', value: formatCompactCount(subTasksCount) },
    { label: '文档与资产', value: formatCompactCount(project.materials?.length ?? 0) },
  ]

  return (
    <div className="cw-mod-inspector" aria-label="项目概况分区面板">
      {/* 模块 1：项目身份与快捷动作 */}
      <section className="cw-mod-card cw-mod-card--hero">
        <div className="cw-mod-card__kicker">
          <span>项目概况</span>
        </div>
        <h3 className="cw-mod-card__title">{project.name}</h3>
        <div style={{ display: 'flex', gap: '8px' }}>
          {onCreateTask && (
            <Button variant="primary" size="sm" disabled={!canWrite} onClick={onCreateTask}>
              新建任务
            </Button>
          )}
          {onEditProject && (
            <Button variant="secondary" size="sm" disabled={!canWrite} onClick={onEditProject}>
              编辑项目
            </Button>
          )}
        </div>
      </section>

      {/* 模块 2：核心事实 */}
      <section className="cw-mod-card">
        <div className="cw-mod-card__section-title">项目信息</div>
        <FactTable facts={facts} />
      </section>

      {/* 模块 3：参与团队 */}
      <section className="cw-mod-card">
        <div className="cw-mod-card__kicker">
          <span>参与团队</span>
          <span>{formatCompactCount(activeTeams.length)} 个</span>
        </div>
        {activeTeams.length === 0 ? (
          <div className="cw-mod-card__sub">暂无已绑定任务的团队；点击任务列表中的任意任务可在此展开详情与联络管理岗。</div>
        ) : (
          <div className="cw-mod-subtask-list">
            {activeTeams.map((t) => (
              <div key={t.id} className="cw-mod-turn-item">
                <div style={{ fontWeight: 600, fontSize: '12px' }}>{t.name}</div>
                <div className="cw-mod-turn-item__meta">
                  {t.members
                    .map((m) => empById.get(m.employee_id)?.name)
                    .filter(Boolean)
                    .join('、') || '暂无成员'}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* 模块 4：操作提示 */}
      <section className="cw-mod-card">
        <div className="cw-mod-card__section-title">交互引导</div>
        <div className="cw-mod-card__sub">
          点击中栏任务列表中的任意任务，即可在此展开模块化详情并一键联络管理岗进入对话。
        </div>
      </section>
    </div>
  )
}
