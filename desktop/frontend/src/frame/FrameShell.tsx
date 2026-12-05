import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { buildAgenda, buildFooter } from './chrome'
import type { FrameChrome } from './chrome'
import { AgendaControl, FooterReadings, ProjectSwitcher } from './chromeUi'
import { buildLanes, selectionKey, selectionLabel } from './overview'
import type { Scope, Selection } from './overview'
import { OverviewInspector } from './overviewInspector'
import { OverviewMain } from './overviewMain'
import { OverviewNav } from './overviewNav'
import type { OverviewCtx } from './overviewParts'
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent, Ref } from 'react'

/**
 * 总览评审版：页眉 / 左栏 / 中栏 / 右栏 / 页脚。
 * 左栏换工作范围，中栏是该范围的工作区，右栏说明选中对象。数据来自只读快照，
 * 不导入业务、不访问桌面桥接、不读写后端；没有项目数据时各区域保持空白。
 */

type Side = 'left' | 'right'

interface PaneState {
  open: boolean
  width: number
}

interface Layout {
  left: PaneState
  right: PaneState
}

export const PANE_LIMITS = {
  left: { min: 184, max: 320, initial: 232 },
  right: { min: 260, max: 440, initial: 320 },
} as const

/** 窄窗：右栏不再挤占中栏，改为覆盖式面板 */
export const COMPACT_QUERY = '(max-width: 960px)'
export const LAYOUT_STORAGE_KEY = 'crew.frame.layout.v1'
const KEY_STEP = 16

const PANE_IDS = { left: 'frame-nav', right: 'frame-inspector' } as const
const PANE_NAMES = { left: '导航栏', right: '检查器' } as const

function clampWidth(side: Side, width: number): number {
  const { min, max } = PANE_LIMITS[side]
  return Math.round(Math.min(max, Math.max(min, width)))
}

function defaultLayout(): Layout {
  return {
    left: { open: true, width: PANE_LIMITS.left.initial },
    right: { open: true, width: PANE_LIMITS.right.initial },
  }
}

function readPane(side: Side, raw: unknown): PaneState {
  const fallback = defaultLayout()[side]
  if (!raw || typeof raw !== 'object') return fallback
  const value = raw as Partial<PaneState>
  return {
    open: typeof value.open === 'boolean' ? value.open : fallback.open,
    width: typeof value.width === 'number' && Number.isFinite(value.width) ? clampWidth(side, value.width) : fallback.width,
  }
}

function readLayout(): Layout {
  try {
    const raw = window.localStorage.getItem(LAYOUT_STORAGE_KEY)
    if (!raw) return defaultLayout()
    const parsed = JSON.parse(raw) as Partial<Layout>
    return { left: readPane('left', parsed.left), right: readPane('right', parsed.right) }
  } catch {
    return defaultLayout()
  }
}

function writeLayout(layout: Layout): void {
  try {
    window.localStorage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify(layout))
  } catch {
    // 受限存储环境下不持久化，不影响使用
  }
}

function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia(query).matches : false,
  )
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return
    const mq = window.matchMedia(query)
    const onChange = () => setMatches(mq.matches)
    onChange()
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [query])
  return matches
}

/** 页眉时间与跨日判断每 30 秒刷新一次 */
function useNow(): Date {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 30_000)
    return () => window.clearInterval(timer)
  }, [])
  return now
}

export interface FrameShellProps {
  /** 页眉 / 页脚的只读投影；不传则两栏只保留结构控件 */
  chrome?: FrameChrome
}

