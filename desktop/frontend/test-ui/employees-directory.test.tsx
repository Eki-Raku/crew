import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import request from '../../../contracts/testdata/mvp-monitor/employees.request.json'
import response from '../../../contracts/testdata/mvp-monitor/employees.response.json'
import invalid from '../../../contracts/testdata/mvp-monitor/employees.error.json'
import { createMVPClient } from '../src/features/bridge'
import type { EmployeePage } from '../src/features/types'
import { EmployeesPage } from '../src/shell/EmployeesPage'
import { ShellApp } from '../src/shell/ShellApp'
import { createFixtureBridge } from '../src/shell/dev/fixtureBridge'
import { UiProvider } from '../src/ui'

const rawPage = response.data as unknown as EmployeePage
const review: EmployeePage['employees'][number] = {
  ...rawPage.employees[0],
  teams: [{ team_id: 'team-review', team_name: '复核团队', group: 'execution' }],
}
const audit: EmployeePage['employees'][number] = {
  ...review,
  id: 'mvp-employee-audit-01',
  channel_id: 'codex',
  channel_key: 'codex',
  channel_name: 'Codex 订阅',
  position_id: 'mvp-position-audit-01',
  position_name: '审查',
  teams: [{ team_id: 'team-audit', team_name: '审计团队', group: 'execution' }],
  model: 'atlas',
}
const page: EmployeePage = { ...rawPage, total: 2, employees: [audit, review] }
const base = { op: request.op, data: { enabled: request.data.enabled, limit: request.data.limit } }
const next = { op: request.op, data: { ...base.data, page_cursor: 'next' } }
const first = { ok: true, data: { ...page, employees: [audit], next_page_cursor: 'next' } }
const last = { ok: true, data: { ...page, employees: [review] } }
const unavailable = { ok: false, error: { code: 'unavailable', message: '读取失败' } }

afterEach(() => { cleanup(); delete window.go })

function sequence(...replies: unknown[]) {
  const calls: unknown[] = []
  const client = createMVPClient(() => ({
    async CallMVP(raw) {
      calls.push(JSON.parse(raw))
      return JSON.stringify(replies.shift())
    },
  }))
  return { client, calls }
}

it('按原筛选读取两页，保留同名员工及顺序', async () => {
  const { client, calls } = sequence(first, last)
  expect(await client.readEmployees()).toEqual(page)
  expect(calls).toEqual([base, next])
})

it('游标失效后丢弃旧页，从头重读一次', async () => {
  const { client, calls } = sequence(first, invalid.response, first, last)
  expect(await client.readEmployees()).toEqual(page)
  expect(calls).toEqual([base, next, base, next])
  const repeated = sequence(first, invalid.response, first, invalid.response)
  await expect(repeated.client.readEmployees()).rejects.toMatchObject(invalid.response.error)
  expect(repeated.calls).toEqual([base, next, base, next])
})

it.each(['unknown_op', 'invalid_request'])('首页 %s 返回 null', async code => {
  const { client, calls } = sequence({ ok: false, error: { code, message: code } })
  expect(await client.readEmployees()).toBeNull()
  expect(calls).toEqual([base])
})

it('十页仍有游标时报错', async () => {
  const { client, calls } = sequence(...Array(10).fill(first))
  await expect(client.readEmployees()).rejects.toThrow('员工目录超过 10 页。')
  expect(calls).toEqual([base, ...Array(9).fill(next)])
})

const metadata = () => Array.from(document.querySelectorAll('.cw-shell__employee-icon-meta'), row => row.textContent)
const both = ['审计团队 · 执行组 · Codex · atlas', '复核团队 · 执行组 · Antigravity · 渠道默认模型']

it('按员工所属团队分组，精确显示组名和人数', async () => {
  render(<UiProvider><EmployeesPage directory={page} /></UiProvider>)
  expect(screen.getAllByText('Alice 林')).toHaveLength(2)
  expect(metadata()).toEqual(both)
  expect(screen.getByTitle('Codex 订阅')).toHaveTextContent('Codex')
  expect(screen.getByTitle('Antigravity 订阅')).toHaveTextContent('Antigravity')
  expect(screen.getAllByText('额度未知')).toHaveLength(2)
  expect(screen.queryByText(/最近活动/)).toBeNull()
  const user = userEvent.setup()
  await user.click(screen.getByRole('button', { name: '分组：不分组' }))
  await user.click(screen.getByRole('menuitem', { name: '按团队' }))
  expect(Array.from(document.querySelectorAll('.ui-grouped-list__group-header'), h =>
    Array.from(h.children, child => child.textContent))).toEqual([['审计团队', '1'], ['复核团队', '1']])
})

it('按渠道默认模型筛选，姓名搜索忽略大小写和两端空白', () => {
  render(<UiProvider><EmployeesPage directory={page} /></UiProvider>)
  expect(screen.queryByText(/未知模型/)).toBeNull()
  const chip = screen.getByRole('button', { name: '渠道默认模型' })
  fireEvent.click(chip)
  expect(metadata()).toEqual([both[1]])
  expect(screen.getByText('1 / 2')).toBeVisible()
  fireEvent.click(chip)
  const search = screen.getByPlaceholderText('按名字搜索')
  fireEvent.change(search, { target: { value: '  LiCe 林  ' } })
  expect(metadata()).toEqual(both)
  fireEvent.change(search, { target: { value: '审计项目' } })
  expect(metadata()).toEqual([])
  expect(screen.getByText('0 / 2')).toBeVisible()
})

