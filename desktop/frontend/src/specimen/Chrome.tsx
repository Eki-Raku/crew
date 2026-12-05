/** 样板页顶栏与脚栏组件(Chrome.tsx) — 新配色 */
import { IconArrowLeft, IconArrowRight, IconChevronDown, IconPanelLeft, IconPanelRight } from './icons'

export function TopBar() {
  return (
    <div
      className="sp-header-bar"
      style={{
        height: '44px',
        background: 'var(--cw-canvas)',
        borderBottom: '1px solid var(--cw-border)',
        display: 'flex',
        alignItems: 'center',
        padding: '0 8px',
        gap: '8px',
        color: 'var(--cw-text)',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: '2px' }}>
        <button className="sp-chrome-btn" aria-label="展开左栏 ⌘B">
          <IconPanelLeft size={16} />
        </button>
        <button className="sp-chrome-btn" aria-label="后退 ⌘[">
          <IconArrowLeft size={16} />
        </button>
        <button className="sp-chrome-btn" aria-label="前进 ⌘]" style={{ opacity: 0.45 }}>
          <IconArrowRight size={16} />
        </button>
        <button
          style={{
            all: 'unset',
            boxSizing: 'border-box',
            display: 'inline-flex',
            alignItems: 'center',
            gap: '4px',
            height: '28px',
            padding: '0 8px',
            borderRadius: '6px',
            fontSize: '13px',
            fontWeight: 600,
            cursor: 'pointer',
          }}
        >
          <span>示例项目</span>
          <IconChevronDown size={14} />
        </button>
      </div>

      <div style={{ flex: 1, display: 'flex', justifyContent: 'center' }}>
        <div className="sp-split-btn">
          <button className="sp-split-btn__main">
            <span className="sp-split-btn__verb">派发</span>
            <span className="sp-split-btn__title">「示例任务书 1」</span>
          </button>
          <button className="sp-split-btn__menu">
            <span style={{ color: 'var(--cw-text-3)' }}>待办</span>
            <span className="sp-split-btn__count">3</span>
            <IconChevronDown size={14} />
          </button>
        </div>
      </div>

      <div>
        <button className="sp-chrome-btn" aria-label="展开右栏 Inspector ⌘⌥B">
          <IconPanelRight size={16} />
        </button>
      </div>
    </div>
  )
}

export function FootBar() {
  return (
    <div
      className="sp-footer-bar"
      style={{
        height: '24px',
        background: 'var(--cw-canvas)',
        borderTop: '1px solid var(--cw-border)',
        display: 'flex',
        alignItems: 'center',
        padding: '0 8px',
        gap: '8px',
        fontSize: '11px',
      }}
    >
      <button className="sp-reading">
        <span>同步：示例</span>
      </button>
      <button className="sp-reading">
        <span>运行：示例</span>
      </button>
      <button className="sp-reading">
        <span className="sp-reading__dot" style={{ background: 'var(--cw-status-waiting)' }} />
        <span>额度：未知</span>
      </button>
    </div>
  )
}
