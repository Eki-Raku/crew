/** 元信息工具：用于拼接元信息并插入分隔符 */
import { Fragment, type ReactNode } from 'react'

export function joinMeta(items: ReactNode[]): ReactNode {
  const filtered = items.filter(Boolean)
  if (filtered.length === 0) return null

  return filtered.map((item, i) => (
    <Fragment key={i}>
      {i > 0 && <span className="cw-shell__meta-sep">·</span>}
      {item}
    </Fragment>
  ))
}
