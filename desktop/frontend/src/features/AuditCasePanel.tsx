import { useEffect, useId, useState } from 'react'
import { formatEventTime } from '@/app/time'
import { ActionBar, Disclosure, Workspace } from '@/app/workspace'
import type { WorkAction, WorkStatus } from '@/app/workspace'
import {
  Badge,
  Banner,
  Button,
  Card,
  Checkbox,
  CodeBlock,
  EmptyState,
  Field,
  KeyValue,
  MessageItem,
  MessageList,
  Modal,
  Select,
  StageTrack,
  TextArea,
  TextInput,
} from '@/components'
import type { StageTrackItem } from '@/components'
import { newRequestId } from './bridge'
import {
  assignmentTask,
  channelLabel,
  describeCaseState,
  describeExecutionState,
  describeManagerTurnState,
  describeTaskState,
  employeeLabel,
  findExecutionForEmployee,
  isCasePollingNeeded,
  isExecutionClaimed,
  positionName,
  shortVersionLabel,
  validateCaseCreateForm,
} from './state'
import type { MVPOperationClient } from './bridge'
import type {
  AuditCase,
  BriefPickResult,
  CaseDispatchAssignmentResult,
  CaseSummary,
  Channel,
  Employee,
  Execution,
  Position,
  Task,
} from './types'

export interface AuditCasePanelProps {
  projectId: string
  channels: Channel[]
  positions: Position[]
  employees: Employee[]
  tasks: Task[]
  cases: CaseSummary[]
  replyFocus?: { id: string } | null
  selectedCaseId: string
  caseRefreshSeq?: number
  creatingOpen?: boolean
  onCreatingOpenChange?: (open: boolean) => void
  onSelectCase: (caseId: string) => void
  onOpenTask: (taskId: string) => void
  onActiveCaseChange?: (auditCase: AuditCase | null) => void
  asideManaged?: boolean
  client: MVPOperationClient
  onRefreshProject: () => Promise<void>
  onNotice: (tone: 'success' | 'danger' | 'info', title: string, description?: string) => void
}

function deriveTitleFromBrief(brief: BriefPickResult): string {
  const heading = brief.markdown
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.startsWith('#'))
  if (heading) {
    return heading.replace(/^#+\s*/, '').trim()
  }
  return brief.name.replace(/\.md$/i, '').trim()
}

interface ExecutionEvidenceView {
  stageLabel: string
  stageTone: 'neutral' | 'info' | 'accent' | 'warning' | 'success' | 'danger'
  launchProof: string
  claimProof: string
  artifactProof: string
  alreadyStarted: boolean
}

function inspectExecutionEvidence(
  execution: Execution | undefined,
  expected: { employeeId: string; taskId: string; version: number },
  dispatchResult?: CaseDispatchAssignmentResult,
): ExecutionEvidenceView {
  if (dispatchResult?.error && !execution) {
    return {
      stageLabel: '派前检查未通过（可补派）',
      stageTone: 'danger',
      launchProof: `失败原因：${dispatchResult.error.message}`,
      claimProof: '尚未进入执行，修正配置后可从此方案补派',
      artifactProof: '暂无产物',
      alreadyStarted: false,
    }
  }
  if (!execution) {
    return {
      stageLabel: '等待派发',
      stageTone: 'neutral',
      launchProof: '尚未记录派发与原生启动回执',
      claimProof: '等待派发后由员工侧确认领取',
      artifactProof: '暂无产物',
      alreadyStarted: false,
    }
  }

  const claimed = isExecutionClaimed(execution, expected)
  const execDesc = describeExecutionState(execution.state)
  const alreadyStarted = true

  const launchProof = execution.session_id
    ? '已取得原生启动会话'
    : execution.state === 'failed'
      ? `执行失败：${execution.error || '请检查渠道、CLI 或工作目录'}`
      : '已记录派发，等待上游启动回执'

  let claimProof = '等待成员侧确认（尚未收到绑定派单与版本的领取确认）'
  const claim = execution.claim
  if (claim?.state === 'failed') {
    claimProof = `已启动但领取未确认（第 ${claim.plan_version} 版）；请在下方进入对应子任务重派或换人接续`
  } else if (execution.state === 'failed') {
    claimProof = '执行失败（已产生执行记录），请在下方进入对应子任务重派或换人接续'
  } else if (execution.artifact) {
    claimProof =
      claimed && claim
        ? `已确认领取（第 ${claim.plan_version} 版分工与摘要${claim.evidence ? ' · 含确认回执' : ''}，已完成交付）`
        : '已完成交付（该次未附结构化领取回执）'
  } else if (claimed && claim) {
    const evNote = claim.evidence ? ' · 含确认回执' : ''
    claimProof = `已领取 · 执行中（已核验第 ${claim.plan_version} 版分工与摘要${evNote}）`
  } else if (execution.session_id) {
    claimProof = '已取得原生启动会话，尚未收到员工侧绑定派单与版本的独立确认回执（等待确认）'
  }

  const artifactProof = execution.artifact
    ? `已交付（${shortVersionLabel(execution.artifact.version)}）`
    : '尚未登记工作产物'

  let stageLabel = execDesc.label
  let stageTone = execDesc.tone
  if (claim?.state === 'failed') {
    stageLabel = '已启动 · 领取未确认'
    stageTone = 'danger'
  } else if (execution.state === 'failed') {
    stageLabel = '已启动 · 执行失败'
    stageTone = 'danger'
  } else if (execution.artifact) {
    stageLabel = '已交付'
    stageTone = 'success'
  } else if (claimed) {
    stageLabel = '已领取 · 执行中'
    stageTone = 'accent'
  } else if (execution.session_id) {
    stageLabel = '已启动 · 等待确认'
    stageTone = 'info'
  }

  return {
    stageLabel,
    stageTone,
    launchProof,
    claimProof,
    artifactProof,
    alreadyStarted,
  }
}

