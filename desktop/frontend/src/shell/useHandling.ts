import { useCallback, useRef, useState } from 'react'
import type { MVPOperationClient } from '@/features/bridge'
import { newRequestId } from '@/features/bridge'
import { canDispatchTask, canSubmitExecutionReview, resolveExecutionReview } from '@/features/state'
import type { Execution, ProjectSnapshot } from '@/features/types'
import type { SnapEmployee, SnapProject } from '@/frame/chrome'
import type { Selection } from './ShellApp'

export type HandlingAction = '签收' | '退回' | '查看产物' | '处理' | '派发' | '回复' | '开始沟通' | '结束沟通'

export interface UseHandlingOptions {
  project: SnapProject
  selection: Selection
  raw?: ProjectSnapshot
  client?: MVPOperationClient
  snapshot: boolean
  refresh: () => Promise<void>
  onSuccess?: (action: HandlingAction) => void
}

export function splitWorkersByGroup(project: SnapProject, workers: readonly SnapEmployee[]) {
  const formatLabel = (w: SnapEmployee) => {
    const pos = project.positions?.find(p => p.id === w.positionId)
    return pos ? `${w.name}（${pos.name}）` : w.name
  }
  const execution = workers
    .filter(w => w.group !== 'management')
    .map(w => ({ id: w.id, label: formatLabel(w) }))
  return { execution }
}

