import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Badge,
  Banner,
  Button,
  Card,
  Drawer,
  Modal,
  PageHeader,
  SkeletonText,
  useToast,
} from '@/components'
import { useShellSlot, useShellSlotAvailable } from '@/app/AppShell'
import type { NavItem, ShellConfig } from '@/app/AppShell'
import type { WorkMode } from '@/app/workspace'
import { buildProjectChrome } from '@/app/workspace/projectChrome'
import type { ChromeQuotaSample } from '@/app/workspace/projectChrome'
import './features.css'
import { AuditCasePanel } from './AuditCasePanel'
import { createMVPClient, newRequestId } from './bridge'
import type { MVPOperationClient } from './bridge'
import { OrganizationPanel } from './OrganizationPanel'
import { ProjectGate } from './ProjectGate'
import { CaseAside, DeliveryAside, TeamAside } from './RightAside'
import { TaskBoardPanel } from './TaskBoardPanel'
import {
  buildQuotaDisplay,
  filterQuotaForModel,
  isDateOnly,
  buildTaskOriginMap,
  filterTasksByMode,
  resolveChannelModelInfo,
  validateEmployeeForm,
} from './state'
import type {
  EmployeeDraft,
  OrgEditMode,
  TaskFilterMode,
  TeamSelection,
} from './state'
import type {
  AuditCase,
  Channel,
  ChannelModelInfo,
  Project,
  ProjectSnapshot,
} from './types'

export const shell: ShellConfig = {
  title: 'Crew 工作台',
  subtitle: '项目协作与交付工作台',
}

export interface WorkbenchProps {
  /** 测试夹具可注入客户端；桌面运行时默认走 window.go.main.Desktop。 */
  client?: MVPOperationClient
  /** 轮询间隔（毫秒），默认 1000；测试可设 0 关闭定时轮询。 */
  pollIntervalMs?: number
}

type WorkbenchSection = 'team' | 'case' | 'delivery'

const PROJECT_STORAGE_KEY = 'crew.mvp.selectedProjectId'
const CASE_STORAGE_PREFIX = 'crew.mvp.selectedCaseId.'

function safeReadStorage(key: string): string {
  try {
    return window.localStorage.getItem(key) ?? ''
  } catch {
    return ''
  }
}

function safeWriteStorage(key: string, value: string): void {
  try {
    if (value) window.localStorage.setItem(key, value)
    else window.localStorage.removeItem(key)
  } catch {
    // 忽略受限存储环境错误
  }
}

function hasSampledQuotaWindows(ch: Channel | undefined): boolean {
  return Boolean(
    ch?.quota &&
      ch.quota.status !== 'unknown' &&
      !ch.quota.estimated &&
      (ch.quota.windows?.length ?? 0) > 0,
  )
}

function mergeChannelWithCache(live: Channel, cached?: Channel): Channel {
  if (!cached) return live
  const liveWinCount = hasSampledQuotaWindows(live) ? live.quota!.windows!.length : 0
  const cachedWinCount = hasSampledQuotaWindows(cached) ? cached.quota!.windows!.length : 0
  const liveHasSummary = Boolean(
    live.quota &&
      live.quota.status !== 'unknown' &&
      !live.quota.estimated &&
      (liveWinCount > 0 || live.quota.remaining || live.quota.group),
  )

  const chosenQuota =
    liveWinCount > 0 && cachedWinCount > 0
      ? liveWinCount >= cachedWinCount
        ? live.quota
        : cached.quota
      : liveWinCount > 0
        ? live.quota
        : cachedWinCount > 0
          ? cached.quota
          : liveHasSummary
            ? live.quota
            : cached.quota ?? live.quota

  return {
    ...live,
    models: live.models?.length ? live.models : cached.models,
    model_catalog: live.model_catalog?.length ? live.model_catalog : cached.model_catalog,
    model_notes: live.model_notes || cached.model_notes,
    source_label: live.source_label || cached.source_label,
    fetched_at: live.fetched_at || cached.fetched_at,
    quota: chosenQuota,
  }
}

