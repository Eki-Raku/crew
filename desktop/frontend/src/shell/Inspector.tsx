/** 新外壳 — 右栏 Inspector 组件 */
import { EmptyState, FactTable, InspectorSection, StatusSquare, ActivityTime } from '@/ui'
import type { FactTableRow } from '@/ui'
import type { SnapProject, SnapTask } from '@/frame/chrome'
import { latestOf, executionAt, employeeOf, positionName } from '@/frame/overview'

interface InspectorProps {
  project?: SnapProject
  selectedTaskId?: string
}

export function Inspector({ project, selectedTaskId }: InspectorProps) {
  if (!project) {
    return (
      <div style={{ padding: '16px' }}>
        <EmptyState message="没有可查看的对象" />
      </div>
    )
  }

  if (!selectedTaskId) {
    return (
      <div style={{ padding: '16px' }}>
        <EmptyState message="选中一条任务书查看详情" />
      </div>
    )
  }

  const task = project.tasks.find((t) => t.id === selectedTaskId)
  if (!task) {
    return (
      <div style={{ padding: '16px' }}>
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
  const position = employee ? positionName(project, employee) : undefined
  const channel = employee ? project.channels.find((c) => c.id === employee.channelId) : undefined
  const channelModel = [channel?.name, employee?.model].filter(Boolean).join(' · ')

  const facts: FactTableRow[] = [
    {
      label: '谁',
      value: employee ? (
        <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
          <StatusSquare
            employeeId={employee.id}
            employeeName={employee.name}
            status={latest?.state === 'awaiting_review' ? 'waiting' : latest?.state === 'failed' ? 'failed' : 'running'}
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
  if (channelModel) {
    facts.push({ label: '渠道·模型', value: channelModel })
  }

  // 获取关联的 Case（用于沟通记录）
  const relatedCase = task.caseId ? project.cases.find((c) => c.id === task.caseId) : undefined

  return (
    <div style={{ padding: '16px' }}>
      {/* 头部 */}
      <div style={{ marginBottom: '16px' }}>
        <div style={{ fontSize: '11px', color: 'var(--cw-text-3)', marginBottom: '4px' }}>
          {task.caseId ? '任务书' : '固定目标'}
        </div>
        <div style={{ fontSize: '15px', fontWeight: 600, color: 'var(--cw-text)', lineHeight: 1.3 }}>
          {task.title}
        </div>
      </div>

      {/* 事实表 */}
      <FactTable facts={facts} />

      {/* 折叠区块 1: 沟通记录 */}
      <InspectorSection title="沟通记录" defaultOpen={false}>
        {relatedCase && relatedCase.turns && relatedCase.turns.length > 0 ? (
          <div style={{ fontSize: '12px', color: 'var(--cw-text-2)' }}>
            {relatedCase.turns.slice(-5).map((turn, idx) => (
              <div key={turn.id} style={{ marginBottom: '8px', paddingBottom: '8px', borderBottom: idx < Math.min(5, relatedCase.turns!.length) - 1 ? '1px solid var(--cw-border)' : 'none' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '4px' }}>
                  {turn.at && <ActivityTime value={turn.at} />}
                  <span style={{ color: 'var(--cw-text-3)' }}>·</span>
                  <span style={{ color: 'var(--cw-text)' }}>{turn.reply ? '经理' : '你'}</span>
                </div>
                <div style={{ color: 'var(--cw-text-2)' }}>
                  {turn.reply ? turn.reply.substring(0, 60) + (turn.reply.length > 60 ? '…' : '') : turn.text.substring(0, 60) + (turn.text.length > 60 ? '…' : '')}
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div style={{ fontSize: '12px', color: 'var(--cw-text-2)' }}>暂无沟通记录</div>
        )}
      </InspectorSection>

      {/* 折叠区块 2: 执行版本 */}
      <InspectorSection title="执行版本" defaultOpen={true}>
        {task.executions && task.executions.length > 0 ? (
          <div style={{ position: 'relative' }}>
            {/* 时间线 */}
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
                <div key={exec.id} style={{ display: 'flex', gap: '8px', marginBottom: idx < task.executions!.length - 1 ? '12px' : '0' }}>
                  <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', width: '16px', flexShrink: 0 }}>
                    {emp ? (
                      <StatusSquare employeeId={emp.id} employeeName={emp.name} status={status} size={16} />
                    ) : (
                      <div style={{ width: '14px', height: '14px', borderRadius: '50%', background: 'var(--cw-fill-selected)' }} />
                    )}
                    {idx < task.executions!.length - 1 && (
                      <div style={{ width: '1px', background: 'var(--cw-border)', flex: 1, minHeight: '8px', marginTop: '4px' }} />
                    )}
                  </div>
                  <div style={{ flex: 1, fontSize: '12px', paddingBottom: '4px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '2px' }}>
                      <span style={{ fontWeight: 600, color: 'var(--cw-text)' }}>v{exec.ordinal}</span>
                      <span style={{ color: 'var(--cw-text-3)' }}>·</span>
                      <span style={{ color: 'var(--cw-text-2)' }}>{statusText}</span>
                      {isLatest && (
                        <>
                          <span style={{ color: 'var(--cw-text-3)' }}>·</span>
                          <span style={{ fontSize: '11px', color: 'var(--cw-text-3)' }}>最新</span>
                        </>
                      )}
                    </div>
                    {time && (
                      <div style={{ color: 'var(--cw-text-3)' }}>
                        <ActivityTime value={time} />
                      </div>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        ) : (
          <div style={{ fontSize: '12px', color: 'var(--cw-text-2)' }}>暂无执行版本</div>
        )}
      </InspectorSection>

      {/* 折叠区块 3: 产物 */}
      <InspectorSection title="产物" defaultOpen={false}>
        {latest?.artifactVersion ? (
          <div style={{ fontSize: '12px', color: 'var(--cw-text-2)' }}>
            产物版本：{latest.artifactVersion}
          </div>
        ) : task.executions && task.executions.some((e) => e.artifactVersion) ? (
          <div style={{ fontSize: '12px', color: 'var(--cw-text-2)' }}>
            {task.executions
              .filter((e) => e.artifactVersion)
              .map((e) => `v${e.ordinal}: ${e.artifactVersion}`)
              .join(', ')}
          </div>
        ) : (
          <div style={{ fontSize: '12px', color: 'var(--cw-text-2)' }}>暂无产物</div>
        )}
      </InspectorSection>
    </div>
  )
}
