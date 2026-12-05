/** 新外壳 — 左栏导航组件（0.4.0：核心 4 项 + 置顶 + 更多）*/
import { FileText, Users, Package, IconMoreHorizontal } from '@/ui/icons'
import { Menu } from '@/ui'
import type { MenuItem } from '@/ui'
import type { SnapProject } from '@/frame/chrome'
import { usePins } from './pins'
import type { Pin } from './pins'

export type Page =
  | 'home'
  | 'employees'
  | 'team'
  | 'projects'
  | 'usage'
  | 'conversations'
  | 'delivery'
  | 'channels'
  | 'settings'

interface LeftNavProps {
  activePage: Page
  onPageChange: (page: Page) => void
  project?: SnapProject
}

export function LeftNav({ activePage, onPageChange, project }: LeftNavProps) {
  const { pins, addPin, removePin, moveUp, moveDown, isPinned, canAddMore } = usePins()

  // 项目空间的「等你处理」计数
  const pendingCount =
    project?.tasks.filter(
      (t) =>
        t.state === 'awaiting_review' || t.state === 'returned' || t.state === 'failed'
    ).length ?? 0

  // 更多菜单
  const morePages: Array<{ page: Page; label: string }> = [
    { page: 'usage', label: '用量' },
    { page: 'conversations', label: '对话' },
    { page: 'delivery', label: '交付' },
    { page: 'channels', label: '渠道与额度' },
    { page: 'settings', label: '设置' },
  ]

  return (
    <div className="cw-shell__nav" data-collapsed={false}>
      {/* 核心导航 4 项 */}
      <div className="cw-shell__nav-pages">
        <NavRow
          icon={FileText}
          label="首页"
          active={activePage === 'home'}
          onClick={() => onPageChange('home')}
        />
        <NavRow
          icon={Users}
          label="员工"
          active={activePage === 'employees'}
          onClick={() => onPageChange('employees')}
        />
        <NavRow
          icon={Users}
          label="团队"
          active={activePage === 'team'}
          onClick={() => onPageChange('team')}
        />
        <NavRow
          icon={Package}
          label="项目空间"
          count={pendingCount > 0 ? pendingCount : undefined}
          active={activePage === 'projects'}
          onClick={() => onPageChange('projects')}
        />
      </div>

      {/* 置顶区 */}
      <div className="cw-shell__nav-pins">
        {pins.length === 0 ? (
          <div className="cw-shell__nav-pins-empty">
            在「更多」或对话里选「置顶」，常用的会出现在这里
          </div>
        ) : (
          pins.map((pin, index) => (
            <PinRow
              key={`${pin.kind}-${pin.id}`}
              pin={pin}
              active={pin.kind === 'page' && activePage === pin.id}
              exists={pin.kind === 'page' || !project || project.cases.some((c) => c.id === pin.id)}
              onClick={() => {
                // 页面直接打开；对话目前进入项目空间（对话页迁入后改为直接打开该对话）
                onPageChange(pin.kind === 'page' ? (pin.id as Page) : 'projects')
              }}
              onMoveUp={index > 0 ? () => moveUp(index) : undefined}
              onMoveDown={index < pins.length - 1 ? () => moveDown(index) : undefined}
              onRemove={() => removePin(pin.kind, pin.id)}
            />
          ))
        )}
      </div>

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
              items: morePages.map((item): MenuItem => ({
                id: item.page,
                label: item.label,
                onSelect: () => onPageChange(item.page),
              })),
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
                    pinned ? removePin('page', item.page) : addPin({ kind: 'page', id: item.page, label: item.label }),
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
    <div
      className="cw-shell__nav-row"
      data-active={active}
      onClick={onClick}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onClick()
        }
      }}
    >
      <Icon size={16} />
      <span className="cw-shell__nav-label">{label}</span>
      {count !== undefined && <span className="cw-shell__nav-count">{count}</span>}
    </div>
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
    <div
      className="cw-shell__nav-row"
      data-active={active}
      onClick={exists ? onClick : undefined}
      role="button"
      tabIndex={0}
      onKeyDown={
        exists
          ? (e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault()
                onClick()
              }
            }
          : undefined
      }
    >
      <span className="cw-shell__nav-label">{pin.label}</span>
      {!exists && <span className="cw-shell__nav-notfound">已不存在</span>}
      <div className="cw-shell__nav-row-menu">
        <Menu
          trigger={
            <button
              className="cw-shell__nav-row-menu-btn"
              aria-label={`${pin.label} 菜单`}
              onClick={(e) => e.stopPropagation()}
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
