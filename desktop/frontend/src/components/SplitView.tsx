import type { CSSProperties, ReactNode } from 'react'

export interface SplitViewProps {
  /** 左侧列表区 */
  list: ReactNode
  /** 右侧详情区 */
  children: ReactNode
  /** 列表区宽度，窄窗自动改为上下布局 */
  listWidth?: number | string
  className?: string
  style?: CSSProperties
}

export function SplitView({ list, children, listWidth = 320, className, style }: SplitViewProps) {
  return (
    <div
      className={['cw-split', className ?? ''].filter(Boolean).join(' ')}
      style={{ ['--cw-split-list' as string]: typeof listWidth === 'number' ? `${listWidth}px` : listWidth, ...style }}
    >
      <div className="cw-split__list">{list}</div>
      <div className="cw-split__detail">{children}</div>
    </div>
  )
}