export function FrameShell({ chrome }: FrameShellProps = {}) {
  const now = useNow()
  const [projectId, setProjectId] = useState<string | undefined>(() => chrome?.projects[0]?.id)
  const project = chrome?.projects.find((p) => p.id === projectId) ?? chrome?.projects[0]
  const agenda = useMemo(() => buildAgenda(project), [project])
  const readings = useMemo(() => (chrome ? buildFooter(chrome, project, now) : []), [chrome, project, now])
  const lanes = useMemo(() => (project ? buildLanes(project) : []), [project])
  /** 左栏：工作范围；右栏：选中对象。页眉待办与总览共用同一选中对象 */
  const [scope, setScope] = useState<Scope>({ kind: 'overview' })
  const [selection, setSelection] = useState<Selection | undefined>(undefined)
  const selectedKey = selectionKey(selection)
  const selectedValid = selectedKey && agenda.groups.some((g) => g.items.some((i) => i.key === selectedKey))
  const [layout, setLayout] = useState<Layout>(readLayout)
  const compact = useMediaQuery(COMPACT_QUERY)
  /** 窄窗下右栏覆盖面板的开合；与宽窗的停靠状态分开，进入窄窗默认收起 */
  const [overlayOpen, setOverlayOpen] = useState(false)
  const [resizing, setResizing] = useState(false)
  const rightToggleRef = useRef<HTMLButtonElement | null>(null)
  const overlayRef = useRef<HTMLElement | null>(null)

  useEffect(() => {
    writeLayout(layout)
  }, [layout])

  useEffect(() => {
    if (!compact) setOverlayOpen(false)
  }, [compact])

  const setPane = useCallback((side: Side, patch: Partial<PaneState>) => {
    setLayout((prev) => ({
      ...prev,
      [side]: {
        ...prev[side],
        ...patch,
        ...(patch.width !== undefined ? { width: clampWidth(side, patch.width) } : null),
      },
    }))
  }, [])

  const closeOverlay = useCallback(() => {
    setOverlayOpen(false)
    rightToggleRef.current?.focus()
  }, [])

  useEffect(() => {
    if (!overlayOpen) return
    overlayRef.current?.focus()
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        closeOverlay()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [overlayOpen, closeOverlay])

  const leftOpen = layout.left.open
  const rightVisible = compact ? overlayOpen : layout.right.open

  const ctx: OverviewCtx | undefined = project
    ? { project, now, scope, selection, setScope, select: setSelection }
    : undefined

  const toggleLeft = () => setPane('left', { open: !leftOpen })
  const toggleRight = () => {
    if (compact) setOverlayOpen((prev) => !prev)
    else setPane('right', { open: !layout.right.open })
  }

  return (
    <div className="fr-app" data-compact={compact || undefined} data-resizing={resizing || undefined}>
      <header className="fr-header" aria-label="页眉">
        <div className="fr-header__lead">
          <PaneToggle side="left" expanded={leftOpen} onToggle={toggleLeft} />
          {chrome ? (
            <ProjectSwitcher
              projects={chrome.projects}
              currentId={project?.id}
              onSelect={(id) => {
                setProjectId(id)
                setScope({ kind: 'overview' })
                setSelection(undefined)
              }}
            />
          ) : null}
        </div>
        <div className="fr-header__main">
          <AgendaControl
            agenda={agenda}
            selectedKey={selectedValid ? selectedKey : undefined}
            onSelect={(item) => setSelection({ kind: item.targetType, id: item.targetId })}
            now={now}
          />
        </div>
        <div className="fr-header__trail">
          <PaneToggle ref={rightToggleRef} side="right" expanded={rightVisible} onToggle={toggleRight} />
        </div>
      </header>

      <div className="fr-body">
        {leftOpen ? (
          <>
            <nav id={PANE_IDS.left} className="fr-pane fr-pane--left" aria-label="导航" style={{ width: layout.left.width }}>
              {ctx ? <OverviewNav ctx={ctx} lanes={lanes} /> : null}
            </nav>
            <Resizer
              side="left"
              width={layout.left.width}
              onResize={(width) => setPane('left', { width })}
              onDragChange={setResizing}
            />
          </>
        ) : null}

        <main id="frame-main" className="fr-main" aria-label="工作区" tabIndex={-1}>
          {ctx && compact && selection && !overlayOpen ? (
            <div className="ov-selbar" role="status">
              <span className="ov-selbar__text">已选：{selectionLabel(project, selection)}</span>
              <button type="button" className="ov-link" aria-controls={PANE_IDS.right} onClick={() => setOverlayOpen(true)}>
                查看详情
              </button>
            </div>
          ) : null}
          {ctx ? <OverviewMain ctx={ctx} lanes={lanes} /> : null}
        </main>

        {!compact && layout.right.open ? (
          <>
            <Resizer
              side="right"
              width={layout.right.width}
              onResize={(width) => setPane('right', { width })}
              onDragChange={setResizing}
            />
            <aside id={PANE_IDS.right} className="fr-pane fr-pane--right" aria-label="检查器" style={{ width: layout.right.width }}>
              {ctx ? <OverviewInspector ctx={ctx} /> : null}
            </aside>
          </>
        ) : null}

        {compact && overlayOpen ? (
          <>
            <div className="fr-scrim" aria-hidden="true" onClick={closeOverlay} />
            <aside
              ref={overlayRef}
              id={PANE_IDS.right}
              className="fr-pane fr-pane--right fr-pane--overlay"
              aria-label="检查器"
              tabIndex={-1}
              style={{ width: layout.right.width }}
            >
              {ctx ? <OverviewInspector ctx={ctx} /> : null}
            </aside>
          </>
        ) : null}
      </div>

      <footer className="fr-footer" aria-label="状态栏">
        <FooterReadings readings={readings} />
      </footer>
    </div>
  )
}

interface PaneToggleProps {
  side: Side
  expanded: boolean
  onToggle: () => void
  ref?: Ref<HTMLButtonElement>
}

function PaneToggle({ side, expanded, onToggle, ref }: PaneToggleProps) {
  const label = `${expanded ? '收起' : '展开'}${PANE_NAMES[side]}`
  return (
    <button
      ref={ref}
      type="button"
      className="fr-toggle"
      aria-label={label}
      title={label}
      aria-expanded={expanded}
      aria-controls={PANE_IDS[side]}
      onClick={onToggle}
    >
      <SidebarIcon side={side} filled={expanded} />
    </button>
  )
}

function SidebarIcon({ side, filled }: { side: Side; filled: boolean }) {
  const x = side === 'left' ? 2.5 : 11
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <rect x="1.5" y="2.5" width="13" height="11" rx="2" fill="none" stroke="currentColor" strokeWidth="1.2" />
      <rect x={x} y="3.5" width="2.5" height="9" rx="0.6" fill="currentColor" opacity={filled ? 0.85 : 0.25} />
      <line
        x1={side === 'left' ? 5.8 : 10.2}
        x2={side === 'left' ? 5.8 : 10.2}
        y1="2.5"
        y2="13.5"
        stroke="currentColor"
        strokeWidth="1.2"
      />
    </svg>
  )
}

