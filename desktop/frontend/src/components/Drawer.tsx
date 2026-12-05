import { useEffect, useId, useRef } from 'react'
import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { IconButton } from './IconButton'

export interface DrawerProps {
  open: boolean
  title: ReactNode
  description?: ReactNode
  onClose: () => void
  side?: 'right' | 'left'
  footer?: ReactNode
  children?: ReactNode
}

export function Drawer({ open, title, description, onClose, side = 'right', footer, children }: DrawerProps) {
  const base = useId()
  const panelRef = useRef<HTMLDivElement>(null)
  const titleId = `${base}-title`
  const descId = `${base}-desc`

  useEffect(() => {
    if (!open) return
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    panelRef.current?.focus()
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        onClose()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      document.body.style.overflow = prevOverflow
      previous?.focus()
    }
  }, [open, onClose])

  if (!open) return null

  return createPortal(
    <div
      className={['cw-overlay', 'cw-overlay--drawer', side === 'left' ? 'cw-overlay--drawer-left' : '']
        .filter(Boolean)
        .join(' ')}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div
        ref={panelRef}
        className="cw-drawer"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description ? descId : undefined}
        tabIndex={-1}
      >
        <header className="cw-drawer__header">
          <div>
            <div className="cw-drawer__title" id={titleId}>
              {title}
            </div>
            {description ? (
              <div className="cw-drawer__description" id={descId}>
                {description}
              </div>
            ) : null}
          </div>
          <IconButton label="关闭" icon="✕" size="sm" onClick={onClose} />
        </header>
        <div className="cw-drawer__body">{children}</div>
        {footer ? <footer className="cw-drawer__footer">{footer}</footer> : null}
      </div>
    </div>,
    document.body,
  )
}
