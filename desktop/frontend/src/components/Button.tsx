import { forwardRef } from 'react'
import type { ButtonHTMLAttributes, ReactNode } from 'react'
import { Spinner } from './Spinner'

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger'
export type ButtonSize = 'sm' | 'md' | 'lg'

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant
  size?: ButtonSize
  /** 加载中：禁用点击并显示旋转指示 */
  loading?: boolean
  /** 占满父容器宽度 */
  block?: boolean
  /** 图标插槽，位于文字前 */
  icon?: ReactNode
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'secondary', size = 'md', loading = false, block = false, icon, children, className, disabled, type = 'button', ...rest },
  ref,
) {
  const classes = [
    'cw-btn',
    `cw-btn--${variant}`,
    size !== 'md' ? `cw-btn--${size}` : '',
    block ? 'cw-btn--block' : '',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <button
      {...rest}
      ref={ref}
      type={type}
      className={classes}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
    >
      {loading ? (
        <span className="cw-btn__icon" aria-hidden="true">
          <Spinner size="sm" />
        </span>
      ) : icon ? (
        <span className="cw-btn__icon" aria-hidden="true">
          {icon}
        </span>
      ) : null}
      {children ? <span className="cw-btn__label">{children}</span> : null}
    </button>
  )
})