interface ResizerProps {
  side: Side
  width: number
  onResize: (width: number) => void
  onDragChange: (dragging: boolean) => void
}

/** 窗口分隔条：拖拽或方向键调宽，Home/End 到最小/最大，双击或 Enter 恢复默认宽度 */
function Resizer({ side, width, onResize, onDragChange }: ResizerProps) {
  const { min, max, initial } = PANE_LIMITS[side]
  const drag = useRef<{ startX: number; startWidth: number } | null>(null)
  const [dragging, setDragging] = useState(false)
  /** 左栏向右拖变宽；右栏向左拖变宽 */
  const direction = side === 'left' ? 1 : -1

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    event.preventDefault()
    drag.current = { startX: event.clientX, startWidth: width }
    event.currentTarget.setPointerCapture?.(event.pointerId)
    setDragging(true)
    onDragChange(true)
  }

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!drag.current) return
    onResize(drag.current.startWidth + direction * (event.clientX - drag.current.startX))
  }

  const endDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!drag.current) return
    drag.current = null
    event.currentTarget.releasePointerCapture?.(event.pointerId)
    setDragging(false)
    onDragChange(false)
  }

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    let next: number | null = null
    if (event.key === 'ArrowRight') next = width + direction * KEY_STEP
    else if (event.key === 'ArrowLeft') next = width - direction * KEY_STEP
    else if (event.key === 'Home') next = min
    else if (event.key === 'End') next = max
    else if (event.key === 'Enter') next = initial
    if (next === null) return
    event.preventDefault()
    onResize(next)
  }

  return (
    <div
      className="fr-resizer"
      role="separator"
      aria-orientation="vertical"
      aria-label={`调整${PANE_NAMES[side]}宽度`}
      aria-controls={PANE_IDS[side]}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={width}
      tabIndex={0}
      data-dragging={dragging || undefined}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onDoubleClick={() => onResize(initial)}
      onKeyDown={onKeyDown}
    />
  )
}
