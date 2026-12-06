/** 新外壳主入口 */
import { useState, useEffect, useCallback, useRef, useMemo } from 'react'
import { bridgeMode } from '@/app/bridge'
import { createMVPClient } from '@/features/bridge'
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
  EmployeePage,
  MachineQuotaTool,
  ProjectSnapshot,
  QuotaHistoryResult,
  QuotaStatusResult,
  TaskEventPage,
  TokenUsageHistory,
} from '@/features/types'
import { TopBar } from './TopBar'
import { FootBar } from './FootBar'
import { LeftNav } from './LeftNav'
import type { Page } from './LeftNav'
import { HomePage } from './HomePage'
import { EmployeesPage } from './EmployeesPage'
import { TeamPage } from './TeamPage'
import { ProjectsPage } from './ProjectsPage'
import { UsagePage } from './UsagePage'
import { SettingsPage } from './SettingsPage'
import { Inspector } from './Inspector'
import { EmptyState } from '@/ui'
import { useShortcuts } from './useShortcuts'
import './shell.css'
import snapshotData from '@/frame/snapshot.json'

export type Selection =
  | { kind: 'task'; id: string }
  | { kind: 'case'; id: string }
  | { kind: 'employee'; id: string }
  | { kind: 'channel'; id: string }
  | null

interface NavigationHistory {
  page: Page
  desk?: string
  selection?: Selection
}

