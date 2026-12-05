/** 分段控件 — 2–4 项，高 26（§6.5） */

export interface SegmentedControlOption {
  value: string
  label: string
}

export interface SegmentedControlProps {
  value: string
  options: SegmentedControlOption[]
  onChange: (value: string) => void
  className?: string
}

export function SegmentedControl({ value, options, onChange, className }: SegmentedControlProps) {
  return (
    <div className={`ui-segmented-control ${className ?? ''}`.trim()} role="radiogroup">
      {options.map((opt) => {
        const isSelected = opt.value === value
        return (
          <button
            key={opt.value}
            className={`ui-segmented-control__option ${isSelected ? 'ui-segmented-control__option--selected' : ''}`.trim()}
            role="radio"
            aria-checked={isSelected}
            onClick={() => onChange(opt.value)}
            tabIndex={isSelected ? 0 : -1}
          >
            {opt.label}
          </button>
        )
      })}
    </div>
  )
}
