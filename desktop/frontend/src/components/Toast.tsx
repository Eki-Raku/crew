import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { IconButton } from './IconButton'

export type ToastTone = 'info' | 'success' | 'warning' | 'danger'

export interface ToastInput {
  tone?: ToastTone
  title: ReactNode
  description?: ReactNode
  /** 毫秒；0 表示不自动关闭 */
  duration?: number
}

interface ToastItem extends Required<Pick<ToastInput, 'tone'>> {
  id: number
  title: ReactNode
  description?: ReactNode
  duration: number
}

export interface ToastApi {
  push: (toast: ToastInput) => number
  dismiss: (id: number) => void
  clear: () => void
}

const ToastContext = createContext<ToastApi | null>(null)

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([])
  const nextId = useRef(1)
  const timers = useRef(new Map<number, ReturnType<typeof setTimeout>>())

  const dismiss = useCallback((id: number) => {
    const timer = timers.current.get(id)
    if (timer) {
      clearTimeout(timer)
      timers.current.delete(id)
    }
    setItems((current) => current.filter((item) => item.id !== id))
  }, [])

  const clear = useCallback(() => {
    timers.current.forEach((timer) => clearTimeout(timer))
    timers.current.clear()
    setItems([])
  }, [])

  const push = useCallback(
    (toast: ToastInput) => {
      const id = nextId.current++
      const item: ToastItem = {
        id,
        tone: toast.tone ?? 'info',
        title: toast.title,
        description: toast.description,
        duration: toast.duration ?? 4000,
      }
      setItems((current) => [...current, item])
      if (item.duration > 0) {
        timers.current.set(
          id,
          setTimeout(() => dismiss(id), item.duration),
        )
      }
      return id
    },
    [dismiss],
  )

  useEffect(() => {
    const map = timers.current
    return () => {
      map.forEach((timer) => clearTimeout(timer))
      map.clear()
    }
  }, [])

  const api = useMemo<ToastApi>(() => ({ push, dismiss, clear }), [push, dismiss, clear])

  return (
    <ToastContext.Provider value={api}>
      {children}
      {createPortal(
        <div className="cw-toasts" role="status" aria-live="polite">
          {items.map((item) => (
            <div key={item.id} className={`cw-toast cw-toast--${item.tone}`}>
              <div className="cw-toast__body">
                <div className="cw-toast__title">{item.title}</div>
                {item.description ? <div className="cw-toast__description">{item.description}</div> : null}
              </div>
              <IconButton label="关闭通知" icon="✕" size="sm" onClick={() => dismiss(item.id)} />
            </div>
          ))}
        </div>,
        document.body,
      )}
    </ToastContext.Provider>
  )
}

export function useToast(): ToastApi {
  const api = useContext(ToastContext)
  if (!api) throw new Error('useToast 必须在 <ToastProvider> 内使用')
  return api
}
