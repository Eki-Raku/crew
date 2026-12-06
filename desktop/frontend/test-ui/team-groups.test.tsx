import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { UiProvider } from '@/ui'
import { TeamPage } from '@/shell/TeamPage'
import type { Channel, Employee, Position, Team } from '@/features/types'

afterEach(() => {
  cleanup()
})

describe('团队页双分组展示与隔离（§19.3-四）', () => {
  it('按岗位固定分组自动划分为管理组与执行组，管理组行内展示待办、执行组不展示待办，且无旧版岗位库', () => {
    const channels: Channel[] = [
      { id: 'codex', name: 'Codex 订阅', provider: 'codex', enabled: true },
      { id: 'antigravity', name: 'Antigravity 订阅', provider: 'antigravity', enabled: true },
    ]
    const positions: Position[] = [
      { id: 'pos-pm', name: '项目经理', prompt: '负责需求澄清与验收', group: 'management' },
      { id: 'pos-arch', name: '架构师', prompt: '负责系统边界与接口契约', group: 'execution' },
      { id: 'pos-fe', name: '前端开发', prompt: '负责界面交互实现', group: 'execution' },
    ]
    const employees: Employee[] = [
      {
        id: 'e-pm',
        name: '林岚',
        position_id: 'pos-pm',
        channel_id: 'codex',
        model: 'gpt-5.4',
        effort: '',
        instructions: '',
        enabled: true,
      },
      {
        id: 'e-arch',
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
        id: 'team-1',
        name: '敏捷软件开发团队',
        description: '预置团队模板',
        preset: true,
        roles: [
          { position_id: 'pos-pm', group: 'management' },
          { position_id: 'pos-arch', group: 'execution' },
          { position_id: 'pos-fe', group: 'execution' },
        ],
        members: [
          { employee_id: 'e-pm', group: 'management' },
          { employee_id: 'e-arch', group: 'execution' },
        ],
      },
    ]

    const { container } = render(
      <UiProvider>
        <TeamPage
          teams={teams}
          positions={positions}
          employees={employees}
          channels={channels}
          pendingCountByEmployee={{ 'e-pm': 1 }}
          onSelectTeam={() => {}}
          onOpenDesk={() => {}}
          onCreateTeam={() => {}}
          onCreateEmployeeForRole={() => {}}
        />
      </UiProvider>,
    )

    const mgmtSection = screen.getByRole('region', { name: '管理组' })
    const execSection = screen.getByRole('region', { name: '执行组' })

    expect(within(mgmtSection).getByText('林岚')).toBeVisible()
    expect(within(mgmtSection).getByText('项目经理')).toBeVisible()
    expect(within(mgmtSection).getByRole('button', { name: '待办 1' })).toBeVisible()

    expect(within(execSection).getByText('陈实')).toBeVisible()
    expect(within(execSection).getByText('架构师')).toBeVisible()
    expect(within(execSection).getByText('前端开发')).toBeVisible()
    expect(within(execSection).getByText('空缺')).toBeVisible()
    expect(within(execSection).queryByRole('button', { name: /待办/ })).toBeNull()

    expect(screen.queryByText(/岗位库/)).toBeNull()
    expect(screen.queryByText(/项目材料/)).toBeNull()

    const primaries = Array.from(container.querySelectorAll<HTMLButtonElement>('button.ui-button--primary')).filter(
      (b) => !b.disabled,
    )
    expect(primaries).toHaveLength(1)
    expect(primaries[0]).toHaveTextContent('新建团队')
  })
})
