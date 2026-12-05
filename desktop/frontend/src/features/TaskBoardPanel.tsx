import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { formatEventTime, sameMinute } from '@/app/time'
import { ActionBar, Workspace } from '@/app/workspace'
import type { WorkAction, WorkStatus } from '@/app/workspace'
import {
  Banner,
  Button,
  Card,
  EmptyState,
  ExecutionTimeline,
  Field,
  Select,
  SelectableList,
  StatusBadge,
  TextArea,
  TextInput,
} from '@/components'
import type { ExecutionTimelineNode, SelectableListItem } from '@/components'
import { ArtifactReviewModal } from './ArtifactReviewModal'
import { isTaskInFlight, newRequestId } from './bridge'
import type { MVPOperationClient } from './bridge'
import {
  canDispatchTask,
  canSubmitExecutionReview,
  channelLabel,
  describeExecutionState,
  describeTaskState,
  employeeLabel,
  filterTasksByMode,
  isExecutionClaimed,
  latestReviewableExecution,
  positionName,
  resolveExecutionReview,
  shortVersionLabel,
  splitLines,
  validateTaskForm,
} from './state'
import type { TaskFilterMode, TaskOriginInfo } from './state'
import type { Artifact, Channel, Employee, Execution, Position, Task } from './types'

export interface TaskBoardPanelProps {
  projectId: string
  channels: Channel[]
  positions: Position[]
  employees: Employee[]
  tasks: Task[]
  taskOrigins?: Record<string, TaskOriginInfo>
  focusedTaskId?: string
  filterMode?: TaskFilterMode
  onFilterModeChange?: (mode: TaskFilterMode) => void
  selectedExecutionId?: string
  inspectTriggerSeq?: number
  inspectExecutionId?: string
  creatingOpen?: boolean
  onCreatingOpenChange?: (open: boolean) => void
  onFocusTask: (taskId: string) => void
  onSelectExecution?: (taskId: string, executionId: string) => void
  client: MVPOperationClient
  onRefresh: () => Promise<void>
  onNotice: (tone: 'success' | 'danger' | 'info', title: string, description?: string) => void
}

