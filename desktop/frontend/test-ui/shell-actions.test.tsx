import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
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
  render(<UiProvider><ShellApp /></UiProvider>)
  return fixture
}
async function select(title: string) {
  fireEvent.click(await screen.findByText('首页', { selector: '.cw-shell__nav-label' }))
  const home = await screen.findByRole('table', { name: '待办' })
  fireEvent.click(within(home).getByRole('row', { name: new RegExp(title) }))
  const deskTable = await screen.findByRole('table', { name: /^(管理岗|员工)待办$/ })
  expect(deskTable).toBeVisible()
  fireEvent.click(within(deskTable).getByRole('row', { name: new RegExp(title) }))
}
function button(name: string | RegExp) { return screen.getByRole('button', { name }) }
async function projects() {
  fireEvent.click(await screen.findByRole('button', { name: /项目空间/ }))
}
it('项目空间 L2 使用统一任务列表（无空阶段列），并将指派对象和状态放在各自列，支持行内展开子任务', async () => {
  setup()
  await projects()
  fireEvent.click(await screen.findByLabelText(/进入项目 演示项目/))
  const table = within(await screen.findByRole('table', { name: '项目任务列表' }))
  expect(table.queryByRole('columnheader', { name: '阶段' })).toBeNull()
  // 展开「项目说明制作」查看子任务「签收项目说明」
  fireEvent.click(table.getByRole('button', { name: /展开 项目说明制作/ }))
  const headers = table.getAllByRole('columnheader')
  const cells = within(table.getByRole('row', { name: /签收项目说明/ })).getAllByRole('cell')
  expect(cells[headers.indexOf(table.getByRole('columnheader', { name: '状态' }))]).toHaveTextContent('待签收')
  expect(cells[headers.indexOf(table.getByRole('columnheader', { name: '指派对象' }))]).toHaveTextContent(/林安/)
})
it('签收回读后保持任务选中，并能查看对应版本的正文', async () => {
  setup()
  await select('签收项目说明')
  fireEvent.click(button('查看产物'))
  expect(await screen.findByText('已核对项目说明，目标和验收条件齐全。')).toBeVisible()
  fireEvent.click(button('关闭'))
  fireEvent.click(button('签收'))
  fireEvent.click(button('确认签收'))
  await waitFor(() => expect(document.querySelector('.cw-shell__page-header-status')).toHaveTextContent('已签收 · 签收项目说明'))
  expect(screen.getByRole('row', { name: /签收项目说明/ })).toHaveClass('ui-data-table__row--selected')
})
it('退回需确认并填写具体意见', async () => {
  const { state } = setup()
  await select('签收项目说明')
  fireEvent.click(button('退回'))
  expect(button('确认退回')).toBeDisabled()
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '  补齐目录  ' } })
  expect(state.dispatchCalls.filter(c => c.op === 'task.review')).toHaveLength(0)
  fireEvent.click(button('确认退回'))
  await waitFor(() => expect(state.dispatchCalls.find(c => c.op === 'task.review')?.data).toEqual({
    project_id: 'demo', task_id: 'review', execution_id: 'delivery', artifact_id: 'report', version: 'v1', outcome: 'returned', note: '补齐目录',
  }))
})
it('按状态提供一个主操作，确认员工后派发或改派', async () => {
  const { state } = setup()
  for (const [title, label] of [['签收项目说明','签收'], ['修订项目说明','处理'], ['梳理支付回调时序图','派发'], ['审查任务书','回复']]) {
    await select(title)
    await screen.findByRole('button', { name: label })
    const bar = document.querySelector('.cw-shell__page-header')!
    expect(bar.querySelectorAll('.ui-button--primary')).toHaveLength(1)
    expect(bar.querySelectorAll('button:not(.ui-button--primary)').length).toBeLessThanOrEqual(2)
  }
  await select('梳理支付回调时序图')
  fireEvent.click(button('派发'))
  expect(state.dispatchCalls.some(c => c.op === 'task.dispatch' && c.data.task_id === 'queue')).toBe(false)
  fireEvent.click(button('确认派发'))
  await waitFor(() => expect(state.dispatchCalls.find(c => c.op === 'task.dispatch' && c.data.task_id === 'queue')?.data)
    .toEqual({ project_id: 'demo', task_id: 'queue', employee_id: 'architect-emp' }))

  await select('修订项目说明')
  fireEvent.click(button('处理'))
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'architect-emp' } })
  expect(state.dispatchCalls.some(c => c.op === 'task.dispatch' && c.data.task_id === 'retry')).toBe(false)
  fireEvent.click(button('确认改派'))
  await waitFor(() => expect(state.dispatchCalls.find(c => c.op === 'task.dispatch' && c.data.task_id === 'retry')?.data)
    .toEqual({ project_id: 'demo', task_id: 'retry', employee_id: 'architect-emp' }))
})
it('回复经理后按回读的方案版本确认派发', async () => {
  const { state } = setup()
  await select('审查任务书')
  fireEvent.click(await screen.findByRole('button', { name: '回复' }))
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '使用 Markdown' } })
  fireEvent.click(button('发送'))
  fireEvent.click(await screen.findByRole('button', { name: '派发' }))
  expect(state.dispatchCalls.some(c => c.op === 'case.dispatch')).toBe(false)
  fireEvent.click(button('确认派发'))
  await waitFor(() => expect(state.dispatchCalls.find(c => c.op === 'case.dispatch')?.data)
    .toEqual({ project_id: 'demo', case_id: 'brief', version: 2 }))
})
it('提交期间锁定，桥报错保留真实原因并可重试', async () => {
  const { bridge, state } = setup()
  const call = bridge.CallMVP!
  let release!: () => void
  let attempts = 0
  bridge.CallMVP = async raw => {
    if (JSON.parse(raw).op === 'task.review' && ++attempts === 1) {
      await new Promise<void>(resolve => { release = resolve })
      return JSON.stringify({ ok: false, error: { code: 'conflict', message: '版本锁正被占用' } })
    }
    return call(raw)
  }
  await select('签收项目说明')
  fireEvent.click(button('签收'))
  fireEvent.click(button('确认签收'))
  expect(button('确认签收')).toBeDisabled()
  fireEvent.click(button('确认签收'))
  expect(attempts).toBe(1)
  release()
  expect(await screen.findByRole('alert')).toHaveTextContent('版本锁正被占用')
  fireEvent.click(button('确认签收'))
  await waitFor(() => expect(state.tasksByProject.demo[0].state).toBe('accepted'))
})
it('快照即使有桌面宿主也禁止办理', async () => {
  const { state } = setup('?data=snapshot')
  const pending = await screen.findByRole('table', { name: '待办' })
  fireEvent.click(within(pending).getAllByRole('row').find(row => row.textContent?.includes('待签收'))!)
  expect(await screen.findByRole('table', { name: '管理岗待办' })).toBeVisible()
  const heading = screen.getByRole('heading', { name: /办理$/ })
  expect(within(heading.parentElement!).getByText('只读快照', { selector: 'span' })).toBeVisible()
  expect(screen.queryByText(/只读快照/, { selector: 'p' })).toBeNull()
  const buttons = await screen.findAllByRole('button', { name: /只读快照，不能办理/ })
  for (const b of buttons) { expect(b).toBeDisabled(); fireEvent.click(b) }
  expect(state.dispatchCalls).toEqual([])
})
it('演示模式隔离真实宿主', async () => {
  const { state } = setup('?data=demo')
  expect(await screen.findByText('演示数据 · 操作只改内存，不会真正执行')).toBeVisible()
  await select('签收项目说明')
  fireEvent.click(button('签收'))
  fireEvent.click(within(screen.getByRole('dialog')).getByText('确认签收'))
  await waitFor(() => expect(document.querySelector('.cw-shell__page-header-status')).toHaveTextContent('已签收'))
  expect(state.dispatchCalls).toEqual([])
})

