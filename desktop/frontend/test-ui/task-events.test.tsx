import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import golden from '../../../contracts/testdata/mvp-monitor/task-events.response.json'
import { createMVPClient } from '../src/features/bridge'
import type { TaskEventPage } from '../src/features/types'
import { eventRange, weeklyEvents } from '../src/shell/dashboardData'
import { createFixtureBridge } from '../src/shell/dev/fixtureBridge'
import { ShellApp } from '../src/shell/ShellApp'
import { UiProvider } from '../src/ui'

const page = golden.data as TaskEventPage
const now = new Date(page.generated_at)
const range = eventRange(now)
afterEach(() => { cleanup(); delete window.go; vi.useRealTimers() })

it('按台北日界和事件发生时间统计各系列', () => {
  const events = page.events.map(event => event.type === 'returned' || event.type === 'failed'
    ? { ...event, at: '2026-12-04T15:59:59Z' } : event)
  expect(range).toEqual({ tz: 'Asia/Taipei', from: '2026-11-29T00:00:00+08:00', to: '2026-12-06T00:00:00+08:00' })
  const report = weeklyEvents(events, now, page.tz, 'complete')
  expect(report.data.map(({ label, value }) => [label, value])).toEqual([
    ['11-29', [0, 0, 0, 0, 0]], ['11-30', [0, 0, 0, 0, 0]], ['12-01', [0, 0, 0, 0, 0]],
    ['12-02', [0, 0, 0, 0, 0]], ['12-03', [0, 0, 0, 0, 0]], ['12-04', [0, 0, 1, 1, 0]], ['12-05', [2, 1, 0, 0, 0]],
  ])
  expect(report.activity.filter(item => item.label === '领取')).toHaveLength(1)
  const partial = weeklyEvents(events, now, page.tz, 'partial').data
  expect(partial.map(row => row.label)).toEqual(report.data.map(row => row.label))
  expect(partial.map(row => row.value)).toEqual(report.data.map(row => row.value.some(Boolean) ? row.value : []))
  expect(partial.filter(row => row.value.length === 0)).toHaveLength(report.data.filter(row => !row.value.some(Boolean)).length)
  expect(eventRange(new Date('2026-03-09T12:00:00Z'), 'America/New_York')).toEqual({
    tz: 'America/New_York', from: '2026-03-03T00:00:00-05:00', to: '2026-03-10T00:00:00-04:00',
  })
})

function desktop(call: (raw: string) => Promise<string>) {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(now)
  window.history.replaceState({}, '', '/')
  window.go = { main: { Desktop: { CallMVP: call } } }
  render(<UiProvider><ShellApp /></UiProvider>)
}
const project = { id: page.project_id, name: '历史项目', directory: '/example' }
const bars = () => Array.from(screen.getByRole('img', { name: '柱状图，7 个数据点' }).querySelectorAll('rect'), r => r.textContent)

it('两页全部读完再展示，后续刷新翻页失败保留旧图和动态', async () => {
  const { bridge } = createFixtureBridge({ projects: [project] })
  const requests: unknown[] = []
  let reads = 0
  desktop(async raw => {
    const { op, data } = JSON.parse(raw)
    if (op !== 'task.events.read') return bridge.CallMVP!(raw)
    requests.push(data)
    if (!data.page_cursor) {
      reads++
      return JSON.stringify({ ok: true, data: { ...page, events: reads === 1 ? page.events.slice(0, 3) : [], next_page_cursor: 'next' } })
    }
    if (reads > 1) return JSON.stringify({ ok: false, error: { code: 'invalid_request', message: '分页失败' } })
    return JSON.stringify({ ok: true, data: { ...page, events: page.events.slice(3) } })
  })
  expect(await screen.findByText('另有 1 条结果缺时间')).toBeVisible()
  const base = { ...range, project_id: project.id, limit: 500 }
  expect(requests.slice(0, 2)).toEqual([base, { ...base, page_cursor: 'next' }])
  const expected = ['12-05 - 交付: 2', '12-05 - 签收通过: 1', '12-05 - 退回: 1', '12-05 - 失败: 1', '12-05 - 新建任务: 0']
  expect(bars()).toEqual(expected)
  expect(await screen.findByText('刷新失败，显示上次事件记录', {}, { timeout: 4000 })).toBeVisible()
  expect(bars()).toEqual(expected)
  expect(document.querySelectorAll('.cw-shell__activity-row')).toHaveLength(6)
})

it('旧宿主不支持事件查询时显示快照交付', async () => {
  const { bridge, state } = createFixtureBridge({ projects: [project], tasksByProject: { [project.id]: [{
    id: 'task', title: '旧交付', objective: '', acceptance: [], state: 'delivered', executions: [{
      id: 'e', employee_id: 'employee', channel_id: 'channel', state: 'delivered',
      delivery: { occurred_at: page.generated_at },
    }],
  }] } })
  desktop(raw => bridge.CallMVP!(raw))
  const chart = await screen.findByRole('img', { name: '柱状图，7 个数据点' })
  expect(chart).toHaveTextContent('12-05 - 交付: 1')
  expect(state.dispatchCalls.some(req => req.op === 'task.events.read')).toBe(true)
})

it('超过二十页返回错误', async () => {
  const CallMVP = vi.fn(async () => JSON.stringify({ ok: true, data: { ...page, next_page_cursor: 'more' } }))
  await expect(createMVPClient(() => ({ CallMVP })).readTaskEvents(project.id, range)).rejects.toThrow('超过 20 页')
  expect(CallMVP).toHaveBeenCalledTimes(20)
})
