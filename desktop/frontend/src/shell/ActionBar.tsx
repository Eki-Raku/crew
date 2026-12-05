import { useRef, useState } from 'react'
import { Button, Dialog } from '@/ui'
import type { MVPOperationClient } from '@/features/bridge'
import { newRequestId } from '@/features/bridge'
import { canDispatchTask, canSubmitExecutionReview, resolveExecutionReview } from '@/features/state'
import type { Execution, ProjectSnapshot } from '@/features/types'
import type { SnapProject } from '@/frame/chrome'
import type { Selection } from './ShellApp'
import { caseStateLabel, taskStateLabel } from './labels'

type Action = '签收' | '退回' | '查看产物' | '处理' | '派发' | '回复' | '开始沟通' | '结束沟通'
interface Props {
  project: SnapProject
  selection: Selection
  raw?: ProjectSnapshot
  client?: MVPOperationClient
  snapshot: boolean
  refresh: () => Promise<void>
}

export function ActionBar({ project, selection, raw, client, snapshot, refresh }: Props) {
  const task = selection?.kind === 'task' ? project.tasks.find(t => t.id === selection.id) : undefined
  const item = selection?.kind === 'case' ? project.cases.find(c => c.id === selection.id) : undefined
  const source = raw?.tasks.find(t => t.id === task?.id)
  const run = source?.executions.at(-1)
  const artifact = run?.artifact
  const workers = (project.employees ?? []).filter(e => e.enabled && project.channels.some(c => c.id === e.channelId && c.enabled))
  const [action, setAction] = useState<Action>()
  const [draft, setDraft] = useState('')
  const [employee, setEmployee] = useState('')
  const reports = source?.executions.filter(e => e.artifact) ?? []
  const [viewed, setViewed] = useState<Execution>()
  const verdict = resolveExecutionReview(source, viewed)
  const [body, setBody] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const lock = useRef(false)
  const retry = useRef({ key: '', id: '' })
  const version = JSON.stringify([task?.state, run?.id, artifact?.id, artifact?.version, item?.state, item?.planVersion, item?.turns?.at(-1)?.id])
  const openedVersion = useRef('')
  const stale = Boolean(action && version !== openedVersion.current)
  const reviewable = snapshot ? task?.state === 'awaiting_review' : canSubmitExecutionReview(source, run)
  const unstarted = item?.assignmentTaskIds.filter(id => !project.tasks.find(t => t.id === id)?.executions?.length) ?? []
  const hasReport = snapshot ? Boolean(task?.executions?.some(e => e.artifactVersion)) : reports.length > 0
  const canAssign = (snapshot || workers.length > 0) && (!source || canDispatchTask(source))
  let primary: Action | undefined
  const secondary: Action[] = []
  if (reviewable) {
    primary = '签收'
    if (hasReport) secondary.push('查看产物')
    secondary.push('退回')
  } else if (task?.state === 'queued' && canAssign) primary = '派发'
  else if (task && ['failed', 'returned', 'stopped'].includes(task.state) && canAssign) primary = '处理'
  else if (hasReport) primary = '查看产物'
  else if (item && ['dispatched', 'ready_to_dispatch'].includes(item.state) && item.planVersion != null && unstarted.length > 0) primary = '派发'
  else if (item?.state === 'discussing' && item.employeeIds?.length && (item.turns || item.lastTurn)) {
    primary = item.lastTurn?.replied ? '回复' : '开始沟通'
    secondary.push('结束沟通')
  }

  if (hasReport && primary !== '查看产物' && !secondary.includes('查看产物')) secondary.push('查看产物')

  async function perform(work: () => Promise<void>) {
    if (lock.current || !client || snapshot) return
    lock.current = true
    setBusy(true)
    setError('')
    try { await work() }
    catch (err) { setError(err instanceof Error ? err.message : String(err)) }
    finally { lock.current = false; setBusy(false) }
  }
  function open(next: Action) {
    if (snapshot || !client || lock.current) return
    openedVersion.current = version
    setError('')
    setDraft('')
    setEmployee(workers.find(e => e.id === run?.employee_id)?.id ?? workers[0]?.id ?? '')
    setBody('')
    setAction(next)
    if (next === '查看产物') readReport(reports.at(-1))
  }
  function readReport(execution?: Execution) {
    const ref = execution?.artifact
    if (!client || !task || !execution || !ref) return
    setViewed(execution)
    setBody('')
    void perform(async () => {
      const result = await client.readArtifact(project.id, task.id, execution.id, ref.id)
      if (result.artifact.id !== ref.id || result.artifact.version !== ref.version)
        throw new Error('报告版本已变化，请重新选择执行版本后查看。')
      setBody(result.text)
    })
  }
  const assigning = Boolean(task && (action === '派发' || action === '处理'))
  const written = action === '回复' || action === '退回' || action === '开始沟通'
  const required = action === '回复' || action === '退回' || (action === '开始沟通' && Boolean(item?.turns?.length))
  const submit = () => perform(async () => {
    if (!client || !action || stale || (required && !draft.trim())) return
    const key = JSON.stringify([version, action, draft.trim(), employee])
    if (retry.current.key !== key) retry.current = { key, id: newRequestId() }
    const id = retry.current.id
    let partial = ''
    if (task && run && artifact && reviewable && (action === '签收' || action === '退回')) {
      await client.reviewTask({ project_id: project.id, task_id: task.id, execution_id: run.id,
        artifact_id: artifact.id, version: artifact.version, outcome: action === '签收' ? 'accepted' : 'returned',
        ...(action === '退回' ? { note: draft.trim() } : {}) }, id)
    } else if (task && assigning && canAssign && workers.some(e => e.id === employee)) {
      await client.dispatchTask(project.id, task.id, employee, id)
    } else if (item && action === '派发' && item.planVersion != null) {
      const result = await client.dispatchCase(project.id, item.id, item.planVersion, id)
      partial = result.assignments.flatMap(a => a.error ? [(project.employees?.find(e => e.id === a.employee_id)?.name ?? a.employee_id) + ' · ' + a.error.message] : []).join('；')
    } else if (item && ['回复', '开始沟通', '结束沟通'].includes(action)) {
      await client.sendCaseMessage(project.id, item.id, draft.trim(), action === '结束沟通' ? 'dispatch' : 'discuss', id)
    } else return
    setAction(undefined)
    await refresh()
    retry.current.key = ''
    setError(partial)
  })
  const button = (label: Action, main: boolean) => <Button key={label} size="sm" variant={main ? 'primary' : 'secondary'}
    aria-label={snapshot ? label + '（只读快照，不能办理）' : label} disabled={snapshot || busy}
    loading={busy && action === label} onClick={() => open(label)}>{label}</Button>
  const alert = error && <div role="alert" className="cw-shell__inline-error">{error}</div>
  const description = action === '退回' ? '该版本将退回返工，执行员工会收到修改要求。'
    : assigning ? '将为所选员工创建新的执行记录，提交后无法撤回。'
    : action === '派发' ? '将按当前方案启动尚未派发的分工，提交后无法撤回。'
    : action === '结束沟通' ? '经理将结束沟通并生成分工方案。'
    : action === '签收' ? '该版本将记为已签收。' : item?.title ?? task?.title
  return <>
    <div className="cw-shell__page-header">
      <div className="cw-shell__page-header-status">{task ? taskStateLabel(task.state) + ' · ' + task.title : item ? caseStateLabel(item.state) + ' · ' + item.title : ''}</div>
      <div className="cw-shell__page-header-actions">{secondary.map(a => button(a, false))}{primary && button(primary, true)}</div>
    </div>
    {!action && alert}
    <Dialog open={Boolean(action)} onOpenChange={open => { if (!open && !busy) setAction(undefined) }}
      title={(action ?? '') + ' · ' + (task?.title ?? item?.title ?? '')} description={description}
      footer={<><Button disabled={busy} onClick={() => setAction(undefined)}>{action === '查看产物' ? '关闭' : '取消'}</Button>
        {action !== '查看产物' && <Button variant={action === '退回' || assigning || action === '派发' ? 'danger' : 'primary'}
          loading={busy} disabled={stale || (required && !draft.trim()) || (assigning && !workers.some(e => e.id === employee))}
          onClick={submit}>{written && action !== '退回' ? '发送' : assigning && action === '处理' ? (employee === run?.employee_id ? '确认重新派发' : '确认改派') : '确认' + action}</Button>}</>}>
      {item && action === '派发' && <ul>{item.plan?.assignments.filter(a => unstarted.includes(a.taskId)).map(a =>
        <li key={a.taskId}>{project.employees?.find(e => e.id === a.employeeId)?.name ?? a.employeeId} · {a.scope}</li>)}</ul>}
      {item && action === '回复' && <p>{[item.turns?.at(-1)?.reply, ...(item.turns?.at(-1)?.questions ?? [])].filter(Boolean).join('\n')}</p>}
      {assigning && <label className="cw-shell__action-field">执行员工<select value={employee} onChange={e => setEmployee(e.target.value)}>
        {workers.map(e => <option key={e.id} value={e.id}>{e.name}</option>)}</select></label>}
      {written && <label className="cw-shell__action-field">{action === '退回' ? '退回原因与返工要求（必填）' : '沟通内容'}<textarea required={required} value={draft} onChange={e => setDraft(e.target.value)} /></label>}
      {action === '查看产物' && task && viewed && <div className="cw-shell__artifact">
        {reports.length > 1 && <label>执行版本<select value={viewed.id} disabled={busy}
          onChange={e => readReport(reports.find(r => r.id === e.target.value))}>
          {reports.map(r => <option key={r.id} value={r.id}>{r.artifact?.version}</option>)}</select></label>}
        <p>对照目标 · {task.objective}</p><ul aria-label="验收条件">{task.acceptance?.map((a,i) => <li key={i}>{a}</li>)}</ul>
        <p>执行员工 {project.employees?.find(e => e.id === viewed.employee_id)?.name ?? '未知'} · 第 {(source?.executions.findIndex(e => e.id === viewed.id) ?? -1) + 1} 次执行</p>
        <p>产物 {viewed.artifact?.id} · 版本 {viewed.artifact?.version}</p><p>执行编号 {viewed.id} · 原生会话 {viewed.session_id ?? '未知'}</p>
        {verdict && <p>{taskStateLabel(verdict.outcome)} {verdict.note}</p>}
        <pre>{busy ? '正在读取产物…' : body}</pre>
      </div>}
      {stale && <p role="alert">对象已更新，请关闭后重新办理。</p>}{action && alert}
    </Dialog>
  </>
}