export function useHandling({
  project,
  selection,
  raw,
  client,
  snapshot,
  refresh,
  onSuccess,
}: UseHandlingOptions) {
  const task = selection?.kind === 'task' ? project.tasks.find(t => t.id === selection.id) : undefined
  const item = selection?.kind === 'case' ? project.cases.find(c => c.id === selection.id) : undefined
  const source = raw?.tasks.find(t => t.id === task?.id)
  const run = source?.executions.at(-1)
  const artifact = run?.artifact
  const rawWorkers = (project.employees ?? []).filter(
    e => e.enabled && project.channels.some(c => c.id === e.channelId && c.enabled),
  )
  const taskBinding = source?.binding ?? task?.binding
  const workers = (() => {
    if (taskBinding?.kind === 'employee') {
      return rawWorkers.filter(e => e.id === taskBinding.employee_id)
    }
    if (taskBinding?.kind === 'team') {
      const team = raw?.teams?.find(t => t.id === taskBinding.team_id)
      const teamMemberIds = team ? new Set(team.members.map(m => m.employee_id)) : null
      return rawWorkers.filter(
        e => e.group !== 'management' && (!teamMemberIds || teamMemberIds.has(e.id)),
      )
    }
    return rawWorkers.filter(e => e.group !== 'management')
  })()

  const [action, setAction] = useState<HandlingAction>()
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
  const version = JSON.stringify([
    task?.state,
    run?.id,
    artifact?.id,
    artifact?.version,
    item?.state,
    item?.planVersion,
    item?.turns?.at(-1)?.id,
  ])
  const openedVersion = useRef('')
  const stale = Boolean(action && version !== openedVersion.current)

  const reviewable = snapshot ? task?.state === 'awaiting_review' : canSubmitExecutionReview(source, run)
  const unstarted =
    item?.assignmentTaskIds.filter(id => !project.tasks.find(t => t.id === id)?.executions?.length) ?? []
  const hasReport = snapshot ? Boolean(task?.executions?.some(e => e.artifactVersion)) : reports.length > 0
  const canAssign = (snapshot || workers.length > 0) && (!source || canDispatchTask(source))

  let primary: HandlingAction | undefined
  const secondary: HandlingAction[] = []
  if (reviewable) {
    primary = '签收'
    if (hasReport) secondary.push('查看产物')
    secondary.push('退回')
  } else if (task?.state === 'queued' && canAssign) primary = '派发'
  else if (task && ['failed', 'returned', 'stopped'].includes(task.state) && canAssign) primary = '处理'
  else if (hasReport) primary = '查看产物'
  else if (
    item &&
    ['dispatched', 'ready_to_dispatch'].includes(item.state) &&
    item.planVersion != null &&
    unstarted.length > 0
  )
    primary = '派发'
  else if (
    item?.state === 'discussing' &&
    (item.employeeIds?.length || item.binding?.kind === 'employee') &&
    (item.turns || item.lastTurn)
  ) {
    primary = item.lastTurn?.replied ? '回复' : '开始沟通'
    secondary.push('结束沟通')
  }

  if (hasReport && primary !== '查看产物' && !secondary.includes('查看产物')) secondary.push('查看产物')

  const perform = useCallback(
    async (work: () => Promise<void>) => {
      if (lock.current || !client || snapshot) return
      lock.current = true
      setBusy(true)
      setError('')
      try {
        await work()
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err))
      } finally {
        lock.current = false
        setBusy(false)
      }
    },
    [client, snapshot],
  )

  const readReport = useCallback(
    (execution?: Execution) => {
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
    },
    [client, perform, project.id, task],
  )

  const open = useCallback(
    (next: HandlingAction, allowReadOnly = false) => {
      if (!allowReadOnly && (snapshot || !client || lock.current)) return
      openedVersion.current = version
      setError('')
      setDraft('')
      setEmployee(workers.find(e => e.id === run?.employee_id)?.id ?? workers[0]?.id ?? '')
      setBody('')
      setAction(next)
      if (next === '查看产物' && !snapshot) readReport(reports.at(-1))
    },
    [client, readReport, reports, run?.employee_id, snapshot, version, workers],
  )

  const isAssigning = (a?: HandlingAction) => Boolean(task && (a === '派发' || a === '处理'))
  const isWritten = (a?: HandlingAction) => a === '回复' || a === '退回' || a === '开始沟通'
  const isRequired = (a?: HandlingAction) =>
    a === '回复' || a === '退回' || (a === '开始沟通' && Boolean(item?.turns?.length))

  const assigning = isAssigning(action)
  const written = isWritten(action)
  const required = isRequired(action)

  const submit = useCallback(
    (explicitAction?: HandlingAction) =>
      perform(async () => {
        const targetAction = explicitAction ?? action
        if (!client || !targetAction || stale || (isRequired(targetAction) && !draft.trim())) return
        const targetAssigning = isAssigning(targetAction)
        const key = JSON.stringify([version, targetAction, draft.trim(), employee])
        if (retry.current.key !== key) retry.current = { key, id: newRequestId() }
        const id = retry.current.id
        let partial = ''
        if (task && run && artifact && reviewable && (targetAction === '签收' || targetAction === '退回')) {
          await client.reviewTask(
            {
              project_id: project.id,
              task_id: task.id,
              execution_id: run.id,
              artifact_id: artifact.id,
              version: artifact.version,
              outcome: targetAction === '签收' ? 'accepted' : 'returned',
              ...(targetAction === '退回' ? { note: draft.trim() } : {}),
            },
            id,
          )
        } else if (task && targetAssigning && canAssign && workers.some(e => e.id === employee)) {
          await client.dispatchTask(project.id, task.id, employee, id)
        } else if (item && targetAction === '派发' && item.planVersion != null) {
          const result = await client.dispatchCase(project.id, item.id, item.planVersion, id)
          partial = result.assignments
            .flatMap(a =>
              a.error
                ? [(project.employees?.find(e => e.id === a.employee_id)?.name ?? a.employee_id) + ' · ' + a.error.message]
                : [],
            )
            .join('；')
        } else if (item && ['回复', '开始沟通', '结束沟通'].includes(targetAction)) {
          await client.sendCaseMessage(
            project.id,
            item.id,
            draft.trim(),
            targetAction === '结束沟通' ? 'dispatch' : 'discuss',
            id,
          )
        } else return
        setAction(undefined)
        await refresh()
        retry.current.key = ''
        setError(partial)
        if (!partial) onSuccess?.(targetAction)
      }),
    [
      action,
      artifact,
      canAssign,
      client,
      draft,
      employee,
      item,
      onSuccess,
      perform,
      project.employees,
      project.id,
      refresh,
      reviewable,
      run,
      stale,
      task,
      version,
      workers,
    ],
  )

  return {
    task,
    item,
    source,
    run,
    artifact,
    workers,
    reports,
    viewed,
    verdict,
    body,
    error,
    setError,
    busy,
    stale,
    action,
    setAction,
    draft,
    setDraft,
    employee,
    setEmployee,
    reviewable,
    unstarted,
    hasReport,
    canAssign,
    primary,
    secondary,
    assigning,
    written,
    required,
    open,
    readReport,
    submit,
  }
}
