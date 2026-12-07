/** UI Kit 图标库 — 线性 SVG，16/14px，线宽 1.5，currentColor */
import antigravityIconUrl from '../assets/channel-icons/antigravity.svg?url'
import claudeIconUrl from '../assets/channel-icons/claude.svg?url'
import geminiIconUrl from '../assets/channel-icons/gemini.svg?url'
import grokIconUrl from '../assets/channel-icons/grok.svg?url'
import openaiIconUrl from '../assets/channel-icons/openai.svg?url'

export function IconCheck({ size = 16, ...props }: { size?: 14 | 16; [key: string]: unknown }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <path d="M20 6 9 17l-5-5" />
    </svg>
  )
}

export function IconX({ size = 16, ...props }: { size?: 14 | 16; [key: string]: unknown }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <path d="M18 6 6 18M6 6l12 12" />
    </svg>
  )
}

export function IconAlertCircle({ size = 16, ...props }: { size?: 14 | 16; [key: string]: unknown }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <circle cx="12" cy="12" r="10" />
      <path d="M12 8v4m0 4h.01" />
    </svg>
  )
}

export function IconHelpCircle({ size = 16, ...props }: { size?: 14 | 16; [key: string]: unknown }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <circle cx="12" cy="12" r="10" />
      <path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3m.08 4h.01" />
    </svg>
  )
}

export function IconLoader({ size = 16, ...props }: { size?: 14 | 16; [key: string]: unknown }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <path d="M21 12a9 9 0 1 1-6.219-8.56" />
    </svg>
  )
}

export function IconChevronDown({ size = 16, ...props }: { size?: 14 | 16; [key: string]: unknown }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <path d="m6 9 6 6 6-6" />
    </svg>
  )
}

export function IconArrowLeft({ size = 16, ...props }: { size?: 14 | 16; [key: string]: unknown }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <path d="M19 12H5m6 6-6-6 6-6" />
    </svg>
  )
}

export function IconArrowRight({ size = 16, ...props }: { size?: 14 | 16; [key: string]: unknown }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <path d="M5 12h14m-6-6 6 6-6 6" />
    </svg>
  )
}

export function IconPanelLeft({ size = 16, ...props }: { size?: 14 | 16; [key: string]: unknown }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <rect width="18" height="18" x="3" y="3" rx="2" />
      <path d="M9 3v18" />
    </svg>
  )
}

export function IconPanelRight({ size = 16, ...props }: { size?: 14 | 16; [key: string]: unknown }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <rect width="18" height="18" x="3" y="3" rx="2" />
      <path d="M15 3v18" />
    </svg>
  )
}

export function IconCircle({ size = 16, ...props }: { size?: 14 | 16; [key: string]: unknown }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <circle cx="12" cy="12" r="10" />
    </svg>
  )
}

export function IconMoreHorizontal({ size = 16, ...props }: { size?: 14 | 16; [key: string]: unknown }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <circle cx="12" cy="12" r="1" />
      <circle cx="19" cy="12" r="1" />
      <circle cx="5" cy="12" r="1" />
    </svg>
  )
}

export function IconPlus({ size = 16, ...props }: { size?: 14 | 16; [key: string]: unknown }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <path d="M12 5v14m-7-7h14" />
    </svg>
  )
}

export function IconCompass({ size = 16, ...props }: { size?: 14 | 16; [key: string]: unknown }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <circle cx="12" cy="12" r="10" />
      <polygon points="16.24 7.76 14.12 14.12 7.76 16.24 9.88 9.88 16.24 7.76" />
    </svg>
  )
}

export function IconTerminal({ size = 16, ...props }: { size?: 14 | 16; [key: string]: unknown }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <polyline points="4 17 10 11 4 5" />
      <line x1="12" x2="20" y1="19" y2="19" />
    </svg>
  )
}

export function FileText({ size = 16, ...props }: { size?: 14 | 16; [key: string]: unknown }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
      <polyline points="14 2 14 8 20 8" />
      <line x1="16" x2="8" y1="13" y2="13" />
      <line x1="16" x2="8" y1="17" y2="17" />
      <polyline points="10 9 9 9 8 9" />
    </svg>
  )
}

export function Users({ size = 16, ...props }: { size?: 14 | 16; [key: string]: unknown }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
      <circle cx="9" cy="7" r="4" />
      <path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75" />
    </svg>
  )
}

export function Package({ size = 16, ...props }: { size?: 14 | 16; [key: string]: unknown }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <path d="m7.5 4.27 9 5.15M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z" />
      <path d="m3.3 7 8.7 5 8.7-5M12 22V12" />
    </svg>
  )
}

export function MessageSquare({ size = 16, ...props }: { size?: 14 | 16; [key: string]: unknown }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
    </svg>
  )
}

export function FolderOpen({ size = 16, ...props }: { size?: 14 | 16; [key: string]: unknown }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <path d="m6 14 1.45-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.55 6a2 2 0 0 1-1.94 1.5H4a2 2 0 0 1-2-2V5c0-1.1.9-2 2-2h3.93a2 2 0 0 1 1.66.9l.82 1.2a2 2 0 0 0 1.66.9H18a2 2 0 0 1 2 2v2" />
    </svg>
  )
}

export function ChevronLeft({ size = 16, ...props }: { size?: 14 | 16; [key: string]: unknown }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <path d="m15 18-6-6 6-6" />
    </svg>
  )
}

export function ChevronRight({ size = 16, ...props }: { size?: 14 | 16; [key: string]: unknown }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <path d="m9 18 6-6-6-6" />
    </svg>
  )
}

