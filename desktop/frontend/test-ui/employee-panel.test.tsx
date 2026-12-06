import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it } from 'vitest'
import { UiProvider } from '@/ui'
import { ShellApp } from '@/shell/ShellApp'
import { createFixtureBridge } from '@/shell/dev/fixtureBridge'

afterEach(() => {
  cleanup()
  delete window.go
  window.history.replaceState({}, '', '/')
})

function setupApp(seed: Parameters<typeof createFixtureBridge>[0]) {
  const fixture = createFixtureBridge(seed)
  window.go = {
    main: {
      Desktop: {
        CallMVP: (raw: string) => fixture.bridge.CallMVP!(raw),
      },
    },
  }
  render(
    <UiProvider>
      <ShellApp />
    </UiProvider>,
  )
  return fixture
}

const baseSeed = (): Parameters<typeof createFixtureBridge>[0] => ({
  projects: [{ id: 'p1', name: '演示项目', directory: '/Users/test/demo' }],
  channelsByProject: {
    p1: [
      { id: 'codex', name: 'Codex 订阅', provider: 'codex', enabled: true },
      { id: 'antigravity', name: 'Antigravity 订阅', provider: 'antigravity', enabled: false },
    ],
  },
  positionsByProject: {
    p1: [
      { id: 'pos-pm', name: '项目经理', prompt: '负责需求澄清\n任务拆解与交付验收', default_group: 'management' },
      { id: 'pos-pmo', name: 'PMO', prompt: '负责进度同步与风险升级', default_group: 'management' },
      { id: 'pos-arch', name: '架构师', prompt: '负责系统边界与接口契约评审', default_group: 'execution' },
    ],
  },
  employeesByProject: {
    p1: [
      {
        id: 'e1',
        position_id: 'pos-arch',
        group: 'execution',
        name: '陈实',
        channel_id: 'codex',
        model: 'gpt-5.4',
        effort: '',
        instructions: '',
        enabled: true,
      },
    ],
  },
  tasksByProject: { p1: [] },
  casesByProject: { p1: [] },
})

