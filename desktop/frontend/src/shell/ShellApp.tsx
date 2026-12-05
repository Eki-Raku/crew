/** 新外壳主入口 */
import { useState, useEffect, useCallback } from 'react'
import { bridgeMode } from '@/app/bridge'
import { createMVPClient } from '@/features/bridge'
import type { SnapProject, SyncState } from '@/frame/chrome'
import { buildAgenda, buildFooter } from '@/frame/chrome'
import { adaptProjectSnapshot, createLiveSyncState } from './data'
import { TopBar } from './TopBar'
import { FootBar } from './FootBar'
import { LeftNav } from './LeftNav'
import type { Page } from './LeftNav'
import { HomePage } from './HomePage'
import { EmployeesPage } from './EmployeesPage'
import { TeamPage } from './TeamPage'
import { ProjectsPage } from './ProjectsPage'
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
  selection?: Selection
}

export function ShellApp() {
  const mode = bridgeMode()
  const isSnapshot = mode === 'browser' && new URLSearchParams(window.location.search).get('data') === 'snapshot'

  const [navCollapsed, setNavCollapsed] = useState(false)
  const [inspectorCollapsed, setInspectorCollapsed] = useState(typeof window !== 'undefined' && window.innerWidth < 1280)
  const [activePage, setActivePage] = useState<Page>('home')
  const [selection, setSelection] = useState<Selection>(null)
  const [project, setProject] = useState<SnapProject>()
  const [allProjects, setAllProjects] = useState<Array<{ id: string; name: string; directory: string }>>([])
  const [sync, setSync] = useState<SyncState>(() =>
    isSnapshot ? { kind: 'snapshot', at: (snapshotData as any).sampledAt, source: (snapshotData as any).label } : createLiveSyncState()
  )
  const [history, setHistory] = useState<NavigationHistory[]>([{ page: 'home' }])
  const [historyIndex, setHistoryIndex] = useState(0)
  const [projectMenuOpen, setProjectMenuOpen] = useState(false)

  // 加载数据
  useEffect(() => {
    if (isSnapshot) {
      // 快照模式：加载 snapshot.json 的所有项目
      const data = snapshotData as any
      if (data.projects && data.projects.length > 0) {
        setAllProjects(data.projects.map((p: any) => ({ id: p.id, name: p.name, directory: p.directory })))
        const proj = data.projects[0]
        setProject({
          id: proj.id,
          name: proj.name,
          directory: proj.directory,
          positions: proj.positions || [],
          employees: proj.employees || [],
          cases: proj.cases || [],
          tasks: proj.tasks || [],
          channels: proj.channels || [],
          materials: proj.materials || [],
        })
      }
      return
    }

    if (mode === 'browser') {
      // 浏览器模式：不加载数据
      return
    }

    // 桌面模式：轮询读取
    const client = createMVPClient()
    let lastOkAt: string | undefined
    let currentProjectId: string | undefined

    const poll = async () => {
      try {
        const workspace = await client.readWorkspace()
        setAllProjects(workspace.projects.map((p) => ({ id: p.id, name: p.name, directory: p.directory })))

        if (workspace.projects.length === 0) {
          setSync(createLiveSyncState(lastOkAt))
          return
        }

        const projectId = currentProjectId ?? workspace.projects[0].id
        currentProjectId = projectId

        const snapshot = await client.readProject(projectId)
        const adapted = adaptProjectSnapshot(snapshot)
        setProject(adapted)
        lastOkAt = new Date().toISOString()
        setSync(createLiveSyncState(lastOkAt))
      } catch (error) {
        const errorMsg = error instanceof Error ? error.message : String(error)
        setSync(createLiveSyncState(lastOkAt, errorMsg))
      }
    }

    poll()
    const timer = setInterval(poll, 3000)
    return () => clearInterval(timer)
  }, [mode, isSnapshot])

  // 导航历史
  const navigate = useCallback((page: Page, newSelection?: Selection) => {
    setHistory((prev) => {
      const newEntry = { page, selection: newSelection }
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

  const agenda = project ? buildAgenda(project) : { groups: [], total: 0 }
  const baseFooter = buildFooter({ projects: project ? [project] : [], sync }, project, new Date())
  // 浏览器模式且非快照：明确告知未连接桌面宿主（不改共享的 buildFooter 口径）
  const footerReadings: typeof baseFooter =
    mode === 'browser' && !isSnapshot && baseFooter.length === 0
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
    if (mode === 'browser' && !isSnapshot) {
      // 浏览器模式无项目时不打开菜单
      return
    }
    setProjectMenuOpen(true)
  }, [mode, isSnapshot])

  const handleProjectSwitch = useCallback((projectId: string) => {
    // TODO: 实现项目切换逻辑
    // 当前只支持快照模式，桌面模式需要调用 client.readProject(projectId)
    console.log('切换到项目', projectId)
    setProjectMenuOpen(false)
  }, [])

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

  const isWide = typeof window !== 'undefined' && window.innerWidth >= 960

  return (
    <div className="cw-shell" data-nav-collapsed={navCollapsed} data-inspector-collapsed={inspectorCollapsed}>
      {/* 顶栏 */}
      <TopBar
        navCollapsed={navCollapsed}
        inspectorCollapsed={inspectorCollapsed}
        onToggleNav={() => setNavCollapsed(!navCollapsed)}
        onToggleInspector={() => setInspectorCollapsed(!inspectorCollapsed)}
        onBack={goBack}
        onForward={goForward}
        canBack={historyIndex > 0}
        canForward={historyIndex < history.length - 1}
        projectName={project?.name ?? (mode === 'browser' ? '未连接桌面宿主' : '加载中')}
        onProjectClick={handleProjectClick}
        nextAction={agenda.next ? { verb: nextVerb, title: agenda.next.title } : null}
        pendingCount={agenda.total}
        onNextClick={() => {}}
        onPendingClick={() => {}}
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
            {allProjects.length === 0 ? (
              <div
                style={{
                  padding: '12px 16px',
                  color: 'var(--cw-text-3)',
                  fontSize: '13px',
                }}
              >
                {mode === 'browser' && !isSnapshot ? '未连接桌面宿主' : '无项目'}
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
        {mode === 'browser' && !isSnapshot ? (
          <div className="cw-shell__page-content">
            <EmptyState
              title="未连接桌面宿主"
              message="在 Crew 桌面窗口中运行才能读取本机项目。"
            />
          </div>
        ) : activePage === 'home' ? (
          <HomePage
            project={project}
            selection={selection}
            onSelectTask={handleSelectTask}
            onSelectCase={handleSelectCase}
            onSelectEmployee={handleSelectEmployee}
            onSelectChannel={handleSelectChannel}
            onOpenProjects={() => navigate('projects')}
          />
        ) : activePage === 'employees' ? (
          <EmployeesPage project={project} onSelectEmployee={handleSelectEmployee} />
        ) : activePage === 'team' ? (
          <TeamPage project={project} onSelectEmployee={handleSelectEmployee} />
        ) : activePage === 'projects' ? (
          <ProjectsPage
            project={project}
            selectedId={selection?.id}
            onSelect={(id, type) => {
              if (type === 'task') {
                handleSelectTask(id)
              } else {
                handleSelectCase(id)
              }
            }}
          />
        ) : (
          <>
            <div className="cw-shell__page-header">
              <div className="cw-shell__page-header-status">
                <span style={{ fontSize: '12px', color: 'var(--cw-text-2)' }}>
                  {activePage === 'conversations' ? '对话'
                  : activePage === 'delivery' ? '交付'
                  : activePage === 'channels' ? '渠道与额度'
                  : activePage === 'settings' ? '设置'
                  : ''}
                </span>
              </div>
            </div>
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
              project={project}
              selection={selection}
              onSelectTask={handleSelectTask}
              activePage={activePage}
            />
          </div>
        </>
      ) : (
        <div className="cw-shell__inspector" data-collapsed={true} />
      )}

      {/* 脚栏 */}
      <FootBar readings={footerReadings} />
    </div>
  )
}
