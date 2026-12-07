/** StatusSquare 组件（员工头像：优先展示所选模型 AI 厂商 SVG 图标 + 状态圆点） */
import { ChannelIcon } from './icons'
import './ui.css'

export type StatusType = 'running' | 'waiting' | 'done' | 'failed' | 'unknown' | 'idle'

export interface StatusSquareProps {
  employeeId: string
  employeeName: string
  status: StatusType
  size?: 16 | 24
  /** 员工所选模型标识（用于解析 AI 厂商 SVG 图标作为不可配置默认头像） */
  model?: string
  /** 渠道 provider（兜底解析 AI 厂商 SVG 图标） */
  provider?: string
  /** 渠道 ID（兜底解析 AI 厂商 SVG 图标） */
  channelId?: string
}

const statusLabels: Record<StatusType, string> = {
  running: '在做',
  waiting: '等你',
  done: '完成',
  failed: '失败',
  unknown: '未知',
  idle: '空闲',
}

// 仅在缺少模型/渠道信息时的兜底背景色
const employeeColors = [
  'var(--ui-id-1)',
  'var(--ui-id-2)',
  'var(--ui-id-3)',
  'var(--ui-id-4)',
  'var(--ui-id-5)',
  'var(--ui-id-6)',
  'var(--ui-id-7)',
  'var(--ui-id-8)',
]

function hashEmployeeId(id: string): number {
  let hash = 0
  for (let i = 0; i < id.length; i++) {
    hash = (hash << 5) - hash + id.charCodeAt(i)
    hash = hash & hash
  }
  return Math.abs(hash) % employeeColors.length
}

export function resolveModelVendorProvider(
  model?: string,
  provider?: string,
  channelId?: string,
): { provider?: string; id?: string } | null {
  const m = (model ?? '').trim().toLowerCase()
  if (m) {
    if (m.startsWith('claude') || m.includes('anthropic')) return { provider: 'claude', id: channelId }
    if (m.startsWith('gemini') || m.includes('google')) return { provider: 'gemini', id: channelId }
    if (m.startsWith('grok') || m.includes('xai')) return { provider: 'grok', id: channelId }
    if (
      m.startsWith('gpt') ||
      m.startsWith('o1') ||
      m.startsWith('o3') ||
      m.startsWith('o4') ||
      m.includes('codex') ||
      m.includes('openai')
    ) {
      return { provider: 'codex', id: channelId }
    }
  }
  if (provider?.trim() || channelId?.trim()) {
    return { provider, id: channelId }
  }
  return null
}

export function StatusSquare({
  employeeId,
  employeeName,
  status,
  size = 16,
  model,
  provider,
  channelId,
}: StatusSquareProps) {
  const statusLabel = statusLabels[status]
  const ariaLabel = `${employeeName} · ${statusLabel}`
  const vendor = resolveModelVendorProvider(model, provider, channelId)

  if (vendor) {
    const className = [
      'ui-status-square',
      'ui-status-square--vendor',
      size === 24 ? 'ui-status-square--24' : '',
    ]
      .filter(Boolean)
      .join(' ')

    return (
      <div className={className} aria-label={ariaLabel}>
        <ChannelIcon
          provider={vendor.provider}
          id={vendor.id}
          size={size === 24 ? 15 : 12}
        />
        {status !== 'idle' && (
          <span className={`ui-status-square__dot ui-status-square__dot--${status}`} aria-hidden="true" />
        )}
      </div>
    )
  }

  const colorIndex = hashEmployeeId(employeeId)
  const color = employeeColors[colorIndex]
  const initial = employeeName.charAt(0).toUpperCase()
  const className = [
    'ui-status-square',
    size === 24 ? 'ui-status-square--24' : '',
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <div className={className} style={{ background: color }} aria-label={ariaLabel}>
      {initial}
      {status !== 'idle' && (
        <span className={`ui-status-square__dot ui-status-square__dot--${status}`} aria-hidden="true" />
      )}
    </div>
  )
}
