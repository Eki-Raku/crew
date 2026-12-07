import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it } from 'vitest'
import { UiProvider } from '../src/ui'
import { ShellApp } from '../src/shell/ShellApp'
import { createDemoBridge } from '../src/shell/dev/demoBridge'

afterEach(() => {
  cleanup()
  delete window.go
  window.history.replaceState({}, '', '/')
})

function setup(query = '') {
  const fixture = createDemoBridge()
  window.go = { main: { Desktop: { CallMVP: raw => fixture.bridge.CallMVP!(raw) } } }
  window.history.replaceState({}, '', '/' + query)
  render(
    <UiProvider>
      <ShellApp />
    </UiProvider>,
  )
  return fixture
}

it('首页待办行支持弹窗展开退回并校验必填原因；项目空间 L2 行点击右栏展开详情且无去办理横幅', async () => {
  const user = userEvent.setup()
  const { state } = setup()

  // 项目空间 L2 行点击在右栏展开任务详情（不渲染去办理横幅）
  await user.click(await screen.findByRole('button', { name: /项目空间/ }))
  await user.click(await screen.findByLabelText(/进入项目 演示项目/))
  const caseRow = await screen.findByRole('row', { name: /项目说明制作/ })
  await user.click(caseRow)
  expect(screen.queryByRole('button', { name: /^去 .+ 办理$/ })).toBeNull()
  expect(within(caseRow).queryByRole('button', { name: '办理' })).toBeNull()
  expect(screen.getByRole('button', { name: /联络管理岗/ })).toBeVisible()

  // 回到首页待办行弹窗支持退回并校验必填原因
  await user.click(screen.getByText('首页', { selector: '.cw-shell__nav-label' }))
  const homeTable = await screen.findByRole('table', { name: '待办' })
  const reviewRow = within(homeTable).getByRole('row', { name: /签收项目说明/ })

  await user.click(within(reviewRow).getByRole('button', { name: '办理' }))
  const dialog = await screen.findByRole('dialog', { name: '办理 · 签收项目说明' })
  expect(dialog).toBeVisible()
  expect(within(dialog).getByText('林安')).toBeVisible()
  expect(within(dialog).getByText('v1')).toBeVisible()
  expect(await within(dialog).findByText('已核对项目说明，目标和验收条件齐全。')).toBeVisible()
  expect(within(dialog).getByText('列出核对结果')).toBeVisible()
  expect(within(dialog).getByRole('button', { name: '签收' })).toBeEnabled()

  await user.click(within(dialog).getByRole('button', { name: '退回' }))
  const confirmReturn = within(dialog).getByRole('button', { name: '确认退回' })
  expect(confirmReturn).toBeDisabled()

  await user.type(within(dialog).getByRole('textbox'), '  补齐目录  ')
  expect(confirmReturn).toBeEnabled()
  await user.click(confirmReturn)

  await waitFor(() =>
    expect(state.dispatchCalls.find(c => c.op === 'task.review')?.data).toEqual({
      project_id: 'demo',
      task_id: 'review',
      execution_id: 'delivery',
      artifact_id: 'report',
      version: 'v1',
      outcome: 'returned',
      note: '补齐目录',
    }),
  )
  await waitFor(() => expect(screen.queryByRole('dialog', { name: '办理 · 签收项目说明' })).toBeNull())
  await waitFor(() => expect(screen.getAllByText('已退回').length).toBeGreaterThan(0))
})