describe('员工创建 / 编辑面板（§19.5 / §18.9）', () => {
  it('字段 DOM 顺序严格为：员工名字 → 岗位 → 所属分组 → 订阅渠道 → 模型型号 → 思考强度 → 专属工作说明 → 启用开关；初始焦点在员工名字', async () => {
    const user = userEvent.setup()
    setupApp(baseSeed())

    await user.click(await screen.findByRole('button', { name: /团队/ }))
    await user.click(await screen.findByRole('button', { name: '新建员工' }))

    const dialog = await screen.findByRole('dialog', { name: '新建员工' })
    const nameInput = within(dialog).getByLabelText('员工名字')
    expect(nameInput).toHaveFocus()

    const posInput = within(dialog).getByRole('combobox', { name: '岗位' })
    const groupRadios = within(dialog).getByRole('radiogroup', { name: '所属分组' })
    const channelSelect = within(dialog).getByRole('button', { name: '订阅渠道' })
    const modelInput = within(dialog).getByRole('combobox', { name: '模型型号' })
    const effortSelect = within(dialog).getByRole('button', { name: '思考强度' })
    const instructionsArea = within(dialog).getByLabelText('专属工作说明')
    const enabledSwitch = within(dialog).getByRole('switch', { name: '启用该员工' })

    const ordered = [nameInput, posInput, groupRadios, channelSelect, modelInput, effortSelect, instructionsArea, enabledSwitch]
    for (let i = 0; i < ordered.length - 1; i++) {
      const relation = ordered[i].compareDocumentPosition(ordered[i + 1])
      expect(relation & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    }

    expect(instructionsArea).toHaveAttribute(
      'placeholder',
      '补充该员工的个人职责边界、偏好或约束；将追加在所选「岗位提示词」之后共同生效（可选）',
    )
  })

  it('填完名字但未选岗位提交时，行内报错「请选择所属岗位」并聚焦岗位控件，不发 employee.save', async () => {
    const user = userEvent.setup()
    const fixture = setupApp(baseSeed())

    await user.click(await screen.findByRole('button', { name: /团队/ }))
    await user.click(await screen.findByRole('button', { name: '新建员工' }))
    const dialog = await screen.findByRole('dialog', { name: '新建员工' })

    await user.type(within(dialog).getByLabelText('员工名字'), '新成员')
    await user.click(within(dialog).getByRole('button', { name: '创建员工' }))

    expect(await within(dialog).findByText('请选择所属岗位')).toBeVisible()
    expect(within(dialog).getByRole('combobox', { name: '岗位' })).toHaveFocus()
    expect(fixture.state.dispatchCalls.some((c) => c.op === 'employee.save')).toBe(false)
  })

  it('选定岗位后展示只读岗位提示词预览（可展开、不可编辑），点击编辑岗位并保存后实时更新且保留草稿', async () => {
    const user = userEvent.setup()
    setupApp(baseSeed())

    await user.click(await screen.findByRole('button', { name: /团队/ }))
    await user.click(await screen.findByRole('button', { name: '新建员工' }))
    const dialog = await screen.findByRole('dialog', { name: '新建员工' })

    await user.type(within(dialog).getByLabelText('员工名字'), '林岚')
    const posInput = within(dialog).getByRole('combobox', { name: '岗位' })
    await user.click(posInput)
    await user.click(await screen.findByRole('option', { name: /项目经理/ }))

    const preview = within(dialog).getByTestId('position-prompt-preview')
    expect(within(preview).getByText('岗位提示词（只读）')).toBeVisible()
    expect(within(preview).getByText(/负责需求澄清/)).toBeVisible()
    expect(within(preview).queryByRole('textbox')).toBeNull()

    await user.click(within(preview).getByRole('button', { name: '展开' }))
    expect(within(preview).getByRole('button', { name: '收起' })).toBeVisible()

    // 打开编辑岗位抽屉并更新提示词
    await user.click(within(preview).getByRole('button', { name: '编辑岗位' }))
    const posDialog = await screen.findByRole('dialog', { name: '编辑岗位' })
    const promptTextarea = within(posDialog).getByLabelText(/岗位提示词/)
    await user.clear(promptTextarea)
    await user.type(promptTextarea, '更新后的项目经理提示词')
    await user.click(within(posDialog).getByRole('button', { name: '保存' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '编辑岗位' })).not.toBeInTheDocument())

    expect(within(dialog).getByLabelText('员工名字')).toHaveValue('林岚')
    expect(within(within(dialog).getByTestId('position-prompt-preview')).getByText('更新后的项目经理提示词')).toBeVisible()
  })

  it('选定建议管理组岗位自动预填管理组；用户手动改执行组后切换另一管理组岗位不再覆盖', async () => {
    const user = userEvent.setup()
    const fixture = setupApp(baseSeed())

    await user.click(await screen.findByRole('button', { name: /团队/ }))
    await user.click(await screen.findByRole('button', { name: '新建员工' }))
    const dialog = await screen.findByRole('dialog', { name: '新建员工' })

    await user.type(within(dialog).getByLabelText('员工名字'), '周明')
    await user.click(within(dialog).getByRole('combobox', { name: '岗位' }))
    await user.click(await screen.findByRole('option', { name: /项目经理/ }))

    const mgmtRadio = within(dialog).getByRole('radio', { name: '管理组' })
    const execRadio = within(dialog).getByRole('radio', { name: '执行组' })
    expect(mgmtRadio).toHaveAttribute('aria-checked', 'true')
    expect(within(dialog).getByText('已按岗位「项目经理」的建议分组预填为管理组，可按需修改')).toBeVisible()

    // 用户手动切为执行组
    await user.click(execRadio)
    expect(execRadio).toHaveAttribute('aria-checked', 'true')

    // 切换另一个建议管理组的岗位（PMO），应保持执行组不被覆盖
    const posInput = within(dialog).getByRole('combobox', { name: '岗位' })
    await user.clear(posInput)
    await user.click(await screen.findByRole('option', { name: /PMO/ }))
    expect(execRadio).toHaveAttribute('aria-checked', 'true')

    // 提交保存应携带 position_id 和 group
    await user.click(within(dialog).getByRole('button', { name: '创建员工' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '新建员工' })).not.toBeInTheDocument())

    const saveCall = fixture.state.dispatchCalls.find((c) => c.op === 'employee.save')
    expect(saveCall?.data).toMatchObject({
      name: '周明',
      position_id: 'pos-pmo',
      group: 'execution',
    })
  })

  it('就地新建岗位调用 position.create，自动选中并预填分组且保留已填员工名字', async () => {
    const user = userEvent.setup()
    const fixture = setupApp(baseSeed())

    await user.click(await screen.findByRole('button', { name: /团队/ }))
    await user.click(await screen.findByRole('button', { name: '新建员工' }))
    const dialog = await screen.findByRole('dialog', { name: '新建员工' })

    await user.type(within(dialog).getByLabelText('员工名字'), '许航')
    await user.click(within(dialog).getByRole('button', { name: '+ 新建岗位' }))
    await user.type(within(dialog).getByLabelText('新岗位名称'), '后端开发')
    await user.type(within(dialog).getByLabelText('新岗位提示词'), '负责服务端业务与单测')
    await user.click(within(dialog).getByRole('button', { name: '创建并选中' }))

    await waitFor(() => {
      expect(fixture.state.dispatchCalls.some((c) => c.op === 'position.create')).toBe(true)
    })
    expect(within(dialog).getByLabelText('员工名字')).toHaveValue('许航')
    expect(within(dialog).getByRole('combobox', { name: '岗位' })).toHaveValue('后端开发')
    expect(within(dialog).getByRole('radio', { name: '执行组' })).toHaveAttribute('aria-checked', 'true')
  })
})