function buildExecutionTimelineNodes(
  task: Task,
  channels: Channel[],
  employees: Employee[],
  selectedId?: string,
): ExecutionTimelineNode[] {
  const nodes: ExecutionTimelineNode[] = []
  task.executions.forEach((exec, index) => {
    const review = resolveExecutionReview(task, exec)
    const times = [
      exec.claim?.evidence?.at,
      exec.delivery?.occurred_at ?? exec.delivery?.recorded_at,
      review?.recorded_at,
    ]
    const summaryTime = (at?: string) => formatEventTime(at, {
      precision: at && times.filter((other) => sameMinute(other, at)).length > 1 ? 'second' : 'minute',
    })
    const ch = channels.find((c) => c.id === exec.channel_id)
    const empName = employeeLabel(employees, exec.employee_id)
    const prevExec = index > 0 ? task.executions[index - 1] : undefined
    const isHandoff = Boolean(prevExec && prevExec.employee_id !== exec.employee_id)
    const claimed = isExecutionClaimed(exec, {
      employeeId: exec.employee_id,
      taskId: task.id,
    })

    let statusLabel = describeExecutionState(exec.state).label
    let tone: ExecutionTimelineNode['tone'] = describeExecutionState(exec.state).tone
    let symbol = '●'

    if (exec.state === 'failed') {
      statusLabel = '执行失败'
      tone = 'danger'
      symbol = '✕'
    } else if (exec.claim?.state === 'failed') {
      statusLabel = '领取未确认'
      tone = 'danger'
      symbol = '!'
    } else if (exec.artifact) {
      statusLabel = '已交付'
      tone = 'success'
      symbol = '✓'
    } else if (claimed) {
      statusLabel = '已领取 · 执行中'
      tone = 'accent'
      symbol = '●'
    } else if (exec.session_id) {
      statusLabel = '已启动 · 等待确认'
      tone = 'info'
      symbol = '○'
    }

    const claimAtText = exec.claim?.evidence?.at
      ? summaryTime(exec.claim.evidence.at)
      : null
    const claimTimePart = claimAtText ? ` · 领取于 ${claimAtText}` : ''
    const deliveryAt = summaryTime(exec.delivery?.occurred_at ?? exec.delivery?.recorded_at)
    const deliveryText = deliveryAt ? ` · ${exec.delivery?.occurred_at ? '交付于' : '交付记录于'} ${deliveryAt}` : ''

    const claimText = claimed
      ? exec.artifact
        ? `已确认领取（第 ${exec.claim?.plan_version ?? 1} 版 · 已交付）${claimTimePart}`
        : `已确认领取（第 ${exec.claim?.plan_version ?? 1} 版）${claimTimePart}`
      : exec.claim?.state === 'failed'
        ? '领取未确认（无有效确认回执）'
        : exec.session_id
          ? '已取得启动会话，尚无员工侧独立领取确认'
          : '尚无启动回执'

    const accepted = review?.outcome === 'accepted'
    const recordedAt = summaryTime(review?.recorded_at)
    const latest = index === task.executions.length - 1
    const version = `v${index + 1}${latest ? ' · 最新' : exec.id === selectedId ? ' · 当前查看' : ''}`
    nodes.push({
      id: `exec-${exec.id}`,
      title: `第 ${index + 1} 次执行 · ${empName} · ${version}`,
      actor: isHandoff ? `接替 ${employeeLabel(employees, prevExec!.employee_id)}` : undefined,
      statusLabel: review ? (accepted ? '已签收' : '已退回') : statusLabel,
      tone: review ? (accepted ? 'success' : 'danger') : tone,
      symbol: review ? (accepted ? '✓' : '!') : symbol,
      meta: `${channelLabel(ch)} · ${exec.model || '渠道默认'} · ${claimText}${deliveryText}`,
      detail: review ? <>
        <span>{`验收结论：${accepted ? '已签收通过' : '已退回返工'}（第 ${index + 1} 次 · ${empName}）`}</span>
        {recordedAt && <time dateTime={review.recorded_at}> · {accepted ? '签收' : '退回'}记录于 {recordedAt}</time>}
        {review.note && <div className="cw-truncate">{review.note.split('\n')[0]}</div>}
      </> : undefined,
    })
  })

  return nodes
}

/**
 * 执行与交付页（review 模式）：
 * 左侧任务栏选中对象 → 顶部唯一 ActionBar 执行当前状态动作 → 下方纯净展示执行与交付时间线。
 */
