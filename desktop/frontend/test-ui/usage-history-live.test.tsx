import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import fixture from './fixtures/token-usage-history.json'
import { createMVPClient } from '../src/features/bridge'
import type { Channel } from '../src/features/types'
import { usageRange } from '../src/features/usageRange'
import { createFixtureBridge } from '../src/shell/dev/fixtureBridge'
import { ShellApp } from '../src/shell/ShellApp'
import { UiProvider } from '../src/ui'

const now = new Date('2026-12-05T15:59:59Z')
const project = { id: 'mvp-project-1', name: '真实项目', directory: '/repo/crew' }
const channels: Channel[] = [
  { id: 'codex', name: 'Codex 订阅', provider: 'codex', enabled: true },
  { id: 'antigravity', name: 'Antigravity 订阅', provider: 'antigravity', enabled: true },
]

function setupDesktop(
  callUsage: (data: Record<string, unknown>) => Promise<string>,
) {
  const { bridge } = createFixtureBridge({
    projects: [project],
    channelsByProject: { [project.id]: channels },
  })
  const handlers: Record<string, (data: Record<string, unknown>) => Promise<string>> = {
    'usage.history.read': callUsage,
  }
  window.history.replaceState({}, '', '/')
  window.go = {
    main: {
      Desktop: {
        CallMVP: async (raw: string) => {
          const req = JSON.parse(raw) as { op: string; data: Record<string, unknown> }
          const handler = handlers[req.op]
          return handler ? handler(req.data) : bridge.CallMVP!(raw)
        },
      },
    },
  }
  return render(
    <UiProvider>
      <ShellApp />
    </UiProvider>,
  )
}

afterEach(() => {
  cleanup()
  delete window.go
  window.history.replaceState({}, '', '/')
  vi.useRealTimers()
})

describe('usageRange', () => {
  it('返回最近 7 个本地日区间并带本地时区偏移', () => {
    expect(usageRange(now, 'Asia/Taipei')).toEqual({
      tz: 'Asia/Taipei',
      from: '2026-11-29T00:00:00+08:00',
      to: '2026-12-05T23:59:59+08:00',
    })
    expect(usageRange(new Date('2026-12-06T01:01:11+08:00'), 'Asia/Taipei')).toEqual({
      tz: 'Asia/Taipei',
      from: '2026-11-30T00:00:00+08:00',
      to: '2026-12-06T01:01:11+08:00',
    })
    expect(usageRange(new Date('2026-03-09T12:00:00Z'), 'America/New_York')).toEqual({
      tz: 'America/New_York',
      from: '2026-03-03T00:00:00-05:00',
      to: '2026-03-09T08:00:00-04:00',
    })
  })
})

describe('readUsageHistory bridge', () => {
  it('仅传 from/to/tz（不传 project_id 与 channel_ids），未知操作返回 null', async () => {
    const calls: Array<{ op: string; data: Record<string, unknown> }> = []
    const client = createMVPClient(() => ({
      CallMVP: async (raw: string) => {
        const req = JSON.parse(raw) as { op: string; data: Record<string, unknown> }
        calls.push(req)
        return JSON.stringify({
          ok: false,
          error: { code: 'invalid_request', message: '未知操作：usage.history.read' },
        })
      },
    }))
    const range = {
      from: '2026-11-29T00:00:00+08:00',
      to: '2026-12-05T23:59:59+08:00',
      tz: 'Asia/Taipei',
    }
    const result = await client.readUsageHistory(range)
    expect(result).toBeNull()
    expect(calls).toEqual([{ op: 'usage.history.read', data: range }])
    expect(Object.keys(calls[0].data)).toEqual(['from', 'to', 'tz'])
  })

  it('fixtureBridge 默认返回未知操作（null），开启 preview=tokens 时返回 fixture', async () => {
    const range = {
      from: '2026-11-29T00:00:00+08:00',
      to: '2026-12-05T23:59:59+08:00',
      tz: 'Asia/Taipei',
    }
    const { bridge } = createFixtureBridge({ projects: [project] })
    const client = createMVPClient(() => bridge)
    window.history.replaceState({}, '', '/')
    expect(await client.readUsageHistory(range)).toBeNull()

    window.history.replaceState({}, '', '?data=demo&preview=tokens')
    expect(await client.readUsageHistory(range)).toEqual(fixture)
  })
})

describe('ShellApp 真实 token 用量接入', () => {
  it('(a) 真实历史在首页渲染精确总计且不显示预览标签', async () => {
    const usageCalls: Array<Record<string, unknown>> = []
    setupDesktop(async (data) => {
      usageCalls.push(data)
      return JSON.stringify({ ok: true, data: fixture })
    })

    const card = within(await screen.findByRole('region', { name: 'token 消耗' }))
    expect(await card.findByRole('button', { name: '真实消耗 96.5K' })).toBeVisible()
    expect(card.getByRole('button', { name: '请求数 58' })).toBeVisible()
    expect(card.getByRole('button', { name: '缓存命中率 29.0%' })).toBeVisible()
    expect(card.getByTitle('96,500')).toBeInTheDocument()
    expect(card.getByTitle('58')).toBeInTheDocument()
    expect(card.getByTitle('41,000')).toBeInTheDocument()
    expect(card.getByTitle('27,500')).toBeInTheDocument()
    expect(card.getByTitle('8,000')).toBeInTheDocument()
    expect(card.getByTitle('20,000')).toBeInTheDocument()
    expect(screen.queryByText('预览数据')).toBeNull()
    expect(usageCalls).toHaveLength(1)
  })

  it('(b) bridge 解析为 null 时首页显示「token 消耗未知」且无预览标签', async () => {
    setupDesktop(async () =>
      JSON.stringify({
        ok: false,
        error: { code: 'invalid_request', message: '未知操作：usage.history.read' },
      }),
    )

    const card = within(await screen.findByRole('region', { name: 'token 消耗' }))
    expect(await card.findByText('未知')).toBeVisible()
    expect(card.getByText('token 消耗')).toBeVisible()
    expect(card.getByText('暂无 Crew 员工用量采样')).toBeVisible()
    expect(screen.queryByText('预览数据')).toBeNull()
  })

  it('(c) 成功后每 5 分钟可见时刷新一次，失败时保留上次精确数值', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
    vi.setSystemTime(now)

    const usageCalls: Array<Record<string, unknown>> = []
    const responses = [
      JSON.stringify({ ok: true, data: fixture }),
      JSON.stringify({ ok: false, error: { code: 'unavailable', message: '用量读取失败' } }),
    ]

    setupDesktop(async (data) => {
      usageCalls.push(data)
      return responses[usageCalls.length - 1]
    })

    const card = within(await screen.findByRole('region', { name: 'token 消耗' }))
    expect(await card.findByRole('button', { name: '真实消耗 96.5K' })).toBeVisible()
    expect(card.getByRole('button', { name: '请求数 58' })).toBeVisible()
    expect(card.getByRole('button', { name: '缓存命中率 29.0%' })).toBeVisible()
    expect(usageCalls).toHaveLength(1)

    await vi.advanceTimersByTimeAsync(5 * 60 * 1000)

    expect(usageCalls).toHaveLength(2)
    expect(card.getByRole('button', { name: '真实消耗 96.5K' })).toBeVisible()
    expect(card.getByRole('button', { name: '请求数 58' })).toBeVisible()
    expect(card.getByRole('button', { name: '缓存命中率 29.0%' })).toBeVisible()
    expect(screen.queryByText('预览数据')).toBeNull()
  })
})
