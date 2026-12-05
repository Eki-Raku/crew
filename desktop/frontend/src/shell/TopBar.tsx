/** 新外壳 — 顶栏组件 */
import { IconButton } from '@/ui'
import { ChevronLeft, ChevronRight, Menu, PanelLeft, PanelRight } from '@/ui/icons'

interface TopBarProps {
  navCollapsed: boolean
  inspectorCollapsed: boolean
  onToggleNav: () => void
  onToggleInspector: () => void
  onBack: () => void
  onForward: () => void
  canBack: boolean
  canForward: boolean
  projectName: string
  onProjectClick: () => void
  nextAction?: { verb: string; title: string } | null
  pendingCount: number
  onNextClick: () => void
  onPendingClick: () => void
  hasSelection: boolean
}

export function TopBar({
  navCollapsed,
  inspectorCollapsed,
  onToggleNav,
  onToggleInspector,
  onBack,
  onForward,
  canBack,
  canForward,
  projectName,
  onProjectClick,
  nextAction,
  pendingCount,
  onNextClick,
  onPendingClick,
}: TopBarProps) {
  const hasNext = nextAction != null && pendingCount > 0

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
        <button className="cw-shell__project-btn" onClick={onProjectClick} title={projectName}>
          <span>{projectName}</span>
          <Menu size={14} />
        </button>
      </div>

      {/* Main */}
      <div className="cw-shell__top-main">
        {hasNext ? (
          <>
            <button
              className="cw-split-btn__main"
              onClick={onNextClick}
              disabled
              title="办理功能迁入中"
              style={{
                height: '26px',
                padding: '0 10px',
                fontSize: '12px',
                borderRadius: '6px 0 0 6px',
                border: '1px solid var(--cw-border)',
                borderRight: 'none',
                background: 'var(--cw-surface)',
                color: 'var(--cw-text)',
                cursor: 'not-allowed',
                opacity: 0.45,
                maxWidth: '320px',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {nextAction.verb}「{nextAction.title}」
            </button>
            <button
              className="cw-split-btn__menu"
              onClick={onPendingClick}
              disabled
              title="办理功能迁入中"
              style={{
                height: '26px',
                padding: '0 8px',
                fontSize: '12px',
                borderRadius: '0 6px 6px 0',
                border: '1px solid var(--cw-border)',
                background: 'var(--cw-surface)',
                color: 'var(--cw-status-waiting)',
                cursor: 'not-allowed',
                opacity: 0.45,
                fontVariantNumeric: 'tabular-nums',
                display: 'flex',
                alignItems: 'center',
                gap: '4px',
              }}
            >
              待办 {pendingCount}
              <ChevronRight size={14} style={{ transform: 'rotate(90deg)' }} />
            </button>
          </>
        ) : (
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
        )}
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
