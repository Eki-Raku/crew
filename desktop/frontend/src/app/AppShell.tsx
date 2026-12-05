import {
  createContext,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import type { ReactNode } from 'react'
import {
  Badge,
  Button,
  CloseIcon,
  Drawer,
  IconButton,
  MoonIcon,
  NavCaseIcon,
  NavDeliveryIcon,
  NavGridIcon,
  NavLayoutIcon,
  NavTeamIcon,
  SidebarRightIcon,
  SunIcon,
} from '../components'
import type { BridgeMode } from './bridge'
import { useTheme } from './theme'
import type { HeaderJump, StatusReading, WorkMode } from './workspace/types'
import './workspace/workspace.css'

export interface NavItem {
  key: string
  label: string
  icon?: ReactNode
  badge?: ReactNode
  disabled?: boolean
}

/** 业务页可通过具名导出 shell 或调用 useShellSlot 覆盖骨架配置；未提供时使用默认值。 */
export interface ShellConfig {
  title?: string
  subtitle?: string
  nav?: NavItem[]
  activeKey?: string
  onNavigate?: (key: string) => void
  actions?: ReactNode
  aside?: ReactNode
  asideTitle?: string
  /** 宽屏下右栏默认是否展开，默认 true */
  asideDefaultOpen?: boolean
  banner?: ReactNode
  /** 三稿：当前工作模式，写入 .cw-app[data-mode]，中栏滚动交给 Workspace */
  workMode?: WorkMode
  /** 三稿：右栏标题旁显示当前选中对象，如「成员 · 隐私审查乙」 */
  asideContext?: string
  /** 三稿：选中对象 ID；变化时窄屏自动打开抽屉、宽屏被收起时自动展开 */
  asideRevealKey?: string
  /** 三稿：点击顶栏项目名（切换项目），替代顶栏「切换 / 新建项目」按钮 */
  onTitleClick?: () => void
  /** 三稿细则：顶栏待办跳转（count 为 0 不渲染），只做导航 */
  jumps?: HeaderJump[]
  /** 三稿细则：底部状态栏只读读数；无数据项由调用方省略，全空不渲染 */
  statusbar?: StatusReading[]
}

export interface AppShellProps {
  config?: ShellConfig
  /** 桥接模式：非 desktop 时明确提示，避免把浏览器环境当成真实宿主 */
  mode?: BridgeMode
  children: ReactNode
}

interface ShellSlotStore {
  getSnapshot: () => ShellConfig | null
  subscribe: (listener: () => void) => () => void
  setSlot: (ownerId: string, config: ShellConfig | null) => void
  clearSlot: (ownerId: string) => void
}

function createShellSlotStore(): ShellSlotStore {
  let currentOwner: string | null = null
  let currentSlot: ShellConfig | null = null
  const listeners = new Set<() => void>()

  const notify = () => {
    for (const listener of listeners) listener()
  }

  return {
    getSnapshot: () => currentSlot,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    setSlot: (ownerId, config) => {
      if (!config) {
        if (currentOwner !== ownerId) return
        currentOwner = null
        currentSlot = null
        notify()
        return
      }
      currentOwner = ownerId
      currentSlot = config
      notify()
    },
    clearSlot: (ownerId) => {
      if (currentOwner !== ownerId) return
      currentOwner = null
      currentSlot = null
      notify()
    },
  }
}

const ShellSlotContext = createContext<ShellSlotStore | null>(null)

export function ShellSlotProvider({ children }: { children: ReactNode }) {
  const storeRef = useRef<ShellSlotStore | null>(null)
  if (!storeRef.current) {
    storeRef.current = createShellSlotStore()
  }
  return <ShellSlotContext.Provider value={storeRef.current}>{children}</ShellSlotContext.Provider>
}

/** 判断当前是否处于 ShellSlotProvider 内（便于业务页在独立单测时决定是否渲染内联兜底）。 */
export function useShellSlotAvailable(): boolean {
  return useContext(ShellSlotContext) !== null
}

/**
 * 业务页动态同步导航、顶栏操作与右栏内容到外层 AppShell。
 * 使用外部 store 订阅机制，只刷新 AppShell 壳体本身，不会引发业务子树重渲染循环；
 * 组件卸载时自动清理本实例注册的槽位。
 */
export function useShellSlot(config: ShellConfig | null): void {
  const store = useContext(ShellSlotContext)
  const ownerId = useId()

  useLayoutEffect(() => {
    if (!store) return
    store.setSlot(ownerId, config)
  })

  useEffect(() => {
    if (!store) return
    return () => {
      store.clearSlot(ownerId)
    }
  }, [store, ownerId])
}

function useCompactAsideViewport(): boolean {
  const [compact, setCompact] = useState(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
    return window.matchMedia('(max-width: 960px)').matches
  })

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
    const mq = window.matchMedia('(max-width: 960px)')
    const onChange = (event: MediaQueryListEvent) => setCompact(event.matches)
    setCompact(mq.matches)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])

  return compact
}

