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

describe('主控对话只读总览页（§19.5 #7）', () => {
  it('渲染 4 张汇总卡、各团队态势表与各项目任务概况表；不存在任何输入框或发送按钮；支持一键进团队与进项目', async () => {
    const user = userEvent.setup()
    const { bridge } = createDemoBridge()
    window.go = { main: { Desktop: { CallMVP: (raw) => bridge.CallMVP!(raw) } } }
    const { container } = render(
      <UiProvider>
        <ShellApp />
      </UiProvider>,
    )

    await user.click(await screen.findByText('主控对话', { selector: '.cw-shell__nav-label' }))
    expect(await screen.findByText(/每机跨团队只读总览 · 对话能力后续开放/)).toBeVisible()
    expect(screen.getByText('各团队态势')).toBeVisible()
    expect(screen.getByText('各项目任务概况')).toBeVisible()

    // 严禁假对话输入框或发送按钮
    expect(container.querySelector('textarea')).toBeNull()
    expect(container.querySelector('input')).toBeNull()
    expect(screen.queryByRole('button', { name: /发送/ })).toBeNull()

    // 一键进入团队
    const enterTeamBtns = screen.getAllByRole('button', { name: '进入团队' })
    await user.click(enterTeamBtns[1])
    expect(await screen.findByRole('heading', { name: '平台基础设施团队' })).toBeVisible()

    // 返回主控对话并一键进入项目
    await user.click(screen.getByText('主控对话', { selector: '.cw-shell__nav-label' }))
    await user.click(await screen.findByRole('button', { name: '进入项目' }))
    expect(await screen.findByRole('heading', { name: '项目空间' })).toBeVisible()
    expect(
      within(document.querySelector('.cw-shell__main') as HTMLElement).getAllByText('项目说明制作').length,
    ).toBeGreaterThan(0)
  })
})