export function AuditCasePanel({
  projectId,
  channels,
  positions,
  employees,
  tasks,
  cases,
  selectedCaseId, replyFocus,
  caseRefreshSeq = 0,
  creatingOpen: controlledCreatingOpen,
  onCreatingOpenChange,
  onSelectCase,
  onOpenTask,
  onActiveCaseChange,
  asideManaged = true,
  client,
  onRefreshProject,
  onNotice,
}: AuditCasePanelProps) {
  const titleInputId = useId()
  const managerSelectId = useId()
  const messageInputId = useId()

  const LAST_MANAGER_KEY = `crew.mvp.lastManagerId.${projectId}`

  const [internalCreatingOpen, setInternalCreatingOpen] = useState(cases.length === 0)
  const creatingOpen =
    controlledCreatingOpen !== undefined ? controlledCreatingOpen : internalCreatingOpen
  const setCreatingOpen = (val: boolean | ((prev: boolean) => boolean)) => {
    const next = typeof val === 'function' ? val(creatingOpen) : val
    if (onCreatingOpenChange) onCreatingOpenChange(next)
    else setInternalCreatingOpen(next)
  }

  const [caseTitle, setCaseTitle] = useState('')
  const [brief, setBrief] = useState<BriefPickResult | null>(null)
  const [managerId, setManagerId] = useState(() => {
    try {
      return window.localStorage.getItem(LAST_MANAGER_KEY) ?? ''
    } catch {
      return ''
    }
  })
  const [selectedEmpIds, setSelectedEmpIds] = useState<string[]>([])
  const [pickingBrief, setPickingBrief] = useState(false)
  const [createPending, setCreatePending] = useState(false)
  const [createNotice, setCreateNotice] = useState('')
  const [createError, setCreateError] = useState('')

  const [activeCase, setActiveCase] = useState<AuditCase | null>(null)
  useEffect(() => {
    if (replyFocus?.id === selectedCaseId && activeCase?.id === selectedCaseId && !creatingOpen) {
      document.getElementById(messageInputId)?.focus()
    }
  }, [replyFocus, selectedCaseId, activeCase?.id, creatingOpen, messageInputId])
  const [caseLoading, setCaseLoading] = useState(false)
  const [caseError, setCaseError] = useState('')

  const [messageText, setMessageText] = useState('')
  const [messagePending, setMessagePending] = useState(false)
  const [pendingMsgReq, setPendingMsgReq] = useState<{
    caseId: string
    action: 'discuss' | 'dispatch'
    text: string
    requestId: string
  } | null>(null)

  const [dispatchPending, setDispatchPending] = useState(false)
  const [dispatchResults, setDispatchResults] = useState<
    Record<string, CaseDispatchAssignmentResult>
  >({})
  const [pendingDispatchReq, setPendingDispatchReq] = useState<{
    caseId: string
    version: number
    requestId: string
  } | null>(null)
  const [claimPreview, setClaimPreview] = useState<{
    open: boolean
    title: string
    subtitle: string
    execId: string
    artifactId: string
    sessionId: string
    text: string | null
    loading: boolean
    error: string
  }>({
    open: false,
    title: '',
    subtitle: '',
    execId: '',
    artifactId: '',
    sessionId: '',
    text: null,
    loading: false,
    error: '',
  })

  const effectiveManagerId =
    managerId && employees.some((e) => e.id === managerId) ? managerId : ''

  useEffect(() => {
    setDispatchResults({})
    setPendingDispatchReq(null)
    setPendingMsgReq(null)
    if (!selectedCaseId) {
      setActiveCase(null)
      onActiveCaseChange?.(null)
      return
    }
    let cancelled = false
    const read = async () => {
      setCaseLoading(true)
      setCaseError('')
      try {
        const res = await client.readCase(projectId, selectedCaseId)
        if (!cancelled) {
          setActiveCase(res)
          onActiveCaseChange?.(res)
        }
      } catch (err) {
        if (!cancelled) {
          const msg = err instanceof Error ? err.message : String(err)
          setCaseError(msg)
        }
      } finally {
        if (!cancelled) setCaseLoading(false)
      }
    }
    void read()
    return () => {
      cancelled = true
    }
  }, [projectId, selectedCaseId, caseRefreshSeq, client, onActiveCaseChange])

  useEffect(() => {
    if (!selectedCaseId || !isCasePollingNeeded(activeCase)) return
    let cancelled = false
    const timer = window.setInterval(async () => {
      try {
        const res = await client.readCase(projectId, selectedCaseId)
        if (cancelled) return
        setActiveCase(res)
        onActiveCaseChange?.(res)
      } catch {
        // 保持当前视图，下轮重试
      }
    }, 1000)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [projectId, selectedCaseId, activeCase, client, onActiveCaseChange])

  const loadCase = async (caseId: string) => {
    try {
      const res = await client.readCase(projectId, caseId)
      setActiveCase(res)
      onActiveCaseChange?.(res)
      setCaseError('')
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setCaseError(msg)
    }
  }

  const availableAssignees = employees.filter((emp) => emp.id !== effectiveManagerId)

  const toggleEmployeeSelection = (empId: string, checked: boolean) => {
    setSelectedEmpIds((prev) => {
      if (checked) return prev.includes(empId) ? prev : [...prev, empId]
      return prev.filter((id) => id !== empId)
    })
    setCreateError('')
  }

  const handlePickBrief = async () => {
    if (pickingBrief) return
    setPickingBrief(true)
    setCreateError('')
    setCreateNotice('')
    try {
      const picked = await client.pickMVPBrief()
      if (!picked) {
        setCreateNotice('已取消选择任务书，当前表单内容已保留。')
        return
      }
      setBrief(picked)
      if (!caseTitle.trim()) {
        setCaseTitle(deriveTitleFromBrief(picked))
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setCreateError(msg)
    } finally {
      setPickingBrief(false)
    }
  }

  const submitCreateCase = async () => {
    if (createPending) return
    const validation = validateCaseCreateForm({
      title: caseTitle,
      managerId: effectiveManagerId,
      employeeIds: selectedEmpIds,
      briefName: brief?.name ?? '',
      briefMarkdown: brief?.markdown ?? '',
    })
    if (validation) {
      setCreateError(validation)
      return
    }
    if (!brief) return

    setCreatePending(true)
    setCreateError('')
    try {
      const res = await client.createCase(
        {
          project_id: projectId,
          title: caseTitle.trim(),
          team_id: 'team-agile',
          manager_id: effectiveManagerId,
          employee_ids: selectedEmpIds,
          brief,
        },
        newRequestId(),
      )
      try {
        window.localStorage.setItem(LAST_MANAGER_KEY, effectiveManagerId)
      } catch {
        // 忽略受限存储环境错误
      }
      setCaseTitle('')
      setBrief(null)
      setSelectedEmpIds([])
      setCreateNotice('')
      setCreatingOpen(false)
      onSelectCase(res.case_id)
      await onRefreshProject()
      await loadCase(res.case_id)
      onNotice('success', '已保存原始任务书，进入项目经理沟通', res.case_id)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setCreateError(msg)
      onNotice('danger', '创建任务书沟通失败', msg)
    } finally {
      setCreatePending(false)
    }
  }

  const handleCreateCase = (event: React.FormEvent) => {
    event.preventDefault()
    void submitCreateCase()
  }

  const handleSendMessage = async (action: 'discuss' | 'dispatch') => {
    if (!activeCase || messagePending || activeCase.state === 'manager_running') return
    const trimmed = messageText.trim()
    if (action === 'discuss' && activeCase.turns.length > 0 && !trimmed) {
      setCaseError('请填写补充说明或回答项目经理的澄清问题。')
      return
    }
    const reqId =
      pendingMsgReq &&
      pendingMsgReq.caseId === activeCase.id &&
      pendingMsgReq.action === action &&
      pendingMsgReq.text === trimmed
        ? pendingMsgReq.requestId
        : newRequestId()

    setMessagePending(true)
    setCaseError('')
    try {
      await client.sendCaseMessage(projectId, activeCase.id, trimmed, action, reqId)
      setPendingMsgReq(null)
      setMessageText('')
      await loadCase(activeCase.id)
      await onRefreshProject()
      onNotice(
        'info',
        action === 'dispatch' ? '已发出显式结束沟通指令' : '已向项目经理发送沟通消息',
        '正在等待经理模型实际执行回执',
      )
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setPendingMsgReq({ caseId: activeCase.id, action, text: trimmed, requestId: reqId })
      setCaseError(msg)
      onNotice('danger', '项目经理沟通请求失败（草稿已保留）', msg)
    } finally {
      setMessagePending(false)
    }
  }

  const handleCaseDispatch = async () => {
    if (!activeCase?.plan || dispatchPending) return
    const version = activeCase.plan.version
    const reqId =
      pendingDispatchReq &&
      pendingDispatchReq.caseId === activeCase.id &&
      pendingDispatchReq.version === version
        ? pendingDispatchReq.requestId
        : newRequestId()

    setDispatchPending(true)
    setCaseError('')
    try {
      const res = await client.dispatchCase(projectId, activeCase.id, version, reqId)
      const byEmployee: Record<string, CaseDispatchAssignmentResult> = {}
      let errorCount = 0
      for (const item of res.assignments) {
        byEmployee[item.employee_id] = item
        if (item.error) errorCount += 1
      }
      setDispatchResults(byEmployee)
      setPendingDispatchReq(
        errorCount > 0 ? { caseId: activeCase.id, version, requestId: newRequestId() } : null,
      )
      await loadCase(activeCase.id)
      await onRefreshProject()
      if (errorCount > 0) {
        onNotice('danger', '部分员工派前检查未通过', '已启动的员工不会重开，修正配置后仅未启动员工可补派')
      } else {
        onNotice('success', '已向所选员工分别派单', `第 ${version} 版方案`)
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setPendingDispatchReq({ caseId: activeCase.id, version, requestId: reqId })
      setCaseError(msg)
      onNotice('danger', '派发失败（上下文方案已保留）', msg)
      await onRefreshProject().catch(() => {})
    } finally {
      setDispatchPending(false)
    }
  }

  const handleOpenClaimEvidence = async (
    empName: string,
    taskId: string,
    exec: Execution,
  ) => {
    const ev = exec.claim?.evidence
    if (!ev) return
    setClaimPreview({
      open: true,
      title: `员工领取确认回执：${empName}`,
      subtitle: `确认版本 ${ev.version}`,
      execId: exec.id,
      artifactId: ev.artifact_id,
      sessionId: ev.session_id,
      text: null,
      loading: true,
      error: '',
    })
    try {
      const res = await client.readArtifact(projectId, taskId, exec.id, ev.artifact_id)
      setClaimPreview((prev) => ({ ...prev, text: res.text, loading: false }))
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setClaimPreview((prev) => ({ ...prev, loading: false, error: msg }))
    }
  }

  const stageItems: StageTrackItem[] = activeCase
    ? [
        {
          key: 'brief',
          label: '1 任务书',
          meta: activeCase.brief.name,
          status: 'done',
        },
        {
          key: 'discuss',
          label: '2 澄清沟通',
          meta: `${activeCase.turns.length} 轮`,
          status:
            activeCase.state === 'discussing' || activeCase.state === 'manager_running'
              ? 'current'
              : 'done',
        },
        {
          key: 'plan',
          label: '3 拆单方案',
          meta: activeCase.plan ? `v${activeCase.plan.version}` : '待定稿',
          status:
            activeCase.state === 'ready_to_dispatch'
              ? 'current'
              : activeCase.plan
                ? 'done'
                : 'pending',
        },
        {
          key: 'execute',
          label: '4 领取交付',
          status: activeCase.state === 'dispatched' ? 'current' : 'pending',
        },
      ]
    : []

  const assignmentStates = activeCase?.plan
    ? activeCase.plan.assignments.map((assign) => {
        const task = assignmentTask(tasks, assign)
        const ownExec = findExecutionForEmployee(task, assign.employee_id)
        const latestTaskExec = task?.executions.at(-1)
        const handoffExec =
          latestTaskExec && latestTaskExec.employee_id !== assign.employee_id
            ? latestTaskExec
            : undefined
        const dispatchRes = dispatchResults[assign.employee_id]
        const evidence = inspectExecutionEvidence(
          ownExec,
          { employeeId: assign.employee_id, taskId: assign.task_id, version: activeCase.plan!.version },
          dispatchRes,
        )
        return {
          assign,
          task,
          ownExec,
          handoffExec,
          dispatchRes,
          evidence: {
            ...evidence,
            alreadyStarted: evidence.alreadyStarted || Boolean(task && task.executions.length > 0),
          },
        }
      })
    : []

  const hasUnlaunchedAssignments = assignmentStates.some((item) => !item.evidence.alreadyStarted)
  const hasLaunchedAssignments = assignmentStates.some((item) => item.evidence.alreadyStarted)
  const hasPostLaunchFailures = assignmentStates.some(
    (item) =>
      Boolean(item.ownExec) &&
      (item.ownExec?.state === 'failed' || item.ownExec?.claim?.state === 'failed') &&
      !item.handoffExec,
  )
  const canRunCaseDispatch = Boolean(activeCase?.plan) && hasUnlaunchedAssignments

  if (creatingOpen) {
    return (
      <Workspace
        mode="converse"
        header={
          <div className="cw-row cw-row--between" style={{ width: '100%' }}>
            <strong>选择本地 .md 任务书并指派项目经理</strong>
            {cases.length > 0 ? (
              <Select
                aria-label="切换任务书案件"
                value="__new__"
                onChange={(e) => {
                  if (e.target.value && e.target.value !== '__new__') {
                    setCreatingOpen(false)
                    onSelectCase(e.target.value)
                  }
                }}
                options={[
                  ...cases.map((c) => ({
                    value: c.id,
                    label: `${c.title} · ${describeCaseState(c.state).label}`,
                  })),
                  { value: '__new__', label: '＋ 新任务书…' },
                ]}
              />
            ) : null}
          </div>
        }
        action={
          <ActionBar
            placement="bottom"
            status={{ label: '新建任务书', tone: 'info' }}
            context={brief ? brief.name : '请选择本地 .md 文件并指定项目经理'}
            primary={{
              id: 'submit-case-create',
              label: '保存并先与经理沟通',
              busy: createPending,
              onRun: submitCreateCase,
            }}
            secondary={
              cases.length > 0
                ? [
                    {
                      id: 'cancel-case-create',
                      label: '返回对话',
                      onRun: () => setCreatingOpen(false),
                    },
                  ]
                : []
            }
          />
        }
      >
        <Card title="新建任务书配置">
          <form className="cw-stack" onSubmit={handleCreateCase} noValidate>
            {createError ? (
              <Banner tone="danger" title="无法创建任务书沟通" description={createError} />
            ) : null}
            {createNotice ? <Banner tone="info" description={createNotice} /> : null}

            <div className="cw-row cw-row--between">
              <div>
                <div className="cw-field__label">本地 Markdown 任务书（.md，上限 128 KiB）</div>
                <p className="cw-muted">
                  {brief
                    ? `已选择：${brief.name}（${brief.markdown.length} 字符）`
                    : '尚未选择任务书文件'}
                </p>
              </div>
              <Button
                type="button"
                variant="secondary"
                loading={pickingBrief}
                onClick={handlePickBrief}
              >
                选择本地 .md 任务书
              </Button>
            </div>

            {brief ? (
              <Disclosure title={`预览所选任务书原文：${brief.name}`}>
                <CodeBlock
                  title={brief.name}
                  language="markdown"
                  code={brief.markdown}
                  maxHeight={160}
                  wrap
                />
              </Disclosure>
            ) : null}

            <div className="cw-grid">
              <Field label="任务书主题名称" htmlFor={titleInputId} required>
                <TextInput
                  id={titleInputId}
                  name="case_title"
                  value={caseTitle}
                  onChange={(e) => {
                    setCaseTitle(e.target.value)
                    setCreateError('')
                  }}
                  placeholder="例如：模块重构或设计审查任务书"
                  required
                />
              </Field>

              <Field
                label="指定项目经理（先与项目经理沟通）"
                htmlFor={managerSelectId}
                required
                hint="请显式选择项目经理；不会自动代入其他执行成员。"
              >
                <Select
                  id={managerSelectId}
                  name="case_manager_id"
                  value={effectiveManagerId}
                  onChange={(e) => {
                    const nextMgr = e.target.value
                    setManagerId(nextMgr)
                    setSelectedEmpIds((prev) => prev.filter((id) => id !== nextMgr))
                    setCreateError('')
                  }}
                  placeholder="请选择项目经理"
                  options={employees.map((emp) => {
                    const ch = channels.find((c) => c.id === emp.channel_id)
                    return {
                      value: emp.id,
                      label: `${emp.name} · ${positionName(positions, emp.position_id)} · ${channelLabel(ch)}`,
                    }
                  })}
                  disabled={employees.length === 0}
                  required
                />
              </Field>
            </div>

            <fieldset style={{ border: '1px solid var(--cw-border)', borderRadius: 8, padding: 10 }}>
              <legend className="cw-field__label">
                选择执行员工（可选，支持 1 位或多位；亦可先保存后在右栏补选）
              </legend>
              {availableAssignees.length === 0 ? (
                <p className="cw-muted">除项目经理外尚无可选执行员工，可先保存后前往团队配置。</p>
              ) : (
                <div className="cw-grid">
                  {availableAssignees.map((emp) => {
                    const ch = channels.find((c) => c.id === emp.channel_id)
                    return (
                      <Checkbox
                        key={emp.id}
                        checked={selectedEmpIds.includes(emp.id)}
                        onChange={(e) => toggleEmployeeSelection(emp.id, e.target.checked)}
                        label={`${emp.name}（${positionName(positions, emp.position_id)}）`}
                        description={`${channelLabel(ch)} · 模型 ${emp.model || '默认'}`}
                      />
                    )
                  })}
                </div>
              )}
            </fieldset>
          </form>
        </Card>
      </Workspace>
    )
  }

  if (caseLoading && !activeCase) {
    return (
      <Workspace
        mode="converse"
        action={
          <ActionBar
            placement="bottom"
            status={{ label: '加载中…', tone: 'info', symbol: '↻' }}
            primary={null}
          />
        }
      >
        <EmptyState title="正在回读任务书与沟通记录…" description="读取完成前操作栏已锁定。" />
      </Workspace>
    )
  }

  if (!activeCase) {
    return (
      <Workspace
        mode="converse"
        action={
          <ActionBar
            placement="bottom"
            status={{ label: '暂无任务书', tone: 'neutral' }}
            primary={{
              id: 'pick-case-md',
              label: '选择 .md 任务书',
              onRun: () => setCreatingOpen(true),
            }}
          />
        }
      >
        <EmptyState
          title="尚未发起任务书"
          description="点击下方「选择 .md 任务书」导入需求文档并指定项目经理。"
        />
      </Workspace>
    )
  }

  const caseHeader = (
    <div className="cw-row cw-row--between" style={{ width: '100%' }}>
      <div style={{ minWidth: 210, maxWidth: 340, flex: '1 1 210px' }}>
        <Select
          aria-label="切换任务书案件"
          value={selectedCaseId}
          onChange={(e) => {
            if (e.target.value === '__new__') {
              setCreatingOpen(true)
            } else {
              onSelectCase(e.target.value)
            }
          }}
          options={[
            ...cases.map((c) => ({
              value: c.id,
              label: `${c.title} · ${describeCaseState(c.state).label}`,
            })),
            { value: '__new__', label: '＋ 新任务书…' },
          ]}
        />
      </div>
      <StageTrack items={stageItems} />
    </div>
  )

  const managerName = employeeLabel(employees, activeCase.manager_id)
  const firstChildTaskId =
    assignmentStates.find(
      (item) =>
        item.task &&
        (item.task.state === 'failed' ||
          item.ownExec?.state === 'failed' ||
          item.ownExec?.claim?.state === 'failed'),
    )?.task?.id ?? assignmentStates.find((item) => item.task)?.task?.id

  let barStatus: WorkStatus = { label: describeCaseState(activeCase.state).label, tone: 'info' }
  let barContext: string | undefined
  let barPrimary: WorkAction | null = null
  let barSecondary: WorkAction[] = []
  let barExtra: React.ReactNode = undefined

  const canDiscussInput =
    activeCase.state === 'discussing' || activeCase.state === 'manager_running'

  if (canDiscussInput) {
    const noRoster = activeCase.employee_ids.length === 0
    barExtra = (
      <Field label="下一步：回复项目经理" htmlFor={messageInputId}>
        <TextArea
          id={messageInputId}
          name="case_message_text"
          rows={2}
          value={messageText}
          onChange={(e) => {
            setMessageText(e.target.value)
            setCaseError('')
          }}
          disabled={messagePending}
          placeholder="输入澄清回答、范围限定或额外说明（⌘/Ctrl+Enter 发送；首轮可留空）"
        />
      </Field>
    )

    if (activeCase.state === 'manager_running') {
      barStatus = { label: '经理处理中', tone: 'accent', symbol: '↻' }
      barContext = `${managerName} · 等待回复`
      barPrimary = {
        id: 'mgr-running',
        label: '经理处理中…',
        disabled: true,
        busy: true,
        onRun: () => {},
      }
    } else if (caseError && pendingMsgReq && pendingMsgReq.caseId === activeCase.id) {
      barStatus = { label: '发送失败', tone: 'danger', symbol: '!' }
      barContext = caseError
      barPrimary = {
        id: 'retry-case-msg',
        label: '重试',
        busy: messagePending,
        shortcut: 'mod+enter',
        onRun: () => handleSendMessage(pendingMsgReq.action),
      }
      barSecondary = [
        {
          id: 'end-discuss-after-err',
          label: '结束沟通并生成派单',
          busy: messagePending,
          disabled: noRoster,
          reason: noRoster ? '请先在右栏「参与人」补选员工' : undefined,
          confirm: {
            title: '确认结束沟通并生成派单？',
            body: '经理将基于当前任务书与已沟通内容生成分工方案；定稿后不可再回到讨论。',
            confirmLabel: '生成派单',
          },
          onRun: () => handleSendMessage('dispatch'),
        },
      ]
    } else {
      barStatus = { label: '澄清沟通中', tone: 'info', symbol: '●' }
      barContext = caseError || `${managerName} · 第 ${activeCase.turns.length} 轮`
      barPrimary = {
        id: 'send-case-msg',
        label: '发送',
        busy: messagePending,
        shortcut: 'mod+enter',
        disabled: noRoster,
        reason: noRoster ? '请先在右栏「参与人」选择至少 1 位执行员工' : undefined,
        onRun: () => handleSendMessage('discuss'),
      }
      barSecondary = [
        {
          id: 'finish-case-discuss',
          label: '结束沟通并生成派单',
          busy: messagePending,
          disabled: noRoster,
          reason: noRoster ? '请先在右栏「参与人」选择至少 1 位执行员工' : undefined,
          confirm: {
            title: '确认结束沟通并生成派单？',
            body: '经理将基于当前任务书与已澄清内容生成最终分工方案；方案一经定稿不可退回讨论。',
            confirmLabel: '生成派单',
          },
          onRun: () => handleSendMessage('dispatch'),
        },
      ]
    }
  } else if (activeCase.plan && canRunCaseDispatch) {
    const version = activeCase.plan.version
    const count = activeCase.plan.assignments.length
    barStatus = {
      label: hasLaunchedAssignments ? '待补派' : '方案待派发',
      tone: 'warning',
      symbol: '!',
    }
    barContext = caseError || `方案 v${version} 已定稿`
    barPrimary = {
      id: 'dispatch-case-plan',
      label: hasLaunchedAssignments
        ? `补派未启动成员（v${version}）`
        : `派发 v${version} 给 ${count} 人`,
      busy: dispatchPending,
      confirm: {
        title: hasLaunchedAssignments
          ? `确认补派第 ${version} 版未启动成员？`
          : `确认将方案 v${version} 派发给 ${count} 位成员？`,
        body: (
          <ul style={{ margin: 0, paddingLeft: 18 }}>
            {activeCase.plan.assignments.map((a) => (
              <li key={a.employee_id}>
                <strong>{employeeLabel(employees, a.employee_id)}</strong>：{a.scope}
              </li>
            ))}
          </ul>
        ),
        confirmLabel: '确认派发',
      },
      onRun: handleCaseDispatch,
    }
    if (hasLaunchedAssignments && firstChildTaskId) {
      barSecondary = [
        {
          id: 'goto-delivery-partial',
          label: '去交付跟进',
          onRun: () => onOpenTask(firstChildTaskId),
        },
      ]
    }
  } else if (activeCase.plan && hasPostLaunchFailures) {
    barStatus = { label: '部分成员待接续', tone: 'warning', symbol: '!' }
    barContext = `第 ${activeCase.plan.version} 版有成员领取未确认或执行失败`
    barPrimary = firstChildTaskId
      ? {
          id: 'goto-delivery-failure',
          label: '去交付跟进',
          onRun: () => onOpenTask(firstChildTaskId),
        }
      : null
  } else {
    barStatus = { label: '已拆单派发', tone: 'success', symbol: '✓' }
    barContext = activeCase.plan ? `第 ${activeCase.plan.version} 版 · ${assignmentStates.length} 位成员` : undefined
    barPrimary = firstChildTaskId
      ? {
          id: 'goto-delivery',
          label: '去交付跟进',
          onRun: () => onOpenTask(firstChildTaskId),
        }
      : null
  }

  return (
    <>
      <Workspace
        mode="converse"
        header={caseHeader}
        action={
          <ActionBar
            placement="bottom"
            status={barStatus}
            context={barContext}
            primary={barPrimary}
            secondary={barSecondary}
            extra={barExtra}
          />
        }
      >
        {!asideManaged ? (
          <Disclosure title={`原始任务书：${activeCase.brief.name}（${activeCase.brief.markdown.length} 字符）`}>
            <CodeBlock
              title={activeCase.brief.name}
              language="markdown"
              code={activeCase.brief.markdown}
              maxHeight={220}
              wrap
            />
          </Disclosure>
        ) : null}

        {activeCase.turns.length === 0 && !activeCase.plan ? (
          <EmptyState
            title={
              activeCase.employee_ids.length === 0
                ? '尚未选择执行员工'
                : '准备就绪，开始与项目经理对话'
            }
            description={
              activeCase.employee_ids.length === 0
                ? '任务书已保存，请在右栏「执行参与人」中选择至少 1 位执行员工后再发送给项目经理。'
                : '在下方直接点击「发送」让经理先审阅任务书，或补充说明后发送。'
            }
          />
        ) : activeCase.turns.length > 0 ? (
          <MessageList>
            {activeCase.turns.flatMap((turn) => {
              const turnDesc = describeManagerTurnState(turn.execution.state)
              const hasQuestions = Boolean(turn.questions && turn.questions.length > 0)
              const turnErr = turn.error || turn.execution.error
              return [
                <MessageItem
                  key={`${turn.id}-user`}
                  author="用户"
                  role={turn.action === 'dispatch' ? '结束沟通生成派单' : '沟通'}
                  align="end"
                >
                  {turn.text || '（首轮：请项目经理读取已保存任务书并评估信息是否充分）'}
                </MessageItem>,
                <MessageItem
                  key={`${turn.id}-mgr`}
                  author={managerName}
                  role="项目经理"
                  tone={turnErr ? 'danger' : 'default'}
                  footer={
                    <Badge tone={turnDesc.tone} dot>
                      {turnDesc.label}
                      {turn.execution.delivery?.occurred_at && ` · 回复于 ${formatEventTime(turn.execution.delivery.occurred_at)}`}
                    </Badge>
                  }
                >
                  {turn.reply ? (
                    turn.reply
                  ) : turnErr ? (
                    turnErr
                  ) : hasQuestions ? (
                    '请确认以下澄清问题：'
                  ) : ['starting', 'running', 'queued'].includes(turn.execution.state) ||
                    activeCase.state === 'manager_running' ? (
                    '正在等待项目经理模型返回回复…'
                  ) : (
                    '项目经理已完成本轮处理'
                  )}
                  {turnErr && turn.reply ? (
                    <p className="cw-wb__turn-error">执行异常：{turnErr}</p>
                  ) : null}
                  {hasQuestions ? (
                    <div style={{ marginTop: 8 }}>
                      <div className="cw-field__label">
                        {activeCase.plan ? '早期澄清提问（已解决）：' : '待澄清问题（仍停留在讨论阶段）：'}
                      </div>
                      <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
                        {turn.questions!.map((q, idx) => (
                          <li key={idx}>{q}</li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                </MessageItem>,
              ]
            })}
          </MessageList>
        ) : null}

        {activeCase.plan ? (
          <div className="cw-stack" style={{ marginTop: 4 }}>
            <div className="cw-field__label">
              派发方案 · 第 {activeCase.plan.version} 版（{assignmentStates.length} 位成员）
            </div>

            {assignmentStates.map(({ assign, task, ownExec, handoffExec, dispatchRes, evidence }) => {
              const emp = employees.find((e) => e.id === assign.employee_id)
              const ch = channels.find((c) => c.id === emp?.channel_id)
              const empDisplayName = employeeLabel(employees, assign.employee_id)
              const handoffDesc = task && handoffExec ? describeTaskState(task.state) : undefined

              return (
                <Card
                  key={`${assign.task_id}-${assign.employee_id}`}
                  raised
                  title={
                    <div className="cw-row" style={{ gap: 'var(--cw-space-2)' }}>
                      {task ? (
                        <Button size="sm" variant="ghost" onClick={() => onOpenTask(task.id)}>
                          {empDisplayName} · {assign.title}
                        </Button>
                      ) : <span>{empDisplayName} · {assign.title}</span>}
                      <Badge tone={evidence.stageTone} dot>
                        {evidence.stageLabel}
                      </Badge>
                      {task ? (
                        <Badge tone={describeTaskState(task.state).tone}>
                          任务：{describeTaskState(task.state).label}
                        </Badge>
                      ) : null}
                    </div>
                  }
                  subtitle={
                    emp
                      ? `${positionName(positions, emp.position_id)} · ${channelLabel(ch)} · 模型 ${emp.model || '默认'}`
                      : empDisplayName
                  }
                >
                  <div className="cw-stack cw-stack--tight">
                    {dispatchRes?.error ? (
                      <p className="cw-wb__turn-error">派发门禁失败：{dispatchRes.error.message}</p>
                    ) : null}

                    {handoffExec && handoffDesc ? (
                      <p className="cw-secondary">
                        任务已由 <strong>{employeeLabel(employees, handoffExec.employee_id)}</strong> 接续（当前：
                        {handoffDesc.label}
                        {handoffExec.artifact
                          ? ` · 继任产物：${shortVersionLabel(handoffExec.artifact.version)}`
                          : ''}
                        ）
                      </p>
                    ) : null}

                    <KeyValue
                      items={[
                        { key: 'scope', label: '分工范围', value: assign.scope },
                        { key: 'obj', label: '个人目标', value: assign.objective },
                        { key: 'launch', label: '原生启动证据', value: evidence.launchProof },
                        { key: 'claim', label: '员工领取证据', value: evidence.claimProof },
                        { key: 'artifact', label: '工作产物证据', value: evidence.artifactProof },
                      ]}
                    />

                    <Disclosure title="核对该成员收到的剪裁材料、约束与回执">
                      <div className="cw-stack cw-stack--tight">
                        <KeyValue
                          items={[
                            { key: 'excerpt', label: '剪裁上下文', value: assign.brief_excerpt },
                            {
                              key: 'con',
                              label: '个人约束',
                              value: assign.constraints.join('；') || '同全局',
                            },
                            { key: 'acc', label: '个人验收', value: assign.acceptance.join('；') },
                            { key: 'tid', label: '任务编号', value: assign.task_id, mono: true },
                            ...(assign.context_digest
                              ? [{ key: 'dig', label: '上下文摘要', value: assign.context_digest, mono: true }]
                              : []),
                            ...(ownExec
                              ? [
                                  { key: 'eid', label: '执行编号', value: ownExec.id, mono: true },
                                  {
                                    key: 'sid',
                                    label: '原生会话',
                                    value: ownExec.session_id || '尚无',
                                    mono: true,
                                  },
                                  ...(ownExec.artifact
                                    ? [
                                        {
                                          key: 'artver',
                                          label: '本人产物摘要',
                                          value: ownExec.artifact.version,
                                          mono: true,
                                        },
                                      ]
                                    : []),
                                ]
                              : []),
                          ]}
                        />
                        {ownExec?.claim?.evidence?.artifact_id ? (
                          <div className="cw-row">
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() =>
                                handleOpenClaimEvidence(empDisplayName, assign.task_id, ownExec)
                              }
                            >
                              查看领取原生回执
                            </Button>
                          </div>
                        ) : null}
                        {task?.objective ? (
                          <CodeBlock
                            title={`派单输入快照（第 ${activeCase.plan?.version} 版）`}
                            code={task.objective}
                            maxHeight={180}
                            wrap
                          />
                        ) : null}
                      </div>
                    </Disclosure>
                  </div>
                </Card>
              )
            })}
          </div>
        ) : null}
      </Workspace>

      <Modal
        open={claimPreview.open}
        onClose={() => setClaimPreview((prev) => ({ ...prev, open: false }))}
        size="lg"
        title={claimPreview.title}
        description={claimPreview.subtitle}
      >
        <div className="cw-stack">
          {claimPreview.execId ? (
            <Disclosure title="技术回执标识">
              <KeyValue
                items={[
                  { key: 'exec', label: '执行编号', value: claimPreview.execId, mono: true },
                  { key: 'art', label: '回执标识', value: claimPreview.artifactId, mono: true },
                  { key: 'sess', label: '原生会话', value: claimPreview.sessionId, mono: true },
                ]}
              />
            </Disclosure>
          ) : null}
          {claimPreview.error ? (
            <Banner tone="danger" title="读取领取回执失败" description={claimPreview.error} />
          ) : null}
          {claimPreview.loading ? (
            <Banner tone="info" title="正在读取员工侧结构化领取回执…" />
          ) : claimPreview.text !== null ? (
            <CodeBlock title="员工确认回复正文" code={claimPreview.text} maxHeight={320} wrap />
          ) : null}
        </div>
      </Modal>
    </>
  )
}