const MODE_LABEL: Record<BridgeMode, string> = {
  desktop: '桌面宿主',
  browser: '浏览器预览',
}

function defaultNavIcon(key: string): ReactNode {
  const k = key.toLowerCase()
  if (k === 'team' || k === 'org' || k.includes('team') || k.includes('org')) return <NavTeamIcon size={16} />
  if (k === 'case' || k === 'chat' || k.includes('case') || k.includes('brief')) return <NavCaseIcon size={16} />
  if (k === 'delivery' || k === 'tasks' || k.includes('deliver') || k.includes('task')) return <NavDeliveryIcon size={16} />
  if (k === 'layout' || k.includes('layout')) return <NavLayoutIcon size={16} />
  return <NavGridIcon size={16} />
}

/** 顶栏长路径上下文自动收敛，保留最后两段目录名，完整路径放 title 供悬停查看。 */
function formatHeaderContext(subtitle?: string): { display: string; full?: string } | null {
  if (!subtitle) return null
  const trimmed = subtitle.trim()
  if (!trimmed) return null
  if (trimmed.includes('/') && trimmed.length > 28) {
    const parts = trimmed.split('/').filter(Boolean)
    if (parts.length >= 2) {
      return { display: `…/${parts.slice(-2).join('/')}`, full: trimmed }
    }
  }
  return { display: trimmed, full: trimmed }
}

function mergeShellConfig(base?: ShellConfig, dynamic?: ShellConfig | null): ShellConfig {
  if (!dynamic) return base ?? {}
  return {
    title: dynamic.title ?? base?.title,
    subtitle: dynamic.subtitle ?? base?.subtitle,
    nav: dynamic.nav ?? base?.nav,
    activeKey: dynamic.activeKey ?? base?.activeKey,
    onNavigate: dynamic.onNavigate ?? base?.onNavigate,
    actions: dynamic.actions ?? base?.actions,
    aside: dynamic.aside !== undefined ? dynamic.aside : base?.aside,
    asideTitle: dynamic.asideTitle ?? base?.asideTitle,
    asideDefaultOpen: dynamic.asideDefaultOpen ?? base?.asideDefaultOpen,
    banner: dynamic.banner !== undefined ? dynamic.banner : base?.banner,
    workMode: dynamic.workMode ?? base?.workMode,
    asideContext: dynamic.asideContext ?? base?.asideContext,
    asideRevealKey: dynamic.asideRevealKey ?? base?.asideRevealKey,
    onTitleClick: dynamic.onTitleClick ?? base?.onTitleClick,
    jumps: dynamic.jumps ?? base?.jumps,
    statusbar: dynamic.statusbar ?? base?.statusbar,
  }
}

const JUMP_TONE_CLASS: Record<string, string> = {
  danger: 'cw-jump--danger',
  warning: 'cw-jump--warning',
  accent: 'cw-jump--accent',
  info: 'cw-jump--accent',
  success: 'cw-jump--success',
}

