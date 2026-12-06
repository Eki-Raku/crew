/** Textarea 多行文本输入组件（§6.3 / §18.8） */
import { useCallback, useEffect, useRef, type KeyboardEvent, type Ref, type TextareaHTMLAttributes } from 'react'
import './ui.css'

export interface TextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  minRows?: number
  maxRows?: number
  error?: boolean
  onModEnter?: () => void
  ref?: Ref<HTMLTextAreaElement>
}

export function Textarea({
  minRows = 3,
  maxRows = 10,
  error = false,
  onModEnter,
  onKeyDown,
  onChange,
  value,
  className,
  ref,
  ...props
}: TextareaProps) {
  const innerRef = useRef<HTMLTextAreaElement | null>(null)

  const assignRef = useCallback(
    (node: HTMLTextAreaElement | null) => {
      innerRef.current = node
      if (typeof ref === 'function') {
        ref(node)
      } else if (ref && typeof ref === 'object') {
        (ref as { current: HTMLTextAreaElement | null }).current = node
      }
    },
    [ref],
  )

  const adjustHeight = useCallback(() => {
    const el = innerRef.current
    if (!el) return
    const computed = typeof window !== 'undefined' ? window.getComputedStyle(el) : null
    const lineHeight = computed ? parseFloat(computed.lineHeight) || 19.5 : 19.5
    const paddingTop = computed ? parseFloat(computed.paddingTop) || 8 : 8
    const paddingBottom = computed ? parseFloat(computed.paddingBottom) || 8 : 8
    const minHeight = minRows * lineHeight + paddingTop + paddingBottom
    const maxHeight = maxRows * lineHeight + paddingTop + paddingBottom

    el.style.height = 'auto'
    const nextHeight = Math.min(Math.max(el.scrollHeight, minHeight), maxHeight)
    el.style.height = `${nextHeight}px`
    el.style.overflowY = el.scrollHeight > maxHeight ? 'auto' : 'hidden'
  }, [minRows, maxRows])

  useEffect(() => {
    adjustHeight()
  }, [value, adjustHeight])

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault()
      if (onModEnter) {
        onModEnter()
      } else {
        e.currentTarget.form?.requestSubmit()
      }
      return
    }
    onKeyDown?.(e)
  }

  const classes = ['ui-textarea', error ? 'ui-textarea--error' : '', className]
    .filter(Boolean)
    .join(' ')

  return (
    <textarea
      ref={assignRef}
      rows={minRows}
      value={value}
      className={classes}
      aria-invalid={error || props['aria-invalid'] || undefined}
      onKeyDown={handleKeyDown}
      onChange={(e) => {
        onChange?.(e)
        adjustHeight()
      }}
      {...props}
    />
  )
}
