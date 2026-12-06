/** 新外壳 — 顶栏组件 */
import { useRef, useState } from 'react'
import { formatCompactCount, IconButton, Menu } from '@/ui'
import { ChevronLeft, ChevronRight, IconCheck, IconChevronDown, IconPlus, PanelLeft, PanelRight } from '@/ui/icons'
import type { AgendaItem, AgendaKind, SnapProject } from '@/frame/chrome'
import { HandlingPopover } from './HandlingPopover'
import type { HandlingContext } from './ProjectsPage'

const KIND_LABEL: Record<AgendaKind, string> = {
  reply: '待回复',
  dispatch: '待派发',
  failed: '失败',
  review: '待签收',
}

interface TopBarProps {
  demo?: boolean
  navCollapsed: boolean
  inspectorCollapsed: boolean
  onToggleNav: () => void
  onToggleInspector: () => void
  onBack: () => void
  onForward: () => void
  canBack: boolean
  canForward: boolean
  projectName: string
  projectId?: string
  projects?: Array<{ id: string; name: string; directory: string }>
  projectMenuDisabled?: boolean
  projectEmptyLabel?: string
  onProjectSwitch?: (projectId: string) => void
  onProjectClick?: () => void
  onCreateProject?: () => void
  onEditProject?: () => void
  canWrite?: boolean
  nextAction?: { verb: string; title: string } | null
  pendingCount?: number
  pendingItems?: AgendaItem[]
  project?: SnapProject
  handling?: HandlingContext
  onHandled?: (targetKey: string, message: string) => void
  onNextClick: () => void
  onPendingClick: () => void
  hasSelection: boolean
}

