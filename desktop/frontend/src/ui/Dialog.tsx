/** Dialog 组件（§6.13） */
import { type ReactNode, type RefObject } from 'react'
import * as RadixDialog from '@radix-ui/react-dialog'
import './ui.css'

export interface DialogProps {
  open?: boolean
  onOpenChange?: (open: boolean) => void
  trigger?: ReactNode
  title: string
  description?: string
  stacked?: boolean
  initialFocusRef?: RefObject<HTMLElement | null>
  dismissDisabled?: boolean
  children: ReactNode
  footer?: ReactNode
}

export function Dialog({
  open,
  onOpenChange,
  trigger,
  title,
  description,
  stacked = false,
  initialFocusRef,
  dismissDisabled = false,
  children,
  footer,
}: DialogProps) {
  const overlayClass = stacked ? 'ui-dialog__overlay ui-dialog__overlay--stacked' : 'ui-dialog__overlay'
  const contentClass = stacked ? 'ui-dialog__content ui-dialog__content--stacked' : 'ui-dialog__content'

  return (
    <RadixDialog.Root
      open={open}
      onOpenChange={(next) => {
        if (dismissDisabled && !next) return
        onOpenChange?.(next)
      }}
    >
      {trigger && <RadixDialog.Trigger asChild>{trigger}</RadixDialog.Trigger>}
      <RadixDialog.Portal>
        <RadixDialog.Overlay className={overlayClass} />
        <RadixDialog.Content
          className={contentClass}
          onOpenAutoFocus={(e) => {
            if (initialFocusRef?.current) {
              e.preventDefault()
              initialFocusRef.current.focus()
            }
          }}
          onEscapeKeyDown={(e) => {
            if (dismissDisabled) e.preventDefault()
          }}
          onPointerDownOutside={(e) => {
            if (dismissDisabled) e.preventDefault()
          }}
          onInteractOutside={(e) => {
            if (dismissDisabled) e.preventDefault()
          }}
        >
          <RadixDialog.Title className="ui-dialog__title">{title}</RadixDialog.Title>
          {description && (
            <RadixDialog.Description className="ui-dialog__description">
              {description}
            </RadixDialog.Description>
          )}
          {children}
          {footer && <div className="ui-dialog__footer">{footer}</div>}
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  )
}
