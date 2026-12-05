import { useEffect, useRef } from 'react'
import type { ReactNode } from 'react'

export interface ConversationPaneProps {
  header?: ReactNode
  /** 中间可滚动的真实对话流 */
  children: ReactNode
  /** 固定在底部的回复输入与操作区 */
  composer?: ReactNode
  /**
   * 可选：消息更新签名（如 turns.length 或最新消息标识）。
   * 变化时：若读者当前停在底部附近则自动跟随至最新消息；若读者已上翻查看历史则保留当前滚动位置。
   * 省略时自动按 children 变化触发同等判断。
   */
  autoScrollKey?: string | number
  /** 可选：切换不同案件/对话时传入（如 case.id），切换后恢复贴底跟随并滚到底部。 */
  resetScrollKey?: string | number
  /** 可选：判定“仍在底部”的像素阈值，默认 48。 */
  bottomThreshold?: number
  className?: string
}

/**
 * 桌面对话工作区：顶部紧凑阶段头、中间独立滚动对话流（贴底自动跟随、上翻保留位置）、
 * 底部固定可见回复与派发操作栏。
 */
export function ConversationPane({
  header,
  children,
  composer,
  autoScrollKey,
  resetScrollKey,
  bottomThreshold = 48,
  className,
}: ConversationPaneProps) {
  const streamRef = useRef<HTMLDivElement | null>(null)
  const pinnedToBottomRef = useRef(true)

  const handleScroll = () => {
    const el = streamRef.current
    if (!el) return
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight
    pinnedToBottomRef.current = distanceFromBottom <= bottomThreshold
  }

  // 切换案件时重置贴底状态并滚至最新
  useEffect(() => {
    if (resetScrollKey === undefined) return
    pinnedToBottomRef.current = true
    const el = streamRef.current
    if (el) {
      el.scrollTop = el.scrollHeight
    }
  }, [resetScrollKey])

  // 新消息到达：仅当读者停在底部时自动跟随，上翻时保留原滚动位置
  const scrollSignal = autoScrollKey !== undefined ? autoScrollKey : children
  useEffect(() => {
    const el = streamRef.current
    if (!el || !pinnedToBottomRef.current) return
    el.scrollTop = el.scrollHeight
  }, [scrollSignal])

  return (
    <div className={['cw-conv', className ?? ''].filter(Boolean).join(' ')}>
      {header ? <div className="cw-conv__header">{header}</div> : null}
      <div ref={streamRef} className="cw-conv__stream" aria-live="polite" onScroll={handleScroll}>
        {children}
      </div>
      {composer ? <div className="cw-conv__composer">{composer}</div> : null}
    </div>
  )
}
