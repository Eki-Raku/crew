import { useEffect, useLayoutEffect, useRef } from 'react'
import type { ReactNode } from 'react'
import type { WorkspaceProps } from './types'
import './workspace.css'

/**
 * 中栏工作区骨架：对象选择 → 当前工作（ActionBar）→ 主体。
 * - arrange：ActionBar 置顶，画布占满并独立滚动。
 * - converse：头部单行 → 对话流（独立滚动、停在底部时自动跟随）→ ActionBar 吸底。
 * - review：左侧对象栏 ｜ 右侧 ActionBar 置顶 + 主体独立滚动。
 */
export function Workspace({ mode, objects, objectsLabel = '对象', header, action, children }: WorkspaceProps) {
  if (mode === 'review') {
    return (
      <div className="cw-ws cw-ws--review" data-mode="review">
        {objects ? (
          <section className="cw-ws__objects" aria-label={objectsLabel}>
            {objects}
          </section>
        ) : null}
        <div className="cw-ws__work">
          {action}
          <div className="cw-ws__body">{children}</div>
        </div>
      </div>
    )
  }

  if (mode === 'converse') {
    return (
      <div className="cw-ws cw-ws--converse" data-mode="converse">
        {header ? <div className="cw-ws__header">{header}</div> : null}
        <StickyStream>{children}</StickyStream>
        {action}
      </div>
    )
  }

  return (
    <div className="cw-ws cw-ws--arrange" data-mode="arrange">
      {action}
      <div className="cw-ws__body">{children}</div>
    </div>
  )
}

const BOTTOM_TOLERANCE = 24

/** 对话流：用户停在底部时，新消息到达自动滚到底；用户上翻阅读时不打扰。 */
function StickyStream({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement | null>(null)
  const atBottomRef = useRef(true)

  useLayoutEffect(() => {
    const node = ref.current
    if (node) node.scrollTop = node.scrollHeight
  }, [])

  useEffect(() => {
    const node = ref.current
    if (!node || typeof MutationObserver === 'undefined') return
    const observer = new MutationObserver(() => {
      if (atBottomRef.current) node.scrollTop = node.scrollHeight
    })
    observer.observe(node, { childList: true, subtree: true, characterData: true })
    return () => observer.disconnect()
  }, [])

  return (
    <div
      ref={ref}
      className="cw-ws__stream"
      role="log"
      aria-label="对话记录"
      onScroll={(event) => {
        const el = event.currentTarget
        atBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < BOTTOM_TOLERANCE
      }}
    >
      {children}
    </div>
  )
}
