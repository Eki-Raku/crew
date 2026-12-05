/** SplitButton 组件（§6.6） */
import { type ReactNode } from 'react'
import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import { IconChevronDown } from './icons'
import './ui.css'

export interface SplitButtonMenuItem {
  id: string
  label: string
  disabled?: boolean
}

export interface SplitButtonProps {
  mainLabel: ReactNode
  mainDisabled?: boolean
  onMainClick: () => void
  menuLabel: string
  menuCount?: number
  menuItems: SplitButtonMenuItem[]
  onMenuItemSelect: (id: string) => void
}

export function SplitButton({
  mainLabel,
  mainDisabled,
  onMainClick,
  menuLabel,
  menuCount,
  menuItems,
  onMenuItemSelect,
}: SplitButtonProps) {
  return (
    <div className="ui-split-button">
      <button
        type="button"
        className="ui-split-button__main"
        disabled={mainDisabled}
        onClick={onMainClick}
      >
        {mainLabel}
      </button>
      <DropdownMenu.Root>
        <DropdownMenu.Trigger asChild>
          <button
            type="button"
            className="ui-split-button__menu"
            aria-haspopup="menu"
            disabled={menuItems.length === 0}
          >
            <span style={{ color: 'var(--cw-text-3)' }}>{menuLabel}</span>
            {menuCount !== undefined && (
              <span style={{ color: 'var(--cw-status-waiting)', fontVariantNumeric: 'tabular-nums' }}>
                {menuCount}
              </span>
            )}
            <IconChevronDown size={14} />
          </button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content className="ui-menu__content" sideOffset={4}>
            {menuItems.map((item) => (
              <DropdownMenu.Item
                key={item.id}
                className="ui-menu__item"
                disabled={item.disabled}
                onSelect={() => onMenuItemSelect(item.id)}
              >
                {item.label}
              </DropdownMenu.Item>
            ))}
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
    </div>
  )
}