export function TopBar({
  demo,
  navCollapsed,
  inspectorCollapsed,
  onToggleNav,
  onToggleInspector,
  onBack,
  onForward,
  canBack,
  canForward,
  projectName,
  projectId,
  projects,
  projectMenuDisabled,
  projectEmptyLabel = '加载中',
  onProjectSwitch,
  onProjectClick,
  onCreateProject,
  onEditProject,
  canWrite = true,
  nextAction,
  pendingCount,
  pendingItems = [],
  project,
  handling,
  onHandled,
  onNextClick,
  onPendingClick,
}: TopBarProps) {
  const hasNext = nextAction != null && (pendingCount ?? 0) > 0
  const pendingBtnRef = useRef<HTMLButtonElement>(null)
  const [popoverOpen, setPopoverOpen] = useState(false)
  const [activeTarget, setActiveTarget] = useState<{
    kind: 'case' | 'task'
    id: string
    pending?: AgendaKind
  } | null>(null)

  const pendingTriggerButton = (
    <button
      ref={pendingBtnRef}
      type="button"
      className="cw-split-btn__menu"
      style={{
        height: '26px',
        padding: '0 8px',
        fontSize: '12px',
        borderRadius: '0 6px 6px 0',
        border: '1px solid var(--cw-border)',
        background: 'var(--cw-surface)',
        color: 'var(--cw-status-waiting)',
        cursor: 'pointer',

        fontVariantNumeric: 'tabular-nums',
        display: 'flex',
        alignItems: 'center',
        gap: '4px',
      }}
    >
      待办 {formatCompactCount(pendingCount)}
      <ChevronRight size={14} style={{ transform: 'rotate(90deg)' }} />
    </button>
  )

  const pendingMenu =
    pendingItems.length > 0 ? (
      <Menu
        trigger={pendingTriggerButton}
        groups={[
          {
            items: pendingItems.map(item => ({
              id: item.key,
              label: `${item.title} · ${KIND_LABEL[item.kind] ?? item.kind}`,
              onSelect: () => {
                setActiveTarget({ kind: item.targetType, id: item.targetId, pending: item.kind })
                setPopoverOpen(true)
              },
            })),
          },
          {
            items: [{ id: 'view-all', label: '查看全部', onSelect: onPendingClick }],
          },
        ]}
      />
    ) : (
      <button
        ref={pendingBtnRef}
        type="button"
        className="cw-split-btn__menu"
        onClick={onPendingClick}
        style={{
          height: '26px',
          padding: '0 8px',
          fontSize: '12px',
          borderRadius: '0 6px 6px 0',
          border: '1px solid var(--cw-border)',
          background: 'var(--cw-surface)',
          color: 'var(--cw-status-waiting)',
          cursor: 'pointer',

          fontVariantNumeric: 'tabular-nums',
          display: 'flex',
          alignItems: 'center',
          gap: '4px',
        }}
      >
        待办 {formatCompactCount(pendingCount)}
        <ChevronRight size={14} style={{ transform: 'rotate(90deg)' }} />
      </button>
    )

  return (
    <div className="cw-shell__top">
      {/* Lead */}
      <div className="cw-shell__top-lead">
        <IconButton
          icon={<PanelLeft />}
          label={navCollapsed ? '展开左栏 ⌘\\' : '收起左栏 ⌘\\'}
          size="md"
          onClick={onToggleNav}
        />
        <IconButton
          icon={<ChevronLeft />}
          label={canBack ? '后退 ⌘[' : '没有可后退的页面'}
          size="md"
          disabled={!canBack}
          onClick={onBack}
        />
        <IconButton
          icon={<ChevronRight />}
          label={canForward ? '前进 ⌘]' : '没有可前进的页面'}
          size="md"
          disabled={!canForward}
          onClick={onForward}
        />
        {(() => {
          const projectTrigger = (
            <button
              type="button"
              className="cw-shell__project-btn"
              onClick={projectMenuDisabled ? onProjectClick : undefined}
              title={projectName}
            >
              <span>{projectName}</span>
              <IconChevronDown size={14} />
            </button>
          )
          if (projectMenuDisabled) return projectTrigger
          const projectItems =
            projects && projects.length > 0
              ? projects.map((p) => ({
                  id: p.id,
                  label: (
                    <div className="cw-shell__project-item">
                      <span className="cw-shell__project-check" aria-hidden="true">
                        {p.id === projectId ? <IconCheck size={14} /> : null}
                      </span>
                      <div className="cw-shell__project-info">
                        <div className={p.id === projectId ? 'cw-shell__project-name cw-shell__project-name--active' : 'cw-shell__project-name'}>
                          {p.name}
                        </div>
                        <div className="cw-shell__project-dir">{p.directory}</div>
                      </div>
                    </div>
                  ),
                  onSelect: () => onProjectSwitch?.(p.id),
                }))
              : [{ id: 'empty', label: projectEmptyLabel, disabled: true }]
          const actionItems = [
            ...(projectId && onEditProject
              ? [{
                  id: 'edit-current-project',
                  label: '编辑当前项目',
                  disabled: !canWrite,
                  onSelect: onEditProject,
                }]
              : []),
            ...(onCreateProject
              ? [{
                  id: 'create-project',
                  label: '新建项目',
                  icon: <IconPlus size={14} />,
                  disabled: !canWrite,
                  onSelect: onCreateProject,
                }]
              : []),
          ]
          return (
            <Menu
              align="start"
              trigger={projectTrigger}
              groups={
                actionItems.length > 0
                  ? [{ items: projectItems }, { items: actionItems }]
                  : [{ items: projectItems }]
              }
            />
          )
        })()}
      </div>

      {demo && <strong className="cw-shell__demo">演示数据 · 操作只改内存，不会真正执行</strong>}
      {/* Main */}
      <div className="cw-shell__top-main">
        {hasNext ? (
          <>
            <button
              className="cw-split-btn__main"
              onClick={onNextClick}
              style={{
                height: '26px',
                padding: '0 10px',
                fontSize: '12px',
                borderRadius: '6px 0 0 6px',
                border: '1px solid var(--cw-border)',
                borderRight: 'none',
                background: 'var(--cw-surface)',
                color: 'var(--cw-text)',
                cursor: 'pointer',

                maxWidth: '320px',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {nextAction.verb}「{nextAction.title}」
            </button>
            {project && handling && activeTarget ? (
              <HandlingPopover
                project={project}
                raw={handling.raw}
                client={handling.client}
                snapshot={handling.snapshot}
                refresh={handling.refresh}
                target={activeTarget}
                open={popoverOpen}
                onOpenChange={nextOpen => {
                  setPopoverOpen(nextOpen)
                  if (!nextOpen) setActiveTarget(null)
                }}
                onReturnFocus={() => pendingBtnRef.current?.focus()}
                onHandled={onHandled}
                anchor={<span style={{ display: 'inline-flex' }}>{pendingMenu}</span>}
              />
            ) : (
              pendingMenu
            )}
          </>
        ) : pendingCount !== undefined ? (
          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '4px',
              height: '26px',
              padding: '0 10px',
              fontSize: '12px',
              color: 'var(--cw-text-3)',
              pointerEvents: 'none',
            }}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
              <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" />
              <polyline points="22 4 12 14.01 9 11.01" />
            </svg>
            无待办
          </div>
        ) : null}
      </div>

      {/* Trail */}
      <div className="cw-shell__top-trail">
        <IconButton
          icon={<PanelRight />}
          label={inspectorCollapsed ? '展开右栏 Inspector ⌘⌥I' : '收起右栏 Inspector ⌘⌥I'}
          size="md"
          onClick={onToggleInspector}
        />
      </div>
    </div>
  )
}
