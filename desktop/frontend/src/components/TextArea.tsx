import { forwardRef } from 'react'
import type { TextareaHTMLAttributes } from 'react'

export interface TextAreaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  invalid?: boolean
}

export const TextArea = forwardRef<HTMLTextAreaElement, TextAreaProps>(function TextArea(
  { invalid = false, className, rows = 4, ...rest },
  ref,
) {
  const classes = ['cw-textarea', invalid ? 'cw-textarea--invalid' : '', className ?? ''].filter(Boolean).join(' ')
  return <textarea {...rest} ref={ref} rows={rows} className={classes} aria-invalid={invalid || undefined} />
})