export default function Workbench({
  client: injectedClient,
  pollIntervalMs = 1000,
}: WorkbenchProps = {}) {
  const client = useMemo(() => injectedClient ?? createMVPClient(), [injectedClient])
  const toast = useOptionalToast()
  const hasShellSlot = useShellSlotAvailable()

  const [loadingWorkspace, setLoadingWorkspace] = useState(true)
  const [workspaceError, setWorkspaceError] = useState('')
  const [projects, setProjects] = useState<Project[]>([])
  const [selectedProjectId, setSelectedProjectId] = useState('')
  const [snapshot, setSnapshot] = useState<ProjectSnapshot | null>(null)
  const [projectError, setProjectError] = useState('')

  const [activeSection, setActiveSection] = useState<WorkbenchSection>('case')
  const [selectedCaseId, setSelectedCaseId] = useState('')
  const [replyFocus, setReplyFocus] = useState<{ id: string } | null>(null)
  const [activeCaseDetail, setActiveCaseDetail] = useState<AuditCase | null>(null)
  const [caseDetailsById, setCaseDetailsById] = useState<Record<string, AuditCase>>({})
  const [caseCreatingOpen, setCaseCreatingOpen] = useState<boolean | undefined>(undefined)
  const [caseRefreshSeq, setCaseRefreshSeq] = useState(0)
  const [focusedTaskId, setFocusedTaskId] = useState('')
  const [taskFilterMode, setTaskFilterMode] = useState<TaskFilterMode>('all')
  const [selectedExecutionByTask, setSelectedExecutionByTask] = useState<Record<string, string>>({})
  const [inspectExecutionId, setInspectExecutionId] = useState('')
  const [taskCreatingOpen, setTaskCreatingOpen] = useState<boolean | undefined>(undefined)
  const [inspectTriggerSeq, setInspectTriggerSeq] = useState(0)
  const [teamSelection, setTeamSelection] = useState<TeamSelection>({ kind: 'project' })
  const [orgEditMode, setOrgEditMode] = useState<OrgEditMode>(null)
  const [positionTitle, setPositionTitle] = useState('')
  const [draftsByKey, setDraftsByKey] = useState<Record<string, EmployeeDraft>>({})
  const [orgEditError, setOrgEditError] = useState('')
  const [orgEditPending, setOrgEditPending] = useState(false)
  const [channelPendingId, setChannelPendingId] = useState('')
  const [cachedChannelsByKey, setCachedChannelsByKey] = useState<Record<string, Channel>>({})
  const [inspectedModelsByKey, setInspectedModelsByKey] = useState<
    Record<string, ChannelModelInfo>
  >({})
  const [projectSwitcherOpen, setProjectSwitcherOpen] = useState(false)
  const [asideDrawerOpen, setAsideDrawerOpen] = useState(false)
  const [asideRevealKey, setAsideRevealKey] = useState<string | undefined>(undefined)
  const [refreshingChannel, setRefreshingChannel] = useState(false)
  /** 最近一次 readProject 成功的本机时刻；只说明同步，不作任何业务事件时间 */
  const [lastSyncOkAt, setLastSyncOkAt] = useState<string | undefined>(undefined)
  /** 最近一次 readProject 失败消息（含静默轮询）；成功后清空 */
  const [syncError, setSyncError] = useState('')

  const revealSeqRef = useRef(0)
  const projectReadSeq = useRef(0)
  const pollingRef = useRef(false)
  const hasBridge = client.hasBridge()

  const bumpReveal = useCallback((section: WorkbenchSection) => {
    revealSeqRef.current += 1
    setAsideRevealKey(`${section}:${revealSeqRef.current}`)
  }, [])

  const notify = useCallback(
    (tone: 'success' | 'danger' | 'info', title: string, description?: string) => {
      toast?.push({ tone, title, description })
    },
    [toast],
  )

  const readProject = useCallback(
    async (projectId: string, silent = false): Promise<ProjectSnapshot | null> => {
      const seq = ++projectReadSeq.current
      if (!projectId) {
        setSnapshot(null)
        return null
      }
      try {
        const snap = await client.readProject(projectId)
        if (seq !== projectReadSeq.current) return null
        setSnapshot(snap)
        setProjectError('')
        setLastSyncOkAt(new Date().toISOString())
        setSyncError('')
        setSelectedCaseId((prev) => {
          if (prev && snap.cases.some((c) => c.id === prev)) return prev
          const savedCase = safeReadStorage(CASE_STORAGE_PREFIX + projectId)
          if (savedCase && snap.cases.some((c) => c.id === savedCase)) return savedCase
          return snap.cases[0]?.id ?? ''
        })
        setFocusedTaskId((prev) => {
          if (prev && snap.tasks.some((t) => t.id === prev)) return prev
          return filterTasksByMode(snap.tasks, 'all')[0]?.id ?? ''
        })
        return snap
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        if (seq !== projectReadSeq.current) return null
        // 页脚同步读数：静默轮询失败也要记录，避免失败时仍显示「已同步」
        setSyncError(msg || '读取项目失败')
        if (!silent || !snapshot) {
          setProjectError(msg)
        }
        return null
      }
    },
    [client, snapshot],
  )

  const reloadWorkspace = useCallback(
    async (preferredProjectId?: string) => {
      setLoadingWorkspace(true)
      setWorkspaceError('')
      try {
        const ws = await client.readWorkspace()
        setProjects(ws.projects)
        if (ws.projects.length === 0) {
          setSelectedProjectId('')
          setSnapshot(null)
          safeWriteStorage(PROJECT_STORAGE_KEY, '')
          return
        }
        const savedId = preferredProjectId || safeReadStorage(PROJECT_STORAGE_KEY)
        const nextProject = ws.projects.find((p) => p.id === savedId) ?? ws.projects[0]
        setSelectedProjectId(nextProject.id)
        safeWriteStorage(PROJECT_STORAGE_KEY, nextProject.id)
        await readProject(nextProject.id)
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        setWorkspaceError(msg)
      } finally {
        setLoadingWorkspace(false)
      }
    },
    [client, readProject],
  )

  useEffect(() => {
    void reloadWorkspace()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client])

  useEffect(() => {
    if (!selectedProjectId || pollIntervalMs <= 0) return
    const timer = window.setInterval(async () => {
      if (pollingRef.current) return
      pollingRef.current = true
      try {
        await readProject(selectedProjectId, true)
      } finally {
        pollingRef.current = false
      }
    }, pollIntervalMs)
    return () => window.clearInterval(timer)
  }, [selectedProjectId, pollIntervalMs, readProject])

  const handleSelectProject = async (projectId: string) => {
    setSelectedProjectId(projectId)
    setSnapshot(null)
    safeWriteStorage(PROJECT_STORAGE_KEY, projectId)
    setSelectedCaseId(safeReadStorage(CASE_STORAGE_PREFIX + projectId))
    setActiveCaseDetail(null)
    setCaseDetailsById({})
    setCaseCreatingOpen(undefined)
    setFocusedTaskId('')
    setTaskFilterMode('all')
    setSelectedExecutionByTask({})
    setInspectExecutionId('')
    setTaskCreatingOpen(undefined)
    setInspectTriggerSeq(0)
    setTeamSelection({ kind: 'project' })
    setOrgEditMode(null)
    setPositionTitle('')
    setDraftsByKey({})
    setOrgEditError('')
    setAsideRevealKey(undefined)
    setLastSyncOkAt(undefined)
    setSyncError('')
    setProjectSwitcherOpen(false)
    await readProject(projectId)
  }

  const handleNavigateSection = useCallback((nextSection: WorkbenchSection) => {
    setActiveSection(nextSection)
    setAsideRevealKey(undefined)
    if (nextSection !== 'delivery') {
      setInspectTriggerSeq(0)
    }
  }, [])

  const handleSelectCase = useCallback((caseId: string) => {
    setReplyFocus(null)
    setSelectedCaseId(caseId)
    setCaseCreatingOpen(false)
    if (selectedProjectId) safeWriteStorage(CASE_STORAGE_PREFIX + selectedProjectId, caseId)
  }, [selectedProjectId])

  const handleJumpToCase = useCallback((caseId: string, reason?: 'reply' | 'dispatch') => {
    handleSelectCase(caseId)
    if (reason === 'reply') setReplyFocus({ id: caseId })
    setActiveSection('case')
  }, [handleSelectCase])

  useEffect(() => {
    if (activeSection !== 'delivery') {
      setInspectTriggerSeq(0)
    }
  }, [activeSection])

  /** 顶栏「待签收 / 失败」→ 交付页，清除旧筛选，选中该任务的最新执行（不停留在历史版） */
  const handleJumpToTask = useCallback(
    (taskId: string) => {
      const latestId = snapshot?.tasks.find((t) => t.id === taskId)?.executions.at(-1)?.id
      setTaskCreatingOpen(false)
      setTaskFilterMode('all')
      setFocusedTaskId(taskId)
      if (latestId) {
        setSelectedExecutionByTask((prev) => ({ ...prev, [taskId]: latestId }))
      }
      setInspectExecutionId('')
      setInspectTriggerSeq(0)
      setActiveSection('delivery')
      bumpReveal('delivery')
    },
    [snapshot, bumpReveal],
  )

  const refreshActiveProject = useCallback(async () => {
    if (selectedProjectId) {
      await readProject(selectedProjectId)
    }
  }, [selectedProjectId, readProject])

  const handleRefreshChannels = useCallback(
    async (channelId?: string, model?: string) => {
      if (!selectedProjectId || refreshingChannel) return
      setRefreshingChannel(true)
      try {
        const res = await client.refreshChannels(selectedProjectId, channelId, newRequestId())
        const localCached: Record<string, Channel> = { ...cachedChannelsByKey }
        if (res?.channels) {
          for (const ch of res.channels) {
            const key = `${selectedProjectId}::${ch.id}`
            localCached[key] = localCached[key] ? mergeChannelWithCache(ch, localCached[key]) : ch
          }
        }

        let latestInspectedModel: ChannelModelInfo | null = null
        if (channelId) {
          try {
            const needForceQuota = !hasSampledQuotaWindows(
              localCached[`${selectedProjectId}::${channelId}`],
            )
            const inspected = await client.inspectChannel(
              selectedProjectId,
              channelId,
              model || '',
              needForceQuota,
            )
            if (inspected.model && model) {
              latestInspectedModel = inspected.model
              setInspectedModelsByKey((prev) => ({
                ...prev,
                [`${selectedProjectId}::${channelId}::${model}`]: inspected.model!,
              }))
            }
            if (inspected.quota && inspected.quota.status !== 'unknown') {
              const key = `${selectedProjectId}::${channelId}`
              const existing =
                localCached[key] ?? snapshot?.channels.find((c) => c.id === channelId)
              if (existing) {
                const patched: Channel = { ...existing, quota: inspected.quota }
                localCached[key] = mergeChannelWithCache(existing, patched)
                if ((localCached[key].quota?.windows?.length ?? 0) === 0) {
                  localCached[key] = patched
                }
              }
            }
          } catch {
            // 非必须支持：未实现 channel.inspect 时忽略
          }
        }

        setCachedChannelsByKey(localCached)
        const freshSnap = await readProject(selectedProjectId)

        const targetChLive = (freshSnap ?? snapshot)?.channels.find(
          (c) => c.id === (channelId || 'antigravity'),
        )
        const targetChMerged = targetChLive
          ? mergeChannelWithCache(targetChLive, localCached[`${selectedProjectId}::${targetChLive.id}`])
          : channelId
            ? localCached[`${selectedProjectId}::${channelId}`]
            : undefined

        const quotaView = buildQuotaDisplay(targetChMerged, model)
        const hasUsableQuota = quotaView.items.length > 0
        const hasModelData = Boolean(
          targetChMerged?.model_catalog?.length ||
            targetChMerged?.models?.length ||
            targetChMerged?.model_notes ||
            resolveChannelModelInfo(targetChMerged, model, latestInspectedModel),
        )

        if (hasUsableQuota) {
          notify('success', '已更新渠道模型资料与额度采样')
        } else if (quotaView.mismatchNotice) {
          notify('info', '已更新模型资料；所选型号额度池暂未取得', quotaView.mismatchNotice)
        } else if (hasModelData) {
          notify(
            'info',
            '已更新模型资料；额度暂未取得',
            '尚未读取到可归属的实测额度窗口，可稍后点击重试。',
          )
        } else {
          notify(
            'info',
            '已刷新渠道，暂未取得模型与额度数据',
            '请确认本机 CLI 与订阅状态后稍后重试。',
          )
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        notify('info', '额度或模型刷新未成功', msg)
      } finally {
        setRefreshingChannel(false)
      }
    },
    [
      selectedProjectId,
      refreshingChannel,
      client,
      cachedChannelsByKey,
      readProject,
      notify,
      snapshot,
    ],
  )

  const displayChannels = useMemo(() => {
    if (!snapshot) return []
    const pid = snapshot.project.id
    return snapshot.channels.map((ch) =>
      mergeChannelWithCache(ch, cachedChannelsByKey[`${pid}::${ch.id}`]),
    )
  }, [snapshot, cachedChannelsByKey])

  const casesSummaryKey = snapshot
    ? `${snapshot.project.id}:${snapshot.cases.map((c) => `${c.id}:${c.state}`).join('|')}`
    : ''

  useEffect(() => {
    if (!snapshot || snapshot.cases.length === 0) return
    let cancelled = false
    const loadMissingCases = async () => {
      for (const summary of snapshot.cases) {
        const cached = caseDetailsById[summary.id]
        if (cached && cached.state === summary.state && cached.plan) continue
        try {
          const detail = await client.readCase(snapshot.project.id, summary.id)
          if (!cancelled) {
            setCaseDetailsById((prev) => ({ ...prev, [detail.id]: detail }))
          }
        } catch {
          // 忽略单个历史记录回读失败
        }
      }
    }
    void loadMissingCases()
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [casesSummaryKey, client])

  const handleActiveCaseChange = useCallback((detail: AuditCase | null) => {
    setActiveCaseDetail(detail)
    if (detail) {
      setCaseDetailsById((prev) => ({ ...prev, [detail.id]: detail }))
    }
  }, [])

  const taskOrigins = useMemo(() => {
    const merged: Record<string, AuditCase> = { ...caseDetailsById }
    if (activeCaseDetail) merged[activeCaseDetail.id] = activeCaseDetail
    return buildTaskOriginMap(Object.values(merged))
  }, [caseDetailsById, activeCaseDetail])

  const visibleTasks = useMemo(() => {
    if (!snapshot) return []
    return filterTasksByMode(snapshot.tasks, taskFilterMode)
  }, [snapshot, taskFilterMode])

  const focusedTask = useMemo(() => {
    if (!snapshot || visibleTasks.length === 0) return null
    return visibleTasks.find((t) => t.id === focusedTaskId) ?? visibleTasks[0] ?? null
  }, [snapshot, visibleTasks, focusedTaskId])

  const selectedExecutionForFocusedTask = useMemo(() => {
    if (!focusedTask) return undefined
    const chosenId = selectedExecutionByTask[focusedTask.id]
    if (chosenId && focusedTask.executions.some((e) => e.id === chosenId)) {
      return chosenId
    }
    return focusedTask.executions.at(-1)?.id
  }, [focusedTask, selectedExecutionByTask])

  const effectiveTeamSelection = useMemo<TeamSelection>(() => {
    if (!snapshot) return teamSelection
    if (teamSelection.kind === 'member' && snapshot.employees.some((e) => e.id === teamSelection.id)) {
      return teamSelection
    }
    if (teamSelection.kind === 'position' && snapshot.positions.some((p) => p.id === teamSelection.id)) {
      return teamSelection
    }
    if (teamSelection.kind === 'channel' && snapshot.channels.some((c) => c.id === teamSelection.id)) {
      return teamSelection
    }
    return { kind: 'project' }
  }, [snapshot, teamSelection])

  const selectedModelForInspect = useMemo(() => {
    if (!snapshot) return undefined
    if (effectiveTeamSelection.kind === 'channel') return effectiveTeamSelection.model
    if (effectiveTeamSelection.kind === 'member') {
      const emp = snapshot.employees.find((e) => e.id === effectiveTeamSelection.id)
      return effectiveTeamSelection.model ?? emp?.model
    }
    return undefined
  }, [snapshot, effectiveTeamSelection])

  const selectedChannelForInspect = useMemo(() => {
    if (!snapshot) return undefined
    if (effectiveTeamSelection.kind === 'channel') return effectiveTeamSelection.id
    if (effectiveTeamSelection.kind === 'member') {
      return snapshot.employees.find((e) => e.id === effectiveTeamSelection.id)?.channel_id
    }
    return undefined
  }, [snapshot, effectiveTeamSelection])

  const activeOrgDraftKey =
    orgEditMode?.kind === 'create-member'
      ? `create-member:${orgEditMode.positionId || 'default'}`
      : orgEditMode?.kind === 'edit-member'
        ? `edit-member:${orgEditMode.memberId}`
        : ''

  const activeEmployeeDraft = activeOrgDraftKey ? draftsByKey[activeOrgDraftKey] : undefined

  const editingTargetName = useMemo(() => {
    if (!snapshot || orgEditMode?.kind !== 'edit-member') return undefined
    const emp = snapshot.employees.find((e) => e.id === orgEditMode.memberId)
    return draftsByKey[`edit-member:${orgEditMode.memberId}`]?.name || emp?.name
  }, [snapshot, orgEditMode, draftsByKey])

  const handleSelectTeamTarget = useCallback(
    (target: TeamSelection) => {
      setOrgEditMode(null)
      setOrgEditError('')
      setTeamSelection(target)
      bumpReveal('team')
    },
    [bumpReveal],
  )

  const handleStartCreatePosition = useCallback(() => {
    setOrgEditError('')
    setOrgEditMode({ kind: 'create-position' })
    bumpReveal('team')
  }, [bumpReveal])

  const handleStartCreateMember = useCallback(
    (positionId?: string) => {
      if (!snapshot) return
      const resolvedPos = positionId || snapshot.positions[0]?.id || ''
      const key = `create-member:${positionId || 'default'}`
      setDraftsByKey((prev) => {
        if (prev[key]) return prev
        const defaultChannel =
          displayChannels.find((c) => c.enabled)?.id || displayChannels[0]?.id || ''
        return {
          ...prev,
          [key]: {
            positionId: resolvedPos,
            name: '',
            channelId: defaultChannel,
            model: '',
            effort: '',
            instructions: '',
            enabled: true,
          },
        }
      })
      setOrgEditError('')
      setOrgEditMode({ kind: 'create-member', positionId })
      bumpReveal('team')
    },
    [snapshot, displayChannels, bumpReveal],
  )

  const handleStartEditMember = useCallback(
    (memberId: string) => {
      if (!snapshot) return
      const emp = snapshot.employees.find((e) => e.id === memberId)
      if (!emp) return
      const key = `edit-member:${memberId}`
      setDraftsByKey((prev) => {
        if (prev[key]) return prev
        return {
          ...prev,
          [key]: {
            positionId: emp.position_id,
            name: emp.name,
            channelId: emp.channel_id,
            model: emp.model,
            effort: emp.effort,
            instructions: emp.instructions,
            enabled: emp.enabled,
          },
        }
      })
      setOrgEditError('')
      setOrgEditMode({ kind: 'edit-member', memberId })
      bumpReveal('team')
    },
    [snapshot, bumpReveal],
  )

  const handlePatchEmployeeDraft = useCallback(
    (patch: Partial<EmployeeDraft>) => {
      if (!activeOrgDraftKey) return
      setDraftsByKey((prev) => {
        const current = prev[activeOrgDraftKey]
        if (!current) return prev
        return { ...prev, [activeOrgDraftKey]: { ...current, ...patch } }
      })
    },
    [activeOrgDraftKey],
  )

  const handleCancelOrgEdit = useCallback(() => {
    setOrgEditMode(null)
    setOrgEditError('')
  }, [])

  const handleSaveOrgEdit = useCallback(async () => {
    if (!snapshot || !orgEditMode || orgEditPending) return
    setOrgEditPending(true)
    setOrgEditError('')
    try {
      if (orgEditMode.kind === 'create-position') {
        const title = positionTitle.trim()
        if (!title) {
          setOrgEditError('请填写岗位名称。')
          return
        }
        const res = await client.createPosition(
          { project_id: snapshot.project.id, name: title, default_group: 'execution' },
          newRequestId(),
        )
        setPositionTitle('')
        setOrgEditMode(null)
        setTeamSelection({ kind: 'position', id: res.position_id })
        await refreshActiveProject()
        notify('success', `已创建岗位「${title}」`)
        return
      }

      const draft = activeOrgDraftKey ? draftsByKey[activeOrgDraftKey] : undefined
      if (!draft) return
      const err = validateEmployeeForm(draft)
      if (err) {
        setOrgEditError(err)
        return
      }
      const isEdit = orgEditMode.kind === 'edit-member'
      const existingEmp = isEdit
        ? snapshot.employees.find((e) => e.id === orgEditMode.memberId)
        : undefined
      const selectedPos = snapshot.positions.find((p) => p.id === draft.positionId)
      const group = existingEmp?.group ?? selectedPos?.default_group ?? 'execution'
      const res = await client.saveEmployee(
        {
          project_id: snapshot.project.id,
          employee_id: isEdit ? orgEditMode.memberId : undefined,
          position_id: draft.positionId,
          group,
          name: draft.name.trim(),
          channel_id: draft.channelId,
          model: draft.model.trim(),
          effort: draft.effort,
          instructions: draft.instructions.trim(),
          enabled: draft.enabled,
        },
        newRequestId(),
      )
      setDraftsByKey((prev) => {
        const next = { ...prev }
        if (activeOrgDraftKey) delete next[activeOrgDraftKey]
        return next
      })
      setOrgEditMode(null)
      setTeamSelection({
        kind: 'member',
        id: res.employee_id,
        model: draft.model.trim() || undefined,
      })
      await refreshActiveProject()
      notify('success', isEdit ? `已保存「${draft.name.trim()}」配置` : `已添加成员「${draft.name.trim()}」`)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setOrgEditError(msg)
      notify('danger', '保存组织配置失败', msg)
    } finally {
      setOrgEditPending(false)
    }
  }, [
    snapshot,
    orgEditMode,
    orgEditPending,
    positionTitle,
    activeOrgDraftKey,
    draftsByKey,
    client,
    refreshActiveProject,
    notify,
  ])

  const handleToggleChannel = useCallback(
    async (ch: Channel, nextEnabled: boolean) => {
      if (!snapshot || channelPendingId) return
      setChannelPendingId(ch.id)
      try {
        await client.enableChannel(snapshot.project.id, ch.id, nextEnabled, newRequestId())
        await refreshActiveProject()
        notify('success', nextEnabled ? `已启用渠道「${ch.name}」` : `已停用渠道「${ch.name}」`)
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        notify('danger', '切换渠道状态失败', msg)
      } finally {
        setChannelPendingId('')
      }
    },
    [snapshot, channelPendingId, client, refreshActiveProject, notify],
  )

  const effectiveCaseCreatingOpen =
    caseCreatingOpen !== undefined
      ? caseCreatingOpen
      : (snapshot?.cases.length ?? 0) === 0
  const effectiveTaskCreatingOpen =
    taskCreatingOpen !== undefined
      ? taskCreatingOpen
      : (snapshot?.tasks.length ?? 0) === 0

  const workMode: WorkMode =
    activeSection === 'team' ? 'arrange' : activeSection === 'case' ? 'converse' : 'review'

  const asideTitle =
    activeSection === 'team'
      ? orgEditMode
        ? orgEditMode.kind === 'create-position'
          ? '新建岗位'
          : orgEditMode.kind === 'create-member'
            ? '新增成员'
            : '编辑配置'
        : '对象与渠道详情'
      : activeSection === 'case'
        ? '任务书原文与参与人'
        : '执行版本与目录'

  const selectedCaseDetail = effectiveCaseCreatingOpen ? null :
    activeCaseDetail?.id === selectedCaseId ? activeCaseDetail : caseDetailsById[selectedCaseId] ?? null

  const asideContext = useMemo(() => {
    if (!snapshot) return undefined
    if (activeSection === 'team') {
      if (orgEditMode?.kind === 'create-position') return positionTitle.trim() || '新岗位'
      if (orgEditMode?.kind === 'create-member') return activeEmployeeDraft?.name.trim() || '新成员'
      if (orgEditMode?.kind === 'edit-member') return editingTargetName
      if (effectiveTeamSelection.kind === 'member') {
        return snapshot.employees.find((e) => e.id === effectiveTeamSelection.id)?.name
      }
      if (effectiveTeamSelection.kind === 'position') {
        return snapshot.positions.find((p) => p.id === effectiveTeamSelection.id)?.name
      }
      if (effectiveTeamSelection.kind === 'channel') {
        return displayChannels.find((c) => c.id === effectiveTeamSelection.id)?.name
      }
      return snapshot.project.name
    }
    if (activeSection === 'case') {
      return selectedCaseDetail?.title || (effectiveCaseCreatingOpen ? '新建任务书' : undefined)
    }
    return focusedTask?.title
  }, [
    snapshot,
    activeSection,
    orgEditMode,
    positionTitle,
    activeEmployeeDraft,
    editingTargetName,
    effectiveTeamSelection,
    displayChannels,
    selectedCaseDetail,
    effectiveCaseCreatingOpen,
    focusedTask,
  ])

  const asideContent = snapshot ? (
    activeSection === 'team' ? (
      <TeamAside
        project={snapshot.project}
        channels={displayChannels}
        positions={snapshot.positions}
        employees={snapshot.employees}
        selection={effectiveTeamSelection}
        editMode={orgEditMode}
        positionTitle={positionTitle}
        employeeDraft={activeEmployeeDraft}
        editError={orgEditError}
        editPending={orgEditPending}
        inspectedModel={
          selectedChannelForInspect && selectedModelForInspect
            ? inspectedModelsByKey[
                `${snapshot.project.id}::${selectedChannelForInspect}::${selectedModelForInspect}`
              ] ?? null
            : null
        }
        channelPendingId={channelPendingId}
        onSelectTarget={handleSelectTeamTarget}
        onPositionTitleChange={setPositionTitle}
        onEmployeeDraftChange={handlePatchEmployeeDraft}
        onSaveEdit={() => void handleSaveOrgEdit()}
        onCancelEdit={handleCancelOrgEdit}
        onRefreshChannels={handleRefreshChannels}
        onToggleChannel={handleToggleChannel}
        refreshingChannel={refreshingChannel}
      />
    ) : activeSection === 'case' ? (
      <CaseAside
        tasks={snapshot.tasks}
        onOpenTask={handleJumpToTask}
        auditCase={selectedCaseDetail}
        employees={snapshot.employees}
        projectId={snapshot.project.id}
        client={client}
        onUpdatedCase={async (detail) => {
          handleActiveCaseChange(detail)
          setCaseRefreshSeq((n) => n + 1)
          await refreshActiveProject()
        }}
        onNotice={notify}
      />
    ) : (
      <DeliveryAside
        onOpenCase={handleJumpToCase}
        project={snapshot.project}
        channels={displayChannels}
        employees={snapshot.employees}
        task={focusedTask}
        selectedExecutionId={selectedExecutionForFocusedTask}
        origin={focusedTask ? taskOrigins[focusedTask.id] : null}
        client={client}
        onRefreshChannels={handleRefreshChannels}
        refreshingChannel={refreshingChannel}
        onNotice={notify}
      />
    )
  ) : null

  // ---------- 顶栏待办 / 页脚读数（三稿细则第一、二节；projectChrome 适配器） ----------

  /**
   * 「待回复」只计经理已真实回复、等用户答复的案件：summary 为 discussing，
   * 且已回读详情的最后一轮有经理回复或澄清问题、无错误。新建未回复、回读未到、失败轮不计入。
   */
  const chromeCases = useMemo(() => {
    if (!snapshot) return []
    return snapshot.cases.map((summary) => {
      if (summary.state !== 'discussing') return summary
      const detail =
        activeCaseDetail?.id === summary.id ? activeCaseDetail : caseDetailsById[summary.id]
      const last = detail && detail.state === summary.state ? detail.turns.at(-1) : undefined
      const awaitingUser = Boolean(
        last && !last.error && !last.execution.error && !['failed', 'stopped', 'running', 'starting', 'queued'].includes(last.execution.state) && (last.reply?.trim() || (last.questions?.length ?? 0) > 0),
      )
      return awaitingUser ? summary : { ...summary, state: 'discussing_unanswered' }
    })
  }, [snapshot, activeCaseDetail, caseDetailsById])

  /** 页脚额度：只取当前右栏对象可归属的渠道与型号；型号与额度池不符或无数值窗口时不显示 */
  const chromeQuota = useMemo<ChromeQuotaSample | undefined>(() => {
    if (!snapshot) return undefined
    let channelId: string | undefined
    let model: string | undefined
    if (activeSection === 'team') {
      channelId = selectedChannelForInspect
      model = selectedModelForInspect
    } else if (activeSection === 'delivery' && focusedTask) {
      const exec = focusedTask.executions.find((e) => e.id === selectedExecutionForFocusedTask)
      channelId = exec?.channel_id
      model = exec?.model
    }
    if (!channelId) return undefined
    const channel = displayChannels.find((c) => c.id === channelId)
    if (!channel?.quota) return undefined
    const view = filterQuotaForModel(channel.quota, channel.provider, model)
    if (!view.hasRealQuota || !view.windows.length) return undefined
    if (activeSection === 'delivery' && channel.provider === 'antigravity' && !view.expectedGroup) {
      return undefined
    }
    return {
      channelName: isDateOnly(channel.quota.sampled_at)
        ? `${channel.name} · 采样日期 ${channel.quota.sampled_at}` : channel.name,
      quota: { ...channel.quota, group: view.groupLabel, windows: view.windows,
        sampled_at: isDateOnly(channel.quota.sampled_at) ? undefined : channel.quota.sampled_at },

    }
  }, [
    snapshot,
    activeSection,
    selectedChannelForInspect,
    selectedModelForInspect,
    focusedTask,
    selectedExecutionForFocusedTask,
    displayChannels,
  ])

  const chrome = useMemo(
    () =>
      selectedProjectId
        ? buildProjectChrome({
            cases: chromeCases,
            tasks: snapshot?.tasks ?? [],
            lastSyncOkAt,
            syncError,
            quota: chromeQuota,
            onOpenCase: handleJumpToCase,
            onOpenTask: (taskId) => handleJumpToTask(taskId),
          })
        : null,
    [snapshot, selectedProjectId, chromeCases, lastSyncOkAt, syncError, chromeQuota, handleJumpToCase, handleJumpToTask],
  )

  const caseBadge = chrome?.navBadges.case ?? 0
  const deliveryBadge = chrome?.navBadges.delivery ?? 0

  /** 左栏徽标只显示需用户处理的数量，0 不显示；团队页无徽标 */
  const navItems = useMemo<NavItem[]>(() => {
    if (projects.length === 0) return []
    return [
      { key: 'team', label: '团队' },
      {
        key: 'case',
        label: '任务书与经理',
        badge: caseBadge > 0 ? <Badge tone="accent">{caseBadge}</Badge> : undefined,
      },
      {
        key: 'delivery',
        label: '执行与交付',
        badge: deliveryBadge > 0 ? <Badge tone="warning">{deliveryBadge}</Badge> : undefined,
      },
    ]
  }, [projects.length, caseBadge, deliveryBadge])

  useShellSlot(
    hasShellSlot
      ? {
          title: snapshot?.project.name ?? 'Crew 工作台',
          subtitle: snapshot?.project.directory ?? '项目协作与交付工作台',
          nav: navItems,
          activeKey: activeSection,
          workMode,
          onNavigate: (key) => handleNavigateSection(key as WorkbenchSection),
          onTitleClick: projects.length > 0 ? () => setProjectSwitcherOpen(true) : undefined,
          actions: null,
          aside: asideContent,
          asideTitle,
          asideContext,
          asideRevealKey,
          asideDefaultOpen: true,
          jumps: chrome?.jumps,
          statusbar: chrome?.statusbar,
        }
      : null,
  )

  const projectModal = (
    <Modal
      open={projectSwitcherOpen}
      onClose={() => setProjectSwitcherOpen(false)}
      size="lg"
      title="切换或新建项目工作区"
      description="选择本地中文或英文目录；退出后重开自动恢复最近项目与全部执行记录。"
    >
      <ProjectGate
        compact
        client={client}
        projects={projects}
        selectedProjectId={selectedProjectId}
        onSelectProject={handleSelectProject}
        onCreated={async (projectId) => {
          setProjectSwitcherOpen(false)
          setActiveSection('team')
          await reloadWorkspace(projectId)
        }}
        onError={(msg) => notify('danger', '创建项目失败', msg)}
      />
    </Modal>
  )

  if (loadingWorkspace) {
    return (
      <div className="cw-page">
        <Card title="正在从本地控制库恢复工作区…">
          <SkeletonText lines={4} />
        </Card>
      </div>
    )
  }

  if (projects.length === 0) {
    return (
      <div className="cw-page">
        {!hasBridge && !hasShellSlot ? (
          <Banner
            tone="warning"
            title="未连接桌面宿主"
            description="未检测到 window.go.main.Desktop。界面不会使用样例数据替代真实业务状态，请在 Wails 桌面窗口中运行。"
          />
        ) : null}
        {workspaceError ? (
          <Banner
            tone="danger"
            title="读取工作区失败"
            description={workspaceError}
            actions={
              <Button size="sm" onClick={() => void reloadWorkspace(selectedProjectId)}>
                重试读取
              </Button>
            }
          />
        ) : null}
        <ProjectGate
          client={client}
          projects={projects}
          selectedProjectId={selectedProjectId}
          onSelectProject={handleSelectProject}
          onCreated={async (projectId) => {
            setActiveSection('team')
            await reloadWorkspace(projectId)
          }}
          onError={(msg) => notify('danger', '创建项目失败', msg)}
        />
      </div>
    )
  }

  const centerBody = (
    <>
      {!hasBridge && !hasShellSlot ? (
        <div style={{ padding: '12px 16px 0' }}>
          <Banner
            tone="warning"
            title="未连接桌面宿主"
            description="未检测到 window.go.main.Desktop。界面不会使用样例数据替代真实业务状态，请在 Wails 桌面窗口中运行。"
          />
        </div>
      ) : null}

      {workspaceError ? (
        <div style={{ padding: '12px 16px 0' }}>
          <Banner
            tone="danger"
            title="读取工作区失败"
            description={workspaceError}
            actions={
              <Button size="sm" onClick={() => void reloadWorkspace(selectedProjectId)}>
                重试读取
              </Button>
            }
          />
        </div>
      ) : null}

      {projectError && activeSection !== 'team' ? (
        <div style={{ padding: '12px 16px 0' }}>
          <Banner
            tone="danger"
            title="读取项目现场失败"
            description={projectError}
            actions={
              <Button size="sm" onClick={() => void refreshActiveProject()}>
                重新读取
              </Button>
            }
          />
        </div>
      ) : null}

      {snapshot && snapshot.employees.length < 2 && activeSection !== 'team' ? (
        <div style={{ padding: '12px 16px 0' }}>
          <Banner
            tone="info"
            title="提示：先完成组织与员工配置"
            description="发起任务书沟通至少需要 1 位项目经理和 1 位独立的执行成员。当前成员不足 2 位，可前往「团队」建岗并添加成员。"
            actions={
              <Button size="sm" variant="primary" onClick={() => setActiveSection('team')}>
                前往团队配置
              </Button>
            }
          />
        </div>
      ) : null}

      {snapshot ? (
        <>
          {activeSection === 'team' ? (
            <OrganizationPanel
              projectName={snapshot.project.name}
              channels={displayChannels}
              positions={snapshot.positions}
              employees={snapshot.employees}
              selection={effectiveTeamSelection}
              editMode={orgEditMode}
              editingTargetName={editingTargetName}
              refreshingChannel={refreshingChannel}
              channelPendingId={channelPendingId}
              projectError={projectError}
              onRetryProject={projectError ? refreshActiveProject : undefined}
              onSelectTarget={handleSelectTeamTarget}
              onStartCreatePosition={handleStartCreatePosition}
              onStartCreateMember={handleStartCreateMember}
              onStartEditMember={handleStartEditMember}
              onRefreshChannel={handleRefreshChannels}
              onToggleChannel={handleToggleChannel}
            />
          ) : null}

          {activeSection === 'case' ? (
            <AuditCasePanel
              key={snapshot.project.id + selectedCaseId}
              projectId={snapshot.project.id}
              channels={displayChannels}
              positions={snapshot.positions}
              employees={snapshot.employees}
              tasks={snapshot.tasks}
              cases={snapshot.cases}
              replyFocus={replyFocus}
              selectedCaseId={selectedCaseId}
              caseRefreshSeq={caseRefreshSeq}
              creatingOpen={effectiveCaseCreatingOpen}
              onCreatingOpenChange={setCaseCreatingOpen}
              onSelectCase={handleSelectCase}
              onOpenTask={handleJumpToTask}
              onActiveCaseChange={handleActiveCaseChange}
              asideManaged
              client={client}
              onRefreshProject={refreshActiveProject}
              onNotice={notify}
            />
          ) : null}

          {activeSection === 'delivery' ? (
            <TaskBoardPanel
              projectId={snapshot.project.id}
              channels={displayChannels}
              positions={snapshot.positions}
              employees={snapshot.employees}
              tasks={snapshot.tasks}
              taskOrigins={taskOrigins}
              focusedTaskId={focusedTask?.id ?? ''}
              filterMode={taskFilterMode}
              onFilterModeChange={setTaskFilterMode}
              selectedExecutionId={selectedExecutionForFocusedTask}
              inspectTriggerSeq={inspectTriggerSeq}
              inspectExecutionId={inspectExecutionId}
              creatingOpen={effectiveTaskCreatingOpen}
              onCreatingOpenChange={setTaskCreatingOpen}
              onFocusTask={(taskId) => {
                setFocusedTaskId(taskId)
                bumpReveal('delivery')
              }}
              onSelectExecution={(taskId, execId) => {
                setSelectedExecutionByTask((prev) => ({ ...prev, [taskId]: execId }))
                bumpReveal('delivery')
              }}
              client={client}
              onRefresh={refreshActiveProject}
              onNotice={notify}
            />
          ) : null}
        </>
      ) : (
        <div className="cw-wb__workspace">
          <Card title="正在加载项目详情…">
            <SkeletonText lines={4} />
          </Card>
        </div>
      )}
    </>
  )

  if (hasShellSlot) {
    return (
      <div className="cw-page cw-page--flush cw-wb__app-page">
        {centerBody}
        {projectModal}
      </div>
    )
  }

  return (
    <div className="cw-wb">
      <div className="cw-wb__columns">
        <nav className="cw-wb__nav" aria-label="项目内工作区导航">
          <div className="cw-wb__nav-heading">项目工作区</div>
          {navItems.map((item) => (
            <button
              key={item.key}
              type="button"
              className="cw-wb__nav-btn"
              aria-current={activeSection === item.key ? 'page' : undefined}
              onClick={() => handleNavigateSection(item.key as WorkbenchSection)}
            >
              <span>{item.label}</span>
              {item.badge}
            </button>
          ))}

          <div className="cw-wb__nav-footer">
            <Button
              size="sm"
              variant="secondary"
              block
              onClick={() => setProjectSwitcherOpen(true)}
            >
              切换 / 新建项目（{projects.length}）
            </Button>
          </div>
        </nav>

        <div className="cw-wb__center">
          <PageHeader
            title={snapshot?.project.name ?? '正在读取项目…'}
            subtitle={
              snapshot ? (
                <span className="cw-mono cw-wrap-anywhere">{snapshot.project.directory}</span>
              ) : undefined
            }
            actions={
              <Button
                size="sm"
                variant="secondary"
                className="cw-wb__aside-toggle"
                onClick={() => setAsideDrawerOpen(true)}
              >
                {asideTitle}
              </Button>
            }
          />
          <div className="cw-wb__app-page">{centerBody}</div>
        </div>

        <aside className="cw-wb__aside" aria-label={asideTitle}>
          <div className="cw-wb__aside-header">
            <h2 className="cw-wb__aside-title">{asideTitle}</h2>
          </div>
          {asideContent}
        </aside>
      </div>

      <Drawer
        open={asideDrawerOpen}
        onClose={() => setAsideDrawerOpen(false)}
        side="right"
        title={asideTitle}
      >
        {asideContent}
      </Drawer>

      {projectModal}
    </div>
  )
}

function useOptionalToast() {
  try {
    return useToast()
  } catch {
    return null
  }
}
