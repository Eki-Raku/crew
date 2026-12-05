/** Tabs 组件（§6.8） */
import { type ReactNode } from 'react'
import * as RadixTabs from '@radix-ui/react-tabs'
import './ui.css'

export interface Tab {
  value: string
  label: string
  content: ReactNode
}

export interface TabsProps {
  tabs: Tab[]
  defaultValue?: string
  onValueChange?: (value: string) => void
}

export function Tabs({ tabs, defaultValue, onValueChange }: TabsProps) {
  return (
    <RadixTabs.Root defaultValue={defaultValue || tabs[0]?.value} onValueChange={onValueChange}>
      <RadixTabs.List className="ui-tabs__list" aria-label="标签页">
        {tabs.map((tab) => (
          <RadixTabs.Trigger key={tab.value} value={tab.value} className="ui-tabs__trigger">
            {tab.label}
          </RadixTabs.Trigger>
        ))}
      </RadixTabs.List>
      {tabs.map((tab) => (
        <RadixTabs.Content key={tab.value} value={tab.value} className="ui-tabs__content">
          {tab.content}
        </RadixTabs.Content>
      ))}
    </RadixTabs.Root>
  )
}
