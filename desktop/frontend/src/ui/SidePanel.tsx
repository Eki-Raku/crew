/** SidePanel 右侧滑出表单抽屉（§18.8） */
import { createContext, useContext, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import * as RadixDialog from '@radix-ui/react-dialog'
import { Button } from './Button'
import { Dialog } from './Dialog'
import { IconButton } from './IconButton'
import { IconX } from './icons'
import './ui.css'

const SidePanelContext = createContext<{ requestClose: () => void } | null>(null)

export function useSidePanelClose() {
  return useContext(SidePanelContext)?.requestClose
}

export interface SidePanelProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  subtitle?: ReactNode
  size?: 'sm' | 'md'
  dirty?: boolean
  busy?: boolean
  dismissOnOutsideClick?: boolean
  closeLabel?: string
  initialFocusRef?: RefObject<HTMLElement | null>
  returnFocusRef?: RefObject<HTMLElement | null>
  footerStart?: ReactNode
  footer?: ReactNode
  children: ReactNode
}

export function SidePanel({
  open,
  onOpenChange,
  title,
  subtitle,
  size = 'sm',
  dirty = false,
  busy = false,
  dismissOnOutsideClick,
  closeLabel = '关闭面板',
  initialFocusRef,
  returnFocusRef,
  footerStart,
  footer,
  children,
}: SidePanelProps) {
  const [confirmDiscardOpen, setConfirmDiscardOpen] = useState(false)
  const keepEditingRef = useRef<HTMLButtonElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const previousFocusRef = useRef<HTMLElement | null>(null)

  const sizeClass = size === 'md' ? 'ui-side-panel__content--md' : 'ui-side-panel__content--sm'
  const panelWidth = size === 'md' ? '520px' : '440px'

  useEffect(() => {
    if (!open || typeof document === 'undefined') return
    const root = document.documentElement
    root.style.setProperty('--cw-sheet-offset', panelWidth)
    root.dataset.cwSheetOpen = 'true'
    return () => {
      root.style.removeProperty('--cw-sheet-offset')
      delete root.dataset.cwSheetOpen
    }
  }, [open, panelWidth])

  useEffect(() => {
    if (open) {
      if (!previousFocusRef.current && typeof document !== 'undefined') {
        const active = document.activeElement
        if (active instanceof HTMLElement && active !== document.body) {
          previousFocusRef.current = active
        }
      }
    } else {
      setConfirmDiscardOpen(false)
      const target = returnFocusRef?.current ?? previousFocusRef.current
      previousFocusRef.current = null
      if (target && target.isConnected) {
        queueMicrotask(() => target.focus())
      }
    }
  }, [open, returnFocusRef])

  const requestClose = () => {
    if (busy) return
    if (dirty) {
      setConfirmDiscardOpen(true)
      return
    }
    onOpenChange(false)
  }

  const handleRootOpenChange = (nextOpen: boolean) => {
    if (nextOpen) {
      onOpenChange(true)
      return
    }
    requestClose()
  }

  return (
    <SidePanelContext.Provider value={{ requestClose }}>
      <RadixDialog.Root open={open} onOpenChange={handleRootOpenChange}>
        <RadixDialog.Portal>
          <RadixDialog.Overlay className="ui-side-panel__overlay" />
          <RadixDialog.Content
            ref={contentRef}
            className={`ui-side-panel__content ${sizeClass}`}
            style={{ width: panelWidth }}
            aria-modal="true"
            onOpenAutoFocus={(e) => {
              if (initialFocusRef?.current) {
                e.preventDefault()
                const el = initialFocusRef.current
                el.focus()
                if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
                  const len = el.value.length
                  try {
                    el.setSelectionRange(len, len)
                  } catch {
                    // ignore non-selectable input types
                  }
                }
              }
            }}
            onEscapeKeyDown={(e) => {
              if (e.defaultPrevented) return
              if ((e as unknown as { isComposing?: boolean }).isComposing) {
                e.preventDefault()
                return
              }
              if (busy) {
                e.preventDefault()
                return
              }
              if (dirty) {
                e.preventDefault()
                setConfirmDiscardOpen(true)
              }
            }}
            onPointerDownOutside={(e) => {
              if (busy) {
                e.preventDefault()
                return
              }
              if (dirty) {
                e.preventDefault()
                setConfirmDiscardOpen(true)
                return
              }
              if (dismissOnOutsideClick === false) {
                e.preventDefault()
              }
            }}
            onInteractOutside={(e) => {
              if (busy) {
                e.preventDefault()
                return
              }
              if (dirty) {
                e.preventDefault()
                setConfirmDiscardOpen(true)
                return
              }
              if (dismissOnOutsideClick === false) {
                e.preventDefault()
              }
            }}
          >
            <header className="ui-side-panel__header">
              <div className="ui-side-panel__titles">
                <RadixDialog.Title className="ui-side-panel__title">{title}</RadixDialog.Title>
                {subtitle ? (
                  <RadixDialog.Description className="ui-side-panel__subtitle">
                    {subtitle}
                  </RadixDialog.Description>
                ) : (
                  <RadixDialog.Description className="ui-sr-only">
                    {title}
                  </RadixDialog.Description>
                )}
              </div>
              <IconButton
                icon={<IconX size={16} />}
                label={closeLabel}
                size="md"
                disabled={busy}
                onClick={requestClose}
              />
            </header>

            <div className="ui-side-panel__body">{children}</div>

            {(footerStart || footer) && (
              <footer className="ui-side-panel__footer">
                <div className="ui-side-panel__footer-start">{footerStart}</div>
                <div className="ui-side-panel__footer-end">{footer}</div>
              </footer>
            )}
          </RadixDialog.Content>
        </RadixDialog.Portal>
      </RadixDialog.Root>

      <Dialog
        open={confirmDiscardOpen}
        onOpenChange={setConfirmDiscardOpen}
        stacked
        initialFocusRef={keepEditingRef}
        title="放弃未保存的改动"
        footer={
          <>
            <Button
              ref={keepEditingRef}
              variant="secondary"
              onClick={() => setConfirmDiscardOpen(false)}
            >
              继续编辑
            </Button>
            <Button
              variant="danger"
              onClick={() => {
                setConfirmDiscardOpen(false)
                onOpenChange(false)
              }}
            >
              放弃改动
            </Button>
          </>
        }
      >
        <p className="ui-dialog__body-text">
          当前表单有尚未保存的修改，关闭后这些内容将丢失。
        </p>
      </Dialog>
    </SidePanelContext.Provider>
  )
}
