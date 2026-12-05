/** Popover 组件（§6.13） */
import { type ReactNode } from 'react'
import * as RadixPopover from '@radix-ui/react-popover'
import './ui.css'

export interface PopoverProps {
  trigger?: ReactNode
  anchor?: ReactNode
  children: ReactNode
  open?: boolean
  onOpenChange?: (open: boolean) => void
  onCloseAutoFocus?: (event: Event) => void
  className?: string
  align?: 'start' | 'center' | 'end'
  side?: 'top' | 'right' | 'bottom' | 'left'
  collisionPadding?: number
  'aria-label'?: string
}

export function Popover({
  trigger,
  anchor,
  children,
  open,
  onOpenChange,
  onCloseAutoFocus,
  className,
  align = 'center',
  side = 'bottom',
  collisionPadding = 12,
  'aria-label': ariaLabel,
}: PopoverProps) {
  const contentClass = ['ui-popover__content', className].filter(Boolean).join(' ')
  return (
    <RadixPopover.Root open={open} onOpenChange={onOpenChange}>
      {trigger && <RadixPopover.Trigger asChild>{trigger}</RadixPopover.Trigger>}
      {!trigger && anchor && <RadixPopover.Anchor asChild>{anchor}</RadixPopover.Anchor>}
      <RadixPopover.Portal>
        <RadixPopover.Content
          className={contentClass}
          sideOffset={4}
          align={align}
          side={side}
          collisionPadding={collisionPadding}
          onCloseAutoFocus={onCloseAutoFocus}
          aria-label={ariaLabel}
        >
          {children}
        </RadixPopover.Content>
      </RadixPopover.Portal>
    </RadixPopover.Root>
  )
}
