import type { ReactNode } from 'react'

export interface ScrollAreaProps {
  axis?: 'both' | 'x'
  children: ReactNode
  className?: string
}

export function ScrollArea({ axis = 'both', children, className }: ScrollAreaProps) {
  return (
    <div className={['cw-scroll', axis === 'x' ? 'cw-scroll--x' : '', className ?? ''].filter(Boolean).join(' ')}>
      {children}
    </div>
  )
}
