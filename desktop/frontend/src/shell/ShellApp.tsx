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
import type { EmployeePage, ProjectSnapshot, TaskEventPage, TokenUsageHistory } from '@/features/types'
import { TopBar } from './TopBar'
import { FootBar } from './FootBar'
import { LeftNav } from './LeftNav'
import type { Page } from './LeftNav'
import { HomePage } from './HomePage'
import { EmployeesPage } from './EmployeesPage'
import { TeamPage } from './TeamPage'
import { ProjectsPage } from './ProjectsPage'
import { UsagePage } from './UsagePage'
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
  const [employeesFixture, setEmployeesFixture] = useState<EmployeePage | null>(null)
  useEffect(() => {
    let active = true
    if (import.meta.env.DEV && previewTokens) {
      void import('../../test-ui/fixtures/token-usage-history.json').then(({ default: history }) => {
        if (active) setTokenFixture(history as TokenUsageHistory)
      })
    } else {
      setTokenFixture(null)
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
  const [projectMenuOpen, setProjectMenuOpen] = useState(false)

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
  const manualRead = useRef(false)
  const afterWrite = useCallback(async () => {
    manualRead.current = true
    try { await currentRefresh.current() }
    finally { manualRead.current = false }
  }, [])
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
  const tokenHistory = import.meta.env.DEV && previewTokens && project?.id === snapshotData.projects[0].id ? tokenFixture : null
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

  const handleProjectClick = useCallback(() => {
    if (mode === 'browser' && !isSnapshot && !isDemo) {
      // 浏览器模式无项目时不打开菜单
      return
    }
    setProjectMenuOpen(true)
  }, [mode, isSnapshot, isDemo])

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
    setProjectMenuOpen(false)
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

  const isWide = typeof window !== 'undefined' && window.innerWidth >= 960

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
        onProjectClick={handleProjectClick}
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

      {/* 项目切换菜单 */}
      {projectMenuOpen && (
        <div
          style={{
            position: 'fixed',
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            zIndex: 1000,
          }}
          onClick={() => setProjectMenuOpen(false)}
        >
          <div
            style={{
              position: 'absolute',
              top: '44px',
              left: '12px',
              minWidth: '280px',
              maxWidth: '400px',
              background: 'var(--cw-surface)',
              border: '1px solid var(--cw-border)',
              borderRadius: '8px',
              boxShadow: 'var(--cw-shadow-float)',
              padding: '4px',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            {!allProjects?.length ? (
              <div
                style={{
                  padding: '12px 16px',
                  color: 'var(--cw-text-3)',
                  fontSize: '13px',
                }}
              >
                {statusTitle}
              </div>
            ) : (
              allProjects.map((p) => (
                <button
                  key={p.id}
                  onClick={() => handleProjectSwitch(p.id)}
                  style={{
                    all: 'unset',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '8px',
                    width: '100%',
                    padding: '8px 12px',
                    borderRadius: '6px',
                    cursor: 'pointer',
                    fontSize: '13px',
                  }}
                  onMouseEnter={(e) => {
                    e.currentTarget.style.background = 'var(--cw-fill-hover)'
                  }}
                  onMouseLeave={(e) => {
                    e.currentTarget.style.background = 'transparent'
                  }}
                >
                  {p.id === project?.id && (
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                      <polyline points="20 6 9 17 4 12" />
                    </svg>
                  )}
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: p.id === project?.id ? 600 : 400 }}>{p.name}</div>
                    <div style={{ fontSize: '12px', color: 'var(--cw-text-2)', marginTop: '2px' }}>{p.directory}</div>
                  </div>
                </button>
              ))
            )}
          </div>
        </div>
      )}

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
          <HomePage tokenHistory={tokenHistory} tokenPreview={tokenHistory !== null} now={referenceTime} eventPage={eventHistory ?? undefined} eventReadFailed={eventReadFailed}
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
            preview={tokenHistory !== null}
          />
        ) : activePage === 'employees' ? (
          <>
            {directoryFailed && <div role="status">{directory ? '刷新失败，显示上次员工目录' : '员工目录读取失败'}</div>}
            <EmployeesPage directory={effectiveDirectory} preview={employeesPreview} now={referenceTime} selectedId={selection?.id} project={project}
              onSelectEmployee={(id, projectId) => {
                if (projectId && projectId !== project?.id) handleProjectSwitch(projectId)
                handleSelectEmployee(id)
              }} />
          </>
        ) : activePage === 'team' ? (
          project && desk !== undefined ? <ManagerDesk key={desk + '/' + historyIndex} name={deskName(project, desk)}
            rows={rows.filter(row => row.owner === desk)} selected={selectedRow} orphan={!desk} snapshot={isSnapshot}
            onSelect={selectDeskRow} /> :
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
        ) : (
          <>
            <div className="cw-shell__page-content">
              <div className="cw-shell__list-container">
                <h1 className="cw-shell__page-title">
                  {activePage === 'conversations' ? '对话'
                  : activePage === 'delivery' ? '交付'
                  : activePage === 'channels' ? '渠道与额度'
                  : activePage === 'settings' ? '设置'
                  : ''}
                </h1>
                <EmptyState
                  message={
                    activePage === 'conversations' ? '与经理和员工的会话历史会放在这里'
                    : activePage === 'delivery' ? '所有交付产物与版本会放在这里'
                    : activePage === 'channels' ? '各渠道的订阅、模型与额度采样会放在这里'
                    : activePage === 'settings' ? '项目设置、成员权限、通知会放在这里'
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
            />
          </div>
        </>
      ) : (
        <div className="cw-shell__inspector" data-collapsed={true} />
      )}

      {/* 脚栏 */}
      <FootBar channels={project?.channels} now={referenceTime} readings={footerReadings} extraData={{
        runningCount: project || empty ? runningCount : undefined,
        pendingCount,
        source: dataSource,
      }} />
    </div>
  )
}