const DEV_PAGES: ReadonlySet<Page> = new Set([
  'home',
  'employees',
  'team',
  'projects',
  'usage',
  'conversations',
  'delivery',
  'channels',
  'settings',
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
  const [inspectorCollapsed, setInspectorCollapsed] = useState(typeof window !== 'undefined' && window.innerWidth < 1280)
  const [activePage, setActivePage] = useState<Page>(initialPage)
  const [selection, setSelection] = useState<Selection>(null)
  const [project, setProject] = useState<SnapProject>()
  const [allProjects, setAllProjects] = useState<Array<{ id: string; name: string; directory: string }>>()
  const [sync, setSync] = useState<SyncState>(() =>
    isSnapshot ? { kind: 'snapshot', at: (snapshotData as any).sampledAt, source: (snapshotData as any).label } : createLiveSyncState()
  )
  const [history, setHistory] = useState<NavigationHistory[]>([{ page: initialPage }])
  const [historyIndex, setHistoryIndex] = useState(0)

  const sequence = useRef(0)
  const lastOk = useRef<string>(undefined)
  const refresh = useCallback(async () => {
    const revision = ++sequence.current
    if (isSnapshot) {
      const projects = snapshotData.projects
      setAllProjects(projects)
      setProject((projects.find(p => p.id === requestedProject) ?? projects[0]) as SnapProject)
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
    const [workspace] = await Promise.all([client.readWorkspace(), directoryRead])
    if (revision !== sequence.current) return
    setAllProjects(workspace.projects)
    const target = workspace.projects.find(p => p.id === requestedProject) ?? workspace.projects[0]
    if (!target) {
      setProject(undefined)
      setRaw(undefined)
      lastOk.current = new Date().toISOString()
      setSync(createLiveSyncState(lastOk.current))
      return
    }
    const snapshot = await client.readProject(target.id)
    const next = adaptProjectSnapshot(snapshot)
    if (revision !== sequence.current) return
    next.cases = await Promise.all(next.cases.map(async summary =>
      adaptCase(await client.readCase(target.id, summary.id))))
    if (revision !== sequence.current) return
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
  const afterWrite = useCallback(async () => {
    manualRead.current = true
    try { await Promise.all([currentRefresh.current(), currentFetchUsage.current()]) }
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

  // 导航历史
  const navigate = useCallback((page: Page, newSelection?: Selection, desk?: string) => {
    setHistory((prev) => {
      const newEntry = { page, selection: newSelection, desk }
      const current = prev.slice(0, historyIndex + 1)
      return [...current, newEntry]
    })
    setHistoryIndex((prev) => prev + 1)
    setActivePage(page)
    setSelection(newSelection ?? null)
    // 右栏始终是 Inspector：换页不自动收起，没有选中时显示空状态（只有用户手动收起才收起）
  }, [historyIndex])

  const goBack = useCallback(() => {
    if (historyIndex > 0) {
      const prev = history[historyIndex - 1]
      setHistoryIndex(historyIndex - 1)
      setActivePage(prev.page)
      setSelection(prev.selection ?? null)
      // 右栏始终是 Inspector：换页不自动收起，没有选中时显示空状态（只有用户手动收起才收起）
    }
  }, [history, historyIndex])

  const goForward = useCallback(() => {
    if (historyIndex < history.length - 1) {
      const next = history[historyIndex + 1]
      setHistoryIndex(historyIndex + 1)
      setActivePage(next.page)
      setSelection(next.selection ?? null)
      // 右栏始终是 Inspector：换页不自动收起，没有选中时显示空状态（只有用户手动收起才收起）
    }
  }, [history, historyIndex])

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

  // 默认选中「等你处理」的第一件（任务或任务书）
  useEffect(() => {
    if (!selection && agenda.next && activePage === 'home') {
      const next = agenda.next
      if (next.targetType === 'case') {
        setSelection({ kind: 'case', id: next.targetId })
      } else {
        setSelection({ kind: 'task', id: next.targetId })
      }
      if (typeof window !== 'undefined' && window.innerWidth >= 1280) {
        setInspectorCollapsed(false)
      }
    }
    // Only run when agenda changes (project data loaded)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agenda.total, activePage])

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

  const handleProjectSwitch = useCallback((projectId: string) => {
    if (projectId !== project?.id) {
      sequence.current++
      setRequestedProject(projectId)
      setProject(undefined)
      setRaw(undefined)
      setSelection(null)
      setHistory([{ page: activePage }])
      setHistoryIndex(0)
    }
  }, [project?.id, activePage])

  // 快捷键
  useShortcuts({
    onBack: goBack,
    onForward: goForward,
    onToggleNav: () => setNavCollapsed((prev) => !prev),
    onToggleInspector: () => setInspectorCollapsed((prev) => !prev),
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

  return (
    <div className="cw-shell" data-nav-collapsed={navCollapsed} data-inspector-collapsed={inspectorCollapsed}>
      {/* 顶栏 */}
      <TopBar
        demo={isDemo}
        navCollapsed={navCollapsed}
        inspectorCollapsed={inspectorCollapsed}
        onToggleNav={() => setNavCollapsed(!navCollapsed)}
        onToggleInspector={() => setInspectorCollapsed(!inspectorCollapsed)}
        onBack={goBack}
        onForward={goForward}
        canBack={historyIndex > 0}
        canForward={historyIndex < history.length - 1}
        projectName={project?.name ?? statusTitle}
        projectId={project?.id}
        projects={allProjects}
        projectMenuDisabled={mode === 'browser' && !isSnapshot && !isDemo}
        projectEmptyLabel={statusTitle}
        onProjectSwitch={handleProjectSwitch}
        nextAction={agenda.next ? { verb: nextVerb, title: agenda.next.title } : null}
        pendingCount={project || empty ? agenda.total : undefined}
        pendingItems={pendingItems}
        project={project}
        handling={handlingContext}
        onHandled={handleHandled}
        onNextClick={() => openDesk(rows.find(row => row.kind === agenda.next?.targetType && row.id === agenda.next.targetId))}
        onPendingClick={() => navigate('projects')}
        hasSelection={!!selection}
      />

      {/* 左栏 */}
      <LeftNav
        activePage={activePage}
        onPageChange={(page) => navigate(page)}
        project={project}
      />

      {/* 中栏 */}
      <div className="cw-shell__main">
        {/* 首页不显示 ActionBar（办理归属管理岗，见 DESIGN.md 0.5.0）*/}
        {project && activePage === 'team' && desk !== undefined && selectedRow?.owner === desk && (client || isSnapshot) && <ActionBar key={[project.id, selection?.kind, selection?.id].join('/')}
          project={project} raw={raw} selection={selection} client={client} snapshot={isSnapshot} refresh={afterWrite} />}
        {sync.kind === 'live' && sync.error && <div className="cw-shell__inline-error" role="alert">{sync.error}</div>}
        {!project ? (
          <div className="cw-shell__page-content">
            <div className="ui-empty-state">
              <strong>{statusTitle}</strong>
              {disconnected && <div>在 Crew 桌面窗口中运行才能读取本机项目。</div>}
              {empty && <>
                <div>新建项目还在迁入中</div>
                <a className="ui-button ui-button--secondary ui-button--sm" href="?legacy=1">去旧工作台创建项目</a>
              </>}
            </div>
          </div>
        ) : activePage === 'home' ? (
          <HomePage tokenHistory={tokenHistory} tokenPreview={isPreviewTokens} quotaByChannel={quotaByChannel} machineQuotaTools={machineQuotaTools} machineQuotaHistoryByChannel={machineQuotaHistoryByChannel} now={referenceTime} eventPage={eventHistory ?? undefined} eventReadFailed={eventReadFailed}
            project={project}
            selection={selection}
            onPending={(kind, id) => openDesk(rows.find(row => row.kind === kind && row.id === id))}
            onSelectTask={handleSelectTask}
            onSelectCase={handleSelectCase}
            onSelectEmployee={handleSelectEmployee}
            onSelectChannel={handleSelectChannel}
            onNavigate={(page) => navigate(page)}
            handling={handlingContext}
            confirmed={confirmed}
            onHandled={handleHandled}
          />
        ) : activePage === 'usage' ? (
          <UsagePage
            history={tokenHistory}
            channels={project.channels}
            machineQuotaTools={machineQuotaTools}
            quotaHistoryByChannel={machineQuotaTools.length > 0 ? machineQuotaHistoryByChannel : quotaHistoryByChannel}
            selectedQuotaChannelId={activeQuotaChannelId}
            onSelectQuotaChannel={setSelectedQuotaChannelId}
            preview={isPreviewTokens}
          />
        ) : activePage === 'employees' ? (
          <>
            {directoryFailed && <div role="status">{directory ? '刷新失败，显示上次员工目录' : '员工目录读取失败'}</div>}
            <EmployeesPage directory={effectiveDirectory} quotaByChannel={quotaByChannel} preview={employeesPreview} now={referenceTime} selectedId={selection?.id} project={project}
              onSelectEmployee={(id, projectId) => {
                if (projectId && projectId !== project?.id) handleProjectSwitch(projectId)
                handleSelectEmployee(id)
              }} />
          </>
        ) : activePage === 'team' ? (
          project && desk !== undefined ? <ManagerDesk key={desk + '/' + historyIndex} name={deskName(project, desk)}
            rows={rows.filter(row => row.owner === desk)} selected={selectedRow} orphan={!desk} snapshot={isSnapshot}
            onSelect={selectDeskRow} onBack={() => navigate('team')} /> :
          <TeamPage rows={rows} onDesk={id => navigate('team', null, id)} project={project} onSelectEmployee={handleSelectEmployee} />
        ) : activePage === 'projects' ? (
          <ProjectsPage
            project={project}
            selectedKind={selection?.kind} selectedId={selection?.id}
            onSelect={(id, type) => {
              if (type === 'task') {
                handleSelectTask(id)
              } else {
                handleSelectCase(id)
              }
            }}
            handling={handlingContext}
            confirmed={confirmed}
            onHandled={handleHandled}
          />
        ) : activePage === 'settings' ? (
          <SettingsPage
            projectId={project.id}
            channels={project.channels}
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
                  {activePage === 'conversations' ? '对话'
                  : activePage === 'delivery' ? '交付'
                  : activePage === 'channels' ? '渠道与额度'
                  : ''}
                </h1>
                <EmptyState
                  message={
                    activePage === 'conversations' ? '与经理和员工的会话历史会放在这里'
                    : activePage === 'delivery' ? '所有交付产物与版本会放在这里'
                    : activePage === 'channels' ? '各渠道的订阅、模型与额度采样会放在这里'
                    : ''
                  }
                />
              </div>
            </div>
          </>
        )}
      </div>

      {/* 右栏 */}
      {isWide || !inspectorCollapsed ? (
        <>
          {!isWide && !inspectorCollapsed && (
            <div className="cw-shell__inspector-scrim" onClick={() => setInspectorCollapsed(true)} />
          )}
          <div
            className={isWide ? 'cw-shell__inspector' : 'cw-shell__inspector-overlay'}
            data-collapsed={inspectorCollapsed}
          >
            <Inspector
              showEmployeeProject={activePage === 'employees' && !!effectiveDirectory}
              project={project}
              selection={selection}
              onSelectTask={id => desk !== undefined ? openDesk(rows.find(row => row.kind === 'task' && row.id === id)) : handleSelectTask(id)}
              activePage={activePage}
              inDesk={activePage === 'team' && desk !== undefined}
            />
          </div>
        </>
      ) : (
        <div className="cw-shell__inspector" data-collapsed={true} />
      )}

      {/* 脚栏 */}
      <FootBar channels={project?.channels} projectId={project?.id} quotaByChannel={quotaByChannel} machineQuotaTools={machineQuotaTools} now={referenceTime} readings={footerReadings} extraData={{
        runningCount: project || empty ? runningCount : undefined,
        pendingCount,
        source: dataSource,
      }} />
    </div>
  )
}