/** 顶栏待办跳转：只渲染 count > 0 的项；全空不渲染。 */
function HeaderJumps({ jumps }: { jumps?: HeaderJump[] }) {
  const shown = (jumps ?? []).filter((j) => j.count > 0)
  if (shown.length === 0) return null
  return (
    <nav className="cw-jumps" aria-label="待办跳转">
      {shown.map((j) => (
        <button
          key={j.id}
          type="button"
          className={['cw-jump', j.tone ? (JUMP_TONE_CLASS[j.tone] ?? '') : ''].filter(Boolean).join(' ')}
          title={j.title ? `${j.label} ${j.count} · ${j.title}` : `${j.label} ${j.count}`}
          aria-label={`${j.label} ${j.count}${j.title ? `，${j.title}` : ''}`}
          onClick={j.onSelect}
        >
          <span className="cw-jump__label">{j.label}</span>
          <span className="cw-jump__count">{j.count}</span>
        </button>
      ))}
    </nav>
  )
}

/** 底部状态栏：只读读数，不可点击；无项不渲染。 */
function StatusBar({ items }: { items?: StatusReading[] }) {
  if (!items || items.length === 0) return null
  return (
    <footer className="cw-statusbar" aria-label="状态读数">
      {items.map((r) => (
        <span
          key={r.id}
          className={['cw-statusbar__item', r.tone ? `cw-statusbar__item--${r.tone}` : ''].filter(Boolean).join(' ')}
          title={r.title}
        >
          <span className="cw-statusbar__label">{r.label}</span>
          <span className="cw-statusbar__value">{r.value}</span>
        </span>
      ))}
    </footer>
  )
}

