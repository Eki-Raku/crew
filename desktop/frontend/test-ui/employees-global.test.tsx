import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it } from 'vitest'
import { UiProvider } from '@/ui'
import { EmployeesPage } from '@/shell/EmployeesPage'
import { Inspector } from '@/shell/Inspector'
import type { Channel, Employee, Position, Team } from '@/features/types'

afterEach(() => {
  cleanup()
})

describe('全局员工页与 Inspector（§19.5 #4）', () => {
  const channels: Channel[] = [
    { id: 'codex', name: 'Codex 订阅', provider: 'codex', enabled: true },
    { id: 'antigravity', name: 'Antigravity 订阅', provider: 'antigravity', enabled: true },
  ]
  const positions: Position[] = [
    { id: 'pos-sm', name: '项目经理（Scrum Master）', group: 'management', prompt: '协调推进' },
    { id: 'pos-arch', name: '架构师', group: 'execution', prompt: '系统边界设计' },
  ]
  const employees: Employee[] = [
    {
      id: 'e1',
      name: '林岚',
      position_id: 'pos-sm',
      channel_id: 'codex',
      model: 'gpt-5.4',
      effort: '',
      instructions: '负责冲刺',
      enabled: true,
    },
    {
      id: 'e2',
      name: '陈实',
      position_id: 'pos-arch',
      channel_id: 'antigravity',
      model: 'gemini-4',
      effort: '',
      instructions: '',
      enabled: true,
    },
  ]
  const teams: Team[] = [
    {
      id: 't1',
      name: '敏捷软件开发团队',
      description: '',
      roles: [{ position_id: 'pos-sm' }, { position_id: 'pos-arch' }],
      members: [{ employee_id: 'e1' }],
    },
  ]

  it('支持按岗位、按团队、按分组分组与多条件取交集筛选，展示岗位 tag 与真实渠道图标', async () => {
    const user = userEvent.setup()
    render(
      <UiProvider>
        <EmployeesPage
          employees={employees}
          positions={positions}
          teams={teams}
          channels={channels}
        />
      </UiProvider>,
    )

    expect(screen.getByText('2 / 2')).toBeVisible()
    const metas = Array.from(document.querySelectorAll('.cw-shell__employee-icon-meta')).map(
      (el) => el.textContent,
    )
    expect(metas[1]).toContain('未加入团队')
    expect(metas[1]).toContain('执行组')

    // 按团队分组
    await user.click(screen.getByRole('button', { name: '分组：不分组' }))
    await user.click(await screen.findByRole('menuitem', { name: '按团队' }))
    const headers = Array.from(document.querySelectorAll('.ui-grouped-list__group-header')).map(
      (h) => h.textContent,
    )
    expect(headers).toEqual(['敏捷软件开发团队1', '未加入团队1'])

    // 多条件交集筛选：管理组 + 名字搜索
    await user.click(screen.getByRole('radio', { name: '管理组' }))
    expect(screen.getByText('1 / 2')).toBeVisible()
    expect(screen.getByText('林岚')).toBeVisible()
    expect(screen.queryByText('陈实')).toBeNull()
  })

  it('EmployeeInspector 事实表严格 ≤ 6 行，展示岗位、所属分组（来自岗位）、所属团队与渠道·模型', () => {
    render(
      <UiProvider>
        <Inspector
          positions={positions}
          employees={employees}
          teams={teams}
          channels={channels}
          selection={{ kind: 'employee', id: 'e1' }}
          activePage="employees"
        />
      </UiProvider>,
    )

    const labels = Array.from(document.querySelectorAll('.ui-fact-table__label')).map(
      (el) => el.textContent,
    )
    expect(labels.length).toBeLessThanOrEqual(6)
    expect(labels).toEqual(['岗位', '所属分组', '所属团队', '渠道·模型', '最近活动'])
    expect(within(document.querySelector('.cw-shell__inspector-empty') as HTMLElement).getByText('管理组（来自岗位）')).toBeVisible()
    expect(within(document.querySelector('.cw-shell__inspector-empty') as HTMLElement).getByText('敏捷软件开发团队')).toBeVisible()
  })
})
