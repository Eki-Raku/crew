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
  fireEvent.click(await screen.findByRole('option', { name: new RegExp(title) }))
}
function button(name: string) { return screen.getByRole('button', { name }) }
async function projects() {
  fireEvent.click(await screen.findByRole('button', { name: /项目空间/ }))
}
it('签收回读后保持任务选中，并能查看对应版本的正文', async () => {
  setup()
  await projects()
  await select('签收项目说明')
  fireEvent.click(button('查看产物'))
  expect(await screen.findByText('已核对项目说明，目标和验收条件齐全。')).toBeVisible()
  fireEvent.click(button('关闭'))
  fireEvent.click(button('签收'))
  fireEvent.click(button('确认签收'))
  await waitFor(() => expect(document.querySelector('.cw-shell__page-header-status')).toHaveTextContent('已签收 · 签收项目说明'))
  expect(screen.getByRole('option', { name: /签收项目说明/ })).toHaveAttribute('aria-selected', 'true')
})
it('退回需确认并填写具体意见', async () => {
  const { state } = setup()
  await projects()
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
  await projects()
  for (const [title, label] of [['签收项目说明','签收'], ['修订项目说明','处理'], ['整理交付目录','派发'], ['审查任务书','回复']]) {
    await select(title)
    await screen.findByRole('button', { name: label })
    const bar = document.querySelector('.cw-shell__page-header')!
    expect(bar.querySelectorAll('.ui-button--primary')).toHaveLength(1)
    expect(bar.querySelectorAll('button:not(.ui-button--primary)').length).toBeLessThanOrEqual(2)
  }
  for (const [title, action, id] of [['整理交付目录','派发','queue'], ['修订项目说明','处理','retry']]) {
    await select(title)
    fireEvent.click(button(action))
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'editor' } })
    expect(state.dispatchCalls.some(c => c.op === 'task.dispatch' && c.data.task_id === id)).toBe(false)
    fireEvent.click(button(action === '派发' ? '确认派发' : '确认改派'))
    await waitFor(() => expect(state.dispatchCalls.find(c => c.op === 'task.dispatch' && c.data.task_id === id)?.data)
      .toEqual({ project_id: 'demo', task_id: id, employee_id: 'editor' }))
  }
})
it('回复经理后按回读的方案版本确认派发', async () => {
  const { state } = setup()
  await projects()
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
  await projects()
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
  const buttons = await screen.findAllByRole('button', { name: /只读快照，不能办理/ })
  for (const b of buttons) { expect(b).toBeDisabled(); fireEvent.click(b) }
  expect(state.dispatchCalls).toEqual([])
})
it('演示模式隔离真实宿主', async () => {
  const { state } = setup('?data=demo')
  expect(await screen.findByText('演示数据 · 操作只改内存，不会真正执行')).toBeVisible()
  await projects()
  await select('签收项目说明')
  fireEvent.click(button('签收'))
  fireEvent.click(within(screen.getByRole('dialog')).getByText('确认签收'))
  await waitFor(() => expect(document.querySelector('.cw-shell__page-header-status')).toHaveTextContent('已签收'))
  expect(state.dispatchCalls).toEqual([])
})
