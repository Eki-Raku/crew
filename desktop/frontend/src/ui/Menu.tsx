/** Menu 组件（Radix DropdownMenu 薄封装，§6.4） */
import { type ReactNode } from 'react'
import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import './ui.css'

export interface MenuItem {
  id: string
  label: ReactNode
  icon?: ReactNode
  danger?: boolean
  disabled?: boolean
  onSelect?: () => void
}

export interface MenuGroup {
  label?: string
  items: MenuItem[]
}

export interface MenuProps {
  trigger: ReactNode
  items?: MenuItem[]
  groups?: MenuGroup[]
  align?: 'start' | 'center' | 'end'
}

export function Menu({ trigger, items, groups, align }: MenuProps) {
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>{trigger}</DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className="ui-menu__content" sideOffset={4} align={align}>
          {items &&
            items.map((item) => (
              <DropdownMenu.Item
                key={item.id}
                className={item.danger ? 'ui-menu__item ui-menu__item--danger' : 'ui-menu__item'}
                disabled={item.disabled}
                onSelect={item.onSelect}
              >
                {item.icon && <span className="ui-menu__item-icon" aria-hidden="true">{item.icon}</span>}
                {item.label}
              </DropdownMenu.Item>
            ))}
          {groups &&
            groups.map((group, groupIndex) => (
              <div key={groupIndex}>
                {groupIndex > 0 && <DropdownMenu.Separator className="ui-menu__separator" />}
                {group.label && <DropdownMenu.Label className="ui-menu__label">{group.label}</DropdownMenu.Label>}
                {group.items.map((item) => (
                  <DropdownMenu.Item
                    key={item.id}
                    className={item.danger ? 'ui-menu__item ui-menu__item--danger' : 'ui-menu__item'}
                    disabled={item.disabled}
                    onSelect={item.onSelect}
                  >
                    {item.icon && <span className="ui-menu__item-icon" aria-hidden="true">{item.icon}</span>}
                    {item.label}
                  </DropdownMenu.Item>
                ))}
              </div>
            ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}
