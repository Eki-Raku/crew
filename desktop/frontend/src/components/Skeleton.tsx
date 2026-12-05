export interface SkeletonProps {
  width?: number | string
  height?: number | string
  pill?: boolean
  className?: string
}

export function Skeleton({ width = '100%', height = 16, pill = false, className }: SkeletonProps) {
  return (
    <span
      className={['cw-skeleton', pill ? 'cw-skeleton--pill' : '', className ?? ''].filter(Boolean).join(' ')}
      style={{ width, height }}
      aria-hidden="true"
    />
  )
}

export interface SkeletonTextProps {
  lines?: number
  /** 末行宽度比例 */
  lastLineWidth?: string
}

export function SkeletonText({ lines = 3, lastLineWidth = '60%' }: SkeletonTextProps) {
  return (
    <span aria-hidden="true">
      {Array.from({ length: lines }, (_, index) => (
        <Skeleton
          key={index}
          className="cw-skeleton--text"
          width={index === lines - 1 ? lastLineWidth : '100%'}
        />
      ))}
    </span>
  )
}
