import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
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

function mountDemo() {
  const fixture = createDemoBridge()
  window.go = { main: { Desktop: { CallMVP: (raw) => fixture.bridge.CallMVP!(raw) } } }
  render(
    <UiProvider>
      <ShellApp />
    </UiProvider>,
  )
  return fixture
}

describe('UX-WHITEPAPER v1.1.0 核心重构验收', () => {
  it('L1 项目矩阵卡片严格仅展示项目名、团队头像+团队名、编辑与删除按钮，且编辑/删除不触发进入 L2', async () => {
    const user = userEvent.setup()
    mountDemo()

    await user.click(await screen.findByText('项目空间', { selector: '.cw-shell__nav-label' }))
    const card = await screen.findByLabelText(/进入项目 演示项目/)
    expect(card).toBeVisible()
    expect(card).toHaveTextContent('演示项目')
    expect(card).toHaveTextContent('敏捷软件开发团队')
    // 使用 AI 厂商 SVG icon 而非员工中文姓氏
    const vendorIcons = card.querySelectorAll('[data-channel-icon]')
    expect(vendorIcons.length).toBeGreaterThanOrEqual(2)
    expect(card).not.toHaveTextContent('周')
    expect(card).not.toHaveTextContent('陈')
    expect(card).not.toHaveTextContent('林')
    // 卡片不堆砌原始目录路径
    expect(card).not.toHaveTextContent('内存')

    // 点击编辑按钮弹出编辑面板而不进入 L2
    await user.click(screen.getByRole('button', { name: '编辑项目 演示项目' }))
    expect(await screen.findByRole('dialog', { name: '编辑项目' })).toBeVisible()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '编辑项目' })).not.toBeInTheDocument())
    expect(screen.getByRole('heading', { name: '项目空间' })).toBeVisible()

    // 点击删除按钮弹出二次确认弹窗而不进入 L2
    await user.click(screen.getByRole('button', { name: '删除项目 演示项目' }))
    expect(await screen.findByRole('dialog', { name: '删除项目「演示项目」' })).toBeVisible()
    await user.click(screen.getByRole('button', { name: '取消' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  it('L2 使用居中详情弹窗（无抽屉），对话页支持按需临时展开停靠式协作右栏，且支持直接回复', async () => {
    const user = userEvent.setup()
    const { state } = mountDemo()

    await user.click(await screen.findByText('项目空间', { selector: '.cw-shell__nav-label' }))
    await user.click(await screen.findByLabelText(/进入项目 演示项目/))

    // 取消常驻右栏与抽屉：进入 L2 时默认全宽中栏
    expect(document.querySelector('.cw-shell__detail-modal')).toBeNull()
    expect(document.querySelector('.cw-shell__conv-sidepane')).toBeNull()

    // 点击统计卡「活跃任务」自动联动筛选下方「全部任务」列表
    const statsRegion = screen.getByRole('region', { name: '项目统计与消耗' })
    const activeStatBtn = within(statsRegion).getByRole('button', { name: /活跃任务/ })
    const allStatBtn = within(statsRegion).getByRole('button', { name: /全部任务/ })
    expect(allStatBtn).toHaveAttribute('aria-pressed', 'true')
    await user.click(activeStatBtn)
    expect(activeStatBtn).toHaveAttribute('aria-pressed', 'true')
    await user.click(allStatBtn)
    expect(allStatBtn).toHaveAttribute('aria-pressed', 'true')

    // 点击中栏任务列表的「审查任务书」打开居中 4 模块详情弹窗（不使用抽屉）
    const taskTable = within(await screen.findByRole('table', { name: '项目任务列表' }))
    await user.click(taskTable.getByRole('row', { name: /审查任务书/ }))

    const detailModal = await screen.findByRole('dialog', { name: '详情' })
    expect(within(detailModal).getByText('核心事实')).toBeVisible()
    expect(within(detailModal).getByText('上下文与历史引用')).toBeVisible()
    const contactBtn = within(detailModal).getByRole('button', { name: /联络管理岗 · 进入对话/ })
    expect(contactBtn).toBeVisible()

    // 点击「联络管理岗 · 进入对话」直接跳转管理对话页并自动关闭弹窗
    await user.click(contactBtn)
    expect(await screen.findByRole('heading', { name: '审查任务书', level: 1 })).toBeVisible()
    expect(screen.queryByRole('dialog', { name: '详情' })).toBeNull()
    const main = document.querySelector('.cw-shell__main') as HTMLElement
    expect(within(main).getByText('是否使用 Markdown？')).toBeVisible()

    // 对话页（高内容连续性场景）点击「任务详情」可临时展开停靠式协作右栏
    await user.click(screen.getByRole('button', { name: '任务详情' }))
    const sidepane = await screen.findByRole('complementary', { name: '协作右栏' })
    expect(within(sidepane).getByText('核心事实')).toBeVisible()
    expect(document.querySelector('.cw-shell')).toHaveAttribute('data-conv-sidepane', 'true')

    // 左栏对话栏中该项高亮且显示「任务名 项目名」
    const convRail = screen.getByLabelText('对话栏')
    const activeConvRow = convRail.querySelector('.cw-shell__nav-conv-row[data-active="true"]') as HTMLElement
    expect(activeConvRow).toHaveTextContent('审查任务书')
    expect(activeConvRow).toHaveTextContent('演示项目')

    // 可直接在管理对话页底部输入并发送回复
    await user.type(screen.getByLabelText('回复管理岗输入框'), '确认使用 Markdown 格式')
    await user.click(screen.getByRole('button', { name: '发送回复' }))
    await waitFor(() =>
      expect(state.dispatchCalls.find((c) => c.op === 'case.message')?.data).toMatchObject({
        project_id: 'demo',
        case_id: 'brief',
        text: '确认使用 Markdown 格式',
        action: 'discuss',
      }),
    )
  })

  it('新建员工默认名字自动跟随所选岗位名（除非用户修改），且表单不包含头像配置项', async () => {
    const user = userEvent.setup()
    mountDemo()

    await user.click(await screen.findByText('员工', { selector: '.cw-shell__nav-label' }))
    await user.click(await screen.findByRole('button', { name: '新建员工' }))

    const dialog = await screen.findByRole('dialog', { name: '新建员工' })
    const nameInput = within(dialog).getByLabelText('员工名字')
    const posInput = within(dialog).getByRole('combobox', { name: '岗位' })

    // 不展示任何头像配置项
    expect(within(dialog).queryByText(/头像/)).toBeNull()

    // 选择岗位「架构师」-> 默认名字自动填入「架构师」
    await user.click(posInput)
    await user.click(await screen.findByRole('option', { name: /架构师/ }))
    expect(nameInput).toHaveValue('架构师')

    // 切换岗位「前端开发」-> 因用户未手动修改，自动更新为「前端开发」
    await user.clear(posInput)
    await user.click(await screen.findByRole('option', { name: /前端开发/ }))
    expect(nameInput).toHaveValue('前端开发')

    // 用户手动改名后，再切换岗位不再覆盖自定义名字
    await user.clear(nameInput)
    await user.type(nameInput, '自定义名字')
    await user.clear(posInput)
    await user.click(await screen.findByRole('option', { name: /架构师/ }))
    expect(nameInput).toHaveValue('自定义名字')
  })
})