it('首页按执行员工显示负责人，点击交付进入项目经理岗位并保留同一对象', async () => {
  setup()
  const home = await screen.findByRole('table', { name: '待办' })
  expect(screen.queryByRole('button', { name: /^(签收|退回|回复|派发)$/ })).toBeNull()
  const row = within(home).getByRole('row', { name: /签收项目说明/ })
  expect(row).toHaveTextContent('林安')
  expect(within(home).getByRole('row', { name: /审查任务书/ })).toHaveTextContent('周宁')
  fireEvent.click(row)
  expect(screen.getByRole('heading', { name: '周宁 · 办理' })).toBeVisible()
  expect(screen.getByRole('row', { name: /签收项目说明/ })).toHaveClass('ui-data-table__row--selected')
  expect(document.querySelector('.cw-shell__inspector')).toHaveTextContent('签收项目说明')
  expect(screen.queryByRole('row', { name: /整理交付目录/ })).toBeNull()
})

it('单人任务进入绑定员工办理，后退回到首页；团队页管理组成员待办可筛选失败待处理', async () => {
  setup()
  const home = await screen.findByRole('table', { name: '待办' })
  fireEvent.click(within(home).getByRole('row', { name: /梳理支付回调时序图/ }))
  expect(screen.getByRole('heading', { name: '陈实 · 办理' })).toBeVisible()
  expect(screen.getByRole('table', { name: '员工待办' })).toBeVisible()
  expect(screen.queryByText('未归属管理组 · 办理')).toBeNull()
  expect(screen.getByRole('row', { name: /梳理支付回调时序图/ })).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: /后退/ }))
  expect(screen.getByRole('heading', { name: '首页' })).toBeVisible()
  fireEvent.click(button('团队'))
  const main = document.querySelector('.cw-shell__team-page') as HTMLElement
  fireEvent.click(within(main).getByRole('button', { name: /^待办 / }))
  fireEvent.click(screen.getByRole('button', { name: /失败待处理/ }))
  expect(screen.getByRole('row', { name: /修订项目说明/ })).toBeVisible()
  expect(screen.queryByRole('row', { name: /签收项目说明/ })).toBeNull()
})
