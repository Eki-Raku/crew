/** PathField 目录路径选择组合控件（§18.8） */
import { useState, type Ref } from 'react'
import { Button } from './Button'
import './ui.css'

export interface PathFieldProps {
  id?: string
  value: string
  onChange: (value: string) => void
  onBlur?: () => void
  onPickDirectory?: () => Promise<string | null>
  onPickError?: (error: unknown) => void
  pickLabel?: string
  placeholder?: string
  disabled?: boolean
  error?: boolean
  'aria-describedby'?: string
  'aria-invalid'?: boolean
  'aria-required'?: boolean
  ref?: Ref<HTMLInputElement>
}

export function PathField({
  id,
  value,
  onChange,
  onBlur,
  onPickDirectory,
  onPickError,
  pickLabel = '选择目录',
  placeholder,
  disabled = false,
  error = false,
  'aria-describedby': ariaDescribedby,
  'aria-invalid': ariaInvalid,
  'aria-required': ariaRequired,
  ref,
}: PathFieldProps) {
  const [picking, setPicking] = useState(false)

  const handlePick = async () => {
    if (!onPickDirectory || disabled || picking) return
    setPicking(true)
    try {
      const picked = await onPickDirectory()
      if (typeof picked === 'string' && picked.length > 0) {
        onChange(picked)
      }
    } catch (err) {
      if (onPickError) {
        onPickError(err)
      } else {
        throw err
      }
    } finally {
      setPicking(false)
    }
  }

  return (
    <div className="ui-path-field">
      <input
        ref={ref}
        id={id}
        type="text"
        className={`ui-text-input ui-path-field__input${error ? ' ui-text-input--error' : ''}`}
        value={value}
        placeholder={placeholder}
        disabled={disabled}
        aria-describedby={ariaDescribedby}
        aria-invalid={ariaInvalid ?? (error || undefined)}
        aria-required={ariaRequired}
        onChange={(e) => onChange(e.target.value)}
        onBlur={onBlur}
      />
      <Button
        type="button"
        variant="secondary"
        size="md"
        disabled={disabled || !onPickDirectory}
        loading={picking}
        onClick={() => void handlePick()}
      >
        {pickLabel}
      </Button>
    </div>
  )
}