it('首页等你处理表格支持直接打开办理弹窗并签收', async () => {
  const user = userEvent.setup()
  const { state } = setup()
  const homeTable = await screen.findByRole('table', { name: '待办' })
  const reviewRow = within(homeTable).getByRole('row', { name: /签收项目说明/ })

  await user.click(within(reviewRow).getByRole('button', { name: '办理' }))
  const dialog = await screen.findByRole('dialog', { name: '办理 · 签收项目说明' })
  expect(await within(dialog).findByText('已核对项目说明，目标和验收条件齐全。')).toBeVisible()

  await user.click(within(dialog).getByRole('button', { name: '签收' }))
  await waitFor(() =>
    expect(state.dispatchCalls.find(c => c.op === 'task.review')?.data).toEqual({
      project_id: 'demo',
      task_id: 'review',
      execution_id: 'delivery',
      artifact_id: 'report',
      version: 'v1',
      outcome: 'accepted',
    }),
  )
  await waitFor(() => expect(screen.queryByRole('dialog', { name: '办理 · 签收项目说明' })).toBeNull())
  expect(await screen.findByText('已签收')).toBeVisible()
})

it('顶栏待办下拉菜单可打开对应办理弹窗发送回复，查看全部跳转项目空间', async () => {
  const user = userEvent.setup()
  const { state } = setup()
  const topBar = document.querySelector('.cw-shell__top') as HTMLElement
  const topBtn = await within(topBar).findByRole('button', { name: '待办 5' })
  await user.click(topBtn)

  const replyItem = await screen.findByRole('menuitem', { name: '审查任务书 · 待回复' })
  expect(screen.getByRole('menuitem', { name: '查看全部' })).toBeVisible()
  await user.click(replyItem)

  const dialog = await screen.findByRole('dialog', { name: '办理 · 审查任务书' })
  expect(within(dialog).getAllByText('周宁')).toHaveLength(2)
  expect(within(dialog).getByText('是否使用 Markdown？')).toBeVisible()
  const sendBtn = within(dialog).getByRole('button', { name: '发送' })
  expect(sendBtn).toBeDisabled()

  await user.type(within(dialog).getByRole('textbox'), '使用 Markdown')
  expect(sendBtn).toBeEnabled()
  await user.click(sendBtn)

  await waitFor(() =>
    expect(state.dispatchCalls.find(c => c.op === 'case.message')?.data).toEqual({
      project_id: 'demo',
      case_id: 'brief',
      text: '使用 Markdown',
      action: 'discuss',
    }),
  )
  await waitFor(() => expect(screen.queryByRole('dialog', { name: '办理 · 审查任务书' })).toBeNull())

  await user.click(await within(topBar).findByRole('button', { name: '待办 5' }))
  await user.click(await screen.findByRole('menuitem', { name: '查看全部' }))
  expect(await screen.findByRole('heading', { name: '演示项目', level: 1 })).toBeVisible()
})

it('按 Esc 关闭办理弹窗并将焦点返回触发按钮', async () => {
  const user = userEvent.setup()
  setup()
  const homeTable = await screen.findByRole('table', { name: '待办' })
  const reviewRow = within(homeTable).getByRole('row', { name: /签收项目说明/ })
  const triggerBtn = within(reviewRow).getByRole('button', { name: '办理' })

  await user.click(triggerBtn)
  expect(await screen.findByRole('dialog', { name: '办理 · 签收项目说明' })).toBeVisible()

  await user.keyboard('{Escape}')
  await waitFor(() => expect(screen.queryByRole('dialog', { name: '办理 · 签收项目说明' })).toBeNull())
  expect(triggerBtn).toHaveFocus()
})

it('快照模式下弹窗显示只读提示且操作按钮禁用', async () => {
  const user = userEvent.setup()
  setup('?data=snapshot')
  const homeTable = await screen.findByRole('table', { name: '待办' })
  const reviewRow = within(homeTable).getAllByRole('row').find(r => r.textContent?.includes('待签收'))!

  await user.click(within(reviewRow).getByRole('button', { name: '办理' }))
  const dialog = await screen.findByRole('dialog')
  expect(within(dialog).getByText('只读快照，不能办理')).toBeVisible()
  expect(within(dialog).getByRole('button', { name: '签收' })).toBeDisabled()
  expect(within(dialog).getByRole('button', { name: '退回' })).toBeDisabled()
})
