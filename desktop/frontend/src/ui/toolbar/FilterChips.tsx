/** 筛选芯片 — 可多选，如按模型 */
import type { ReactNode } from 'react'

export interface FilterChip {
  id: string
  label: string
  icon?: ReactNode
}

export interface FilterChipsProps {
  chips: FilterChip[]
  selected: Set<string>
  onChange: (selected: Set<string>) => void
  className?: string
}

export function FilterChips({ chips, selected, onChange, className }: FilterChipsProps) {
  const handleToggle = (id: string) => {
    const next = new Set(selected)
    if (next.has(id)) {
      next.delete(id)
    } else {
      next.add(id)
    }
    onChange(next)
  }

  return (
    <div className={`ui-filter-chips ${className ?? ''}`.trim()} role="group" aria-label="筛选">
      {chips.map((chip) => {
        const isSelected = selected.has(chip.id)
        return (
          <button
            key={chip.id}
            className={`ui-filter-chip ${isSelected ? 'ui-filter-chip--selected' : ''}`.trim()}
            onClick={() => handleToggle(chip.id)}
            aria-pressed={isSelected}
          >
            {chip.icon}
            <span className="ui-filter-chip__label">{chip.label}</span>
          </button>
        )
      })}
    </div>
  )
}
