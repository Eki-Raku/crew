/** 新外壳主入口 */
import { useState, useEffect, useCallback, useRef, useMemo } from 'react'
import { bridgeMode } from '@/app/bridge'
import { createMVPClient, formatBridgeErrorMessage, newRequestId } from '@/features/bridge'
import type { SnapProject, SyncState } from '@/frame/chrome'
import { buildFooter } from '@/frame/chrome'
import { adaptCase, adaptProjectSnapshot, createLiveSyncState } from './data'
import { ManagerDesk } from './ManagerDesk'
import { deskAgenda, deskName, workRows, type WorkRow } from './deskData'
import { ActionBar } from './ActionBar'
import { eventRange } from './dashboardData'
import { usageRange } from '@/features/usageRange'
import { physicalChannelId } from '@/features/quota'
import type {
  Channel,
  ChannelCatalogItem,
  Employee,
  EmployeePage,
  MachineQuotaTool,
  MasterOverview,
  OnboardingStatus,
  Position,
  PositionGroup,
  Project,
  ProjectSnapshot,
  ProviderKind,
  QuotaHistoryResult,
  QuotaStatusResult,
  TaskEventPage,
  Team,
  TokenUsageHistory,
} from '@/features/types'
import { TopBar } from './TopBar'
import type { TopBarBreadcrumb } from './TopBar'
import { FootBar } from './FootBar'
import { LeftNav } from './LeftNav'
import type { ActiveConversation, ConversationNavItem, Page } from './LeftNav'
import { HomePage } from './HomePage'
import { EmployeesPage } from './EmployeesPage'
import { TeamPage } from './TeamPage'
import { PositionsPage } from './PositionsPage'
import { ProjectMatrixPage } from '@/pages/projects/ProjectMatrixPage'
import { ProjectWorkspacePage } from '@/pages/projects/ProjectWorkspacePage'
import { MasterConversationView } from '@/pages/conversations/MasterConversationView'
import { ManagementConversationView } from '@/pages/conversations/ManagementConversationView'
import { UsagePage } from './UsagePage'
import { SettingsPage } from './SettingsPage'
import { Inspector } from './Inspector'
import { Button, Dialog, EmptyState, useToast } from '@/ui'
import { IconAlertCircle, IconX } from '@/ui/icons'
import { useShortcuts } from './useShortcuts'
import { ProjectPanel } from './panels/ProjectPanel'
import { EmployeePanel } from './panels/EmployeePanel'
import { PositionPanel, getArchivePositionSummary } from './panels/PositionPanel'
import { TeamPanel } from './panels/TeamPanel'
import { TaskCreatePanel } from './panels/TaskCreatePanel'
import './shell.css'
import snapshotData from '@/frame/snapshot.json'

export type Selection =
  | { kind: 'task'; id: string }
  | { kind: 'case'; id: string }
  | { kind: 'employee'; id: string }
  | { kind: 'position'; id: string }
  | { kind: 'team'; id: string }
  | { kind: 'channel'; id: string }
  | null

interface NavigationHistory {
  page: Page
  desk?: string
  selection?: Selection
  projectView?: 'matrix' | 'detail'
  projectId?: string
  conversation?: ActiveConversation
}

const DEV_PAGES: ReadonlySet<Page> = new Set([
  'home',
  'master',
  'projects',
  'team',
  'employees',
  'positions',
  'usage',
  'conversations',
  'delivery',
  'channels',
  'settings',
])

const GLOBAL_PAGES: ReadonlySet<Page> = new Set([
  'master',
  'conversations',
  'projects',
  'team',
  'employees',
  'positions',
])

