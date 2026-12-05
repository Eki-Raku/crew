/** Readout 组件（§6.17，脚栏读数） */
import { type ReactNode } from 'react'
import { Popover } from './Popover'
import './ui.css'

export interface ReadoutProps {
  text: string
  icon?: ReactNode
  tone?: 'neutral' | 'warning' | 'danger'
  details?: ReactNode
}

export function Readout({ text, icon, tone = 'neutral', details }: ReadoutProps) {
  const className = [
    'ui-readout',
    tone === 'warning' ? 'ui-readout--warning' : '',
    tone === 'danger' ? 'ui-readout--danger' : '',
  ]
    .filter(Boolean)
    .join(' ')

  const inner = (
    <>
      {tone !== 'neutral' && !icon && <span className="ui-readout__dot" />}
      {icon}
      <span>{text}</span>
    </>
  )

  if (details) {
    return (
      <Popover
        trigger={
          <button type="button" className={className}>
            {inner}
          </button>
        }
      >
        {details}
      </Popover>
    )
  }

  return <span className={className}>{inner}</span>
}
