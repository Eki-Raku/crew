import { Button, Dialog } from '@/ui'
import type { MVPOperationClient } from '@/features/bridge'
import type { ProjectSnapshot } from '@/features/types'
import type { SnapProject } from '@/frame/chrome'
import type { Selection } from './ShellApp'
import { caseStateLabel, taskStateLabel } from './labels'
import { splitWorkersByGroup, useHandling, type HandlingAction } from './useHandling'

interface Props {
  project: SnapProject
  selection: Selection
  raw?: ProjectSnapshot
  client?: MVPOperationClient
  snapshot: boolean
  refresh: () => Promise<void>
}

export function ActionBar({ project, selection, raw, client, snapshot, refresh }: Props) {
  const {
    task,
    item,
    source,
    run,
    workers,
    reports,
    viewed,
    verdict,
    body,
    error,
    busy,
    stale,
    action,
    setAction,
    draft,
    setDraft,
    employee,
    setEmployee,
    unstarted,
    primary,
    secondary,
    assigning,
    written,
    required,
    open,
    readReport,
    submit,
  } = useHandling({ project, selection, raw, client, snapshot, refresh })

  const button = (label: HandlingAction, main: boolean) => (
    <Button
      key={label}
      size="sm"
      variant={main ? 'primary' : 'secondary'}
      aria-label={snapshot ? label + '（只读快照，不能办理）' : label}
      disabled={snapshot || busy}
      loading={busy && action === label}
      onClick={() => open(label)}
    >
      {label}
    </Button>
  )
  const alert = error && (
    <div role="alert" className="cw-shell__inline-error">
      {error}
    </div>
  )
  const description =
    action === '退回'
      ? '该版本将退回返工，执行员工会收到修改要求。'
      : assigning
        ? '将为所选员工创建新的执行记录，提交后无法撤回。'
        : action === '派发'
          ? '将按当前方案启动尚未派发的分工，提交后无法撤回。'
          : action === '结束沟通'
            ? '经理将结束沟通并生成分工方案。'
            : action === '签收'
              ? '该版本将记为已签收。'
              : undefined

  return (
    <>
      <div className="cw-shell__page-header">
        <div className="cw-shell__page-header-status">
          {task ? taskStateLabel(task.state) + ' · ' + task.title : item ? caseStateLabel(item.state) + ' · ' + item.title : ''}
        </div>
        <div className="cw-shell__page-header-actions">
          {secondary.map(a => button(a, false))}
          {primary && button(primary, true)}
        </div>
      </div>
      {!action && alert}
      <Dialog
        open={Boolean(action)}
        onOpenChange={isOpen => {
          if (!isOpen && !busy) setAction(undefined)
        }}
        title={(action ?? '') + ' · ' + (task?.title ?? item?.title ?? '')}
        description={description}
        footer={
          <>
            <Button disabled={busy} onClick={() => setAction(undefined)}>
              {action === '查看产物' ? '关闭' : '取消'}
            </Button>
            {action !== '查看产物' && (
              <Button
                variant={action === '退回' || assigning || action === '派发' ? 'danger' : 'primary'}
                loading={busy}
                disabled={stale || (required && !draft.trim()) || (assigning && !workers.some(e => e.id === employee))}
                onClick={() => submit()}
              >
                {written && action !== '退回'
                  ? '发送'
                  : assigning && action === '处理'
                    ? employee === run?.employee_id
                      ? '确认重新派发'
                      : '确认改派'
                    : '确认' + action}
              </Button>
            )}
          </>
        }
      >
        {item && action === '派发' && (
          <ul>
            {item.plan?.assignments
              .filter(a => unstarted.includes(a.taskId))
              .map(a => (
                <li key={a.taskId}>
                  {project.employees?.find(e => e.id === a.employeeId)?.name ?? a.employeeId} · {a.scope}
                </li>
              ))}
          </ul>
        )}
        {item && action === '回复' && (() => {
          const managerName = project.employees?.find(e => e.id === item.managerId)?.name ?? '项目经理'
          const questionText = [item.turns?.at(-1)?.reply, ...(item.turns?.at(-1)?.questions ?? [])].filter(Boolean).join('\n')
          return questionText ? (
            <blockquote className="cw-shell__dialog-quote">
              <div className="cw-shell__dialog-speaker">{managerName}</div>
              <div>{questionText}</div>
            </blockquote>
          ) : null
        })()}
        {assigning && (() => {
          const { execution, management } = splitWorkersByGroup(project, workers)
          return (
            <label className="cw-shell__action-field">
              执行员工
              <select value={employee} onChange={e => setEmployee(e.target.value)}>
                {execution.map(w => (
                  <option key={w.id} value={w.id}>
                    {w.label}
                  </option>
                ))}
                {management.length > 0 && (
                  <optgroup label="管理组">
                    {management.map(w => (
                      <option key={w.id} value={w.id}>
                        {w.label}
                      </option>
                    ))}
                  </optgroup>
                )}
              </select>
            </label>
          )
        })()}
        {written && (
          <label className="cw-shell__action-field">
            {action === '退回' ? '退回原因与返工要求（必填）' : '沟通内容'}
            <textarea required={required} value={draft} onChange={e => setDraft(e.target.value)} />
          </label>
        )}
        {action === '查看产物' && task && viewed && (
          <div className="cw-shell__artifact">
            {reports.length > 1 && (
              <label>
                执行版本
                <select
                  value={viewed.id}
                  disabled={busy}
                  onChange={e => readReport(reports.find(r => r.id === e.target.value))}
                >
                  {reports.map(r => (
                    <option key={r.id} value={r.id}>
                      {r.artifact?.version}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <p>对照目标 · {task.objective}</p>
            <ul aria-label="验收条件">
              {task.acceptance?.map((a, i) => (
                <li key={i}>{a}</li>
              ))}
            </ul>
            <p>
              执行员工 {project.employees?.find(e => e.id === viewed.employee_id)?.name ?? '未知'} · 第{' '}
              {(source?.executions.findIndex(e => e.id === viewed.id) ?? -1) + 1} 次执行
            </p>
            <p>
              产物 {viewed.artifact?.id} · 版本 {viewed.artifact?.version}
            </p>
            <p>
              执行编号 {viewed.id} · 原生会话 {viewed.session_id ?? '未知'}
            </p>
            {verdict && (
              <p>
                {taskStateLabel(verdict.outcome)} {verdict.note}
              </p>
            )}
            <pre>{busy ? '正在读取产物…' : body}</pre>
          </div>
        )}
        {stale && <p role="alert">对象已更新，请关闭后重新办理。</p>}
        {action && alert}
      </Dialog>
    </>
  )
}
