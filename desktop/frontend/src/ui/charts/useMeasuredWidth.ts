/** 测量容器实际像素宽度，让 SVG 按真实宽度绘制（文字不随容器缩放，DESIGN §15A） */
import { useLayoutEffect, useRef, useState } from 'react'

export function useMeasuredWidth<T extends HTMLElement>(fallback = 400) {
  const ref = useRef<T | null>(null)
  const [width, setWidth] = useState(fallback)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const read = () => {
      const w = Math.floor(el.getBoundingClientRect().width)
      if (w > 0) setWidth(w)
    }
    read()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(read)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  return [ref, width] as const
}
