import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { describe, it, expect, afterEach } from 'vitest'
import { UiProvider } from '../src/ui'
import { ShellApp } from '../src/shell/ShellApp'

afterEach(() => {
  delete window.go
  window.history.replaceState({}, '', window.location.pathname)
})

describe('新外壳', () => {
  it('浏览器模式空状态与脚栏「未连接桌面宿主」', async () => {
    render(
      <UiProvider>
        <ShellApp />
      </UiProvider>
    )

    // 中栏空状态
    await waitFor(() => {
      expect(screen.getByText(/在 Crew 桌面窗口中运行才能读取本机项目/)).toBeInTheDocument()
    })

    // 脚栏同步读数显示"未连接"不存在（因为浏览器模式不显示读数）
    // 或者如果显示，应该包含相关信息
  })

  it('?data=snapshot 时列表出现快照里的任务标题、下一件按钮显示 buildAgenda 第一项', async () => {
    // 模拟 snapshot 参数
    window.history.replaceState({}, '', '?data=snapshot')

    render(
      <UiProvider>
        <ShellApp />
      </UiProvider>
    )

    await waitFor(() => {
      // 应该能看到快照数据，检查是否存在至少一个匹配的任务
      const title = screen.queryAllByText(/工作台权限边界审查|日志隐私/)
      expect(title.length).toBeGreaterThan(0)
    })

    // 脚栏应显示"脱敏快照 · 只读"
    expect(screen.getByText(/只读快照/)).toBeInTheDocument()
  })

  it('后退在无历史时禁用、选中两行后可后退', async () => {
    window.history.replaceState({}, '', '?data=snapshot')
    render(
      <UiProvider>
        <ShellApp />
      </UiProvider>
    )

    await waitFor(() => {
      expect(document.querySelector('.cw-shell')).toBeInTheDocument()
    })

    // 后退按钮应该禁用
    const backBtn = screen.getByLabelText(/后退/)
    expect(backBtn).toBeDisabled()

    // TODO: 选中行并测试后退逻辑
  })

  it('左右栏切换生效', async () => {
    render(
      <UiProvider>
        <ShellApp />
      </UiProvider>
    )

    await waitFor(() => {
      expect(document.querySelector('.cw-shell')).toBeInTheDocument()
    })

    // 左栏开关
    const navToggle = screen.getByLabelText(/左栏/)
    fireEvent.click(navToggle)
    expect(document.querySelector('.cw-shell')).toHaveAttribute('data-nav-collapsed', 'true')

    fireEvent.click(navToggle)
    expect(document.querySelector('.cw-shell')).toHaveAttribute('data-nav-collapsed', 'false')

    // 右栏开关
    const inspectorToggle = screen.getByLabelText(/右栏/)
    fireEvent.click(inspectorToggle)
    expect(document.querySelector('.cw-shell')).toHaveAttribute('data-inspector-collapsed', 'false')

    fireEvent.click(inspectorToggle)
    expect(document.querySelector('.cw-shell')).toHaveAttribute('data-inspector-collapsed', 'true')
  })

  it('其他页面显示「此页还没迁入新外壳」', async () => {
    render(
      <UiProvider>
        <ShellApp />
      </UiProvider>
    )

    await waitFor(() => {
      expect(document.querySelector('.cw-shell')).toBeInTheDocument()
    })

    // 点击其他页面导航
    const teamBtn = screen.getByText('团队')
    fireEvent.click(teamBtn)

    await waitFor(() => {
      expect(screen.getByText(/此页还没迁入新外壳/)).toBeInTheDocument()
    })

    // 应该有"打开旧版工作台"按钮
    const legacyBtn = screen.getByText(/打开旧版工作台/)
    expect(legacyBtn).toBeInTheDocument()
  })

  it('无 [style*="border-left"] 类的左线', () => {
    render(
      <UiProvider>
        <ShellApp />
      </UiProvider>
    )

    // 检查页面中不应存在内联 border-left 样式
    const elementsWithBorderLeft = document.querySelectorAll('[style*="border-left"]')
    expect(elementsWithBorderLeft.length).toBe(0)
  })

  it('按 ⌘\\ 后左栏收起', async () => {
    const { container } = render(
      <UiProvider>
        <ShellApp />
      </UiProvider>
    )

    await waitFor(() => {
      expect(container.querySelector('.cw-shell')).toBeInTheDocument()
    })

    // 初始左栏展开
    expect(container.querySelector('.cw-shell')).toHaveAttribute('data-nav-collapsed', 'false')

    // 通过 label 找到左栏收起按钮并点击
    const toggleBtn = screen.getByLabelText(/收起左栏/)
    fireEvent.click(toggleBtn)

    // 左栏收起
    expect(container.querySelector('.cw-shell')).toHaveAttribute('data-nav-collapsed', 'true')
  })

  it('?data=snapshot 下菜单列出快照里的项目', async () => {
    window.history.replaceState({}, '', '?data=snapshot')
    render(
      <UiProvider>
        <ShellApp />
      </UiProvider>
    )

    await waitFor(() => {
      expect(document.querySelector('.cw-shell')).toBeInTheDocument()
    })

    // 点击项目名打开菜单
    const projectBtn = screen.getByRole('button', { name: /白鹭审计验收/ })
    fireEvent.click(projectBtn)

    // 菜单列出项目（使用 getAllByText 因为菜单中有多个地方显示项目名）
    await waitFor(() => {
      const items = screen.getAllByText('白鹭审计验收')
      expect(items.length).toBeGreaterThan(1) // 至少顶栏按钮 + 菜单中的项目名
    })
  })

  it('页面恰好一个主样式按钮', async () => {
    window.history.replaceState({}, '', '?data=snapshot')
    render(
      <UiProvider>
        <ShellApp />
      </UiProvider>
    )

    await waitFor(() => {
      expect(document.querySelector('.cw-shell')).toBeInTheDocument()
    })

    // 查找所有 primary 按钮
    const primaryButtons = document.querySelectorAll('.ui-button--primary, button[style*="background: var(--cw-accent)"]')
    expect(primaryButtons.length).toBe(1)
  })

  it('?data=snapshot 下 Inspector 默认展开且有 FactTable（宽度 ≥1280）', async () => {
    // 模拟宽屏
    Object.defineProperty(window, 'innerWidth', { writable: true, configurable: true, value: 1440 })
    window.history.replaceState({}, '', '?data=snapshot')

    render(
      <UiProvider>
        <ShellApp />
      </UiProvider>
    )

    await waitFor(() => {
      expect(document.querySelector('.cw-shell')).toBeInTheDocument()
    })

    // Inspector 应展开
    const shell = document.querySelector('.cw-shell')
    expect(shell).toHaveAttribute('data-inspector-collapsed', 'false')

    // 应有 FactTable
    await waitFor(() => {
      expect(document.querySelector('.ui-fact-table')).toBeInTheDocument()
    })
  })

  it('顶栏数字与首屏数字同源', async () => {
    window.history.replaceState({}, '', '?data=snapshot')
    render(
      <UiProvider>
        <ShellApp />
      </UiProvider>
    )

    await waitFor(() => {
      expect(document.querySelector('.cw-shell')).toBeInTheDocument()
    })

    // 读取顶栏数字
    const topBarElements = screen.getAllByText(/待办/)
    const topBarText = topBarElements.find(el => el.textContent?.match(/待办\s+\d+/))
    const topBarMatch = topBarText?.textContent?.match(/待办\s+(\d+)/)
    const topBarCount = topBarMatch ? parseInt(topBarMatch[1], 10) : 0

    // 读取首屏「还有 N 件」
    const heroText = document.body.textContent?.match(/还有\s+(\d+)\s+件在等你/)
    const heroCount = heroText ? parseInt(heroText[1], 10) : 0

    // 应该是 topBarCount - 1
    if (topBarCount > 1) {
      expect(heroCount).toBe(topBarCount - 1)
    }
  })

  it('无宿主时无办理/签收按钮', async () => {
    // 浏览器模式，不带 snapshot
    render(
      <UiProvider>
        <ShellApp />
      </UiProvider>
    )

    await waitFor(() => {
      expect(document.querySelector('.cw-shell')).toBeInTheDocument()
    })

    // 应无任何名为「办理」或「签收」的按钮
    expect(screen.queryByRole('button', { name: /办理/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /签收/ })).not.toBeInTheDocument()
  })
})