export function AppShell({ config, mode = 'browser', children }: AppShellProps) {
  const store = useContext(ShellSlotContext)
  const dynamicSlot = useSyncExternalStore(
    store ? store.subscribe : noopSubscribe,
    store ? store.getSnapshot : emptySnapshot,
    emptySnapshot,
  )
  const merged = mergeShellConfig(config, dynamicSlot)
  const [theme, setTheme] = useTheme()
  const compactAside = useCompactAsideViewport()
  const [wideAsideOverride, setWideAsideOverride] = useState<boolean | null>(null)
  const [drawerAsideOpen, setDrawerAsideOpen] = useState(false)
  const mainContentRef = useRef<HTMLDivElement | null>(null)
  const asideBodyRef = useRef<HTMLDivElement | null>(null)
  const prevActiveKeyRef = useRef<string | undefined>(merged.activeKey)

  useEffect(() => {
    if (prevActiveKeyRef.current === merged.activeKey) return
    prevActiveKeyRef.current = merged.activeKey
    if (mainContentRef.current) {
      mainContentRef.current.scrollTop = 0
    }
    if (asideBodyRef.current) {
      asideBodyRef.current.scrollTop = 0
    }
  }, [merged.activeKey])

  // 选中对象变化：窄屏打开抽屉，宽屏若被用户收起则展开，保证「点对象 → 右栏立即可见」
  const prevRevealKeyRef = useRef<string | undefined>(merged.asideRevealKey)
  useEffect(() => {
    const key = merged.asideRevealKey
    if (prevRevealKeyRef.current === key) return
    prevRevealKeyRef.current = key
    if (!key) return
    if (compactAside) setDrawerAsideOpen(true)
    else setWideAsideOverride((prev) => (prev === false ? true : prev))
  }, [merged.asideRevealKey, compactAside])

  const nav = merged.nav ?? []
  const hasAside = Boolean(merged.aside)
  const asideTitle = merged.asideTitle ?? '上下文与信息'
  const wideAsideOpen = wideAsideOverride ?? (merged.asideDefaultOpen ?? true)
  const isAsideVisible = compactAside ? drawerAsideOpen : wideAsideOpen
  const headerContext = formatHeaderContext(merged.subtitle)

  const toggleAside = () => {
    if (compactAside) {
      setDrawerAsideOpen((prev) => !prev)
    } else {
      setWideAsideOverride(!wideAsideOpen)
    }
  }

  return (
    <div className="cw-app" data-mode={merged.workMode}>
      <header className="cw-titlebar">
        <div className="cw-titlebar__brand">
          <span className="cw-titlebar__mark" aria-hidden="true">
            C
          </span>
          {merged.onTitleClick ? (
            <div className="cw-titlebar__title">
              <h1 className="cw-titlebar__name cw-truncate">
                <button
                  type="button"
                  className="cw-titlebar__switch"
                  aria-haspopup="dialog"
                  title={headerContext?.full ? `切换项目 · ${headerContext.full}` : '切换项目'}
                  onClick={merged.onTitleClick}
                >
                  <span className="cw-truncate">{merged.title ?? 'Crew 工作台'}</span>
                  <span className="cw-titlebar__caret" aria-hidden="true">
                    ▾
                  </span>
                </button>
              </h1>
              {headerContext ? (
                <span className="cw-titlebar__sub cw-truncate" title={headerContext.full}>
                  {headerContext.display}
                </span>
              ) : null}
            </div>
          ) : (
            <div className="cw-titlebar__title">
              <h1 className="cw-titlebar__name cw-truncate">{merged.title ?? 'Crew 工作台'}</h1>
              {headerContext ? (
                <span className="cw-titlebar__sub cw-truncate" title={headerContext.full}>
                  {headerContext.display}
                </span>
              ) : null}
            </div>
          )}
        </div>
        <HeaderJumps jumps={merged.jumps} />
        <div className="cw-titlebar__spacer" />
        <div className="cw-titlebar__actions">
          {mode !== 'desktop' ? (
            <Badge tone="warning" dot>
              {MODE_LABEL[mode]}
            </Badge>
          ) : null}
          {merged.actions}
          {hasAside ? (
            <Button
              size="sm"
              variant={isAsideVisible ? 'secondary' : 'ghost'}
              icon={<SidebarRightIcon size={15} />}
              aria-expanded={isAsideVisible}
              aria-label={isAsideVisible ? `收起${asideTitle}` : `打开${asideTitle}`}
              onClick={toggleAside}
            >
              {isAsideVisible ? '收起右栏' : '打开右栏'}
            </Button>
          ) : null}
          <IconButton
            label={theme === 'dark' ? '切换到浅色' : '切换到深色'}
            icon={theme === 'dark' ? <SunIcon size={16} /> : <MoonIcon size={16} />}
            onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
          />
        </div>
      </header>
      <div className="cw-body">
        {nav.length > 0 ? (
          <nav className="cw-nav" aria-label="主导航">
            <div className="cw-nav__section-label" aria-hidden="true">
              工作区
            </div>
            {nav.map((item) => {
              const iconNode = item.icon ?? defaultNavIcon(item.key)
              return (
                <button
                  key={item.key}
                  type="button"
                  className="cw-nav__item"
                  aria-current={item.key === merged.activeKey ? 'page' : undefined}
                  disabled={item.disabled}
                  onClick={() => merged.onNavigate?.(item.key)}
                  title={item.label}
                >
                  <span className="cw-nav__icon" aria-hidden="true">
                    {iconNode}
                  </span>
                  <span className="cw-nav__label cw-truncate">{item.label}</span>
                  {item.badge ? <span className="cw-nav__badge">{item.badge}</span> : null}
                </button>
              )
            })}
          </nav>
        ) : null}
        <main className="cw-main">
          {merged.banner ? <div className="cw-main__banner">{merged.banner}</div> : null}
          <div className="cw-main__content" ref={mainContentRef}>
            {children}
          </div>
        </main>
        {hasAside && !compactAside && wideAsideOpen ? (
          <aside className="cw-aside" aria-label={asideTitle}>
            <div className="cw-aside__header">
              <span className="cw-aside__title cw-truncate">{asideTitle}</span>
              {merged.asideContext ? (
                <span className="cw-aside__context cw-truncate">{merged.asideContext}</span>
              ) : null}
              <IconButton
                size="sm"
                label={`收起${asideTitle}`}
                icon={<CloseIcon size={14} />}
                onClick={() => setWideAsideOverride(false)}
              />
            </div>
            <div className="cw-aside__body" ref={asideBodyRef}>
              {merged.aside}
            </div>
          </aside>
        ) : null}
      </div>
      <StatusBar items={merged.statusbar} />
      {hasAside && compactAside ? (
        <Drawer
          open={drawerAsideOpen}
          onClose={() => setDrawerAsideOpen(false)}
          title={merged.asideContext ? `${asideTitle} · ${merged.asideContext}` : asideTitle}
          side="right"
        >
          <div className="cw-stack cw-stack--loose">{merged.aside}</div>
        </Drawer>
      ) : null}
    </div>
  )
}

function noopSubscribe(): () => void {
  return () => {}
}

function emptySnapshot(): ShellConfig | null {
  return null
}
