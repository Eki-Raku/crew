import type { ReactNode } from 'react'

export interface ToolbarProps {
  left?: ReactNode
  right?: ReactNode
  children?: ReactNode
  className?: string
}

export function Toolbar({ left, right, children, className }: ToolbarProps) {
  return (
    <div className={['cw-toolbar', className ?? ''].filter(Boolean).join(' ')} role="toolbar">
      <div className="cw-toolbar__group">{left ?? children}</div>
      {right ? <div className="cw-toolbar__group">{right}</div> : null}
    </div>
  )
}
