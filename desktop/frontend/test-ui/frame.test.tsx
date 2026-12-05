import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { COMPACT_QUERY, FrameShell, LAYOUT_STORAGE_KEY, PANE_LIMITS } from '../src/frame/FrameShell'

function mockViewport(compact: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === COMPACT_QUERY ? compact : false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }))
}

describe('框架评审空壳', () => {
  beforeEach(() => {
    window.localStorage.clear()
    mockViewport(false)
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('五个区域都存在且内部为空，不渲染任何业务内容', () => {
    const { container } = render(<FrameShell />)
    expect(screen.getByRole('banner', { name: '页眉' })).toBeInTheDocument()
    expect(screen.getByRole('navigation', { name: '导航' })).toBeEmptyDOMElement()
    expect(screen.getByRole('main', { name: '工作区' })).toBeEmptyDOMElement()
    expect(screen.getByRole('complementary', { name: '检查器' })).toBeEmptyDOMElement()
    expect(screen.getByRole('contentinfo', { name: '状态栏' })).toBeEmptyDOMElement()
    // 除可访问名称外无可见文字
    expect(container.textContent).toBe('')
  })

  it('左右栏可收起再展开，状态写入 aria-expanded', async () => {
    const user = userEvent.setup()
    render(<FrameShell />)
    await user.click(screen.getByRole('button', { name: '收起导航栏' }))
    expect(screen.queryByRole('navigation', { name: '导航' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '展开导航栏' })).toHaveAttribute('aria-expanded', 'false')
    await user.click(screen.getByRole('button', { name: '收起检查器' }))
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '展开导航栏' }))
    await user.click(screen.getByRole('button', { name: '展开检查器' }))
    expect(screen.getByRole('navigation', { name: '导航' })).toBeInTheDocument()
    expect(screen.getByRole('complementary', { name: '检查器' })).toBeInTheDocument()
  })

  it('分隔条支持键盘调宽并限制在上下限内，宽度在重开后保留', () => {
    const { unmount } = render(<FrameShell />)
    const sep = screen.getByRole('separator', { name: '调整导航栏宽度' })
    expect(sep).toHaveAttribute('aria-valuenow', String(PANE_LIMITS.left.initial))
    fireEvent.keyDown(sep, { key: 'ArrowRight' })
    expect(sep).toHaveAttribute('aria-valuenow', String(PANE_LIMITS.left.initial + 16))
    fireEvent.keyDown(sep, { key: 'End' })
    expect(sep).toHaveAttribute('aria-valuenow', String(PANE_LIMITS.left.max))
    fireEvent.keyDown(sep, { key: 'ArrowRight' })
    expect(sep).toHaveAttribute('aria-valuenow', String(PANE_LIMITS.left.max))
    const right = screen.getByRole('separator', { name: '调整检查器宽度' })
    fireEvent.keyDown(right, { key: 'Home' })
    expect(right).toHaveAttribute('aria-valuenow', String(PANE_LIMITS.right.min))
    unmount()
    const saved = JSON.parse(window.localStorage.getItem(LAYOUT_STORAGE_KEY) ?? '{}')
    expect(saved.left.width).toBe(PANE_LIMITS.left.max)
    render(<FrameShell />)
    expect(screen.getByRole('separator', { name: '调整导航栏宽度' })).toHaveAttribute(
      'aria-valuenow',
      String(PANE_LIMITS.left.max),
    )
  })

  it('窄窗下右栏默认收起，展开为覆盖面板，Esc 关闭并把焦点还给开关', async () => {
    mockViewport(true)
    const user = userEvent.setup()
    render(<FrameShell />)
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument()
    const toggle = screen.getByRole('button', { name: '展开检查器' })
    await user.click(toggle)
    const overlay = screen.getByRole('complementary', { name: '检查器' })
    expect(overlay).toHaveClass('fr-pane--overlay')
    expect(screen.queryByRole('separator', { name: '调整检查器宽度' })).not.toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '展开检查器' })).toHaveFocus()
  })

  it('不访问桌面桥接，入口不引用业务代码', () => {
    const bridge = vi.fn()
    ;(window as unknown as { go: unknown }).go = new Proxy({}, { get: () => bridge() })
    render(<FrameShell />)
    expect(bridge).not.toHaveBeenCalled()
    delete (window as unknown as { go?: unknown }).go
    for (const file of ['../src/frame/main.tsx', '../src/frame/FrameShell.tsx']) {
      const source = readFileSync(fileURLToPath(new URL(file, import.meta.url)), 'utf8')
      expect(source).not.toMatch(/from ['"](@\/|\.\.\/)(features|app|components)/)
      expect(source).not.toMatch(/window\.go\b/)
    }
  })
})