async function desktop(read: () => unknown) {
  const { bridge } = createFixtureBridge({
    projects: [{ id: 'p-1', name: '审计项目', directory: '/example/p-1' }],
    positions: page.employees.map((e) => ({
      id: e.position_id,
      name: e.position_name,
      prompt: '',
      group: e.teams[0]?.group ?? 'execution',
    })),
    employees: page.employees.map((e) => ({
      id: e.id,
      name: e.name,
      position_id: e.position_id,
      channel_id: e.channel_id,
      model: e.model ?? '',
      effort: '',
      instructions: '',
      enabled: e.enabled,
    })),
    teams: page.employees.flatMap((e) =>
      e.teams.map((t) => ({
        id: t.team_id,
        name: t.team_name,
        description: '',
        roles: [{ position_id: e.position_id, group: t.group }],
        members: [{ employee_id: e.id, group: t.group }],
      })),
    ),
  })
  window.history.replaceState({}, '', '/')
  window.go = { main: { Desktop: { CallMVP: async raw =>
    JSON.parse(raw).op === request.op ? JSON.stringify(read()) : bridge.CallMVP!(raw) } } }
  render(<UiProvider><ShellApp /></UiProvider>)
  await screen.findByRole('heading', { name: '首页' })
  fireEvent.click(screen.getByText('员工', { selector: '.cw-shell__nav-label' }))
}

it('点击另一员工后显示该员工的 Inspector', async () => {
  await desktop(() => ({ ok: true, data: page }))
  const rowMeta = await screen.findByText((_, el) =>
    el?.classList.contains('cw-shell__employee-icon-meta') === true && el.textContent === both[1])
  fireEvent.click(rowMeta.closest('button')!)
  const inspector = within(document.querySelector('.cw-shell__inspector-empty') as HTMLElement)
  expect(inspector.getByText('Alice 林')).toBeVisible()
  expect(inspector.getByText('复核团队')).toBeVisible()
  expect(inspector.getByText('复查')).toBeVisible()
})

it('目录刷新失败保留上一次的两行', async () => {
  let failed = false
  await desktop(() => failed ? unavailable : { ok: true, data: page })
  expect(metadata()).toEqual(both)
  failed = true
  expect(await screen.findByText('刷新失败，显示上次员工目录', {}, { timeout: 4000 })).toBeVisible()
  expect(metadata()).toEqual(both)
})

it('首次读取失败回退到全局员工', async () => {
  await desktop(() => unavailable)
  expect(await screen.findByText('员工目录读取失败')).toBeVisible()
  expect(screen.getAllByText('Alice 林')).toHaveLength(2)
  expect(screen.getByText('2 / 2')).toBeVisible()
})

it('员工页列出已停用员工（排在启用员工后、带已停用标签）、计入总数并支持菜单启用', async () => {
  const user = userEvent.setup()
  const onToggle = vi.fn()
  const onEdit = vi.fn()
  render(
    <UiProvider>
      <EmployeesPage
        project={{
          id: 'p1',
          name: '演示项目',
          tasks: [],
          cases: [],
          channels: [{ id: 'ch-1', name: 'Codex', provider: 'codex', enabled: true }],
          positions: [{ id: 'pos-1', name: '工程师', prompt: '', group: 'execution' }],
          employees: [
            { id: 'emp-off', name: '陈默', positionId: 'pos-1', group: 'execution', channelId: 'ch-1', enabled: false, model: 'gpt-5.4' },
            { id: 'emp-on', name: '林岚', positionId: 'pos-1', group: 'execution', channelId: 'ch-1', enabled: true, model: 'gpt-5.4' },
          ],
        }}
        onEditEmployee={onEdit}
        onToggleEmployeeEnabled={onToggle}
      />
    </UiProvider>,
  )

  expect(screen.getByText('2 / 2')).toBeVisible()

  const rows = Array.from(document.querySelectorAll('.cw-shell__employee-row-wrap'))
  expect(rows).toHaveLength(2)
  expect(rows[0]).toHaveTextContent('林岚')
  expect(rows[0]).not.toHaveAttribute('data-disabled')
  expect(rows[1]).toHaveTextContent('陈默')
  expect(rows[1]).toHaveAttribute('data-disabled', 'true')
  expect(within(rows[1] as HTMLElement).getByText('已停用')).toBeInTheDocument()

  // 行菜单「启用」触发启用回调
  const menuBtn = screen.getByRole('button', { name: '陈默 操作' })
  fireEvent.pointerDown(menuBtn, { button: 0, ctrlKey: false, pointerType: 'mouse' })
  await user.click(await screen.findByRole('menuitem', { name: '启用' }))
  expect(onToggle).toHaveBeenCalledWith('emp-off', true)
})
