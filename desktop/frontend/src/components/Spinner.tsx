export interface SpinnerProps {
  size?: 'sm' | 'md' | 'lg'
  /** 屏幕阅读器提示；为空时不加标签 */
  label?: string
  className?: string
}

export function Spinner({ size = 'md', label, className }: SpinnerProps) {
  const classes = ['cw-spinner', size !== 'md' ? `cw-spinner--${size}` : '', className ?? '']
    .filter(Boolean)
    .join(' ')
  return <span className={classes} role={label ? 'status' : undefined} aria-label={label} aria-hidden={label ? undefined : true} />
}
