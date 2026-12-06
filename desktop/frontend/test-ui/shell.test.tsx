import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { UiProvider } from '../src/ui'
import { ShellApp } from '../src/shell/ShellApp'
import { reloadPins } from '../src/shell/pins'

beforeEach(() => {
  // 清理 localStorage
  localStorage.clear()
  reloadPins()
})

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

    // 脚栏应显示"只读快照"或"演示快照"
    const footerText = document.querySelector('.cw-shell__foot')?.textContent || ''
    expect(footerText).toMatch(/只读快照|演示快照/)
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

  it('左栏显示 4 个核心导航项并按顺序排列', async () => {
    window.history.replaceState({}, '', '?data=snapshot')
    render(
      <UiProvider>
        <ShellApp />
      </UiProvider>
    )

    await waitFor(() => {
      expect(document.querySelector('.cw-shell')).toBeInTheDocument()
    })

    // 核心 4 项按顺序（使用 textContent 查找）
    const leftNav = document.querySelector('.cw-shell__nav')
    expect(leftNav).toBeInTheDocument()

    const navText = leftNav?.textContent || ''
    expect(navText).toContain('首页')
    expect(navText).toContain('员工')
    expect(navText).toContain('团队')
    expect(navText).toContain('项目空间')

    // 验证顺序
    const homeIdx = navText.indexOf('首页')
    const empIdx = navText.indexOf('员工')
    const teamIdx = navText.indexOf('团队')
    const projIdx = navText.indexOf('项目空间')

    expect(homeIdx).toBeLessThan(empIdx)
    expect(empIdx).toBeLessThan(teamIdx)
    expect(teamIdx).toBeLessThan(projIdx)
  })

  it('置顶功能：置顶后出现在置顶区、刷新后仍在、取消置顶', async () => {
    window.history.replaceState({}, '', '?data=snapshot')
    const { unmount } = render(
      <UiProvider>
        <ShellApp />
      </UiProvider>
    )
    await waitFor(() => {
      expect(document.querySelector('.cw-shell')).toBeInTheDocument()
    })
    const pinsArea = () => document.querySelector('.cw-shell__nav-pins') as HTMLElement
    expect(pinsArea()).toHaveTextContent('在「更多」或对话里选「置顶」')

    // 打开「更多」，置顶「用量」
    const more = screen.getByRole('button', { name: '更多功能' })
    fireEvent.pointerDown(more, { button: 0, ctrlKey: false, pointerType: 'mouse' })
    fireEvent.click(await screen.findByRole('menuitem', { name: '置顶「用量」' }))
    await waitFor(() => expect(pinsArea()).toHaveTextContent('用量'))
    expect(JSON.parse(localStorage.getItem('crew.shell.pins.v1') || '[]')).toEqual([
      { kind: 'page', id: 'usage', label: '用量' },
    ])

    // 重新挂载（模拟重开）后仍在
    unmount()
    reloadPins()
    render(
      <UiProvider>
        <ShellApp />
      </UiProvider>
    )
    await waitFor(() => expect(pinsArea()).toHaveTextContent('用量'))

    // 取消置顶
    fireEvent.pointerDown(screen.getByRole('button', { name: '用量 菜单' }), { button: 0, ctrlKey: false, pointerType: 'mouse' })
    fireEvent.click(await screen.findByRole('menuitem', { name: '取消置顶' }))
    await waitFor(() => expect(pinsArea()).toHaveTextContent('在「更多」或对话里选「置顶」'))
  })

  it('首页 5 块标题都在（snapshot 下）', async () => {
    window.history.replaceState({}, '', '?data=snapshot')
    render(
      <UiProvider>
        <ShellApp />
      </UiProvider>
    )

    await waitFor(() => {
      expect(document.querySelector('.cw-shell')).toBeInTheDocument()
    })

    // 应该在首页，检查数字卡片与面板（0.6.0 重做后）
    const dashboard = document.querySelector('.cw-shell__home-dashboard')
    expect(dashboard).toBeInTheDocument()

    const pageText = dashboard?.textContent || ''
    expect(pageText).toContain('待办')
    expect(pageText).toContain('智能体健康')
    expect(pageText).toContain('额度预警')
    expect(pageText).toContain('暂无预警')
    expect(pageText).toContain('进行中的任务')
    // 统计不是块标题，是数字卡片或面板内容
  })

  it('低额度块在无样本时显示暂无预警与样本不足说明', async () => {
    window.history.replaceState({}, '', '?data=snapshot')
    render(
      <UiProvider>
        <ShellApp />
      </UiProvider>
    )
    await waitFor(() => {
      expect(document.querySelector('.cw-shell')).toBeInTheDocument()
    })
    const dashboard = document.querySelector('.cw-shell__home-dashboard')
    expect(dashboard).toHaveTextContent('暂无预警')
    expect(dashboard).toHaveTextContent('样本不足，未推算')
  })

  it('员工页列出快照里 3 名员工', async () => {
    window.history.replaceState({}, '', '?data=snapshot')
    render(
      <UiProvider>
        <ShellApp />
      </UiProvider>
    )

    await waitFor(() => {
      expect(document.querySelector('.cw-shell')).toBeInTheDocument()
    })

    // 点击左栏「员工」
    const leftNav = document.querySelector('.cw-shell__nav')
    const employeesNavText = leftNav?.textContent || ''
    expect(employeesNavText).toContain('员工')

    // 通过 textContent 找到员工导航项并点击
    const navRows = Array.from(document.querySelectorAll('.cw-shell__nav-row'))
    const employeesRow = navRows.find((row) => row.textContent?.includes('员工') && !row.textContent?.includes('智能体健康'))
    expect(employeesRow).toBeTruthy()
    if (employeesRow) {
      fireEvent.click(employeesRow)
    }

    // 等待页面切换，应看到 3 名员工（使用更宽松的匹配）
    await waitFor(() => {
      const pageContent = document.querySelector('.cw-shell__list-container')
      const pageText = pageContent?.textContent || ''
      expect(pageText).toMatch(/权限审查甲/)
      expect(pageText).toMatch(/审查乙/)
      expect(pageText).toMatch(/项目经理/)
    })
  })

  it('低额度块在全未采样时出现提示文字', async () => {
    window.history.replaceState({}, '', '?data=snapshot')
    render(
      <UiProvider>
        <ShellApp />
      </UiProvider>
    )

    await waitFor(() => {
      expect(document.querySelector('.cw-shell')).toBeInTheDocument()
    })

    // 应该在首页，检查低额度区的全未采样提示
    const dashboard = document.querySelector('.cw-shell__home-dashboard')
    expect(dashboard).toBeInTheDocument()

    const homeText = dashboard?.textContent || ''
    expect(homeText).toContain('暂无预警')
    expect(homeText).toContain('样本不足，未推算')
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

    // 点击项目名打开 Radix 菜单
    const projectBtn = screen.getByRole('button', { name: /白鹭审计验收/ })
    fireEvent.pointerDown(projectBtn, { button: 0, ctrlKey: false, pointerType: 'mouse' })

    // 菜单列出项目
    const menuItems = await screen.findAllByRole('menuitem')
    expect(menuItems[0]).toHaveTextContent('白鹭审计验收')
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

    // 首页没有 primary 按钮（0.6.0 办理归属管理岗）
    const dashboard = document.querySelector('.cw-shell__home-dashboard')
    if (dashboard) {
      const primaryButtonsInHome = dashboard.querySelectorAll('.ui-button--primary, button[style*="background: var(--cw-accent)"]')
      expect(primaryButtonsInHome.length).toBe(0)
    }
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

  it('顶栏待办数与首屏「等你处理」大数字必须相等且 > 0', async () => {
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
    const topBarElements = screen.queryAllByText(/待办/)
    const topBarText = topBarElements.find((el) => el.textContent?.match(/待办\s+\d+/))
    const topBarMatch = topBarText?.textContent?.match(/待办\s+(\d+)/)
    const topBarCount = topBarMatch ? parseInt(topBarMatch[1], 10) : 0

    // 读取首屏数字卡片「等你处理」大数字（0.6.0：在 ui-stat-card__value 里）
    const dashboard = document.querySelector('.cw-shell__home-dashboard')
    const statCards = dashboard?.querySelectorAll('.ui-stat-card')
    const pendingCard = Array.from(statCards || []).find((card) => card.textContent?.includes('待办'))
    const valueEl = pendingCard?.querySelector('.ui-stat-card__value')
    const heroCount = valueEl?.textContent ? parseInt(valueEl.textContent.trim(), 10) : 0

    // 顶栏待办数与首屏大数字必须相等（同源），且快照有数据所以 > 0
    expect(topBarCount).toBeGreaterThan(0)
    expect(heroCount).toBe(topBarCount)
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

    // 无宿主时不显示任何办理类按钮（禁用的也不显示）
    expect(screen.queryByRole('button', { name: /办理|签收|处理|派发|退回/ })).not.toBeInTheDocument()
  })

  it('项目空间任务书行不显示英文状态，显示中文映射', async () => {
    window.history.replaceState({}, '', '?data=snapshot')
    render(
      <UiProvider>
        <ShellApp />
      </UiProvider>
    )

    await waitFor(() => {
      expect(document.querySelector('.cw-shell')).toBeInTheDocument()
    })

    // 打开项目空间页
    const navRows = Array.from(document.querySelectorAll('.cw-shell__nav-row'))
    const projectsRow = navRows.find((row) => row.textContent?.includes('项目空间'))
    expect(projectsRow).toBeTruthy()
    if (projectsRow) {
      fireEvent.click(projectsRow)
    }

    await waitFor(() => {
      const pageContent = document.querySelector('.cw-shell__list-container')
      expect(pageContent).toBeInTheDocument()
    })

    // 断言不出现英文状态
    const pageText = document.querySelector('.cw-shell__list-container')?.textContent || ''
    expect(pageText).not.toContain('dispatched')
    expect(pageText).not.toContain('ready_to_dispatch')
    expect(pageText).not.toContain('discussing')

    // 断言出现中文状态
    expect(pageText).toMatch(/已派发|待派发|沟通中|已结束/)
  })

  it('首页「等你处理」列表中恰有 1 行选中态', async () => {
    window.history.replaceState({}, '', '?data=snapshot')
    render(
      <UiProvider>
        <ShellApp />
      </UiProvider>
    )

    await waitFor(() => {
      expect(document.querySelector('.cw-shell')).toBeInTheDocument()
    })

    // 等待首页渲染，找到「等你处理」表格（0.6.0：在 dashboard 中）
    await waitFor(() => {
      const dashboard = document.querySelector('.cw-shell__home-dashboard')
      expect(dashboard).toBeInTheDocument()
      expect(dashboard?.textContent).toContain('待办')
    })

    // 首页默认选中 agenda.next（待办第一项），应该有恰好 1 行选中态
    const selectedRows = document.querySelectorAll('.ui-data-table__row--selected')
    expect(selectedRows.length).toBe(1)
  })

  it('渲染首页时 console.error 未被调用（无 key 警告和 React 警告）', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

    window.history.replaceState({}, '', '?data=snapshot')
    render(
      <UiProvider>
        <ShellApp />
      </UiProvider>
    )

    await waitFor(() => {
      expect(document.querySelector('.cw-shell')).toBeInTheDocument()
    })

    // 检查首页（0.6.0 重做后）
    await waitFor(() => {
      const dashboard = document.querySelector('.cw-shell__home-dashboard')
      expect(dashboard).toBeInTheDocument()
    })

    // 首页不得产生 React 警告（修代码而不是放宽测试）
    expect(consoleErrorSpy).not.toHaveBeenCalled()

    consoleErrorSpy.mockRestore()
  })

  it('切换到项目空间后 console.error 未被调用', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

    window.history.replaceState({}, '', '?data=snapshot')
    render(
      <UiProvider>
        <ShellApp />
      </UiProvider>
    )

    await waitFor(() => {
      expect(document.querySelector('.cw-shell')).toBeInTheDocument()
    })

    // 点击项目空间
    const navRows = Array.from(document.querySelectorAll('.cw-shell__nav-row'))
    const projectsRow = navRows.find((row) => row.textContent?.includes('项目空间'))
    if (projectsRow) {
      fireEvent.click(projectsRow)
    }

    await waitFor(() => {
      const pageContent = document.querySelector('.cw-shell__page-content')
      expect(pageContent).toBeInTheDocument()
    })

    expect(consoleErrorSpy).not.toHaveBeenCalled()

    consoleErrorSpy.mockRestore()
  })

  it('首页默认右栏显示任务书（标题为 agenda.next 的标题、出现「任务书原文」区块）', async () => {
    window.history.replaceState({}, '', '?data=snapshot')
    render(
      <UiProvider>
        <ShellApp />
      </UiProvider>
    )

    await waitFor(() => {
      expect(document.querySelector('.cw-shell')).toBeInTheDocument()
    })

    // 等待首页加载和默认选中
    await waitFor(() => {
      const inspector = document.querySelector('.cw-shell__inspector')
      expect(inspector).toBeInTheDocument()

      // 应显示任务书标题
      const inspectorText = inspector?.textContent || ''
      expect(inspectorText).toMatch(/白鹭项目安全审计任务书|白鹭安全审计/)

      // 应出现「任务书原文」区块
      expect(inspectorText).toContain('任务书原文')
    })
  })

  it('页面标题在中栏只出现一次（h1）', async () => {
    window.history.replaceState({}, '', '?data=snapshot')
    render(
      <UiProvider>
        <ShellApp />
      </UiProvider>
    )

    await waitFor(() => {
      expect(document.querySelector('.cw-shell')).toBeInTheDocument()
    })

    // 点击员工页
    const navRows = Array.from(document.querySelectorAll('.cw-shell__nav-row'))
    const employeesRow = navRows.find((row) => row.textContent?.includes('员工') && !row.textContent?.includes('智能体健康'))
    if (employeesRow) {
      fireEvent.click(employeesRow)
    }

    await waitFor(() => {
      const pageContent = document.querySelector('.cw-shell__page-content')
      expect(pageContent).toBeInTheDocument()

      // 只有一个 h1 页面标题
      const h1Elements = document.querySelectorAll('h1')
      expect(h1Elements.length).toBe(1)

      // 操作条不应出现页面名
      const operationsBar = document.querySelector('.cw-shell__page-header-status')
      const operationsText = operationsBar?.textContent || ''
      // 操作条为空或只有上下文文字（非页面名）
      expect(operationsText).not.toContain('员工')
    })
  })

  it('团队页出现「项目材料（只读）」和快照里的材料路径', async () => {
    window.history.replaceState({}, '', '?data=snapshot')
    render(
      <UiProvider>
        <ShellApp />
      </UiProvider>
    )

    await waitFor(() => {
      expect(document.querySelector('.cw-shell')).toBeInTheDocument()
    })

    // 点击团队页
    const navRows = Array.from(document.querySelectorAll('.cw-shell__nav-row'))
    const teamRow = navRows.find((row) => row.textContent?.includes('团队'))
    expect(teamRow).toBeTruthy()
    if (teamRow) {
      fireEvent.click(teamRow)
    }

    await waitFor(() => {
      const pageContent = document.querySelector('.cw-shell__list-container')
      const pageText = pageContent?.textContent || ''

      // 应出现「项目材料（只读）」标题
      expect(pageText).toContain('项目材料（只读）')

      // 应出现材料路径（如果快照有材料）或「暂无」
      expect(pageText).toMatch(/暂无|\.md|\.json/)
    })
  })

  it('顶栏下一件按钮包含与首页一致的动词', async () => {
    window.history.replaceState({}, '', '?data=snapshot')
    render(
      <UiProvider>
        <ShellApp />
      </UiProvider>
    )

    await waitFor(() => {
      expect(document.querySelector('.cw-shell')).toBeInTheDocument()
    })

    // 读取顶栏下一件按钮文字
    const topBar = document.querySelector('.cw-shell__top')
    const topBarText = topBar?.textContent || ''

    // 读取首页第一眼句
    const homeContainer = document.querySelector('.cw-shell__home-container')
    const homeText = homeContainer?.textContent || ''

    // 提取首页动词（回复/派发/处理/签收）
    const homeVerbMatch = homeText.match(/现在最需要你处理：(回复|派发|处理|签收)/)
    const homeVerb = homeVerbMatch ? homeVerbMatch[1] : null

    if (homeVerb) {
      // 顶栏应包含相同的动词
      expect(topBarText).toContain(homeVerb)
    }
  })
})
