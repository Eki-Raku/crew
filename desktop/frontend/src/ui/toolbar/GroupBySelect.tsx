/** 分组选择器 — 由调用方给选项（如 不分组 / 按项目 / 按渠道 / 按角色） */
import { useState } from 'react'
import { Menu } from '../Menu'
import type { MenuItem } from '../Menu'

export interface GroupByOption {
  value: string
  label: string
}

export interface GroupBySelectProps {
  value: string
  options: GroupByOption[]
  onChange: (value: string) => void
  className?: string
}

export function GroupBySelect({ value, options, onChange, className }: GroupBySelectProps) {
  const [open, setOpen] = useState(false)

  const selectedOption = options.find((opt) => opt.value === value)
  const menuItems: MenuItem[] = options.map((opt) => ({
    id: opt.value,
    label: opt.label,
    disabled: opt.value === value,
    onSelect: () => {
      onChange(opt.value)
      setOpen(false)
    },
  }))

  return (
    <div className={`ui-group-by-select ${className ?? ''}`.trim()}>
      <Menu
        trigger={
          <button
            className="ui-group-by-select__trigger"
            aria-haspopup="listbox"
            aria-expanded={open}
          >
            <span className="ui-group-by-select__label">分组：{selectedOption?.label ?? '不分组'}</span>
            <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
              <path d="M3 4.5L6 7.5L9 4.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        }
        items={menuItems}
      />
    </div>
  )
}
