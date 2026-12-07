/** 新外壳 — 左栏导航组件（v1.1.0：核心 5 项 + 对话栏[主控对话永久置顶 + 任务名 项目名] + 更多） */
import {
  FileText,
  MessageSquare,
  Package,
  Users,
  IconCompass,
  IconMoreHorizontal,
  IconPin,
} from '@/ui/icons'
import { formatCompactCount, Menu } from '@/ui'
import type { MenuItem } from '@/ui'
import type { SnapProject } from '@/frame/chrome'
import { usePins } from './pins'
import type { Pin } from './pins'
import { deskAgenda } from './deskData'

export type Page =
  | 'home'
  | 'master'
  | 'projects'
  | 'team'
  | 'employees'
  | 'positions'
  | 'usage'
  | 'conversations'
  | 'delivery'
  | 'channels'
  | 'settings'

export interface ConversationNavItem {
  id: string
  projectId: string
  title: string
  projectName: string
  pending?: boolean
}

export type ActiveConversation =
  | { kind: 'master' }
  | { kind: 'case'; caseId: string; projectId: string }
  | null

interface LeftNavProps {
  activePage: Page
  onPageChange: (page: Page) => void
  project?: SnapProject
  showMasterConversation?: boolean
  activeConversation?: ActiveConversation
  conversations?: ConversationNavItem[]
  onOpenMasterConversation?: () => void
  onOpenCaseConversation?: (caseId: string, projectId: string) => void
}

export function LeftNav({
  activePage,
  onPageChange,
  project,
  showMasterConversation = true,
  activeConversation = null,
  conversations = [],
  onOpenMasterConversation,
  onOpenCaseConversation,
}: LeftNavProps) {
  const { pins, addPin, removePin, moveUp, moveDown, isPinned, canAddMore } = usePins()

  const pendingCount = deskAgenda(project).total

  const morePages: Array<{ page: Page; label: string }> = [
    { page: 'usage', label: '用量' },
    { page: 'settings', label: '设置' },
  ]

  const pagePins = pins.filter((p) => p.kind === 'page')
  const pinnedConvIds = new Set(pins.filter((p) => p.kind === 'conversation').map((p) => p.id))

  // 手动置顶的管理维对话排在普通对话之前，但始终位于永久置顶的「主控对话」之下
  const sortedConversations = [...conversations].sort((a, b) => {
    const aPinned = pinnedConvIds.has(a.id) ? 1 : 0
    const bPinned = pinnedConvIds.has(b.id) ? 1 : 0
    if (aPinned !== bPinned) return bPinned - aPinned
    const aPending = a.pending ? 1 : 0
    const bPending = b.pending ? 1 : 0
    return bPending - aPending
  })

  const masterActive =
    activePage === 'master' ||
    (activePage === 'conversations' && activeConversation?.kind === 'master')

  return (
    <div className="cw-shell__nav" data-collapsed={false}>
      {/* 左栏通顶品牌区（与右侧顶栏 44px 齐平，Z 轴位于 header/中栏之上） */}
      <div className="cw-shell__nav-brand">
        <span className="cw-shell__nav-brand-title">Crew</span>
        <span className="cw-shell__nav-brand-badge">工作台</span>
      </div>

      {/* 核心导航 5 项（UX-WHITEPAPER §6 & DESIGN.md §19.2） */}
      <div className="cw-shell__nav-pages">
        <NavRow
          icon={FileText}
          label="首页"
          active={activePage === 'home'}
          onClick={() => onPageChange('home')}
        />
        <NavRow
          icon={Package}
          label="项目空间"
          count={pendingCount > 0 ? pendingCount : undefined}
          active={activePage === 'projects'}
          onClick={() => onPageChange('projects')}
        />
        <NavRow
          icon={Users}
          label="团队"
          active={activePage === 'team'}
          onClick={() => onPageChange('team')}
        />
        <NavRow
          icon={Users}
          label="员工"
          active={activePage === 'employees'}
          onClick={() => onPageChange('employees')}
        />
        <NavRow
          icon={IconCompass}
          label="岗位池"
          active={activePage === 'positions'}
          onClick={() => onPageChange('positions')}
        />
      </div>

      {/* 对话栏：主控对话首次配置完成后永久置顶于首位，其余管理维对话按「任务名 项目名」同级展示 */}
      <div className="cw-shell__nav-conversations" aria-label="对话栏">
        <div className="cw-shell__nav-group">对话</div>

        {showMasterConversation && (
          <button
            type="button"
            className="cw-shell__nav-row cw-shell__nav-conv-row cw-shell__nav-conv-row--master"
            data-active={masterActive}
            onClick={() => {
              if (onOpenMasterConversation) {
                onOpenMasterConversation()
              } else {
                onPageChange('master')
              }
            }}
            title="主控对话（永久置顶）"
          >
            <MessageSquare size={16} />
            <span className="cw-shell__nav-label">主控对话</span>
            <span className="cw-shell__nav-pin-fixed" aria-label="永久置顶">
              <IconPin size={12} />
            </span>
          </button>
        )}

        {sortedConversations.length === 0 ? (
          <div className="cw-shell__nav-pins-empty">
            {showMasterConversation
              ? '发起项目任务后，对应的管理对话会显示在这里'
              : '完成初始渠道配置后，主控对话与管理对话会显示在这里'}
          </div>
        ) : (
          sortedConversations.map((conv) => {
            const isConvActive =
              activePage === 'conversations' &&
              activeConversation?.kind === 'case' &&
              activeConversation.caseId === conv.id
            const pinned = pinnedConvIds.has(conv.id)
            const menuItems: MenuItem[] = [
              {
                id: pinned ? 'unpin' : 'pin',
                label: pinned ? '取消置顶' : '置顶对话',
                disabled: !pinned && !canAddMore,
                onSelect: () =>
                  pinned
                    ? removePin('conversation', conv.id)
                    : addPin({
                        kind: 'conversation',
                        id: conv.id,
                        label: `${conv.title} ${conv.projectName}`,
                      }),
              },
            ]
            return (
              <div
                key={`${conv.projectId}:${conv.id}`}
                className="cw-shell__nav-row cw-shell__nav-conv-row"
                data-active={isConvActive}
              >
                <button
                  type="button"
                  className="cw-shell__nav-conv-btn"
                  title={`${conv.title} ${conv.projectName}`}
                  onClick={() => {
                    if (onOpenCaseConversation) {
                      onOpenCaseConversation(conv.id, conv.projectId)
                    } else {
                      onPageChange('conversations')
                    }
                  }}
                >
                  <span className="cw-shell__nav-conv-text">
                    <span className="cw-shell__nav-conv-title">{conv.title}</span>
                    <span className="cw-shell__nav-conv-project">{conv.projectName}</span>
                  </span>
                  {conv.pending && (
                    <span className="cw-shell__nav-conv-dot" aria-label="待回复" />
                  )}
                  {pinned && (
                    <span className="cw-shell__nav-pin-indicator" aria-label="已置顶">
                      <IconPin size={12} />
                    </span>
                  )}
                </button>
                <div className="cw-shell__nav-row-menu">
                  <Menu
                    trigger={
                      <button
                        type="button"
                        className="cw-shell__nav-row-menu-btn"
                        aria-label={`${conv.title} 菜单`}
                      >
                        <IconMoreHorizontal size={14} />
                      </button>
                    }
                    items={menuItems}
                  />
                </div>
              </div>
            )
          })
        )}
      </div>

      {/* 从「更多」置顶的快捷页面（仅在用户手动置顶了次级页面时显示） */}
      {pagePins.length > 0 && (
        <div className="cw-shell__nav-pins">
          <div className="cw-shell__nav-group">快捷</div>
          {pagePins.map((pin) => {
            const globalIndex = pins.findIndex((p) => p.kind === pin.kind && p.id === pin.id)
            return (
              <PinRow
                key={`${pin.kind}-${pin.id}`}
                pin={pin}
                active={activePage === pin.id}
                exists={true}
                onClick={() => onPageChange(pin.id as Page)}
                onMoveUp={globalIndex > 0 ? () => moveUp(globalIndex) : undefined}
                onMoveDown={
                  globalIndex >= 0 && globalIndex < pins.length - 1
                    ? () => moveDown(globalIndex)
                    : undefined
                }
                onRemove={() => removePin(pin.kind, pin.id)}
              />
            )
          })}
        </div>
      )}

      {/* 更多入口 */}
      <div className="cw-shell__nav-more">
        <Menu
          trigger={
            <button className="cw-shell__nav-more-btn" aria-label="更多功能">
              <IconMoreHorizontal size={16} />
              <span>更多</span>
            </button>
          }
          groups={[
            {
              items: morePages.map(
                (item): MenuItem => ({
                  id: item.page,
                  label: item.label,
                  onSelect: () => onPageChange(item.page),
                }),
              ),
            },
            {
              label: canAddMore ? '置顶到左栏' : '置顶已满 8 项，请先取消一项',
              items: morePages.map((item): MenuItem => {
                const pinned = isPinned('page', item.page)
                return {
                  id: `pin-${item.page}`,
                  label: pinned ? `取消置顶「${item.label}」` : `置顶「${item.label}」`,
                  disabled: !pinned && !canAddMore,
                  onSelect: () =>
                    pinned
                      ? removePin('page', item.page)
                      : addPin({ kind: 'page', id: item.page, label: item.label }),
                }
              }),
            },
          ]}
        />
      </div>
    </div>
  )
}

