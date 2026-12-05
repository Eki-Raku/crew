/** FactTable 组件（§6.20） */
import { type ReactNode } from 'react'
import './ui.css'

export interface FactTableRow {
  label: string
  value: ReactNode
}

export interface FactTableProps {
  facts: FactTableRow[]
}

export function FactTable({ facts }: FactTableProps) {
  // 最多 6 行
  const displayFacts = facts.slice(0, 6)

  return (
    <div className="ui-fact-table">
      {displayFacts.map((fact, index) => (
        <div key={index} style={{ display: 'contents' }}>
          <div className="ui-fact-table__label">{fact.label}</div>
          <div className="ui-fact-table__value">
            {fact.value === null || fact.value === undefined || fact.value === '' ? '未知' : fact.value}
          </div>
        </div>
      ))}
    </div>
  )
}
