import type { ReactNode } from 'react'

export interface DataTableColumn<T> {
  key: string
  header: ReactNode
  render?: (row: T) => ReactNode
  align?: 'start' | 'center' | 'end'
  mono?: boolean
}

export interface DataTableProps<T> {
  columns: DataTableColumn<T>[]
  rows: T[]
  rowKey: (row: T) => string
  onRowClick?: (row: T) => void
  selectedKey?: string
  dense?: boolean
  /** 窄窗把表格改为卡片，默认开启 */
  stackOnNarrow?: boolean
  ariaLabel?: string
  className?: string
}

export function DataTable<T>({
  columns,
  rows,
  rowKey,
  onRowClick,
  selectedKey,
  dense = false,
  stackOnNarrow = true,
  ariaLabel,
  className,
}: DataTableProps<T>) {
  const tableClasses = [
    'cw-table',
    dense ? 'cw-table--dense' : '',
    stackOnNarrow ? 'cw-table--stack' : '',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <div className="cw-table-wrap">
      <table className={tableClasses} aria-label={ariaLabel}>
        <thead>
          <tr>
            {columns.map((column) => (
              <th
                key={column.key}
                scope="col"
                className={column.align === 'end' ? 'cw-table__cell--end' : column.align === 'center' ? 'cw-table__cell--center' : undefined}
              >
                {column.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const key = rowKey(row)
            const interactive = Boolean(onRowClick)
            return (
              <tr
                key={key}
                className={[
                  interactive ? 'cw-table__row--interactive' : '',
                  selectedKey === key ? 'cw-table__row--selected' : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
                onClick={interactive ? () => onRowClick?.(row) : undefined}
                tabIndex={interactive ? 0 : undefined}
                onKeyDown={
                  interactive
                    ? (event) => {
                        if (event.key === 'Enter' || event.key === ' ') {
                          event.preventDefault()
                          onRowClick?.(row)
                        }
                      }
                    : undefined
                }
              >
                {columns.map((column) => (
                  <td
                    key={column.key}
                    data-label={typeof column.header === 'string' ? column.header : column.key}
                    className={[
                      column.align === 'end' ? 'cw-table__cell--end' : '',
                      column.align === 'center' ? 'cw-table__cell--center' : '',
                      column.mono ? 'cw-table__cell--mono' : '',
                    ]
                      .filter(Boolean)
                      .join(' ')}
                  >
                    {column.render ? column.render(row) : String((row as Record<string, unknown>)[column.key] ?? '')}
                  </td>
                ))}
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}