interface NavRowProps {
  icon: React.ElementType
  label: string
  count?: number
  active: boolean
  onClick: () => void
}

function NavRow({ icon: Icon, label, count, active, onClick }: NavRowProps) {
  return (
    <button
      type="button"
      className="cw-shell__nav-row"
      data-active={active}
      onClick={onClick}
    >
      <Icon size={16} />
      <span className="cw-shell__nav-label">{label}</span>
      {count !== undefined && (
        <span className="cw-shell__nav-count">{formatCompactCount(count)}</span>
      )}
    </button>
  )
}

interface PinRowProps {
  pin: Pin
  exists: boolean
  active: boolean
  onClick: () => void
  onMoveUp?: () => void
  onMoveDown?: () => void
  onRemove: () => void
}

function PinRow({ pin, exists, active, onClick, onMoveUp, onMoveDown, onRemove }: PinRowProps) {
  const menuItems: MenuItem[] = []
  if (onMoveUp) menuItems.push({ id: 'up', label: '上移', onSelect: onMoveUp })
  if (onMoveDown) menuItems.push({ id: 'down', label: '下移', onSelect: onMoveDown })
  menuItems.push({ id: 'remove', label: '取消置顶', onSelect: onRemove })

  return (
    <div className="cw-shell__nav-row" data-active={active}>
      <button
        type="button"
        className="cw-shell__nav-pin-btn"
        disabled={!exists}
        onClick={exists ? onClick : undefined}
      >
        <span className="cw-shell__nav-label">{pin.label}</span>
      </button>
      {!exists && <span className="cw-shell__nav-notfound">已不存在</span>}
      <div className="cw-shell__nav-row-menu">
        <Menu
          trigger={
            <button
              type="button"
              className="cw-shell__nav-row-menu-btn"
              aria-label={`${pin.label} 菜单`}
            >
              <IconMoreHorizontal size={14} />
            </button>
          }
          items={menuItems}
        />
      </div>
    </div>
  )
}