export function ShellApp() {
  const mode = bridgeMode()
  const searchParams = new URLSearchParams(window.location.search)
  const source = searchParams.get('data')
  const isSnapshot = source === 'snapshot'
  const previewParam = import.meta.env.DEV && isSnapshot ? searchParams.get('preview') : null
  const previewTokens = previewParam === 'tokens'
  const previewEmployees = previewParam === 'employees'
  const requestedPage = import.meta.env.DEV ? searchParams.get('page') : null
  const initialPage: Page = requestedPage && DEV_PAGES.has(requestedPage as Page) ? (requestedPage as Page) : 'home'
  const [tokenFixture, setTokenFixture] = useState<TokenUsageHistory | null>(null)
  const [quotaPreviewFixture, setQuotaPreviewFixture] = useState<{
    machineTools?: MachineQuotaTool[]
    statusByChannel: Record<string, QuotaStatusResult>
    historyByChannel: Record<string, QuotaHistoryResult>
  } | null>(null)
  const [employeesFixture, setEmployeesFixture] = useState<EmployeePage | null>(null)
  useEffect(() => {
    let active = true
    if (import.meta.env.DEV && previewTokens) {
      void import('../../test-ui/fixtures/token-usage-history.json').then(({ default: history }) => {
        if (active) setTokenFixture(history as TokenUsageHistory)
      })
      void import('../../test-ui/fixtures/quota-preview.json').then(({ default: quotaData }) => {
        if (active) setQuotaPreviewFixture(quotaData as {
          machineTools?: MachineQuotaTool[]
          statusByChannel: Record<string, QuotaStatusResult>
          historyByChannel: Record<string, QuotaHistoryResult>
        })
      })
    } else {
      setTokenFixture(null)
      setQuotaPreviewFixture(null)
    }
    return () => { active = false }
  }, [previewTokens])
  useEffect(() => {
    let active = true
    if (import.meta.env.DEV && previewEmployees) {
      void import('../../../../contracts/testdata/mvp-monitor/employees.response.json').then(({ default: response }) => {
        if (active) setEmployeesFixture(response.data as EmployeePage)
      })
    } else {
      setEmployeesFixture(null)
    }
    return () => { active = false }
  }, [previewEmployees])
  const isDemo = import.meta.env.DEV && source === 'demo'
  const liveClient = useMemo(() => createMVPClient(), [])
  const [demoClient, setDemoClient] = useState<typeof liveClient>()
  useEffect(() => {
    let active = true
    if (import.meta.env.DEV && source === 'demo') {
      void import('./dev/demoBridge').then(({ createDemoBridge }) => {
        const { bridge } = createDemoBridge()
        if (active) setDemoClient(createMVPClient(() => bridge))
      })
    }
    return () => { active = false }
  }, [source])
  const client = isSnapshot ? undefined : isDemo ? demoClient : mode === 'desktop' ? liveClient : undefined
  const [requestedProject, setRequestedProject] = useState('')
  const requestedProjectRef = useRef(requestedProject)
  requestedProjectRef.current = requestedProject
  const [directory, setDirectory] = useState<EmployeePage | null>(null)
  const [directoryFailed, setDirectoryFailed] = useState(false)
  const [eventHistory, setEventHistory] = useState<TaskEventPage | null>()
  const [eventReadFailed, setEventReadFailed] = useState(false)
  const [realTokenHistory, setRealTokenHistory] = useState<TokenUsageHistory | null>(null)
  const [realQuotaByChannel, setRealQuotaByChannel] = useState<Record<string, QuotaStatusResult | null>>({})
  const [realMachineQuotaTools, setRealMachineQuotaTools] = useState<MachineQuotaTool[]>([])
  const [realMachineQuotaHistoryByChannel, setRealMachineQuotaHistoryByChannel] = useState<Record<string, QuotaHistoryResult | null>>({})
  const [selectedQuotaChannelId, setSelectedQuotaChannelId] = useState<string | undefined>(undefined)
  const [raw, setRaw] = useState<ProjectSnapshot>()
  const [navCollapsed, setNavCollapsed] = useState(false)
  // 取消常驻右栏，仅保留按需滑出的右侧抽屉（全断点默认关闭）
  const [inspectorCollapsed, setInspectorCollapsed] = useState(true)
  const [activePage, setActivePage] = useState<Page>(
    initialPage === 'master' ? 'conversations' : initialPage,
  )
  const [projectViewMode, setProjectViewMode] = useState<'matrix' | 'detail'>('matrix')
  const [activeConversation, setActiveConversation] = useState<ActiveConversation>(
    initialPage === 'master' ? { kind: 'master' } : null,
  )
  const [selection, setSelection] = useState<Selection>(null)
  const [project, setProject] = useState<SnapProject>()
  const [allProjects, setAllProjects] = useState<Project[]>()
  const [conversationList, setConversationList] = useState<ConversationNavItem[]>([])
  const [globalPositions, setGlobalPositions] = useState<Position[]>([])
  const [globalEmployees, setGlobalEmployees] = useState<Employee[]>([])
  const [globalTeams, setGlobalTeams] = useState<Team[]>([])
  const [globalChannels, setGlobalChannels] = useState<Channel[]>([])
  const [channelCatalog, setChannelCatalog] = useState<ChannelCatalogItem[] | undefined>(undefined)
  const [focusChannelsSignal, setFocusChannelsSignal] = useState(0)
  const [onboarding, setOnboarding] = useState<OnboardingStatus | null>(null)
  const [masterOverview, setMasterOverview] = useState<MasterOverview | null>(null)
  const [selectedTeamId, setSelectedTeamId] = useState<string>('')
  const [sync, setSync] = useState<SyncState>(() =>
    isSnapshot ? { kind: 'snapshot', at: (snapshotData as any).sampledAt, source: (snapshotData as any).label } : createLiveSyncState()
  )
  const [history, setHistory] = useState<NavigationHistory[]>([
    {
      page: initialPage === 'master' ? 'conversations' : initialPage,
      projectView: 'matrix',
      conversation: initialPage === 'master' ? { kind: 'master' } : null,
    },
  ])
  const [historyIndex, setHistoryIndex] = useState(0)

  const sequence = useRef(0)
  const lastOk = useRef<string>(undefined)
  const refresh = useCallback(async (overrideProjectId?: string) => {
    const revision = ++sequence.current
    const activeReqProject = overrideProjectId ?? requestedProjectRef.current
    if (isSnapshot) {
      const projects = snapshotData.projects
      setAllProjects(
        projects.map((p) => ({ id: p.id, name: p.name, directory: p.directory })),
      )
      const activeSnap = (projects.find(p => p.id === activeReqProject) ?? projects[0]) as SnapProject
      setProject(activeSnap)
      setConversationList(
        projects.flatMap((p) =>
          ((p as SnapProject).cases ?? []).map((c) => ({
            id: c.id,
            projectId: p.id,
            title: c.title,
            projectName: p.name,
            pending:
              (c.state === 'discussing' && Boolean(c.lastTurn?.replied)) ||
              c.state === 'ready_to_dispatch',
          })),
        ),
      )
      return
    }
    if (!client) return
    const directoryRead = !isDemo && client.readEmployees().then(page => {
      if (revision !== sequence.current) return
      if (page) setDirectory(page)
      setDirectoryFailed(!page)
    }, () => {
      if (revision === sequence.current) setDirectoryFailed(true)
    })
    const overviewRead = client.readMasterOverview().then(ov => {
      if (revision !== sequence.current) return
      setMasterOverview(ov)
    }, () => {
      // 主控态势概览读取失败时保留上次数据
    })
    const [workspace] = await Promise.all([client.readWorkspace(), directoryRead, overviewRead])
    if (revision !== sequence.current) return
    setAllProjects(workspace.projects)
    setGlobalPositions(workspace.positions ?? [])
    setGlobalEmployees(workspace.employees ?? [])
    setGlobalTeams(workspace.teams ?? [])
    setGlobalChannels(workspace.channels ?? [])
    setChannelCatalog(workspace.channel_catalog)
    setOnboarding(workspace.onboarding ?? null)
    const target = workspace.projects.find(p => p.id === activeReqProject) ?? workspace.projects[0]
    if (!target) {
      setProject(undefined)
      setRaw(undefined)
      setConversationList([])
      lastOk.current = new Date().toISOString()
      setSync(createLiveSyncState(lastOk.current))
      return
    }
    const snapshot = await client.readProject(target.id)
    const next = adaptProjectSnapshot(snapshot, workspace.positions ?? [])
    if (revision !== sequence.current) return
    next.cases = await Promise.all(next.cases.map(async summary =>
      adaptCase(await client.readCase(target.id, summary.id))))
    if (revision !== sequence.current) return

    // 汇总跨项目的管理维对话，供左栏「对话栏」按「任务名 项目名」展示
    const activeConvs: ConversationNavItem[] = next.cases.map((c) => ({
      id: c.id,
      projectId: target.id,
      title: c.title,
      projectName: target.name,
      pending:
        (c.state === 'discussing' && Boolean(c.lastTurn?.replied)) ||
        c.state === 'ready_to_dispatch',
    }))
    const otherProjects = workspace.projects.filter((p) => p.id !== target.id).slice(0, 5)
    let otherConvs: ConversationNavItem[] = []
    if (otherProjects.length > 0) {
      const settled = await Promise.allSettled(
        otherProjects.map(async (p) => {
          const snap = await client.readProject(p.id)
          return (snap.cases ?? []).map((c): ConversationNavItem => ({
            id: c.id,
            projectId: p.id,
            title: c.title,
            projectName: p.name,
            pending: c.state === 'discussing' || c.state === 'ready_to_dispatch',
          }))
        }),
      )
      if (revision !== sequence.current) return
      otherConvs = settled.flatMap((r) => (r.status === 'fulfilled' ? r.value : []))
    }
    setConversationList([...activeConvs, ...otherConvs])
    if (!isDemo) {
      try {
        const history = await client.readTaskEvents(target.id, eventRange(new Date()))
        if (revision !== sequence.current) return
        setEventHistory(history)
        setEventReadFailed(false)
      } catch {
        if (revision !== sequence.current) return
        setEventHistory(previous => previous?.project_id === target.id ? previous : undefined)
        setEventReadFailed(true)
      }
    }
    setRaw(snapshot)
    setProject(next)
    lastOk.current = new Date().toISOString()
    setSync(createLiveSyncState(lastOk.current))
  }, [client, requestedProject, isSnapshot, isDemo])
  const currentRefresh = useRef(refresh)
  currentRefresh.current = refresh
  const usageInFlight = useRef(false)
  const usageSequence = useRef(0)
  const fetchUsageHistory = useCallback(async () => {
    if (isSnapshot || previewTokens || !client) return
    if (usageInFlight.current) return
    usageInFlight.current = true
    const seq = ++usageSequence.current
    try {
      const next = await client.readUsageHistory(usageRange())
      if (seq !== usageSequence.current) return
      setRealTokenHistory(next)
    } catch {
      // 失败时保留上次有效用量；若从未成功过则维持 null（界面显示未知）
    } finally {
      if (seq === usageSequence.current) {
        usageInFlight.current = false
      }
    }
  }, [client, isSnapshot, previewTokens])
  const currentFetchUsage = useRef(fetchUsageHistory)
  currentFetchUsage.current = fetchUsageHistory
  const manualRead = useRef(false)
  const afterWrite = useCallback(async (overrideProjectId?: string) => {
    manualRead.current = true
    try { await Promise.all([currentRefresh.current(overrideProjectId), currentFetchUsage.current()]) }
    finally { manualRead.current = false }
  }, [])
  useEffect(() => {
    if (isSnapshot || previewTokens || !client) return
    void fetchUsageHistory()
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void fetchUsageHistory()
      }
    }, 5 * 60 * 1000)
    return () => {
      usageSequence.current++
      usageInFlight.current = false
      window.clearInterval(timer)
    }
  }, [client, isSnapshot, previewTokens, fetchUsageHistory])
  useEffect(() => {
    if (activePage === 'home' || activePage === 'usage') {
      void fetchUsageHistory()
    }
  }, [activePage, fetchUsageHistory])

  const quotaInFlight = useRef(false)
  const quotaSequence = useRef(0)
  const fetchQuotaStatuses = useCallback(async () => {
    if (isSnapshot || previewTokens || !client || !project || project.channels.length === 0) return
    if (quotaInFlight.current) return
    quotaInFlight.current = true
    const seq = ++quotaSequence.current
    try {
      const entries = await Promise.all(
        project.channels.map(async (ch) => {
          const physId = physicalChannelId(project.id, ch.id)
          try {
            const res = await client.readQuotaStatus(project.id, physId)
            return { chId: ch.id, physId, res, ok: true as const }
          } catch {
            return { chId: ch.id, physId, res: null, ok: false as const }
          }
        })
      )
      if (seq !== quotaSequence.current) return
      setRealQuotaByChannel((prev) => {
        const next = { ...prev }
        for (const item of entries) {
          if (item.ok) {
            next[item.chId] = item.res
            next[item.physId] = item.res
          }
        }
        return next
      })
    } finally {
      if (seq === quotaSequence.current) {
        quotaInFlight.current = false
      }
    }
  }, [client, isSnapshot, previewTokens, project])

  useEffect(() => {
    if (isSnapshot || previewTokens || !client || !project) return
    void fetchQuotaStatuses()
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void fetchQuotaStatuses()
      }
    }, 60 * 1000)
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void fetchQuotaStatuses()
      }
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      quotaSequence.current++
      quotaInFlight.current = false
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [client, isSnapshot, previewTokens, project, fetchQuotaStatuses])

  useEffect(() => {
    if (activePage === 'home' || activePage === 'usage' || activePage === 'settings') {
      void fetchQuotaStatuses()
    }
  }, [activePage, fetchQuotaStatuses])

  const machineQuotaInFlight = useRef(false)
  const machineQuotaSequence = useRef(0)
  const machineHistoryMetaRef = useRef<Record<string, { fetchedAt: number; fingerprint: string }>>({})

  const refreshMachineHistories = useCallback(async (tools: MachineQuotaTool[], forceChannelId?: string) => {
    if (isSnapshot || previewTokens || !client) return
    const nowMs = Date.now()
    const to = new Date(nowMs)
    const from = new Date(nowMs - 7 * 24 * 60 * 60 * 1000)

    const candidates = tools.filter((t) => {
      if (forceChannelId && t.channel_id === forceChannelId) return true
      if (!t.detected || t.readings.length === 0) return false
      const fp = t.readings
        .map((r) => `${r.window}:${r.sampled_at}:${r.remaining_fraction}`)
        .join('|')
      const prev = machineHistoryMetaRef.current[t.channel_id]
      if (!prev) return true
      if (prev.fingerprint !== fp) return true
      return nowMs - prev.fetchedAt >= 60 * 1000
    })

    if (candidates.length === 0) return

    await Promise.all(
      candidates.map(async (tool) => {
        const fp = tool.readings
          .map((r) => `${r.window}:${r.sampled_at}:${r.remaining_fraction}`)
          .join('|')
        machineHistoryMetaRef.current[tool.channel_id] = { fetchedAt: nowMs, fingerprint: fp }
        try {
          const res = await client.readQuotaHistory(undefined, tool.channel_id, {
            from: from.toISOString(),
            to: to.toISOString(),
          })
          setRealMachineQuotaHistoryByChannel((prev) => ({ ...prev, [tool.channel_id]: res }))
        } catch {
          // 历史读取失败：保留上次或维持未推算，不报错、不造数
        }
      }),
    )
  }, [client, isSnapshot, previewTokens])

  const fetchMachineQuota = useCallback(async () => {
    if (isSnapshot || previewTokens || !client) return
    if (machineQuotaInFlight.current) return
    machineQuotaInFlight.current = true
    const seq = ++machineQuotaSequence.current
    try {
      const res = await client.readMachineQuota()
      if (seq !== machineQuotaSequence.current) return
      if (res?.tools) {
        setRealMachineQuotaTools(res.tools)
        void refreshMachineHistories(res.tools)
      }
    } catch {
      // 忽略单次采集失败
    } finally {
      if (seq === machineQuotaSequence.current) {
        machineQuotaInFlight.current = false
      }
    }
  }, [client, isSnapshot, previewTokens, refreshMachineHistories])

  useEffect(() => {
    if (isSnapshot || previewTokens || !client) return
    void fetchMachineQuota()
    const intervalMs = activePage === 'home' ? 5 * 1000 : 60 * 1000
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void fetchMachineQuota()
      }
    }, intervalMs)
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void fetchMachineQuota()
      }
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      machineQuotaSequence.current++
      machineQuotaInFlight.current = false
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [client, isSnapshot, previewTokens, activePage, fetchMachineQuota])

  const activeQuotaChannelId = selectedQuotaChannelId ?? realMachineQuotaTools[0]?.channel_id ?? project?.channels[0]?.id
  const quotaHistorySeq = useRef(0)
  useEffect(() => {
    if (activePage !== 'usage' || isSnapshot || previewTokens || !client || !activeQuotaChannelId) return
    const seq = ++quotaHistorySeq.current
    const to = new Date()
    const from = new Date(to.getTime() - 7 * 24 * 60 * 60 * 1000)
    void client.readQuotaHistory(undefined, activeQuotaChannelId, {
      from: from.toISOString(),
      to: to.toISOString(),
    }).then((res) => {
      if (seq !== quotaHistorySeq.current) return
      setRealMachineQuotaHistoryByChannel((prev) => ({
        ...prev,
        [activeQuotaChannelId]: res,
      }))
    }).catch(() => {
      // 保留上次有效历史
    })
  }, [activePage, isSnapshot, previewTokens, client, activeQuotaChannelId])

  const handleUpdateQuotaSettings = useCallback(async (channelId: string, webReadEnabled: boolean) => {
    if (!client || !project) {
      throw new Error('未连接桌面宿主')
    }
    const updated = await client.updateQuotaSettings(project.id, channelId, webReadEnabled)
    setRealQuotaByChannel((prev) => ({ ...prev, [channelId]: updated }))
    return updated
  }, [client, project])

  const handleRefreshQuota = useCallback(async (channelId: string) => {
    if (!client || !project) return null
    const updated = await client.refreshQuota(project.id, channelId)
    if (updated) {
      setRealQuotaByChannel((prev) => ({ ...prev, [channelId]: updated }))
    }
    return updated
  }, [client, project])

  const handleUpdateMachineQuotaSettings = useCallback(async (channelId: string, webReadEnabled: boolean) => {
    if (!client) {
      throw new Error('未连接桌面宿主')
    }
    const updated = await client.updateQuotaSettings(undefined, channelId, webReadEnabled)
    setRealMachineQuotaTools((prev) =>
      prev.map((t) =>
        t.channel_id === channelId
          ? {
              ...t,
              settings: updated.settings,
              readings: updated.readings,
              channel_sample_state: updated.channel_sample_state,
            }
          : t,
      ),
    )
    return updated
  }, [client])

  const handleRefreshMachineQuota = useCallback(async (channelId: string) => {
    if (!client) return null
    const updated = await client.refreshQuota(undefined, channelId)
    if (updated) {
      setRealMachineQuotaTools((prev) =>
        prev.map((t) =>
          t.channel_id === channelId
            ? {
                ...t,
                settings: updated.settings,
                readings: updated.readings,
                channel_sample_state: updated.channel_sample_state,
              }
            : t,
        ),
      )
    }
    return updated
  }, [client])
  useEffect(() => {
    let reading = false
    let active = true
    const poll = async () => {
      if (reading || manualRead.current) return
      reading = true
      try { await refresh() }
      catch (error) {
        if (active) setSync(createLiveSyncState(lastOk.current, error instanceof Error ? error.message : String(error)))
      } finally { reading = false }
    }
    void poll()
    const timer = client ? window.setInterval(poll, 1000) : undefined
    return () => { active = false; sequence.current++; window.clearInterval(timer) }
  }, [client, refresh])

  // 导航历史（支持项目空间 L1/L2 与对话页回退/前进）
  const navigate = useCallback(
    (
      page: Page,
      newSelection?: Selection,
      desk?: string,
      opts?: {
        projectView?: 'matrix' | 'detail'
        projectId?: string
        conversation?: ActiveConversation
      },
    ) => {
      const normalizedPage: Page = page === 'master' ? 'conversations' : page
      const nextProjectView =
        opts?.projectView ?? (normalizedPage === 'projects' ? 'matrix' : projectViewMode)
      const nextConversation: ActiveConversation =
        opts?.conversation !== undefined
          ? opts.conversation
          : page === 'master'
            ? { kind: 'master' }
            : normalizedPage === 'conversations'
              ? activeConversation
              : null
      const nextProjectId = opts?.projectId ?? project?.id

      setHistory((prev) => {
        const newEntry: NavigationHistory = {
          page: normalizedPage,
          selection: newSelection,
          desk,
          projectView: nextProjectView,
          projectId: nextProjectId,
          conversation: nextConversation,
        }
        const current = prev.slice(0, historyIndex + 1)
        return [...current, newEntry]
      })
      setHistoryIndex((prev) => prev + 1)
      setActivePage(normalizedPage)
      setProjectViewMode(nextProjectView)
      setActiveConversation(nextConversation)
      setSelection(newSelection ?? null)
      if (!newSelection) {
        setInspectorCollapsed(true)
      }
    },
    [historyIndex, projectViewMode, activeConversation, project?.id],
  )

  const goBack = useCallback(() => {
    if (historyIndex > 0) {
      const prev = history[historyIndex - 1]
      setHistoryIndex(historyIndex - 1)
      setActivePage(prev.page)
      if (prev.projectView) setProjectViewMode(prev.projectView)
      setActiveConversation(prev.conversation ?? null)
      if (prev.projectId && prev.projectId !== project?.id) {
        sequence.current++
        requestedProjectRef.current = prev.projectId
        setRequestedProject(prev.projectId)
      }
      setSelection(prev.selection ?? null)
    }
  }, [history, historyIndex, project?.id])

  const goForward = useCallback(() => {
    if (historyIndex < history.length - 1) {
      const next = history[historyIndex + 1]
      setHistoryIndex(historyIndex + 1)
      setActivePage(next.page)
      if (next.projectView) setProjectViewMode(next.projectView)
      setActiveConversation(next.conversation ?? null)
      if (next.projectId && next.projectId !== project?.id) {
        sequence.current++
        requestedProjectRef.current = next.projectId
        setRequestedProject(next.projectId)
      }
      setSelection(next.selection ?? null)
    }
  }, [history, historyIndex, project?.id])

  const disconnected = !isSnapshot && !isDemo && !client
  const readError = sync.kind === 'live' ? sync.error : undefined
  const empty = !disconnected && !readError && allProjects?.length === 0
  const statusTitle = disconnected ? '未连接桌面宿主' : readError ? '读取失败' : empty ? '本机还没有项目' : '加载中'
  const agenda = deskAgenda(project)
  const desk = history[historyIndex]?.desk
  const rows = useMemo(() => project ? workRows(project) : [], [project])
  const selectedRow = rows.find(row => row.kind === selection?.kind && row.id === selection.id)
  function openDesk(row?: WorkRow) {
    if (!row) return
    navigate('team', { kind: row.kind, id: row.id }, row.owner)
    setInspectorCollapsed(false)
  }
  function selectDeskRow(row?: WorkRow) {
    const next = row ? { kind: row.kind, id: row.id } : null
    setSelection(next)
    setHistory(entries => entries.map((entry, i) => i === historyIndex ? { ...entry, selection: next } : entry))
    if (row) setInspectorCollapsed(false)
  }
  const isPreviewTokens = import.meta.env.DEV && previewTokens && project?.id === snapshotData.projects[0].id
  const tokenHistory = isPreviewTokens ? tokenFixture : isSnapshot ? null : realTokenHistory
  const quotaByChannel = isPreviewTokens && quotaPreviewFixture
    ? quotaPreviewFixture.statusByChannel
    : realQuotaByChannel
  const quotaHistoryByChannel = isPreviewTokens && quotaPreviewFixture
    ? quotaPreviewFixture.historyByChannel
    : {}
  const machineQuotaTools = isPreviewTokens && quotaPreviewFixture?.machineTools
    ? quotaPreviewFixture.machineTools
    : realMachineQuotaTools
  const machineQuotaHistoryByChannel = isPreviewTokens && quotaPreviewFixture
    ? quotaPreviewFixture.historyByChannel
    : realMachineQuotaHistoryByChannel
  const effectiveDirectory = import.meta.env.DEV && previewEmployees ? employeesFixture : directory
  const employeesPreview = import.meta.env.DEV && previewEmployees && effectiveDirectory !== null
  const referenceTime = sync.kind === 'snapshot' ? new Date(sync.at) : new Date()
  const baseFooter = buildFooter({ projects: project ? [project] : [], sync }, project, referenceTime)

  // 计算额外读数（运行中、待你处理、各渠道额度、数据来源）
  const runningCount = project ? project.tasks.filter((t) => t.state === 'starting' || t.state === 'running').length : 0
  const pendingCount = agenda.total
  const dataSource = isSnapshot ? '演示快照' : isDemo ? '演示数据' : mode === 'desktop' ? '本机' : '未连接'

  // 浏览器模式且非快照：明确告知未连接桌面宿主（不改共享的 buildFooter 口径）
  const footerReadings: typeof baseFooter =
    mode === 'browser' && !isSnapshot && !isDemo && baseFooter.length === 0
      ? [{ id: 'sync', short: '未连接桌面宿主', tone: 'neutral', title: '同步状态', details: [{ label: '说明', value: '在 Crew 桌面窗口中运行才能读取本机项目。' }] }]
      : baseFooter

  // 默认选中「等你处理」的第一件（仅保持列表高亮，不自动弹出右侧抽屉）
  useEffect(() => {
    if (!selection && agenda.next && activePage === 'home') {
      const next = agenda.next
      if (next.targetType === 'case') {
        setSelection({ kind: 'case', id: next.targetId })
      } else {
        setSelection({ kind: 'task', id: next.targetId })
      }
    }
    // Only run when agenda changes (project data loaded)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agenda.total, activePage])

  // 按 Esc 关闭右侧详情抽屉（存在模态弹窗时交由弹窗自行处理）
  useEffect(() => {
    if (inspectorCollapsed) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('[role="dialog"]')) {
        setInspectorCollapsed(true)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [inspectorCollapsed])

  const goToSettingsChannels = useCallback(() => {
    navigate('settings')
    setFocusChannelsSignal((n) => n + 1)
  }, [navigate])

  const handleAddChannel = useCallback(async (appId: ProviderKind) => {
    if (!client) {
      throw new Error('未连接桌面宿主')
    }
    await client.addChannel(appId)
    await afterWrite()
  }, [client, afterWrite])

  const handleEnableChannel = useCallback(async (channelId: string, enabled: boolean) => {
    if (!client) {
      throw new Error('未连接桌面宿主')
    }
    await client.enableChannel(channelId, enabled)
    await afterWrite()
  }, [client, afterWrite])

  const handleSelectTask = useCallback(
    (taskId: string) => {
      const newSelection: Selection = { kind: 'task', id: taskId }
      navigate(activePage, newSelection)
      setSelection(newSelection)
      setInspectorCollapsed(false)
    },
    [activePage, navigate]
  )

  const handleSelectCase = useCallback(
    (caseId: string) => {
      const newSelection: Selection = { kind: 'case', id: caseId }
      navigate(activePage, newSelection)
      setSelection(newSelection)
      setInspectorCollapsed(false)
    },
    [activePage, navigate]
  )

  const handleSelectEmployee = useCallback(
    (employeeId: string) => {
      const newSelection: Selection = { kind: 'employee', id: employeeId }
      setSelection(newSelection)
      setInspectorCollapsed(false)
    },
    []
  )

  const handleSelectChannel = useCallback(
    (channelId: string) => {
      const newSelection: Selection = { kind: 'channel', id: channelId }
      setSelection(newSelection)
      setInspectorCollapsed(false)
    },
    []
  )

  const switchProjectContext = useCallback((projectId: string) => {
    if (projectId !== project?.id) {
      sequence.current++
      requestedProjectRef.current = projectId
      setRequestedProject(projectId)
      setProject(undefined)
      setRaw(undefined)
    }
  }, [project?.id])

  const enterProject = useCallback(
    (projectId: string) => {
      switchProjectContext(projectId)
      navigate('projects', null, undefined, { projectView: 'detail', projectId })
    },
    [switchProjectContext, navigate],
  )

  const openMasterConversation = useCallback(() => {
    navigate('conversations', null, undefined, { conversation: { kind: 'master' } })
  }, [navigate])

  const openCaseConversation = useCallback(
    (caseId: string, projectId?: string) => {
      const targetPid = projectId ?? project?.id ?? ''
      if (targetPid) {
        switchProjectContext(targetPid)
      }
      navigate(
        'conversations',
        { kind: 'case', id: caseId },
        undefined,
        {
          projectId: targetPid || undefined,
          conversation: { kind: 'case', caseId, projectId: targetPid },
        },
      )
      // 跳转至管理对话后自动收起右侧抽屉，保持中栏完整阅读视野
      setInspectorCollapsed(true)
    },
    [project?.id, switchProjectContext, navigate],
  )

  // 快捷键
  useShortcuts({
    onBack: goBack,
    onForward: goForward,
    onToggleNav: () => setNavCollapsed((prev) => !prev),
    onToggleInspector: () => setInspectorCollapsed((prev) => !prev),
    onNavigatePage: (page) => navigate(page),
  })

  // 顶栏「下一件」动词，与首页第一眼句一致
  const nextVerb =
    agenda.next?.kind === 'review' ? '签收'
    : agenda.next?.kind === 'dispatch' ? '派发'
    : agenda.next?.kind === 'failed' ? '处理'
    : '回复'

  const [confirmed, setConfirmed] = useState<Record<string, string>>({})
  const confirmTimers = useRef<Record<string, number>>({})
  const handleHandled = useCallback((key: string, message: string) => {
    if (confirmTimers.current[key]) window.clearTimeout(confirmTimers.current[key])
    setConfirmed(prev => ({ ...prev, [key]: message }))
    confirmTimers.current[key] = window.setTimeout(() => {
      setConfirmed(prev => {
        const next = { ...prev }
        delete next[key]
        return next
      })
      delete confirmTimers.current[key]
    }, 3000)
  }, [])
  useEffect(() => {
    const timers = confirmTimers.current
    return () => {
      for (const timer of Object.values(timers)) window.clearTimeout(timer)
    }
  }, [])

  const handlingContext = useMemo(
    () => (client || isSnapshot ? { raw, client, snapshot: isSnapshot, refresh: afterWrite } : undefined),
    [afterWrite, client, isSnapshot, raw],
  )
  const pendingItems = useMemo(() => agenda.groups.flatMap(group => group.items), [agenda])

  const readIsWide = () => {
    if (typeof window === 'undefined') return true
    if (typeof window.matchMedia === 'function') {
      return window.matchMedia('(min-width: 960px)').matches
    }
    return window.innerWidth >= 960
  }
  const [isWide, setIsWide] = useState(readIsWide)
  const prevIsWide = useRef(isWide)
  useEffect(() => {
    const handleViewportChange = () => {
      const nextWide = readIsWide()
      if (prevIsWide.current && !nextWide) {
        // 跨越 960px 断点进入窄屏时自动收起右栏，避免浮层自动弹出
        setInspectorCollapsed(true)
      }
      prevIsWide.current = nextWide
      setIsWide(nextWide)
    }
    const mql = typeof window.matchMedia === 'function' ? window.matchMedia('(min-width: 960px)') : null
    mql?.addEventListener?.('change', handleViewportChange)
    window.addEventListener('resize', handleViewportChange)
    return () => {
      mql?.removeEventListener?.('change', handleViewportChange)
      window.removeEventListener('resize', handleViewportChange)
    }
  }, [])

  const { toast } = useToast()
  const canWrite = Boolean(client) && !isSnapshot

  const [projectPanel, setProjectPanel] = useState<{
    open: boolean
    mode: 'create' | 'edit'
    project?: Project
  }>({ open: false, mode: 'create' })

  const [employeePanel, setEmployeePanel] = useState<{
    open: boolean
    mode: 'create' | 'edit'
    employee?: Employee
    initialPositionId?: string
    initialTeamIds?: string[]
  }>({ open: false, mode: 'create' })

  const [positionPanel, setPositionPanel] = useState<{
    open: boolean
    mode: 'create' | 'edit'
    position?: Position
    initialGroup?: PositionGroup
  }>({ open: false, mode: 'create' })

  const [teamPanel, setTeamPanel] = useState<{
    open: boolean
    mode: 'create' | 'edit'
    team?: Team
  }>({ open: false, mode: 'create' })

  const [taskCreateOpen, setTaskCreateOpen] = useState(false)

  const [archivePositionDialog, setArchivePositionDialog] = useState<{
    open: boolean
    position?: Position
    archiving: boolean
    error: string | null
  }>({ open: false, archiving: false, error: null })
  const cancelArchivePositionRef = useRef<HTMLButtonElement>(null)
  const archivePositionReqIdRef = useRef<string | null>(null)

  const [archiveTeamDialog, setArchiveTeamDialog] = useState<{
    open: boolean
    team?: Team
    archiving: boolean
    error: string | null
  }>({ open: false, archiving: false, error: null })
  const cancelArchiveTeamRef = useRef<HTMLButtonElement>(null)
  const archiveTeamReqIdRef = useRef<string | null>(null)

  const [archiveProjectDialog, setArchiveProjectDialog] = useState<{
    open: boolean
    project?: Project
    archiving: boolean
    error: string | null
  }>({ open: false, archiving: false, error: null })
  const cancelArchiveProjectRef = useRef<HTMLButtonElement>(null)
  const archiveProjectReqIdRef = useRef<string | null>(null)

  const openCreateProject = useCallback(() => {
    setProjectPanel({ open: true, mode: 'create' })
  }, [])

  const openEditProject = useCallback(() => {
    if (!raw?.project) return
    setProjectPanel({ open: true, mode: 'edit', project: raw.project })
  }, [raw?.project])

  const openEditProjectByItem = useCallback((proj: Project) => {
    setProjectPanel({ open: true, mode: 'edit', project: proj })
  }, [])

  const openArchiveProject = useCallback((proj: Project) => {
    archiveProjectReqIdRef.current = null
    setArchiveProjectDialog({ open: true, project: proj, archiving: false, error: null })
  }, [])

  const handleConfirmArchiveProject = useCallback(async () => {
    if (!client || !archiveProjectDialog.project || archiveProjectDialog.archiving) return
    if (!archiveProjectReqIdRef.current) {
      archiveProjectReqIdRef.current = newRequestId()
    }
    const targetProj = archiveProjectDialog.project
    setArchiveProjectDialog((prev) => ({ ...prev, archiving: true, error: null }))
    try {
      await client.archiveProject(
        { project_id: targetProj.id, archived: true },
        archiveProjectReqIdRef.current,
      )
      setArchiveProjectDialog({ open: false, archiving: false, error: null })
      if (requestedProjectRef.current === targetProj.id || project?.id === targetProj.id) {
        requestedProjectRef.current = ''
        setRequestedProject('')
        setSelection(null)
        setProjectViewMode('matrix')
      }
      await afterWrite()
      toast({ message: `已删除项目「${targetProj.name}」`, tone: 'done' })
    } catch (err) {
      setArchiveProjectDialog((prev) => ({
        ...prev,
        archiving: false,
        error: formatBridgeErrorMessage(err),
      }))
    }
  }, [client, archiveProjectDialog.project, archiveProjectDialog.archiving, project?.id, afterWrite, toast])

  const openCreateEmployee = useCallback((initialPositionId?: string, initialTeamIds?: string[]) => {
    setEmployeePanel({
      open: true,
      mode: 'create',
      initialPositionId,
      initialTeamIds,
    })
  }, [])

  const openEditEmployee = useCallback((employeeId: string) => {
    const emp = globalEmployees.find((e) => e.id === employeeId) ?? raw?.employees.find((e) => e.id === employeeId)
    if (!emp) return
    setEmployeePanel({
      open: true,
      mode: 'edit',
      employee: emp,
    })
  }, [globalEmployees, raw?.employees])

  const handleToggleEmployeeEnabled = useCallback(async (
    employeeId: string,
    nextEnabled: boolean,
  ) => {
    if (!client) return
    const emp = globalEmployees.find((e) => e.id === employeeId) ?? raw?.employees.find((e) => e.id === employeeId)
    if (!emp) return
    try {
      await client.saveEmployee(
        {
          employee_id: emp.id,
          position_id: emp.position_id,
          name: emp.name,
          channel_id: emp.channel_id,
          model: emp.model,
          effort: emp.effort,
          instructions: emp.instructions,
          enabled: nextEnabled,
        },
        newRequestId(),
      )
      await afterWrite()
      toast({
        message: nextEnabled ? `已启用员工「${emp.name}」` : `已停用员工「${emp.name}」`,
        tone: 'done',
      })
    } catch (err) {
      toast({ message: formatBridgeErrorMessage(err), tone: 'failed' })
    }
  }, [client, globalEmployees, raw?.employees, afterWrite, toast])

  const openCreatePosition = useCallback((initialGroup: PositionGroup = 'execution') => {
    setPositionPanel({ open: true, mode: 'create', initialGroup })
  }, [])

  const openEditPosition = useCallback((positionId: string) => {
    const pos = globalPositions.find((p) => p.id === positionId)
    if (!pos) return
    setPositionPanel({ open: true, mode: 'edit', position: pos })
  }, [globalPositions])

  const openArchivePosition = useCallback((positionId: string) => {
    const pos = globalPositions.find((p) => p.id === positionId)
    if (!pos) return
    archivePositionReqIdRef.current = null
    setArchivePositionDialog({ open: true, position: pos, archiving: false, error: null })
  }, [globalPositions])

  const handleConfirmArchivePosition = useCallback(async () => {
    if (!client || !archivePositionDialog.position || archivePositionDialog.archiving) return
    if (!archivePositionReqIdRef.current) {
      archivePositionReqIdRef.current = newRequestId()
    }
    const pos = archivePositionDialog.position
    setArchivePositionDialog((prev) => ({ ...prev, archiving: true, error: null }))
    try {
      await client.archivePosition(
        { position_id: pos.id, archived: true },
        archivePositionReqIdRef.current,
      )
      setArchivePositionDialog({ open: false, archiving: false, error: null })
      await afterWrite()
      toast({ message: `已归档岗位「${pos.name}」`, tone: 'done' })
    } catch (err) {
      setArchivePositionDialog((prev) => ({
        ...prev,
        archiving: false,
        error: formatBridgeErrorMessage(err),
      }))
    }
  }, [client, archivePositionDialog.position, archivePositionDialog.archiving, afterWrite, toast])

  const openCreateTeam = useCallback(() => {
    setTeamPanel({ open: true, mode: 'create' })
  }, [])

  const openEditTeam = useCallback((teamId: string) => {
    const team = globalTeams.find((t) => t.id === teamId)
    if (!team) return
    setTeamPanel({ open: true, mode: 'edit', team })
  }, [globalTeams])

  const openArchiveTeam = useCallback((teamId: string) => {
    const team = globalTeams.find((t) => t.id === teamId)
    if (!team) return
    archiveTeamReqIdRef.current = null
    setArchiveTeamDialog({ open: true, team, archiving: false, error: null })
  }, [globalTeams])

  const handleConfirmArchiveTeam = useCallback(async () => {
    if (!client || !archiveTeamDialog.team || archiveTeamDialog.archiving) return
    if (!archiveTeamReqIdRef.current) {
      archiveTeamReqIdRef.current = newRequestId()
    }
    const team = archiveTeamDialog.team
    setArchiveTeamDialog((prev) => ({ ...prev, archiving: true, error: null }))
    try {
      await client.archiveTeam({ team_id: team.id, archived: true }, archiveTeamReqIdRef.current)
      setArchiveTeamDialog({ open: false, archiving: false, error: null })
      await afterWrite()
      toast({ message: `已归档团队「${team.name}」`, tone: 'done' })
    } catch (err) {
      setArchiveTeamDialog((prev) => ({
        ...prev,
        archiving: false,
        error: formatBridgeErrorMessage(err),
      }))
    }
  }, [client, archiveTeamDialog.team, archiveTeamDialog.archiving, afterWrite, toast])

  const handleAddTeamMember = useCallback(async (teamId: string, employeeId: string) => {
    if (!client) return
    try {
      await client.setTeamMember({ team_id: teamId, employee_id: employeeId }, newRequestId())
      await afterWrite()
      toast({ message: '已加入团队', tone: 'done' })
    } catch (err) {
      toast({ message: formatBridgeErrorMessage(err), tone: 'failed' })
    }
  }, [client, afterWrite, toast])

  const handleRemoveTeamMember = useCallback(async (teamId: string, employeeId: string) => {
    if (!client) return
    try {
      await client.removeTeamMember({ team_id: teamId, employee_id: employeeId }, newRequestId())
      await afterWrite()
      toast({ message: '已移出团队', tone: 'done' })
    } catch (err) {
      toast({ message: formatBridgeErrorMessage(err), tone: 'failed' })
    }
  }, [client, afterWrite, toast])

  // 首次配置完成（已存在可用渠道，或处于演示/快照态）后，主控对话永久置顶于左栏对话栏首位
  const showMasterConversation =
    isDemo ||
    isSnapshot ||
    (onboarding?.channels_enabled ?? 0) > 0 ||
    globalChannels.some((c) => c.enabled) ||
    (project?.channels ?? []).some((c) => c.enabled)

  const activeCaseForConversation =
    activeConversation?.kind === 'case'
      ? project?.cases.find((c) => c.id === activeConversation.caseId)
      : undefined

  // 顶栏面包屑（替代割裂的项目下拉切换器）
  const topBarBreadcrumbs = useMemo<TopBarBreadcrumb[]>(() => {
    if (activePage === 'home') return [{ label: '首页' }]
    if (activePage === 'projects') {
      if (projectViewMode === 'detail') {
        return [
          {
            label: '项目空间',
            onClick: () => navigate('projects', null, undefined, { projectView: 'matrix' }),
          },
          { label: project?.name ?? statusTitle },
        ]
      }
      return [{ label: '项目空间' }]
    }
    if (activePage === 'conversations' || activePage === 'master') {
      if (activeConversation?.kind === 'case') {
        const convMeta = conversationList.find((c) => c.id === activeConversation.caseId)
        const projName = project?.name ?? convMeta?.projectName
        const projId = project?.id ?? convMeta?.projectId
        const crumbs: TopBarBreadcrumb[] = [
          {
            label: '项目空间',
            onClick: () => navigate('projects', null, undefined, { projectView: 'matrix' }),
          },
        ]
        if (projName && projId) {
          crumbs.push({
            label: projName,
            onClick: () => enterProject(projId),
          })
        }
        crumbs.push({
          label: activeCaseForConversation?.title ?? convMeta?.title ?? '管理对话',
        })
        return crumbs
      }
      return [{ label: '对话' }, { label: '主控对话' }]
    }
    if (activePage === 'team') {
      if (desk !== undefined) {
        return [
          { label: '团队', onClick: () => navigate('team') },
          { label: project ? deskName(project, desk) : '工作台' },
        ]
      }
      return [{ label: '团队' }]
    }
    if (activePage === 'employees') return [{ label: '员工' }]
    if (activePage === 'positions') return [{ label: '岗位池' }]
    if (activePage === 'usage') return [{ label: '用量' }]
    if (activePage === 'settings') return [{ label: '设置' }]
    return [{ label: project?.name ?? statusTitle }]
  }, [
    activePage,
    projectViewMode,
    activeConversation,
    activeCaseForConversation,
    conversationList,
    desk,
    project,
    statusTitle,
    navigate,
    enterProject,
  ])

  const isConversationPage = activePage === 'conversations' || activePage === 'master'
  const showDockedConvSidepane = isConversationPage && !inspectorCollapsed && isWide

  return (
    <div
      className="cw-shell"
      data-nav-collapsed={navCollapsed}
      data-inspector-collapsed={inspectorCollapsed}
      data-conv-sidepane={showDockedConvSidepane}
    >
      {/* 顶栏 */}
      <TopBar
        demo={isDemo}
        navCollapsed={navCollapsed}
        inspectorCollapsed={inspectorCollapsed}
        inspectorMode={isConversationPage ? 'sidepane' : 'modal'}
        onToggleNav={() => setNavCollapsed(!navCollapsed)}
        onToggleInspector={() => setInspectorCollapsed(!inspectorCollapsed)}
        onBack={goBack}
        onForward={goForward}
        canBack={historyIndex > 0}
        canForward={historyIndex < history.length - 1}
        breadcrumbs={topBarBreadcrumbs}
        nextAction={agenda.next ? { verb: nextVerb, title: agenda.next.title } : null}
        pendingCount={project || empty ? agenda.total : undefined}
        pendingItems={pendingItems}
        project={project}
        handling={handlingContext}
        onHandled={handleHandled}
        onNextClick={() => openDesk(rows.find(row => row.kind === agenda.next?.targetType && row.id === agenda.next.targetId))}
        onPendingClick={() => {
          if (project) {
            enterProject(project.id)
          } else {
            navigate('projects', null, undefined, { projectView: 'matrix' })
          }
        }}
        hasSelection={!!selection}
      />

      {/* 左栏 */}
      <LeftNav
        activePage={activePage}
        onPageChange={(page) => {
          if (page === 'projects') {
            navigate('projects', null, undefined, { projectView: 'matrix' })
          } else {
            navigate(page)
          }
        }}
        project={project}
        showMasterConversation={showMasterConversation}
        activeConversation={activeConversation}
        conversations={conversationList}
        onOpenMasterConversation={openMasterConversation}
        onOpenCaseConversation={openCaseConversation}
      />

      {/* 中栏 */}
      <div className="cw-shell__main">
        {/* 首页不显示 ActionBar（办理归属管理岗，见 DESIGN.md 0.5.0）*/}
        {project && activePage === 'team' && desk !== undefined && selectedRow?.owner === desk && (client || isSnapshot) && <ActionBar key={[project.id, selection?.kind, selection?.id].join('/')}
          project={project} raw={raw} selection={selection} client={client} snapshot={isSnapshot} refresh={afterWrite} />}
        {sync.kind === 'live' && sync.error && <div className="cw-shell__inline-error" role="alert">{sync.error}</div>}
        {!project && !empty && !GLOBAL_PAGES.has(activePage) ? (
          <div className="cw-shell__page-content">
            <div className="ui-empty-state">
              <strong>{statusTitle}</strong>
              {disconnected && <div>在 Crew 桌面窗口中运行才能读取本机项目。</div>}
            </div>
          </div>
        ) : activePage === 'home' ? (
          <HomePage tokenHistory={tokenHistory} tokenPreview={isPreviewTokens} quotaByChannel={quotaByChannel} machineQuotaTools={machineQuotaTools} machineQuotaHistoryByChannel={machineQuotaHistoryByChannel} now={referenceTime} eventPage={eventHistory ?? undefined} eventReadFailed={eventReadFailed}
            project={project}
            emptyProject={empty}
            selection={selection}
            onboarding={onboarding}
            onPending={(kind, id) => openDesk(rows.find(row => row.kind === kind && row.id === id))}
            onSelectTask={handleSelectTask}
            onSelectCase={handleSelectCase}
            onSelectEmployee={handleSelectEmployee}
            onSelectChannel={handleSelectChannel}
            onNavigate={(page) => {
              if (page === 'projects') {
                navigate('projects', null, undefined, { projectView: 'matrix' })
              } else {
                navigate(page)
              }
            }}
            onGoChannels={goToSettingsChannels}
            onCreateProject={openCreateProject}
            onCreateEmployee={() => openCreateEmployee()}
            canWrite={canWrite}
            handling={handlingContext}
            confirmed={confirmed}
            onHandled={handleHandled}
          />
        ) : activePage === 'conversations' || activePage === 'master' ? (
          activeConversation?.kind === 'case' ? (
            <ManagementConversationView
              project={project}
              caseItem={activeCaseForConversation}
              handling={handlingContext}
              canWrite={canWrite}
              onOpenProject={enterProject}
              onOpenDrawer={() => setInspectorCollapsed(false)}
              onSelectTask={(taskId) => {
                setSelection({ kind: 'task', id: taskId })
                setInspectorCollapsed(false)
              }}
            />
          ) : (
            <MasterConversationView
              projects={allProjects ?? []}
              teams={globalTeams}
              overview={masterOverview}
              pendingCount={pendingCount}
              onEnterProject={enterProject}
              onGoProjects={() => navigate('projects', null, undefined, { projectView: 'matrix' })}
              onGoHome={() => navigate('home')}
              onCreateProject={openCreateProject}
              canWrite={canWrite}
            />
          )
        ) : activePage === 'usage' ? (
          <UsagePage
            history={tokenHistory}
            channels={globalChannels.length > 0 ? globalChannels : (project?.channels ?? [])}
            machineQuotaTools={machineQuotaTools}
            quotaHistoryByChannel={machineQuotaTools.length > 0 ? machineQuotaHistoryByChannel : quotaHistoryByChannel}
            selectedQuotaChannelId={activeQuotaChannelId}
            onSelectQuotaChannel={setSelectedQuotaChannelId}
            preview={isPreviewTokens}
          />
        ) : activePage === 'employees' ? (
          <>
            {directoryFailed && <div role="status">{directory ? '刷新失败，显示上次员工目录' : '员工目录读取失败'}</div>}
            <EmployeesPage
              hasBridge={Boolean(client) || isSnapshot}
              directory={effectiveDirectory}
              quotaByChannel={quotaByChannel}
              preview={employeesPreview}
              now={referenceTime}
              selectedId={selection?.id}
              project={project}
              employees={globalEmployees}
              positions={globalPositions}
              teams={globalTeams}
              channels={globalChannels}
              onboarding={onboarding}
              onSelectEmployee={(id) => handleSelectEmployee(id)}
              onCreateEmployee={() => openCreateEmployee()}
              onEditEmployee={(id) => openEditEmployee(id)}
              onToggleEmployeeEnabled={(id, nextEnabled) => void handleToggleEmployeeEnabled(id, Boolean(nextEnabled))}
              onGoChannels={goToSettingsChannels}
              onGoTeam={() => navigate('team')}
              canWrite={canWrite}
            />
          </>
        ) : activePage === 'positions' ? (
          <PositionsPage
            hasBridge={Boolean(client) || isSnapshot}
            canWrite={canWrite}
            positions={globalPositions}
            employees={globalEmployees}
            teams={globalTeams}
            selectedPositionId={selection?.kind === 'position' ? selection.id : undefined}
            onSelectPosition={(posId) => {
              setSelection({ kind: 'position', id: posId })
              setInspectorCollapsed(false)
            }}
            onCreatePosition={(initialGroup) => openCreatePosition(initialGroup)}
            onEditPosition={(posId) => openEditPosition(posId)}
            onArchivePosition={(posId) => openArchivePosition(posId)}
          />
        ) : activePage === 'team' ? (
          project && desk !== undefined ? (
            <ManagerDesk
              key={desk + '/' + historyIndex}
              name={deskName(project, desk)}
              group={project.employees?.find(employee => employee.id === desk)?.group}
              positionName={globalPositions.find((p) => p.id === globalEmployees.find((e) => e.id === desk)?.position_id)?.name}
              rows={rows.filter((row) => row.owner === desk)}
              selected={selectedRow}
              orphan={!desk}
              snapshot={isSnapshot}
              onSelect={selectDeskRow}
              onBack={() => navigate('team')}
            />
          ) : (
            <TeamPage
              hasBridge={Boolean(client) || isSnapshot}
              canWrite={canWrite}
              project={project}
              teams={globalTeams}
              positions={globalPositions}
              employees={globalEmployees}
              channels={globalChannels}
              onboarding={onboarding}
              overview={masterOverview}
              selectedTeamId={selectedTeamId}
              selectedEmployeeId={selection?.kind === 'employee' ? selection.id : undefined}
              pendingCountByEmployee={rows.reduce<Record<string, number>>((acc, r) => {
                if (r.pending && r.owner) acc[r.owner] = (acc[r.owner] ?? 0) + 1
                return acc
              }, {})}
              onSelectTeam={(tid) => {
                setSelectedTeamId(tid)
                setSelection({ kind: 'team', id: tid })
              }}
              onSelectEmployee={handleSelectEmployee}
              onOpenDesk={(id) => navigate('team', null, id)}
              onCreateTeam={openCreateTeam}
              onEditTeam={openEditTeam}
              onArchiveTeam={openArchiveTeam}
              onAddExistingMember={(tid, eid) => void handleAddTeamMember(tid, eid)}
              onRemoveMember={(tid, eid) => void handleRemoveTeamMember(tid, eid)}
              onCreateEmployeeForRole={(posId, tid) => openCreateEmployee(posId, [tid])}
              onEditEmployee={(id) => openEditEmployee(id)}
              onGoChannels={goToSettingsChannels}
              onCreateEmployee={() => openCreateEmployee()}
            />
          )
        ) : activePage === 'projects' ? (
          projectViewMode === 'matrix' ? (
            <ProjectMatrixPage
              projects={allProjects ?? []}
              teams={globalTeams}
              employees={globalEmployees}
              channels={globalChannels}
              overview={masterOverview}
              hasBridge={Boolean(client) || isSnapshot}
              canWrite={canWrite}
              onEnterProject={enterProject}
              onCreateProject={openCreateProject}
              onEditProject={openEditProjectByItem}
              onDeleteProject={openArchiveProject}
            />
          ) : (
            <ProjectWorkspacePage
              project={project}
              teams={globalTeams}
              employees={globalEmployees}
              positions={globalPositions}
              channels={globalChannels}
              tokenHistory={tokenHistory}
              selectedKind={selection?.kind}
              selectedId={selection?.id}
              onSelect={(id, type) => {
                const nextSel: Selection = { kind: type, id }
                setSelection(nextSel)
                setInspectorCollapsed(false)
              }}
              onOpenConversation={(caseId) => openCaseConversation(caseId, project?.id)}
              onEditProject={raw?.project ? openEditProject : undefined}
              onCreateTask={raw?.project ? () => setTaskCreateOpen(true) : undefined}
              canWrite={canWrite}
            />
          )
        ) : activePage === 'settings' ? (
          <SettingsPage
            projectId={project?.id}
            channels={globalChannels.length > 0 ? globalChannels : (project?.channels ?? [])}
            channelCatalog={channelCatalog}
            onAddChannel={handleAddChannel}
            onEnableChannel={handleEnableChannel}
            focusChannelsSignal={focusChannelsSignal}
            quotaByChannel={quotaByChannel}
            onUpdateQuotaSettings={handleUpdateQuotaSettings}
            onRefreshQuota={handleRefreshQuota}
            machineQuotaTools={machineQuotaTools}
            onUpdateMachineQuotaSettings={handleUpdateMachineQuotaSettings}
            onRefreshMachineQuota={handleRefreshMachineQuota}
          />
        ) : (
          <>
            <div className="cw-shell__page-content">
              <div className="cw-shell__list-container">
                <h1 className="cw-shell__page-title">
                  {activePage === 'delivery' ? '交付'
                  : activePage === 'channels' ? '渠道与额度'
                  : ''}
                </h1>
                <EmptyState
                  message={
                    activePage === 'delivery' ? '所有交付产物与版本会放在这里'
                    : activePage === 'channels' ? '各渠道的订阅、模型与额度采样会放在这里'
                    : ''
                  }
                />
              </div>
            </div>
          </>
        )}
      </div>

      {/* 详情呈现：对话页在宽屏下临时展开停靠式协作右栏；其余所有页面全量使用居中弹窗（无抽屉） */}
      {!inspectorCollapsed && (() => {
        const inspectorBody = (
          <Inspector
            project={project}
            projects={allProjects ?? []}
            positions={globalPositions}
            employees={globalEmployees}
            teams={globalTeams}
            channels={globalChannels}
            overview={masterOverview}
            selection={selection}
            projectViewMode={projectViewMode}
            activeConversation={activeConversation}
            pendingCount={pendingCount}
            onSelectTask={id => desk !== undefined ? openDesk(rows.find(row => row.kind === 'task' && row.id === id)) : handleSelectTask(id)}
            onOpenConversation={(caseId) => openCaseConversation(caseId, project?.id)}
            onEnterProject={(pid) => {
              setInspectorCollapsed(true)
              enterProject(pid)
            }}
            onCreateProject={openCreateProject}
            onCreateTask={raw?.project ? () => setTaskCreateOpen(true) : undefined}
            onEditProject={raw?.project ? openEditProject : undefined}
            onEditEmployee={(id) => openEditEmployee(id)}
            onEditPosition={(posId) => openEditPosition(posId)}
            onEditTeam={(tid) => openEditTeam(tid)}
            canWrite={canWrite}
            activePage={activePage}
            inDesk={activePage === 'team' && desk !== undefined}
          />
        )

        if (showDockedConvSidepane) {
          return (
            <aside
              className="cw-shell__inspector cw-shell__conv-sidepane"
              data-collapsed={false}
              aria-label="协作右栏"
            >
              <div className="cw-shell__drawer-header">
                <span className="cw-shell__drawer-title">
                  {activeConversation?.kind === 'case' ? '任务详情与产物' : '全局上下文'}
                </span>
                <button
                  type="button"
                  className="cw-proj-card__icon-btn"
                  aria-label="收起协作右栏"
                  onClick={() => setInspectorCollapsed(true)}
                >
                  <IconX size={14} />
                </button>
              </div>
              <div className="cw-shell__drawer-body">{inspectorBody}</div>
            </aside>
          )
        }

        return (
          <>
            <div
              className="cw-shell__inspector-scrim"
              onClick={() => setInspectorCollapsed(true)}
            />
            <div
              role="dialog"
              aria-modal="true"
              aria-label="详情"
              className="cw-shell__inspector cw-shell__detail-modal"
              data-collapsed={false}
            >
              <div className="cw-shell__drawer-header">
                <span className="cw-shell__drawer-title">详情</span>
                <button
                  type="button"
                  className="cw-proj-card__icon-btn"
                  aria-label="关闭详情弹窗"
                  onClick={() => setInspectorCollapsed(true)}
                >
                  <IconX size={14} />
                </button>
              </div>
              <div className="cw-shell__drawer-body">{inspectorBody}</div>
            </div>
          </>
        )
      })()}

      {/* 脚栏 */}
      <FootBar channels={project?.channels} projectId={project?.id} quotaByChannel={quotaByChannel} machineQuotaTools={machineQuotaTools} now={referenceTime} readings={footerReadings} extraData={{
        runningCount: project || empty ? runningCount : undefined,
        pendingCount,
        source: dataSource,
      }} />

      {/* 0.7.3 新建与编辑右侧抽屉 */}
      <ProjectPanel
        open={projectPanel.open}
        onOpenChange={(open) => setProjectPanel((prev) => ({ ...prev, open }))}
        mode={projectPanel.mode}
        project={projectPanel.project}
        allProjects={allProjects ?? []}
        runningTaskCount={
          project?.tasks.filter((t) => t.state === 'starting' || t.state === 'running').length ?? 0
        }
        client={client}
        onAfterWrite={async (focusProjectId) => {
          if (focusProjectId) {
            requestedProjectRef.current = focusProjectId
            setRequestedProject(focusProjectId)
          } else if (projectPanel.mode === 'edit') {
            requestedProjectRef.current = ''
            setRequestedProject('')
            setSelection(null)
          }
          await afterWrite(focusProjectId)
        }}
        onReconcileWorkspace={async () => {
          if (!client) return []
          const ws = await client.readWorkspace()
          return ws.projects
        }}
      />

      <EmployeePanel
        open={employeePanel.open}
        onOpenChange={(open) => setEmployeePanel((prev) => ({ ...prev, open }))}
        mode={employeePanel.mode}
        positions={globalPositions}
        teams={globalTeams}
        channels={globalChannels}
        employee={employeePanel.employee}
        initialPositionId={employeePanel.initialPositionId}
        initialTeamIds={employeePanel.initialTeamIds}
        client={client}
        onEditPosition={(posId) => openEditPosition(posId)}
        onGoChannels={goToSettingsChannels}
        onRefreshWorkspace={async () => {
          await afterWrite()
        }}
        onAfterWrite={async (savedEmployeeId) => {
          await afterWrite()
          if (savedEmployeeId) {
            setSelection({ kind: 'employee', id: savedEmployeeId })
            if (isWide) setInspectorCollapsed(false)
          }
        }}
      />

      <PositionPanel
        open={positionPanel.open}
        onOpenChange={(open) => setPositionPanel((prev) => ({ ...prev, open }))}
        mode={positionPanel.mode}
        positions={globalPositions}
        position={positionPanel.position}
        initialGroup={positionPanel.initialGroup}
        members={
          positionPanel.position
            ? globalEmployees.filter((e) => e.position_id === positionPanel.position?.id)
            : []
        }
        teams={globalTeams}
        channels={globalChannels}
        client={client}
        onEditEmployee={(empId) => {
          setPositionPanel((prev) => ({ ...prev, open: false }))
          openEditEmployee(empId)
        }}
        onAfterWrite={async () => {
          await afterWrite()
        }}
      />

      <TeamPanel
        open={teamPanel.open}
        onOpenChange={(open) => setTeamPanel((prev) => ({ ...prev, open }))}
        mode={teamPanel.mode}
        teams={globalTeams}
        team={teamPanel.team}
        positions={globalPositions}
        client={client}
        onRefreshWorkspace={async () => {
          await afterWrite()
        }}
        onAfterWrite={async (savedTeamId) => {
          await afterWrite()
          if (savedTeamId) {
            setSelectedTeamId(savedTeamId)
            setSelection({ kind: 'team', id: savedTeamId })
          }
        }}
      />

      {raw?.project && (
        <TaskCreatePanel
          open={taskCreateOpen}
          onOpenChange={setTaskCreateOpen}
          projectId={raw.project.id}
          projectName={raw.project.name}
          teams={globalTeams}
          employees={globalEmployees}
          positions={globalPositions}
          channels={globalChannels}
          client={client}
          onGoTeam={(tid) => {
            if (tid) setSelectedTeamId(tid)
            navigate('team')
          }}
          onGoCreateEmployee={() => openCreateEmployee()}
          onAfterWrite={async (createdCaseId) => {
            await afterWrite()
            if (createdCaseId) {
              setSelection({ kind: 'case', id: createdCaseId })
              if (isWide) setInspectorCollapsed(false)
            }
          }}
        />
      )}

      {archivePositionDialog.position && (() => {
        const archiveSummary = getArchivePositionSummary(
          globalEmployees.filter(
            (e) => e.position_id === archivePositionDialog.position?.id,
          ),
          globalTeams.filter(
            (t) => !t.archived && t.roles.some((r) => r.position_id === archivePositionDialog.position?.id),
          ),
        )
        return (
          <Dialog
            open={archivePositionDialog.open}
            onOpenChange={(open) =>
              setArchivePositionDialog((prev) => ({ ...prev, open }))
            }
            stacked
            dismissDisabled={archivePositionDialog.archiving}
            initialFocusRef={cancelArchivePositionRef}
            title={`归档岗位「${archivePositionDialog.position.name}」`}
            footer={
              <>
                <Button
                  ref={cancelArchivePositionRef}
                  variant="secondary"
                  disabled={archivePositionDialog.archiving}
                  onClick={() =>
                    setArchivePositionDialog({ open: false, archiving: false, error: null })
                  }
                >
                  取消
                </Button>
                <Button
                  variant="danger"
                  loading={archivePositionDialog.archiving}
                  disabled={archiveSummary.blocked}
                  onClick={() => void handleConfirmArchivePosition()}
                >
                  归档岗位
                </Button>
              </>
            }
          >
            <div className="cw-shell__confirm-body">
              <p className="ui-dialog__body-text">{archiveSummary.message}</p>
              {archivePositionDialog.error && (
                <div className="cw-shell__panel-form-error" role="alert">
                  <IconAlertCircle size={14} />
                  <span>{archivePositionDialog.error}</span>
                </div>
              )}
            </div>
          </Dialog>
        )
      })()}

      {archiveTeamDialog.team && (
        <Dialog
          open={archiveTeamDialog.open}
          onOpenChange={(open) =>
            setArchiveTeamDialog((prev) => ({ ...prev, open }))
          }
          stacked
          dismissDisabled={archiveTeamDialog.archiving}
          initialFocusRef={cancelArchiveTeamRef}
          title={`归档团队「${archiveTeamDialog.team.name}」`}
          footer={
            <>
              <Button
                ref={cancelArchiveTeamRef}
                variant="secondary"
                disabled={archiveTeamDialog.archiving}
                onClick={() =>
                  setArchiveTeamDialog({ open: false, archiving: false, error: null })
                }
              >
                取消
              </Button>
              <Button
                variant="danger"
                loading={archiveTeamDialog.archiving}
                onClick={() => void handleConfirmArchiveTeam()}
              >
                归档团队
              </Button>
            </>
          }
        >
          <div className="cw-shell__confirm-body">
            <p className="ui-dialog__body-text">
              归档后该团队将从团队模板列表隐藏，已创建的员工账号与历史任务记录仍保留。
            </p>
            {archiveTeamDialog.error && (
              <div className="cw-shell__panel-form-error" role="alert">
                <IconAlertCircle size={14} />
                <span>{archiveTeamDialog.error}</span>
              </div>
            )}
          </div>
        </Dialog>
      )}

      {archiveProjectDialog.project && (
        <Dialog
          open={archiveProjectDialog.open}
          onOpenChange={(open) =>
            setArchiveProjectDialog((prev) => ({ ...prev, open }))
          }
          stacked
          dismissDisabled={archiveProjectDialog.archiving}
          initialFocusRef={cancelArchiveProjectRef}
          title={`删除项目「${archiveProjectDialog.project.name}」`}
          footer={
            <>
              <Button
                ref={cancelArchiveProjectRef}
                variant="secondary"
                disabled={archiveProjectDialog.archiving}
                onClick={() =>
                  setArchiveProjectDialog({ open: false, archiving: false, error: null })
                }
              >
                取消
              </Button>
              <Button
                variant="danger"
                loading={archiveProjectDialog.archiving}
                onClick={() => void handleConfirmArchiveProject()}
              >
                确认删除
              </Button>
            </>
          }
        >
          <div className="cw-shell__confirm-body">
            <p className="ui-dialog__body-text">
              项目将从项目空间归档隐藏，本地代码目录与磁盘文件不会被删除。
            </p>
            {archiveProjectDialog.error && (
              <div className="cw-shell__panel-form-error" role="alert">
                <IconAlertCircle size={14} />
                <span>{archiveProjectDialog.error}</span>
              </div>
            )}
          </div>
        </Dialog>
      )}
    </div>
  )
}
