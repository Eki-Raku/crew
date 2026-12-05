/** Panel 组件：有边框的面板容器 + 头 + 体（§0.6.0）*/
import { ReactNode } from 'react'
import './ui.css'

export interface PanelProps {
  /** 面板标题 */
  title?: string
  /** 标题右侧内容（计数/查看全部链接等）*/
  headerAction?: ReactNode
  /** 面板主体内容 */
  children: ReactNode
  /** 自定义类名 */
  className?: string
}

export function Panel({ title, headerAction, children, className }: PanelProps) {
  const classes = ['ui-panel', className].filter(Boolean).join(' ')

  return (
    <div className={classes}>
      {title && (
        <div className="ui-panel__header">
          <h3 className="ui-panel__title">{title}</h3>
          {headerAction && <div className="ui-panel__action">{headerAction}</div>}
        </div>
      )}
      <div className="ui-panel__body">{children}</div>
    </div>
  )
}
