import type { ReactNode } from 'react'

export interface CodeBlockProps {
  code: string
  /** 标题或文件名，例如任务书路径 */
  title?: ReactNode
  /** 语言标记，仅作展示 */
  language?: string
  /** 超出后滚动；不传则不限制 */
  maxHeight?: number | string
  /** 窄内容自动换行 */
  wrap?: boolean
  className?: string
}

export function CodeBlock({ code, title, language, maxHeight, wrap = false, className }: CodeBlockProps) {
  return (
    <div className={['cw-code', wrap ? 'cw-code--wrap' : '', className ?? ''].filter(Boolean).join(' ')}>
      {title || language ? (
        <div className="cw-code__header">
          <span className="cw-truncate">{title}</span>
          {language ? <span>{language}</span> : null}
        </div>
      ) : null}
      <pre className="cw-code__pre" style={maxHeight ? { maxHeight } : undefined} tabIndex={0}>
        <code>{code}</code>
      </pre>
    </div>
  )
}
