/** Toast 轻提示组件（§6.14 / §18.8） */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { IconAlertCircle, IconCheck, IconCircle } from './icons'
import './ui.css'

export interface ToastItem {
  id: string
  message: string
  tone?: 'neutral' | 'done' | 'failed'
  durationMs?: number
}

export interface ToastContextValue {
  toast: (input: Omit<ToastItem, 'id'> | string) => string
  dismissToast: (id: string) => void
}

const ToastContext = createContext<ToastContextValue>({
  toast: () => '',
  dismissToast: () => {},
})

export function useToast(): ToastContextValue {
  return useContext(ToastContext)
}

function ToastCard({
  item,
  onDismiss,
}: {
  item: ToastItem
  onDismiss: (id: string) => void
}) {
  const duration = item.durationMs ?? 4000
  const remainingRef = useRef(duration)
  const startedAtRef = useRef<number>(Date.now())
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [paused, setPaused] = useState(false)

  useEffect(() => {
    if (paused) return
    startedAtRef.current = Date.now()
    timerRef.current = setTimeout(() => {
      onDismiss(item.id)
    }, remainingRef.current)
    return () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current)
        timerRef.current = null
      }
    }
  }, [item.id, paused, onDismiss])

  const handleMouseEnter = () => {
    if (timerRef.current) {
      clearTimeout(timerRef.current)
      timerRef.current = null
    }
    const elapsed = Date.now() - startedAtRef.current
    remainingRef.current = Math.max(0, remainingRef.current - elapsed)
    setPaused(true)
  }

  const handleMouseLeave = () => {
    setPaused(false)
  }

  const tone = item.tone ?? 'neutral'
  const icon =
    tone === 'done' ? (
      <IconCheck size={14} className="ui-toast__icon ui-toast__icon--done" />
    ) : tone === 'failed' ? (
      <IconAlertCircle size={14} className="ui-toast__icon ui-toast__icon--failed" />
    ) : (
      <IconCircle size={14} className="ui-toast__icon ui-toast__icon--neutral" />
    )

  return (
    <div
      className="ui-toast"
      role="status"
      aria-live="polite"
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
    >
      <span className="ui-toast__icon-wrap" aria-hidden="true">
        {icon}
      </span>
      <span className="ui-toast__message">{item.message}</span>
    </div>
  )
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([])
  const seqRef = useRef(0)

  const dismissToast = useCallback((id: string) => {
    setItems((prev) => prev.filter((item) => item.id !== id))
  }, [])

  const toast = useCallback((input: Omit<ToastItem, 'id'> | string) => {
    const id = `toast-${++seqRef.current}`
    const next: ToastItem =
      typeof input === 'string' ? { id, message: input, tone: 'neutral' } : { id, ...input }
    setItems((prev) => [...prev, next].slice(-3))
    return id
  }, [])

  return (
    <ToastContext.Provider value={{ toast, dismissToast }}>
      {children}
      {items.length > 0 && (
        <div className="ui-toast-viewport" aria-label="通知">
          {items.map((item) => (
            <ToastCard key={item.id} item={item} onDismiss={dismissToast} />
          ))}
        </div>
      )}
    </ToastContext.Provider>
  )
}
