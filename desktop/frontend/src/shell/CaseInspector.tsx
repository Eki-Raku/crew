/** 任务书 Inspector（右栏）*/
import { Fragment } from 'react'
import { FactTable, InspectorSection, ActivityTime } from '@/ui'
import type { FactTableRow } from '@/ui'
import type { SnapProject, SnapCase } from '@/frame/chrome'
import { caseStateLabel, taskStateLabel } from './labels'

interface CaseInspectorProps {
  project: SnapProject
  caseItem: SnapCase
  onSelectTask?: (taskId: string) => void
}

export function CaseInspector({ project, caseItem, onSelectTask }: CaseInspectorProps) {
  // 状态映射
  const statusLabel = caseStateLabel(caseItem.state)

  const isSolo = caseItem.binding?.kind === 'employee'

  // 负责人/单人执行员工名称与岗位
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
    : '未知'
  const manager = <span title={managerText}>{managerText}</span>

  // 参与员工名称
  const participantNames =
    caseItem.employeeIds && caseItem.employeeIds.length > 0
      ? caseItem.employeeIds
          .map((id) => project.employees?.find((e) => e.id === id)?.name ?? '未知')
          .join('、')
      : '无'

  // 最近沟通（即使缺少时间戳也显示发言人与「时间未知」）
  const latestTurn = caseItem.turns?.at(-1)
  const lastTurnAt = latestTurn?.at ?? caseItem.lastTurn?.at
  const lastTurnSpeaker = latestTurn
    ? (latestTurn.reply ? (isSolo ? managerEmp?.name ?? '员工' : '经理') : '你')
    : caseItem.lastTurn
      ? (caseItem.lastTurn.replied ? (isSolo ? managerEmp?.name ?? '员工' : '经理') : '你')
      : null

  const recentTurnValue = lastTurnSpeaker
    ? <>{lastTurnSpeaker} · {lastTurnAt ? <ActivityTime value={lastTurnAt} /> : '时间未知'}</>
    : '暂无沟通'

  const facts: FactTableRow[] = isSolo
    ? [
        { label: '模式', value: '单人任务 · 直接对话' },
        { label: '执行员工', value: manager },
        { label: '状态', value: statusLabel },
        {
          label: '当前版本',
          value: caseItem.planVersion !== null ? `v${caseItem.planVersion}` : '未知',
        },
        { label: '最近沟通', value: recentTurnValue },
        { label: '结论', value: statusLabel },
      ]
    : [
        { label: '指派团队', value: caseItem.teamName || '未知' },
        { label: '负责人', value: manager },
        { label: '状态', value: statusLabel },
        {
          label: '方案版本',
          value: caseItem.planVersion !== null ? `v${caseItem.planVersion}` : '未知',
        },
        { label: '执行成员', value: participantNames },
        { label: '最近沟通', value: recentTurnValue },
      ]

  // 任务书原文
  const briefText = caseItem.brief?.markdown ?? ''
  const briefPreview =
    briefText.length > 600
      ? briefText.substring(0, 600) + `…（共 ${briefText.length} 字）`
      : briefText || '暂无原文'
  const briefBytes = caseItem.brief?.bytes ?? 0

  // 分工任务列表
  const assignmentTasks =
    caseItem.assignmentTaskIds
      ?.map((taskId) => {
        const task = project.tasks.find((t) => t.id === taskId)
        return task
          ? {
              id: task.id,
              title: task.title,
              state: task.state,
            }
          : null
      })
      .filter((t): t is NonNullable<typeof t> => t !== null) ?? []

  // 沟通记录（最近 5 条）
  const turns = caseItem.turns?.slice(-5) ?? []

  return (
    <div className="cw-shell__inspector-empty">
      {/* 头部 */}
      <div className="cw-shell__inspector-header">
        <div className="cw-shell__inspector-header-label" style={{ fontSize: '11px', color: 'var(--cw-text-3)' }}>
          任务书
        </div>
        <div className="cw-shell__inspector-header-title">{caseItem.title}</div>
      </div>

      {/* 事实表 */}
      <FactTable facts={facts} />

      {/* 任务书原文 */}
      <InspectorSection title="任务书原文" defaultOpen={false}>
        <div style={{ fontSize: '12px', color: 'var(--cw-text-2)', marginBottom: '8px' }}>
          {caseItem.brief?.name ?? '未知'} · {briefBytes} 字节
        </div>
        <div
          style={{
            fontSize: '12px',
            color: 'var(--cw-text)',
            whiteSpace: 'pre-wrap',
            wordBreak: 'break-word',
          }}
        >
          {briefPreview}
        </div>
      </InspectorSection>

      {/* 分工任务（仅团队任务显示） */}
      {!isSolo && (
        <InspectorSection title="分工任务" defaultOpen={true}>
        {assignmentTasks.length > 0 ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            {assignmentTasks.map((task) => (
              <button
                key={task.id}
                type="button"
                onClick={() => onSelectTask?.(task.id)}
                style={{
                  all: 'unset',
                  display: 'block',
                  cursor: 'pointer',
                  padding: '8px',
                  borderRadius: '6px',
                  fontSize: '12px',
                  color: 'var(--cw-text)',
                }}
                onMouseEnter={(e) => {
                  e.currentTarget.style.background = 'var(--cw-fill-hover)'
                }}
                onMouseLeave={(e) => {
                  e.currentTarget.style.background = 'transparent'
                }}
              >
                <div style={{ fontWeight: 600, marginBottom: '4px' }}>{task.title}</div>
                <div style={{ fontSize: '11px', color: 'var(--cw-text-2)' }}>
                  {taskStateLabel(task.state)}
                </div>
              </button>
            ))}
          </div>
        ) : (
          <div style={{ fontSize: '12px', color: 'var(--cw-text-2)' }}>暂无分工任务</div>
        )}
        </InspectorSection>
      )}

      {/* 沟通记录 */}
      <InspectorSection title="沟通记录" defaultOpen={false}>
        {turns.length > 0 ? (
          <div className="cw-shell__inspector-turn-text">
            {turns.map((turn, idx) => (
              <div
                key={turn.id}
                className="cw-shell__inspector-turn"
                style={{
                  borderBottom: idx < turns.length - 1 ? '1px solid var(--cw-border)' : 'none',
                }}
              >
                <div className="cw-shell__inspector-turn-header">
                  {[
                    turn.at && <ActivityTime key="time" value={turn.at} />,
                    <span key="role" className="cw-shell__inspector-turn-role">
                      {turn.reply ? '经理' : '你'}
                    </span>,
                  ]
                    .filter(Boolean)
                    .map((item, i) => (
                      <Fragment key={i}>
                        {i > 0 && <span className="cw-shell__inspector-turn-sep">·</span>}
                        {item}
                      </Fragment>
                    ))}
                </div>
                <div className="cw-shell__inspector-turn-text">
                  {turn.reply
                    ? turn.reply.substring(0, 60) + (turn.reply.length > 60 ? '…' : '')
                    : turn.text.substring(0, 60) + (turn.text.length > 60 ? '…' : '')}
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="cw-shell__inspector-turn-text">暂无沟通记录</div>
        )}
      </InspectorSection>
    </div>
  )
}
