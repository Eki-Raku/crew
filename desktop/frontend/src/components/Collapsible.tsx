import { useId, useState } from 'react'
import type { ReactNode } from 'react'

export interface CollapsibleProps {
  title: ReactNode
  subtitle?: ReactNode
  meta?: ReactNode
  defaultOpen?: boolean
  open?: boolean
  onOpenChange?: (open: boolean) => void
  children: ReactNode
  className?: string
}

/**
 * 可折叠面板：用于默认收起原始 .md 任务书、长段过程说明或历史派发上下文，
 * 避免长文挤压首屏主操作区。
 */
export function Collapsible({
  title,
  subtitle,
  meta,
  defaultOpen = false,
  open: controlledOpen,
  onOpenChange,
  children,
  className,
}: CollapsibleProps) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen)
  const contentId = useId()
  const isControlled = controlledOpen !== undefined
  const isOpen = isControlled ? controlledOpen : uncontrolledOpen

  const toggle = () => {
    const next = !isOpen
    if (!isControlled) setUncontrolledOpen(next)
    onOpenChange?.(next)
  }

  return (
    <div className={['cw-collapsible', isOpen ? 'cw-collapsible--open' : '', className ?? ''].filter(Boolean).join(' ')}>
      <button
        type="button"
        className="cw-collapsible__trigger"
        aria-expanded={isOpen}
        aria-controls={contentId}
        onClick={toggle}
      >
        <span className="cw-collapsible__chevron" aria-hidden="true">
          {isOpen ? '▾' : '▸'}
        </span>
        <span className="cw-collapsible__heading">
          <span className="cw-collapsible__title">{title}</span>
          {subtitle ? <span className="cw-collapsible__subtitle">{subtitle}</span> : null}
        </span>
        {meta ? <span className="cw-collapsible__meta">{meta}</span> : null}
      </button>
      {isOpen ? (
        <div id={contentId} className="cw-collapsible__body">
          {children}
        </div>
      ) : null}
    </div>
  )
}
