/** DataTable 组件：紧凑表格行（列定义、对齐、行点击、选中态、键盘可达）§0.6.0 */
import { ReactNode, useRef, useEffect, KeyboardEvent } from 'react'
import './ui.css'

export interface DataTableColumn<T> {
  /** 列标题（可选）*/
  header?: string
  /** 列内容渲染 */
  render: (item: T) => ReactNode
  /** 对齐方式 */
  align?: 'left' | 'right' | 'center'
  /** 列宽（CSS 值，例如 '120px' 或 '1fr'）*/
  width?: string
}

export interface DataTableProps<T> {
  /** 数据行 */
  items: T[]
  /** 列定义 */
  columns: DataTableColumn<T>[]
  /** 获取行唯一 ID */
  getRowId: (item: T) => string
  /** 当前选中行 ID */
  selectedId?: string
  /** 行点击回调 */
  onRowClick?: (item: T, id: string) => void
  /** 空状态文案（传入 null 可关闭空行）*/
  emptyText?: ReactNode
  /** 表格标签（无障碍）*/
  'aria-label'?: string
  /** 自定义类名 */
  className?: string
}

export function DataTable<T>({
  items,
  columns,
  getRowId,
  selectedId,
  onRowClick,
  emptyText = '暂无',
  'aria-label': ariaLabel,
  className,
}: DataTableProps<T>) {
  const tableRef = useRef<HTMLDivElement>(null)

  const classes = ['ui-data-table', className].filter(Boolean).join(' ')

  const gridTemplate = columns.map((col) => col.width || '1fr').join(' ')

  useEffect(() => {
    if (selectedId && tableRef.current) {
      const selectedRow = tableRef.current.querySelector(`[data-row-id="${selectedId}"]`)
      if (selectedRow && 'scrollIntoView' in selectedRow) {
        ;(selectedRow as HTMLElement).scrollIntoView({ block: 'nearest', behavior: 'smooth' })
      }
    }
  }, [selectedId])

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>, item: T, id: string) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      onRowClick?.(item, id)
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      const currentIndex = items.findIndex((it) => getRowId(it) === id)
      const nextIndex = e.key === 'ArrowDown' ? currentIndex + 1 : currentIndex - 1
      if (nextIndex >= 0 && nextIndex < items.length) {
        const nextId = getRowId(items[nextIndex])
        const nextRow = tableRef.current?.querySelector(`[data-row-id="${nextId}"]`) as HTMLElement
        nextRow?.focus()
      }
    }
  }

  return (
    <div ref={tableRef} className={classes} role="table" aria-label={ariaLabel}>
      {columns.some((c) => c.header) && (
        <div
          className="ui-data-table__header"
          role="row"
          style={{ gridTemplateColumns: gridTemplate }}
        >
          {columns.map((col, idx) => (
            <div
              key={idx}
              className="ui-data-table__header-cell"
              role="columnheader"
              style={{ textAlign: col.align || 'left' }}
            >
              {col.header}
            </div>
          ))}
        </div>
      )}
      <div className="ui-data-table__body" role="rowgroup">
        {items.length === 0 ? (
          emptyText !== null &&
          emptyText !== false && (
            <div className="ui-data-table__empty-row" role="row">
              <div className="ui-data-table__empty-cell" role="cell">
                {emptyText}
              </div>
            </div>
          )
        ) : (
          items.map((item) => {
          const id = getRowId(item)
          const isSelected = id === selectedId
          const rowClasses = [
            'ui-data-table__row',
            isSelected && 'ui-data-table__row--selected',
            onRowClick && 'ui-data-table__row--clickable',
          ]
            .filter(Boolean)
            .join(' ')

          return (
            <div
              key={id}
              data-row-id={id}
              className={rowClasses}
              role="row"
              tabIndex={0}
              style={{ gridTemplateColumns: gridTemplate }}
              onClick={() => onRowClick?.(item, id)}
              onKeyDown={(e) => handleKeyDown(e, item, id)}
            >
              {columns.map((col, idx) => (
                <div
                  key={idx}
                  className="ui-data-table__cell"
                  role="cell"
                  style={{ textAlign: col.align || 'left' }}
                >
                  {col.render(item)}
                </div>
              ))}
            </div>
          )
        })
        )}
      </div>
    </div>
  )
}