export function Menu({ size = 16, ...props }: { size?: 14 | 16; [key: string]: unknown }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <line x1="4" x2="20" y1="12" y2="12" />
      <line x1="4" x2="20" y1="6" y2="6" />
      <line x1="4" x2="20" y1="18" y2="18" />
    </svg>
  )
}

export function PanelLeft({ size = 16, ...props }: { size?: 14 | 16; [key: string]: unknown }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <rect width="18" height="18" x="3" y="3" rx="2" />
      <path d="M9 3v18" />
    </svg>
  )
}

export function PanelRight({ size = 16, ...props }: { size?: 14 | 16; [key: string]: unknown }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <rect width="18" height="18" x="3" y="3" rx="2" />
      <path d="M15 3v18" />
    </svg>
  )
}

export function IconPin({ size = 14, ...props }: { size?: 12 | 14 | 16; [key: string]: unknown }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <path d="M12 17v5" />
      <path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z" />
    </svg>
  )
}

export function IconEdit({ size = 14, ...props }: { size?: 14 | 16; [key: string]: unknown }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" />
      <path d="m15 5 4 4" />
    </svg>
  )
}

export function IconTrash({ size = 14, ...props }: { size?: 14 | 16; [key: string]: unknown }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <path d="M3 6h18" />
      <path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" />
      <path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" />
    </svg>
  )
}

export interface ChannelIconProps {
  id?: string
  provider?: string
  size?: number
  [key: string]: unknown
}

export type ChannelMarkKind = 'codex' | 'claude' | 'antigravity' | 'grok' | 'gemini'

const CHANNEL_ICON_URLS: Record<ChannelMarkKind, string> = {
  codex: openaiIconUrl,
  claude: claudeIconUrl,
  antigravity: antigravityIconUrl,
  grok: grokIconUrl,
  gemini: geminiIconUrl,
}

export function resolveChannelMarkKind(id?: string, provider?: string): ChannelMarkKind | null {
  const candidates = [provider, id]
    .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    .map((v) => v.trim().toLowerCase())

  for (const c of candidates) {
    if (c === 'codex' || c.startsWith('codex-') || c.startsWith('codex_') || c.endsWith(':codex')) return 'codex'
    if (
      c === 'claude' ||
      c === 'anthropic' ||
      c.startsWith('claude-') ||
      c.startsWith('claude_') ||
      c.startsWith('anthropic-') ||
      c.startsWith('anthropic_') ||
      c.endsWith(':claude') ||
      c.endsWith(':anthropic')
    ) {
      return 'claude'
    }
    if (c === 'antigravity' || c.startsWith('antigravity-') || c.startsWith('antigravity_') || c.endsWith(':antigravity')) {
      return 'antigravity'
    }
    if (
      c === 'grok' ||
      c === 'xai' ||
      c.startsWith('grok-') ||
      c.startsWith('grok_') ||
      c.startsWith('xai-') ||
      c.startsWith('xai_') ||
      c.endsWith(':grok') ||
      c.endsWith(':xai')
    ) {
      return 'grok'
    }
    if (c === 'gemini' || c.startsWith('gemini-') || c.startsWith('gemini_') || c.endsWith(':gemini')) {
      return 'gemini'
    }
  }
  return null
}

/** 渠道短名：codex -> Codex, claude -> Claude, antigravity -> Antigravity, grok -> Grok, gemini -> Gemini；未知渠道去掉末尾「 订阅」 */
export function channelShortName(channel: { id?: string; name?: string; provider?: string }): string {
  const kind = resolveChannelMarkKind(channel.id, channel.provider)
  if (kind === 'codex') return 'Codex'
  if (kind === 'claude') return 'Claude'
  if (kind === 'antigravity') return 'Antigravity'
  if (kind === 'grok') return 'Grok'
  if (kind === 'gemini') return 'Gemini'
  const raw = (channel.name ?? channel.id ?? '').trim()
  const stripped = raw.endsWith(' 订阅') ? raw.slice(0, -' 订阅'.length).trim() : raw
  return stripped || (channel.id?.trim() || '未知')
}

/** 按渠道 id / provider 渲染真实应用图标（<img>），未知渠道回退为首字母圆圈 */
export function ChannelIcon({ id, provider, size = 14, ...props }: ChannelIconProps) {
  const kind = resolveChannelMarkKind(id, provider)
  if (kind) {
    const { style, ...restProps } = props
    return (
      <img
        src={CHANNEL_ICON_URLS[kind]}
        width={size}
        height={size}
        alt=""
        aria-hidden="true"
        data-channel-icon={kind}
        style={{
          display: 'inline-block',
          flexShrink: 0,
          ...(typeof style === 'object' && style !== null ? (style as Record<string, unknown>) : {}),
        }}
        {...restProps}
      />
    )
  }

  const fallbackSource = (id ?? provider ?? '?').trim()
  const letter = (fallbackSource[0] ?? '?').toUpperCase()
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 14 14"
      fill="none"
      aria-hidden="true"
      data-channel-icon="fallback"
      {...props}
    >
      <circle cx="7" cy="7" r="6" stroke="currentColor" strokeWidth="1.2" />
      <text
        x="7"
        y="7"
        textAnchor="middle"
        dominantBaseline="central"
        fill="currentColor"
        fontSize="7.5"
        fontWeight="600"
        fontFamily="system-ui, sans-serif"
      >
        {letter}
      </text>
    </svg>
  )
}
