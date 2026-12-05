/** 样板页左栏导航组件(LeftNav.tsx) */
import { EmployeeBadge } from './Parts'
import type { Employee } from './data'

/** 语义SVG图标 */
function IconOverview({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
      <rect x="3" y="3" width="7" height="7" rx="1" />
      <rect x="14" y="3" width="7" height="7" rx="1" />
      <rect x="14" y="14" width="7" height="7" rx="1" />
      <rect x="3" y="14" width="7" height="7" rx="1" />
    </svg>
  )
}

function IconTasks({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
      <path d="M14 2v6h6M9 15l2 2 4-4" />
    </svg>
  )
}

function IconTeam({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
      <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
      <circle cx="9" cy="7" r="4" />
      <path d="M23 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75" />
    </svg>
  )
}

function IconChat({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
      <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
    </svg>
  )
}

function IconDelivery({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
      <path d="M3 9h18v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V9Z" />
      <path d="M3 9V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v4" />
      <path d="M9 22V12h6v10" />
    </svg>
  )
}

export function LeftNav({ navHeight }: { navHeight: 40 | 28 }) {
  const navItems = [
    { id: 'overview', name: '总览', icon: IconOverview, count: 3, current: true },
    { id: 'tasks', name: '任务书', icon: IconTasks, count: 9, current: false },
    { id: 'team', name: '团队', icon: IconTeam, count: 5, current: false },
    { id: 'chat', name: '对话', icon: IconChat, count: 2, current: false },
    { id: 'delivery', name: '交付', icon: IconDelivery, count: 4, current: false },
  ]

  const teamMembers: Employee[] = [
    { id: 'emp-a', name: '员工 A', initial: 'A', color: '#d9d3f0', status: 'running' },
    { id: 'emp-b', name: '员工 B', initial: 'B', color: '#f1e3c6', status: 'waiting' },
    { id: 'emp-c', name: '员工 C', initial: 'C', color: '#d5eadb', status: 'done' },
    { id: 'emp-d', name: '员工 D', initial: 'D', color: '#f0d6d0', status: 'failed' },
    { id: 'emp-e', name: '员工 E', initial: 'E', color: '#e2e2de', status: 'unknown' },
  ]

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
      <div style={{ fontSize: '11px', fontWeight: 600, color: 'var(--cw-text-3)', padding: '0 8px' }}>导航</div>
      <div>
        {navItems.map((item) => {
          const Icon = item.icon
          return (
            <button
              key={item.id}
              style={{
                all: 'unset',
                boxSizing: 'border-box',
                display: 'flex',
                alignItems: 'center',
                gap: '8px',
                width: '100%',
                height: `${navHeight}px`,
                padding: '0 8px',
                borderRadius: '6px',
                fontSize: 'var(--cw-size-body)',
                fontWeight: item.current ? 600 : 400,
                color: 'var(--cw-text)',
                background: item.current ? 'var(--cw-fill-selected)' : 'transparent',
                cursor: 'pointer',
                transition: 'background var(--cw-motion-fast) var(--cw-motion-ease)',
              }}
              onMouseEnter={(e) => {
                if (!item.current) e.currentTarget.style.background = 'var(--cw-fill-hover)'
              }}
              onMouseLeave={(e) => {
                if (!item.current) e.currentTarget.style.background = 'transparent'
              }}
            >
              <span style={{ width: '16px', height: '16px', display: 'flex', alignItems: 'center', justifyContent: 'center', color: item.current ? 'var(--cw-accent)' : 'var(--cw-text-2)' }}>
                <Icon size={16} />
              </span>
              <span style={{ flex: 1, minWidth: 0 }}>{item.name}</span>
              <span style={{ fontSize: '11px', color: 'var(--cw-text-3)', fontFamily: 'var(--cw-font-mono)', fontVariantNumeric: 'tabular-nums' }}>{item.count}</span>
            </button>
          )
        })}
      </div>

      <div style={{ fontSize: '11px', fontWeight: 600, color: 'var(--cw-text-3)', padding: '16px 8px 0' }}>团队</div>
      <div>
        {teamMembers.map((member) => (
          <button
            key={member.id}
            style={{
              all: 'unset',
              boxSizing: 'border-box',
              display: 'flex',
              alignItems: 'center',
              gap: '8px',
              width: '100%',
              minWidth: 0,
              height: `${navHeight}px`,
              padding: '0 12px 0 8px',
              borderRadius: '6px',
              fontSize: 'var(--cw-size-body)',
              color: 'var(--cw-text)',
              cursor: 'pointer',
              transition: 'background var(--cw-motion-fast) var(--cw-motion-ease)',
            }}
            onMouseEnter={(e) => {
              e.currentTarget.style.background = 'var(--cw-fill-hover)'
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.background = 'transparent'
            }}
          >
            <EmployeeBadge status={member.status} color={member.color} initial={member.initial} />
            <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{member.name}</span>
            <span style={{ fontSize: '12px', color: 'var(--cw-text-3)', flexShrink: 0 }}>
              {member.status === 'running' ? '在做' : member.status === 'waiting' ? '等你' : member.status === 'done' ? '完成' : member.status === 'failed' ? '失败' : '未知'}
            </span>
          </button>
        ))}
      </div>
    </div>
  )
}
