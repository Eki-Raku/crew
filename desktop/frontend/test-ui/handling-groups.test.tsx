import '@testing-library/jest-dom/vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it } from 'vitest'
import { UiProvider } from '@/ui'
import { ActionBar } from '@/shell/ActionBar'
import { ManagerDesk } from '@/shell/ManagerDesk'
import { createDemoBridge } from '@/shell/dev/demoBridge'
import { createMVPClient } from '@/features/bridge'
import type { SnapProject } from '@/frame/chrome'

afterEach(() => {
  cleanup()
})

function walkTsFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    const st = statSync(full)
    if (st.isDirectory()) {
      out.push(...walkTsFiles(full))
    } else if (/\.(ts|tsx|js|jsx|css)$/.test(entry)) {
      out.push(full)
    }
  }
  return out
}

describe('办理、演示夹具与旧词静态守卫（§19.5）', () => {
  it('ActionBar 派发下拉将执行组员工置顶并默认选中，管理组放在 optgroup 中', async () => {
    const user = userEvent.setup()
    const project: SnapProject = {
      id: 'p1',
      name: '核心项目',
      channels: [{ id: 'codex', name: 'Codex 订阅', provider: 'codex', enabled: true }],
      positions: [
        { id: 'pos-pm', name: '项目经理', prompt: '', defaultGroup: 'management' },
        { id: 'pos-arch', name: '架构师', prompt: '', defaultGroup: 'execution' },
      ],
      employees: [
        { id: 'e-pm', name: '林岚', positionId: 'pos-pm', group: 'management', channelId: 'codex', enabled: true },
        { id: 'e-arch', name: '陈实', positionId: 'pos-arch', group: 'execution', channelId: 'codex', enabled: true },
      ],
      cases: [],
      tasks: [{ id: 't1', title: '接口开发', state: 'queued', latest: null }],
    }
    const client = createMVPClient(() => ({ CallMVP: async () => JSON.stringify({ ok: true, data: {} }) }))

    render(
      <UiProvider>
        <ActionBar
          project={project}
          selection={{ kind: 'task', id: 't1' }}
          client={client}
          snapshot={false}
          refresh={async () => {}}
        />
      </UiProvider>,
    )

    await user.click(screen.getByRole('button', { name: '派发' }))
    const select = await screen.findByRole('combobox', { name: '执行员工' })
    expect(select).toHaveValue('e-arch')
    const optgroup = select.querySelector('optgroup[label="管理组"]')
    expect(optgroup).not.toBeNull()
    expect(optgroup?.textContent).toContain('林岚（项目经理）')
  })

  it('ManagerDesk 页头展示「管理组」与岗位 tag', () => {
    render(
      <UiProvider>
        <ManagerDesk
          name="林岚"
          positionName="项目经理"
          rows={[]}
          onSelect={() => {}}
          orphan={false}
          snapshot={false}
        />
      </UiProvider>,
    )

    expect(screen.getByRole('heading', { name: '林岚 · 办理' })).toBeVisible()
    expect(screen.getByText('管理组')).toBeVisible()
    expect(screen.getByText('项目经理')).toBeVisible()
  })

  it('演示数据中管理组与执行组均至少有 1 位启用员工，且执行类岗位员工严格属于 execution', () => {
    const { state } = createDemoBridge()
    const execOnlyKeywords = ['架构师', '后端开发', '前端工程师', '运维']
    for (const proj of state.projects) {
      const employees = state.employeesByProject[proj.id] ?? []
      const positions = state.positionsByProject[proj.id] ?? []
      expect(employees.some((e) => e.enabled && e.group === 'management')).toBe(true)
      expect(employees.some((e) => e.enabled && e.group === 'execution')).toBe(true)

      for (const emp of employees) {
        const pos = positions.find((p) => p.id === emp.position_id)
        if (pos && execOnlyKeywords.some((kw) => pos.name.includes(kw))) {
          expect(emp.group).toBe('execution')
        }
      }
    }
  })

  it('源码静态守卫：src/ 下不得再出现旧维度词汇或类型', () => {
    const srcRoot = resolve(__dirname, '../src')
    const files = walkTsFiles(srcRoot)
    const banned = [
      '管理协调',
      '控制执行',
      'PositionDimension',
      'resolvePositionDimension',
      'position_dimension',
    ]
    const violations: string[] = []
    for (const file of files) {
      const content = readFileSync(file, 'utf8')
      for (const token of banned) {
        if (content.includes(token)) {
          violations.push(`${file}: ${token}`)
        }
      }
      if (/\bdimension\b/.test(content)) {
        violations.push(`${file}: dimension`)
      }
    }
    expect(violations).toEqual([])
  })
})
