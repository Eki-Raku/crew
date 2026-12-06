/** 快捷键支持（DESIGN.md §5.3 & §19.2） */
import { useEffect } from 'react'
import type { Page } from './LeftNav'

const CORE_PAGE_SHORTCUTS: readonly Page[] = [
  'home',
  'master',
  'projects',
  'team',
  'employees',
  'positions',
]

interface ShortcutsHandlers {
  onBack: () => void
  onForward: () => void
  onToggleNav: () => void
  onToggleInspector: () => void
  onNavigatePage?: (page: Page) => void
}

/** 判断元素是否可编辑 */
function isEditableElement(element: Element | null): boolean {
  if (!element) return false
  const tagName = element.tagName.toLowerCase()
  if (tagName === 'input' || tagName === 'textarea' || tagName === 'select') return true
  if (element.getAttribute('contenteditable') === 'true') return true
  return false
}

export function useShortcuts({
  onBack,
  onForward,
  onToggleNav,
  onToggleInspector,
  onNavigatePage,
}: ShortcutsHandlers) {
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      // 焦点在输入框时不触发
      if (isEditableElement(document.activeElement)) {
        return
      }

      const isMac = navigator.platform.toLowerCase().includes('mac')
      const modifier = isMac ? e.metaKey : e.ctrlKey

      if (onNavigatePage && (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey) {
        const idx = Number(e.key) - 1
        if (idx >= 0 && idx < CORE_PAGE_SHORTCUTS.length && /^[1-6]$/.test(e.key)) {
          e.preventDefault()
          onNavigatePage(CORE_PAGE_SHORTCUTS[idx])
          return
        }
      }

      if (!modifier) return

      // ⌘[ / Ctrl+[ 后退
      if (e.key === '[') {
        e.preventDefault()
        onBack()
        return
      }

      // ⌘] / Ctrl+] 前进
      if (e.key === ']') {
        e.preventDefault()
        onForward()
        return
      }

      // ⌘\ / Ctrl+\ 收起/展开左栏
      if (e.key === '\\') {
        e.preventDefault()
        onToggleNav()
        return
      }

      // ⌘⌥I / Ctrl+Alt+I 收起/展开右栏
      if (e.code === 'KeyI' && e.altKey) {
        e.preventDefault()
        onToggleInspector()
        return
      }
    }

    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [onBack, onForward, onToggleNav, onToggleInspector, onNavigatePage])
}