export function TaskBoardPanel({
  projectId,
  channels,
  positions,
  employees,
  tasks,
  taskOrigins = {},
  focusedTaskId,
  filterMode: controlledFilterMode,
  onFilterModeChange,
  selectedExecutionId,
  inspectTriggerSeq = 0,
  inspectExecutionId,
  creatingOpen: controlledCreatingOpen,
  onCreatingOpenChange,
  onFocusTask,
  onSelectExecution,
  client,
  onRefresh,
  onNotice,
}: TaskBoardPanelProps) {
  const titleId = useId()
  const objId = useId()
  const accId = useId()
  const returnReasonId = useId()

  const [internalCreatingOpen, setInternalCreatingOpen] = useState(false)
  const creatingOpen =
    controlledCreatingOpen !== undefined ? controlledCreatingOpen : internalCreatingOpen
  const setCreatingOpen = (val: boolean | ((prev: boolean) => boolean)) => {
    const next = typeof val === 'function' ? val(creatingOpen) : val
    if (onCreatingOpenChange) onCreatingOpenChange(next)
    else setInternalCreatingOpen(next)
  }

  const [internalFilterMode, setInternalFilterMode] = useState<TaskFilterMode>('all')
  const filterMode =
    controlledFilterMode !== undefined ? controlledFilterMode : internalFilterMode
  const setFilterMode = (
    val: TaskFilterMode | ((prev: TaskFilterMode) => TaskFilterMode),
  ) => {
    const next = typeof val === 'function' ? val(filterMode) : val
    if (onFilterModeChange) onFilterModeChange(next)
    else setInternalFilterMode(next)
  }

  const [title, setTitle] = useState('')
  const [objective, setObjective] = useState('')
  const [acceptanceRaw, setAcceptanceRaw] = useState('')
  const [createPending, setCreatePending] = useState(false)
  const [taskError, setTaskError] = useState('')

  const [selectedAssigneeByTask, setSelectedAssigneeByTask] = useState<Record<string, string>>({})
  const [extraMode, setExtraMode] = useState<'dispatch' | 'handoff' | 'return' | null>(null)
  const [returnNote, setReturnNote] = useState('')
  const [returnPending, setReturnPending] = useState(false)
  const [dispatchingTaskId, setDispatchingTaskId] = useState('')
  const [dispatchErrors, setDispatchErrors] = useState<Record<string, string>>({})

  const artifactRequest = useRef(0)
  const [inspectState, setInspectState] = useState<{
    open: boolean
    task: Task | null
    execution: Execution | null
    artifact: Artifact | null
    text: string | null
    loading: boolean
    error: string
  }>({
    open: false,
    task: null,
    execution: null,
    artifact: null,
    text: null,
    loading: false,
    error: '',
  })

  useEffect(() => {
    setExtraMode(null)
    setReturnNote('')
  }, [focusedTaskId, selectedExecutionId])

  const awaitingReviewCount = useMemo(
    () => tasks.filter((t) => t.state === 'awaiting_review').length,
    [tasks],
  )

  const visibleTasks = useMemo(
    () => filterTasksByMode(tasks, filterMode),
    [tasks, filterMode],
  )

  const focusedTask = visibleTasks.find((t) => t.id === focusedTaskId) ?? visibleTasks[0] ?? null

  const submitCreateTask = async () => {
    if (createPending) return
    const validation = validateTaskForm(title, objective, acceptanceRaw)
    if (validation) {
      setTaskError(validation)
      return
    }
    setCreatePending(true)
    setTaskError('')
    try {
      const res = await client.createTask(
        {
          project_id: projectId,
          title: title.trim(),
          objective: objective.trim(),
          acceptance: splitLines(acceptanceRaw),
        },
        newRequestId(),
      )
      setTitle('')
      setObjective('')
      setAcceptanceRaw('')
      setCreatingOpen(false)
      onFocusTask(res.task_id)
      await onRefresh()
      onNotice('success', '固定目标任务已保存并回读', title.trim())
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setTaskError(msg)
      onNotice('danger', '创建任务失败', msg)
    } finally {
      setCreatePending(false)
    }
  }

  const handleCreateTask = (event: React.FormEvent) => {
    event.preventDefault()
    void submitCreateTask()
  }

  const handleDispatch = async (task: Task, explicitEmpId?: string) => {
    if (dispatchingTaskId || isTaskInFlight(task)) return
    const assigneeId =
      explicitEmpId ??
      selectedAssigneeByTask[task.id] ??
      task.executions.at(-1)?.employee_id ??
      employees[0]?.id ??
      ''
    if (!assigneeId) {
      setDispatchErrors((prev) => ({ ...prev, [task.id]: '请先选择要派发或接续的执行员工。' }))
      return
    }
    const empName = employees.find((e) => e.id === assigneeId)?.name || '所选员工'
    setDispatchingTaskId(task.id)
    setDispatchErrors((prev) => ({ ...prev, [task.id]: '' }))
    try {
      await client.dispatchTask(projectId, task.id, assigneeId, newRequestId())
      setExtraMode(null)
      await onRefresh()
      onNotice('info', '已提交派发请求，等待启动回执', `${task.title} · 指派 ${empName}`)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setDispatchErrors((prev) => ({ ...prev, [task.id]: msg }))
      onNotice('danger', '派发未通过检查', msg)
      await onRefresh().catch(() => {})
    } finally {
      setDispatchingTaskId('')
    }
  }

  const handleSubmitDecision = async (
    task: Task,
    exec: Execution,
    outcome: 'accepted' | 'returned',
    note = '',
  ) => {
    if (!exec.artifact || returnPending || !canSubmitExecutionReview(task, exec)) return
    if (outcome === 'returned' && !note.trim()) {
      setDispatchErrors((prev) => ({
        ...prev,
        [task.id]: '退回返工时必须填写具体退回原因与修改要求。',
      }))
      return
    }
    setReturnPending(true)
    setDispatchErrors((prev) => ({ ...prev, [task.id]: '' }))
    try {
      await client.reviewTask(
        {
          project_id: projectId,
          task_id: task.id,
          execution_id: exec.id,
          artifact_id: exec.artifact.id,
          version: exec.artifact.version,
          outcome,
          ...(note.trim() ? { note: note.trim() } : {}),
        },
        newRequestId(),
      )
      setExtraMode(null)
      setReturnNote('')
      await onRefresh()
      onNotice(
        'success',
        outcome === 'accepted' ? '任务产物已签收' : '任务已退回返工',
        `${task.title} · ${shortVersionLabel(exec.artifact.version)}`,
      )
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setDispatchErrors((prev) => ({ ...prev, [task.id]: msg }))
      onNotice('danger', '提交验收结论失败', msg)
    } finally {
      setReturnPending(false)
    }
  }

  const openArtifactModal = async (task: Task, execution: Execution) => {
    onFocusTask(task.id)
    if (!execution.artifact) return
    const request = ++artifactRequest.current
    setInspectState({
      open: true,
      task,
      execution,
      artifact: execution.artifact,
      text: null,
      loading: true,
      error: '',
    })
    try {
      const res = await client.readArtifact(
        projectId,
        task.id,
        execution.id,
        execution.artifact.id,
      )
      if (request !== artifactRequest.current) return
      if (res.artifact?.id !== execution.artifact.id || res.artifact?.version !== execution.artifact.version) {
        throw new Error('报告版本已变化，请重新选择执行版本后查看。')
      }
      setInspectState((prev) => ({
        ...prev,
        artifact: res.artifact,
        text: res.text,
        loading: false,
      }))
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      if (request !== artifactRequest.current) return
      setInspectState((prev) => ({
        ...prev,
        loading: false,
        error: msg,
      }))
    }
  }

  const handledSeqRef = useRef(inspectTriggerSeq)

  useEffect(() => {
    if (!inspectTriggerSeq || inspectTriggerSeq === handledSeqRef.current || !focusedTaskId) {
      handledSeqRef.current = inspectTriggerSeq
      return
    }
    handledSeqRef.current = inspectTriggerSeq
    const targetTask = tasks.find((t) => t.id === focusedTaskId)
    if (!targetTask) return
    const explicitExec = inspectExecutionId
      ? targetTask.executions.find((e) => e.id === inspectExecutionId && e.artifact)
      : undefined
    const reviewable = inspectExecutionId ? explicitExec : latestReviewableExecution(targetTask)
    if (reviewable) {
      void openArtifactModal(targetTask, reviewable)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inspectTriggerSeq])

  const [showAccepted, setShowAccepted] = useState(false)
  const acceptedCount = visibleTasks.filter((task) => task.state === 'accepted').length
  const taskListItems: SelectableListItem[] = visibleTasks.filter((task) => task.state !== 'accepted' || showAccepted).map((task) => {
    const taskBadge = describeTaskState(task.state)
    const latestExec = task.executions.at(-1)
    const origin = taskOrigins[task.id]

    return {
      id: task.id,
      title: task.title,
      badge: <StatusBadge status={taskBadge.workStatus ?? 'ready'} />,
      subtitle: `${origin ? origin.caseTitle : '固定目标'} · ${
        latestExec ? employeeLabel(employees, latestExec.employee_id) : '未指派'
      }${latestExec ? ` · v${task.executions.length}` : ''}`,
    }
  })

  const objectsSidebar = (
    <div className="cw-stack cw-stack--tight" style={{ height: '100%' }}>
      <div className="cw-wb__objects-bar">
        <div className="cw-row cw-row--between" style={{ gap: 'var(--cw-space-1)', flexWrap: 'nowrap' }}>
          <div className="cw-row" role="group" aria-label="任务状态筛选" style={{ gap: 'var(--cw-space-1)', flexWrap: 'nowrap' }}>
            <Button
              size="sm"
              variant={filterMode === 'all' ? 'primary' : 'ghost'}
              onClick={() => setFilterMode('all')}
            >
              全部 {tasks.length}
            </Button>
            {awaitingReviewCount > 0 || filterMode === 'awaiting_review' ? (
              <Button
                size="sm"
                variant={filterMode === 'awaiting_review' ? 'primary' : 'ghost'}
                onClick={() =>
                  setFilterMode((m) => (m === 'awaiting_review' ? 'all' : 'awaiting_review'))
                }
              >
                待签收 {awaitingReviewCount}
              </Button>
            ) : null}
          </div>
          {!creatingOpen ? (
            <Button size="sm" variant="ghost" onClick={() => setCreatingOpen(true)}>
              + 新建
            </Button>
          ) : null}
        </div>
      </div>

      {tasks.length === 0 ? (
        <div style={{ padding: 'var(--cw-space-3)' }}>
          <p className="cw-muted">暂无任务，可点击右上 + 新建。</p>
        </div>
      ) : taskListItems.length > 0 || !acceptedCount ? (
        <SelectableList
          compact
          items={taskListItems}
          selectedId={focusedTask?.id}
          onSelect={onFocusTask}
          ariaLabel="任务执行列表"
          empty={
            <div style={{ padding: 'var(--cw-space-3)' }}>
              <p className="cw-muted">无匹配项</p>
            </div>
          }
        />
      ) : null}
      {acceptedCount > 0 && (
        <Button size="sm" variant="ghost" aria-expanded={showAccepted}
          onClick={() => setShowAccepted((open) => !open)}>
          {showAccepted ? '收起' : '展开'}已签收 {acceptedCount}
        </Button>
      )}
    </div>
  )

  let barStatus: WorkStatus = { label: '就绪', tone: 'neutral' }
  let barContext: React.ReactNode = undefined
  let barPrimary: WorkAction | null = null
  let barSecondary: WorkAction[] = []
  let barExtra: React.ReactNode = undefined

  const renderEmployeePicker = (task: Task, labelPrefix: string) => {
    const pickedId =
      selectedAssigneeByTask[task.id] ??
      task.executions.at(-1)?.employee_id ??
      employees[0]?.id ??
      ''
    return (
      <div style={{ maxWidth: 420 }}>
        <Select
          aria-label={`选择 ${task.title} 的执行员工`}
          value={pickedId}
          onChange={(e) => {
            setSelectedAssigneeByTask((prev) => ({
              ...prev,
              [task.id]: e.target.value,
            }))
            setDispatchErrors((prev) => ({ ...prev, [task.id]: '' }))
          }}
          placeholder="请先在团队中新增员工"
          options={employees.map((emp) => {
            const ch = channels.find((c) => c.id === emp.channel_id)
            return {
              value: emp.id,
              label: `${labelPrefix}${emp.name} · ${positionName(positions, emp.position_id)} · ${channelLabel(ch)}${emp.enabled ? '' : '（员工已停用）'}`,
            }
          })}
          disabled={employees.length === 0}
        />
      </div>
    )
  }

  let bodyNode: React.ReactNode

  if (creatingOpen) {
    barStatus = { label: '新建固定目标任务', tone: 'info' }
    barContext = '设置固定目标与可核验清单'
    barPrimary = {
      id: 'save-new-task',
      label: '保存固定目标任务',
      busy: createPending,
      onRun: submitCreateTask,
    }
    barSecondary =
      tasks.length > 0
        ? [{ id: 'cancel-new-task', label: '取消', onRun: () => setCreatingOpen(false) }]
        : []

    bodyNode = (
      <Card
        title="新建固定目标任务"
        subtitle="直接创建带验收清单的固定目标任务；也可在「任务书与经理」中通过项目经理拆单生成。"
      >
        <form className="cw-stack" onSubmit={handleCreateTask} noValidate>
          {taskError ? <Banner tone="danger" title="任务创建失败" description={taskError} /> : null}
          <Field label="任务标题" htmlFor={titleId} required>
            <TextInput
              id={titleId}
              name="task_title"
              value={title}
              onChange={(e) => {
                setTitle(e.target.value)
                setTaskError('')
              }}
              placeholder="例如：输出模块设计与改进报告"
              required
            />
          </Field>

          <Field label="固定目标原文" htmlFor={objId} required>
            <TextArea
              id={objId}
              name="task_objective"
              rows={3}
              value={objective}
              onChange={(e) => {
                setObjective(e.target.value)
                setTaskError('')
              }}
              placeholder="描述本次任务的明确目标、工作范围与交付要求。"
              required
            />
          </Field>

          <Field label="验收条件（每行一条，至少一条）" htmlFor={accId} required>
            <TextArea
              id={accId}
              name="task_acceptance"
              rows={2}
              value={acceptanceRaw}
              onChange={(e) => {
                setAcceptanceRaw(e.target.value)
                setTaskError('')
              }}
              placeholder={'列出具体文件路径与核验点\n输出可交付的 Markdown 文档'}
              required
            />
          </Field>
        </form>
      </Card>
    )
  } else if (tasks.length === 0) {
    barStatus = { label: '暂无任务', tone: 'neutral' }
    barPrimary = {
      id: 'create-first-task',
      label: '新建固定目标任务',
      onRun: () => setCreatingOpen(true),
    }
    bodyNode = (
      <EmptyState
        title="暂无任务"
        description="点击上方「新建固定目标任务」，或在「任务书与经理」中导入 .md 任务书拆单。"
      />
    )
  } else if (!focusedTask) {
    barStatus = { label: '当前筛选为空', tone: 'neutral' }
    barPrimary = {
      id: 'show-all-tasks',
      label: '显示全部任务',
      onRun: () => setFilterMode('all'),
    }
    bodyNode = (
      <EmptyState
        title="当前筛选下无匹配任务"
        description="可切换回「全部任务」查看其余任务。"
      />
    )
  } else {
    const task = focusedTask
    const taskBadge = describeTaskState(task.state)
    const inFlight = isTaskInFlight(task)
    const dispatchable = canDispatchTask(task)
    const latestExec = task.executions.at(-1)
    const activeExec =
      (selectedExecutionId
        ? task.executions.find((e) => e.id === selectedExecutionId)
        : undefined) ?? latestExec
    const activeIdx = activeExec ? task.executions.findIndex((e) => e.id === activeExec.id) : -1
    const isViewingHistorical = Boolean(
      activeExec && latestExec && activeExec.id !== latestExec.id,
    )
    const reviewableExec = canSubmitExecutionReview(task, latestExec) ? latestExec : undefined
    const latestIdx = reviewableExec
      ? task.executions.findIndex((e) => e.id === reviewableExec.id)
      : task.executions.length - 1
    const inspectTargetExec = activeExec?.artifact ? activeExec : undefined
    const dispatchErr = dispatchErrors[task.id]

    const timelineNodes = buildExecutionTimelineNodes(task, channels, employees, activeExec?.id)

    if (isViewingHistorical && activeExec && activeIdx >= 0) {
      barContext = `v${activeIdx + 1} · 当前查看（历史只读）· 最新 v${task.executions.length}`
    } else if (activeExec) {
      barContext = `v${task.executions.length} · 最新 · ${task.title}`
    } else {
      barContext = `${task.title} · 尚未派发`
    }

    if (isViewingHistorical && activeExec && latestExec) {
      const review = resolveExecutionReview(task, activeExec)
      barStatus = { label: review ? (review.outcome === 'returned' ? '已退回' : '已签收') : '历史只读', tone: 'neutral' }
      barPrimary = activeExec.artifact ? {
        id: 'inspect-history', label: `查看 v${activeIdx + 1} 报告`,
        onRun: () => openArtifactModal(task, activeExec),
      } : null
      barSecondary = [{
        id: 'latest', label: `转到最新${task.state === 'awaiting_review' ? '待签收' : ''} v${task.executions.length}`,
        onRun: () => onSelectExecution?.(task.id, latestExec.id),
      }]
    } else if (task.state === 'starting' || task.state === 'running' || inFlight) {
      barStatus = {
        label: `执行中 · ${latestExec ? employeeLabel(employees, latestExec.employee_id) : '成员'}`,
        tone: 'accent',
        symbol: '↻',
      }
      barPrimary = null
      barSecondary = []
    } else if (task.state === 'queued') {
      barStatus = { label: taskBadge.label, tone: 'info' }
      if (extraMode === 'dispatch') {
        barExtra = renderEmployeePicker(task, '指派：')
        barPrimary = {
          id: 'confirm-dispatch-queued',
          label: '确认派发',
          busy: dispatchingTaskId === task.id,
          disabled: !dispatchable || employees.length === 0,
          onRun: () => handleDispatch(task),
        }
        barSecondary = [
          { id: 'cancel-dispatch-queued', label: '取消', onRun: () => setExtraMode(null) },
        ]
      } else {
        barPrimary = {
          id: 'open-dispatch-queued',
          label: '派发给…',
          disabled: employees.length === 0,
          reason: employees.length === 0 ? '请先在团队中新增员工' : undefined,
          onRun: () => setExtraMode('dispatch'),
        }
      }
    } else if (task.state === 'awaiting_review') {
      barStatus = { label: '待签收', tone: 'warning', symbol: '!' }
      const verLabel = reviewableExec?.artifact
        ? `v${latestIdx + 1}`
        : `第 ${task.executions.length} 次`

      if (extraMode === 'return' && reviewableExec) {
        barExtra = (
          <Field label="退回原因与返工要求（必填）" htmlFor={returnReasonId} required>
            <TextArea
              id={returnReasonId}
              name="actionbar_return_note"
              rows={2}
              value={returnNote}
              onChange={(e) => {
                setReturnNote(e.target.value)
                setDispatchErrors((prev) => ({ ...prev, [task.id]: '' }))
              }}
              placeholder="请说明未满足哪条验收条件，退回后可原员工返工或换人接续。"
            />
          </Field>
        )
        barPrimary = {
          id: 'confirm-return',
          label: '确认退回',
          danger: true,
          busy: returnPending,
          onRun: () => handleSubmitDecision(task, reviewableExec, 'returned', returnNote),
        }
        barSecondary = [
          {
            id: 'cancel-return',
            label: '取消',
            onRun: () => {
              setExtraMode(null)
              setReturnNote('')
            },
          },
        ]
      } else {
        if (reviewableExec) {
          barPrimary = {
            id: 'inspect-latest', label: `核验 ${verLabel} 报告`,
            onRun: () => openArtifactModal(task, reviewableExec),
          }
          barSecondary = [
            {
              id: 'accept-latest', label: `签收 ${verLabel}`, busy: returnPending,
              confirm: {
                title: `确认签收「${task.title}」？`,
                body: `将签收第 ${latestIdx + 1} 次执行（${employeeLabel(employees, reviewableExec.employee_id)} · ${shortVersionLabel(reviewableExec.artifact?.version)}）。`,
                confirmLabel: '确认签收',
              },
              onRun: () => handleSubmitDecision(task, reviewableExec, 'accepted'),
            },
            {
              id: 'start-return', label: `退回 ${verLabel}`, danger: true,
              onRun: () => setExtraMode('return'),
            },
          ]
        }
      }
    } else if (task.state === 'returned') {
      barStatus = { label: '已退回', tone: 'danger', symbol: '!' }
      if (extraMode === 'handoff') {
        barExtra = renderEmployeePicker(task, '接续：')
        barPrimary = {
          id: 'confirm-handoff',
          label: '确认换人接续',
          busy: dispatchingTaskId === task.id,
          disabled: !dispatchable || employees.length === 0,
          onRun: () => handleDispatch(task),
        }
        barSecondary = [
          { id: 'cancel-handoff', label: '取消', onRun: () => setExtraMode(null) },
        ]
      } else {
        barPrimary = latestExec
          ? {
              id: 'retry-same-emp',
              label: '原员工返工',
              busy: dispatchingTaskId === task.id,
              disabled: !dispatchable,
              onRun: () => handleDispatch(task, latestExec.employee_id),
            }
          : null
        barSecondary = [
          {
            id: 'open-handoff',
            label: '换人接续',
            disabled: employees.length === 0,
            onRun: () => setExtraMode('handoff'),
          },
          ...(inspectTargetExec?.artifact
            ? [
                {
                  id: 'open-artifact-ret',
                  label: '打开产物',
                  onRun: () => openArtifactModal(task, inspectTargetExec),
                },
              ]
            : []),
        ]
      }
    } else if (task.state === 'accepted') {
      barStatus = { label: '已签收', tone: 'success', symbol: '✓' }
      barPrimary = inspectTargetExec ? {
        id: 'open-artifact-acc', label: `查看 v${activeIdx + 1} 报告`,
        onRun: () => openArtifactModal(task, inspectTargetExec),
      } : null
    } else {
      barStatus = { label: taskBadge.label, tone: 'danger', symbol: '!' }
      if (extraMode === 'handoff') {
        barExtra = renderEmployeePicker(task, '接续：')
        barPrimary = {
          id: 'confirm-handoff-fail',
          label: '确认换人接续',
          busy: dispatchingTaskId === task.id,
          disabled: !dispatchable || employees.length === 0,
          onRun: () => handleDispatch(task),
        }
        barSecondary = [
          { id: 'cancel-handoff-fail', label: '取消', onRun: () => setExtraMode(null) },
        ]
      } else {
        barPrimary = latestExec
          ? {
              id: 'redispatch-fail',
              label: '重新派发',
              busy: dispatchingTaskId === task.id,
              disabled: !dispatchable,
              onRun: () => handleDispatch(task, latestExec.employee_id),
            }
          : {
              id: 'dispatch-from-fail',
              label: '派发给…',
              disabled: employees.length === 0,
              onRun: () => setExtraMode('handoff'),
            }
        barSecondary = [
          {
            id: 'open-handoff-fail',
            label: '换人接续',
            disabled: employees.length === 0,
            onRun: () => setExtraMode('handoff'),
          },
        ]
      }
    }

    bodyNode = (
      <div className="cw-stack">
        {dispatchErr ? (
          <Banner
            tone="danger"
            title="操作未完成（已保留原任务与记录）"
            description={dispatchErr}
          />
        ) : null}

        <ExecutionTimeline
          items={timelineNodes}
          selectedId={activeExec ? `exec-${activeExec.id}` : undefined}
          emptyTitle="尚未开始执行"
          emptyDescription="点击上方「派发给…」指派成员后，执行与交付事件会按顺序记录在此。"
          onSelect={(nodeId) => {
            const execId = nodeId.replace(/^exec-|^review-/, '')
            if (task.executions.some((e) => e.id === execId)) {
              onSelectExecution?.(task.id, execId)
            }
          }}
        />
      </div>
    )
  }

  return (
    <>
      <Workspace
        mode="review"
        objects={objectsSidebar}
        objectsLabel="任务列表"
        action={
          <ActionBar
            key={[projectId, focusedTask?.id, selectedExecutionId, focusedTask?.state, focusedTask?.executions.at(-1)?.artifact?.version].join('|')}
            placement="top"
            status={barStatus}
            context={barContext}
            primary={barPrimary}
            secondary={barSecondary}
            extra={barExtra}
          />
        }
      >
        {bodyNode}
      </Workspace>

      <ArtifactReviewModal
        open={inspectState.open && focusedTask?.id === inspectState.task?.id && selectedExecutionId === inspectState.execution?.id}
        projectId={projectId}
        task={focusedTask}
        execution={inspectState.execution}
        artifact={inspectState.artifact}
        artifactText={inspectState.text}
        loading={inspectState.loading}
        loadError={inspectState.error}
        employees={employees}
        origin={inspectState.task ? taskOrigins[inspectState.task.id] : null}
        client={client}
        onClose={() =>
          setInspectState((prev) => ({
            ...prev,
            open: false,
          }))
        }
        onReviewed={onRefresh}
        onNotice={onNotice}
      />
    </>
  )
}
