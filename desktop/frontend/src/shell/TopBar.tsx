/** 新外壳 — 顶栏组件（v1.1.0：可点击面包屑替代割裂项目下拉切换器） */
import { Fragment, useRef, useState } from 'react'
import { formatCompactCount, IconButton, Menu } from '@/ui'
import { ChevronLeft, ChevronRight, PanelLeft, PanelRight } from '@/ui/icons'
import type { AgendaItem, AgendaKind, SnapProject } from '@/frame/chrome'
import { HandlingPopover } from './HandlingPopover'
import type { HandlingContext } from './ProjectsPage'

const KIND_LABEL: Record<AgendaKind, string> = {
  reply: '待回复',
  dispatch: '待派发',
  failed: '失败',
  review: '待签收',
}

export interface TopBarBreadcrumb {
  label: string
  onClick?: () => void
}

interface TopBarProps {
  demo?: boolean
  navCollapsed: boolean
  inspectorCollapsed: boolean
  inspectorMode?: 'modal' | 'sidepane'
  onToggleNav: () => void
  onToggleInspector: () => void
  onBack: () => void
  onForward: () => void
  canBack: boolean
  canForward: boolean
  breadcrumbs?: TopBarBreadcrumb[]
  /** 兼容旧调用方的展示名称（当未提供 breadcrumbs 时兜底显示） */
  projectName?: string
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
  inspectorMode = 'modal',
  onToggleNav,
  onToggleInspector,
  onBack,
  onForward,
  canBack,
  canForward,
  breadcrumbs,
  projectName,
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

  const resolvedCrumbs: TopBarBreadcrumb[] =
    breadcrumbs && breadcrumbs.length > 0
      ? breadcrumbs
      : projectName
        ? [{ label: projectName }]
        : []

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
            items: pendingItems.map((item) => ({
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
      {/* Lead: 导航开关 + 后退/前进 + 面包屑 */}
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
        {resolvedCrumbs.length > 0 && (
          <nav className="cw-shell__breadcrumbs" aria-label="当前位置">
            {resolvedCrumbs.map((crumb, idx) => {
              const isLast = idx === resolvedCrumbs.length - 1
              return (
                <Fragment key={`${crumb.label}-${idx}`}>
                  {idx > 0 && (
                    <span className="cw-shell__breadcrumb-sep" aria-hidden="true">
                      /
                    </span>
                  )}
                  {crumb.onClick && !isLast ? (
                    <button
                      type="button"
                      className="cw-shell__breadcrumb-link"
                      onClick={crumb.onClick}
                      title={crumb.label}
                    >
                      {crumb.label}
                    </button>
                  ) : (
                    <span
                      className={
                        isLast
                          ? 'cw-shell__breadcrumb-current'
                          : 'cw-shell__breadcrumb-static'
                      }
                      aria-current={isLast ? 'page' : undefined}
                      title={crumb.label}
                    >
                      {crumb.label}
                    </span>
                  )}
                </Fragment>
              )
            })}
          </nav>
        )}
      </div>

      {demo && <strong className="cw-shell__demo">演示数据 · 操作只改内存，不会真正执行</strong>}

      {/* Main: 下一件待办 */}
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
                onOpenChange={(nextOpen) => {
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

      {/* Trail: 普通页打开详情弹窗，对话页临时展开/收起协作右栏 */}
      <div className="cw-shell__top-trail">
        <IconButton
          icon={<PanelRight />}
          label={
            inspectorMode === 'sidepane'
              ? inspectorCollapsed
                ? '展开协作右栏 ⌘⌥I'
                : '收起协作右栏 ⌘⌥I'
              : inspectorCollapsed
                ? '打开详情弹窗 ⌘⌥I'
                : '关闭详情弹窗 ⌘⌥I'
          }
          size="md"
          onClick={onToggleInspector}
        />
      </div>
    </div>
  )
}
