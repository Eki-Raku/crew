import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import response from '../../../contracts/testdata/mvp-monitor/employees.response.json'
import { modelLabel } from '../src/frame/modelLabel'
import type { Channel, Employee, EmployeePage, ProjectSnapshot } from '../src/features/types'
import { adaptProjectSnapshot } from '../src/shell/data'
import { EmployeesPage } from '../src/shell/EmployeesPage'
import { UiProvider } from '../src/ui'

afterEach(cleanup)

const codex: Channel = { id: 'codex', name: 'Codex 订阅', provider: 'codex', enabled: true, default_model: 'gpt-6-astra' }
const agy: Channel = { id: 'antigravity', name: 'Antigravity 订阅', provider: 'antigravity', enabled: true }
const meta = () => Array.from(document.querySelectorAll('.cw-shell__employee-icon-meta'), row => row.textContent)

describe('未设模型的员工显示渠道默认模型', () => {
  it('有模型显示模型；没有时带出渠道实际默认模型，未知则写「渠道默认模型」', () => {
    expect(modelLabel('atlas', codex)).toBe('atlas')
    expect(modelLabel('', codex)).toBe('gpt-6-astra（渠道默认）')
    expect(modelLabel(undefined, { defaultModel: 'gpt-6-astra' })).toBe('gpt-6-astra（渠道默认）')
    expect(modelLabel(null, agy)).toBe('渠道默认模型')
    expect(modelLabel('', undefined)).toBe('渠道默认模型')
  })

  it('项目快照把渠道默认模型带到外壳渠道', () => {
    const snapshot = { project: { id: 'p', name: 'p', directory: '/p' }, channels: [codex, agy], employees: [], tasks: [], cases: [] } as unknown as ProjectSnapshot
    expect(adaptProjectSnapshot(snapshot).channels.map(c => [c.id, c.defaultModel])).toEqual([['codex', 'gpt-6-astra'], ['antigravity', undefined]])
  })

  it('员工目录：Codex 员工未设模型显示实际默认模型，Antigravity 显示「渠道默认模型」，并可按此筛选', () => {
    const base = (response.data as unknown as EmployeePage).employees[0]
    const page: EmployeePage = { ...(response.data as unknown as EmployeePage), total: 2, employees: [
      { ...base, id: 'e-codex', name: '甲', channel_id: 'codex', channel_key: 'codex', channel_name: 'Codex 订阅', model: '',
        teams: [{ team_id: 't', team_name: '甲队', group: 'execution' }] },
      { ...base, id: 'e-agy', name: '乙', channel_id: 'antigravity', channel_key: 'antigravity', channel_name: 'Antigravity 订阅', model: '',
        teams: [{ team_id: 't2', team_name: '乙队', group: 'execution' }] },
    ] }
    render(<UiProvider><EmployeesPage directory={page} channels={[codex, agy]} /></UiProvider>)
    expect(meta()).toEqual(['甲队 · 执行组 · Codex · gpt-6-astra（渠道默认）', '乙队 · 执行组 · Antigravity · 渠道默认模型'])
    expect(screen.getByRole('button', { name: 'gpt-6-astra（渠道默认）' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '渠道默认模型' })).toBeInTheDocument()
    expect(document.body.textContent).not.toContain('未知模型')
  })

  it('非目录模式（全局员工列表）同样不显示「未知模型」', () => {
    const employees: Employee[] = [
      { id: 'e1', name: '丙', position_id: 'p', channel_id: 'codex', model: '', effort: '', instructions: '', enabled: true },
      { id: 'e2', name: '丁', position_id: 'p', channel_id: 'antigravity', model: 'gemini-x', effort: '', instructions: '', enabled: true },
    ]
    render(<UiProvider><EmployeesPage employees={employees} channels={[codex, agy]} positions={[{ id: 'p', name: '开发', prompt: '', group: 'execution' }]} /></UiProvider>)
    const text = meta().join('\n')
    expect(text).toContain('Codex · gpt-6-astra（渠道默认）')
    expect(text).toContain('Antigravity · gemini-x')
    expect(document.body.textContent).not.toContain('未知模型')
  })
})
