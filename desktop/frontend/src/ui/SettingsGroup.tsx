/** SettingsGroup 与 SettingsRow 组件：设置页分组与行（左标签+可选帮助提示，右对齐控件/值）§0.6.0 */
import { ReactNode } from 'react'
import { IconHelpCircle } from './icons'
import './ui.css'

export interface SettingsGroupProps {
  /** 分组标题 */
  title?: string
  /** 分组标题行右侧操作 */
  headerAction?: ReactNode
  /** 分组内容（通常是多个 SettingsRow）*/
  children: ReactNode
  /** 自定义类名 */
  className?: string
}

export function SettingsGroup({ title, headerAction, children, className }: SettingsGroupProps) {
  const classes = ['ui-settings-group', className].filter(Boolean).join(' ')

  return (
    <div className={classes}>
      {headerAction ? (
        <div className="ui-settings-group__header">
          {title && <h3 className="ui-settings-group__title">{title}</h3>}
          <div className="ui-settings-group__action">{headerAction}</div>
        </div>
      ) : title ? (
        <h3 className="ui-settings-group__title">{title}</h3>
      ) : null}
      <div className="ui-settings-group__body">{children}</div>
    </div>
  )
}

export interface SettingsRowProps {
  /** 左侧标签 */
  label: string
  /** 可选帮助提示（悬浮显示）*/
  help?: string
  /** 右侧控件或值 */
  children: ReactNode
  /** 自定义类名 */
  className?: string
}

export function SettingsRow({ label, help, children, className }: SettingsRowProps) {
  const classes = ['ui-settings-row', className].filter(Boolean).join(' ')

  return (
    <div className={classes}>
      <div className="ui-settings-row__label">
        <span>{label}</span>
        {help && (
          <button
            type="button"
            className="ui-settings-row__help"
            title={help}
            aria-label={`帮助：${label}`}
          >
            <IconHelpCircle size={14} />
          </button>
        )}
      </div>
      <div className="ui-settings-row__control">{children}</div>
    </div>
  )
}
