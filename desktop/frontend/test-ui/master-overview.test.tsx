import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it } from 'vitest'
import { UiProvider } from '@/ui'
import { ShellApp } from '@/shell/ShellApp'
import { createDemoBridge } from '@/shell/dev/demoBridge'

afterEach(() => {
  cleanup()
  delete window.go
  window.history.replaceState({}, '', '/')
})

describe('主控对话（左栏对话栏永久置顶，UX-WHITEPAPER §7.1）', () => {
  it('主控对话永久置顶于左栏对话栏首位且无取消置顶按钮；中栏为纯净对话视野，右栏展示模块化全局上下文并支持直达项目', async () => {
    const user = userEvent.setup()
    const { bridge } = createDemoBridge()
    window.go = { main: { Desktop: { CallMVP: (raw) => bridge.CallMVP!(raw) } } }
    render(
      <UiProvider>
        <ShellApp />
      </UiProvider>,
    )

    const convRail = (await screen.findByLabelText('对话栏')) as HTMLElement
    // 首位是永久置顶的主控对话，不提供取消置顶菜单
    const firstConvBtn = convRail.querySelector('.cw-shell__nav-conv-row') as HTMLElement
    expect(firstConvBtn).toHaveTextContent('主控对话')
    expect(within(firstConvBtn).getByLabelText('永久置顶')).toBeInTheDocument()
    expect(within(firstConvBtn).queryByRole('button', { name: /菜单/ })).toBeNull()

    // 同级管理对话显示「任务名 项目名」而非员工名
    expect(convRail).toHaveTextContent('审查任务书')
    expect(convRail).toHaveTextContent('演示项目')

    // 点击进入主控对话
    await user.click(within(convRail).getByText('主控对话'))
    expect(await screen.findByRole('heading', { name: '主控对话', level: 1 })).toBeVisible()
    expect(screen.getByText('全局主控通道已就绪')).toBeVisible()
    // 中栏不再重复堆叠总览表格，全局态势紧凑内联于中栏顶部摘要条并支持直达项目
    expect(screen.queryByText('各团队态势')).toBeNull()
    expect(screen.queryByText('各项目任务概况')).toBeNull()
    const contextStrip = screen.getByLabelText('全局态势摘要')
    expect(contextStrip).toHaveTextContent('管理项目')
    expect(contextStrip).toHaveTextContent('待处理')
    await user.click(within(contextStrip).getByRole('button', { name: /演示项目/ }))
    expect(await screen.findByRole('heading', { name: '演示项目', level: 1 })).toBeVisible()
    expect(
      within(document.querySelector('.cw-shell__main') as HTMLElement).getAllByText('项目说明制作').length,
    ).toBeGreaterThan(0)
  })
})
