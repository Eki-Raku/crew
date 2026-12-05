/** IconButton 组件（§6.2） */
import { type ReactNode } from 'react'
import * as Tooltip from '@radix-ui/react-tooltip'
import './ui.css'

export interface IconButtonProps {
  label: string
  shortcut?: string
  pressed?: boolean
  disabled?: boolean
  size?: 'md' | 'sm'
  icon: ReactNode
  onClick?: () => void
}

export function IconButton({
  label,
  shortcut,
  pressed,
  disabled,
  size = 'md',
  icon,
  onClick,
}: IconButtonProps) {
  const className = [
    'ui-icon-button',
    size === 'sm' ? 'ui-icon-button--sm' : '',
  ]
    .filter(Boolean)
    .join(' ')

  const tooltipContent = shortcut ? `${label} ${shortcut}` : label

  return (
    <Tooltip.Root delayDuration={600}>
      <Tooltip.Trigger asChild>
        <button
          type="button"
          className={className}
          aria-label={label}
          aria-pressed={pressed}
          disabled={disabled}
          onClick={onClick}
        >
          {icon}
        </button>
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content className="ui-tooltip__content" sideOffset={4}>
          {tooltipContent}
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  )
}
