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

  const content = (
    <button type="button" className={className}>
      {tone !== 'neutral' && !icon && <span className="ui-readout__dot" />}
      {icon}
      <span>{text}</span>
    </button>
  )

  if (details) {
    return <Popover trigger={content}>{details}</Popover>
  }

  return content
}
