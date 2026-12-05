/** 分组列表辅助 — 给定分组键与渲染函数，输出带组头的列表；空组不显示 */
import type { ReactNode } from 'react'

export interface GroupedListGroup<T> {
  key: string
  label: string
  labelIcon?: ReactNode
  labelTitle?: string
  items: T[]
}

export interface GroupedListProps<T> {
  groups: GroupedListGroup<T>[]
  itemKey?: (item: T) => string
  renderItem: (item: T, index: number) => ReactNode
  emptyLabel?: string
  className?: string
}

export function GroupedList<T>({ groups, itemKey, renderItem, emptyLabel = '暂无数据', className }: GroupedListProps<T>) {
  const nonEmptyGroups = groups.filter((g) => g.items.length > 0)

  if (nonEmptyGroups.length === 0) {
    return <div className={`ui-grouped-list ui-grouped-list--empty ${className ?? ''}`.trim()}>{emptyLabel}</div>
  }

  return (
    <div className={`ui-grouped-list ${className ?? ''}`.trim()}>
      {nonEmptyGroups.map((group) => (
        <div key={group.key} className="ui-grouped-list__group">
          <div className="ui-grouped-list__group-header">
            <span className="ui-grouped-list__group-label" title={group.labelTitle}>
              {group.labelIcon}
              {group.label}
            </span>
            <span className="ui-grouped-list__group-count">{group.items.length}</span>
          </div>
          <div className="ui-grouped-list__group-items">
            {group.items.map((item, i) => (
              <div key={itemKey?.(item) ?? i} className="ui-grouped-list__item">
                {renderItem(item, i)}
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  )
}
