import { afterEach, describe, expect, it, vi } from 'vitest'
import { bridgeMode, buildEnvelope, call, callMVP, createBridge, invoke } from '../src/app/bridge'
import { createMVPClient } from '../src/features/bridge'
import type { DesktopBindings } from '../src/app/bridge'

function setWindowDesktop(bindings: DesktopBindings | undefined): void {
  if (bindings) {
    window.go = { main: { Desktop: bindings } }
  } else {
    delete window.go
  }
}

afterEach(() => {
  setWindowDesktop(undefined)
})

describe('bridge', () => {
  it('浏览器环境下判定为 browser 且调用返回 unavailable', async () => {
    expect(bridgeMode()).toBe('browser')
    const result = await call('CallOrganization', 'workspace.read', {})
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error.channel).toBe('unavailable')
      expect(result.error.code).toBe('unavailable')
    }
  })

  it('信封请求符合 crew.v1 结构', () => {
    const parsed = JSON.parse(buildEnvelope('project.read', { project: 'p' }, 'rid-1')) as Record<string, unknown>
    expect(parsed).toMatchObject({ version: 'crew.v1', kind: 'request', request_id: 'rid-1', op: 'project.read' })
    expect(parsed.data).toEqual({ project: 'p' })
  })

  it('成功响应返回 data（实时读取 window.go.main.Desktop）', async () => {
    setWindowDesktop({
      CallOrganization: async () =>
        JSON.stringify({ version: 'crew.v1', kind: 'response', ok: true, data: { projects: [] } }),
    })
    expect(bridgeMode()).toBe('desktop')
    const result = await call<{ projects: unknown[] }>('CallOrganization', 'project.read', {})
    expect(result).toEqual({ ok: true, data: { projects: [] } })
  })

  it('领域拒绝（ok:false）归一为 domain 通道', async () => {
    setWindowDesktop({
      CallOrganization: async () =>
        JSON.stringify({ ok: false, error: { code: 'revision_conflict', detail: '版本冲突' } }),
    })
    const result = await call('CallOrganization', 'goal.record', {})
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error).toEqual({ code: 'revision_conflict', detail: '版本冲突', channel: 'domain' })
    }
  })

  it('Promise reject 归一为 reject 通道', async () => {
    setWindowDesktop({
      CallOrganization: async () => {
        throw new Error('未知的组织操作')
      },
    })
    const result = await call('CallOrganization', 'unknown.op', {})
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error.channel).toBe('reject')
      expect(result.error.detail).toContain('未知的组织操作')
    }
  })

  it('有类型方法透传参数', async () => {
    const spy = vi.fn(async (employee: string, message: string, onboarding: boolean) => [
      { employee, message, onboarding },
    ])
    setWindowDesktop({ SendManagement: spy as unknown as (e: string, m: string, o: boolean) => Promise<unknown> })
    const result = await invoke<unknown[]>('SendManagement', '样例经理', '你好', true)
    expect(spy).toHaveBeenCalledWith('样例经理', '你好', true)
    expect(result.ok).toBe(true)
  })

  it('createBridge 支持显式工厂注入且不影响全局 window.go', async () => {
    const spy = vi.fn(async () => JSON.stringify({ ok: true, data: { projects: [] } }))
    const isolated = createBridge(() => ({ CallMVP: spy }))
    expect(bridgeMode()).toBe('browser')
    expect(isolated.mode()).toBe('desktop')
    const res = await isolated.callMVP<{ projects: unknown[] }>('workspace.read', {})
    expect(res).toEqual({ ok: true, data: { projects: [] } })
    expect(spy).toHaveBeenCalledTimes(1)
  })

  it('callMVP 解析 error.message 并支持固定 requestId 重试幂等', async () => {
    const received: string[] = []
    setWindowDesktop({
      CallMVP: async (raw) => {
        received.push(raw)
        return JSON.stringify({ ok: false, error: { code: 'channel_disabled', message: '所选员工的订阅渠道已停用。' } })
      },
    })
    const res = await callMVP('task.dispatch', { project_id: 'p1', task_id: 't1', employee_id: 'e1' }, { requestId: 'req-fixed-1' })
    expect(res).toEqual({
      ok: false,
      error: { code: 'channel_disabled', detail: '所选员工的订阅渠道已停用。', channel: 'domain' },
    })
    expect(JSON.parse(received[0])).toEqual({
      op: 'task.dispatch',
      request_id: 'req-fixed-1',
      data: { project_id: 'p1', task_id: 't1', employee_id: 'e1' },
    })
  })

  it('listChannelModels 在宿主返回未知操作时降级为 unavailable(reason=unsupported) 而不抛错', async () => {
    const client = createMVPClient(() => ({
      CallMVP: async () =>
        JSON.stringify({
          ok: false,
          error: { code: 'invalid_request', message: 'unknown op: channel.models' },
        }),
    }))
    const res = await client.listChannelModels('codex')
    expect(res).toEqual({
      channel_id: 'codex',
      status: 'unavailable',
      reason: 'unsupported',
      source_label: 'codex',
      models: [],
    })
  })
})
