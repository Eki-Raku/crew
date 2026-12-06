import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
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

function seedProject() {
  return {
    projects: [{ id: 'p1', name: '演示项目', directory: '/Users/test/demo' }],
    channelsByProject: {
      p1: [
        {
          id: 'codex',
          name: 'Codex 订阅',
          provider: 'codex' as const,
          enabled: true,
          model_catalog: [
            { slug: 'gpt-5.4', description: '主力推理模型', status: 'known', source: 'OpenAI' },
          ],
        },
        {
          id: 'antigravity',
          name: 'Antigravity 订阅',
          provider: 'antigravity' as const,
          enabled: false,
        },
      ],
    },
    positionsByProject: {
      p1: [
        { id: 'pos-fe', name: '前端架构' },
        { id: 'pos-qa', name: '质量保障' },
      ],
    },
    employeesByProject: {
      p1: [
        {
          id: 'emp-1',
          position_id: 'pos-fe',
          name: '林岚',
          channel_id: 'codex',
          model: 'gpt-5.4',
          effort: 'medium',
          instructions: '负责前端架构',
          enabled: true,
        },
      ],
    },
    tasksByProject: { p1: [] },
    casesByProject: { p1: [] },
  }
}

function setupApp(
  seed = seedProject(),
  overrideCall?: (
    orig: (raw: string) => Promise<string>,
  ) => (raw: string) => Promise<string>,
) {
  const fixture = createFixtureBridge(seed)
  const origCall = fixture.bridge.CallMVP!
  window.go = {
    main: {
      Desktop: {
        CallMVP: overrideCall ? overrideCall(origCall) : (raw) => origCall(raw),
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

describe('新建与编辑员工面板（§18.5.2 / §18.6 / §18.9）', () => {
  it('员工页工具条、行内编辑、Inspector 编辑、团队页岗位菜单四个入口均可打开抽屉', async () => {
    const user = userEvent.setup()
    setupApp()

    await user.click(await screen.findByRole('button', { name: /员工/ }))
    await user.click(await screen.findByRole('button', { name: '新建员工' }))
    expect(await screen.findByRole('dialog', { name: '新建员工' })).toBeInTheDocument()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '新建员工' })).not.toBeInTheDocument())

    // 行内编辑
    await user.click(await screen.findByRole('button', { name: '编辑' }))
    const editDialog = await screen.findByRole('dialog', { name: '编辑员工' })
    expect(within(editDialog).getByLabelText(/员工名字/)).toHaveValue('林岚')
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '编辑员工' })).not.toBeInTheDocument())

    // Inspector 编辑（此时林岚已被同步选中）
    const inspector = document.querySelector('.cw-shell__inspector') as HTMLElement
    await user.click(within(inspector).getByRole('button', { name: '编辑' }))
    expect(await screen.findByRole('dialog', { name: '编辑员工' })).toBeInTheDocument()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '编辑员工' })).not.toBeInTheDocument())

    // 团队页岗位菜单「在此岗位新建员工」预填该岗位
    await user.click(screen.getByRole('button', { name: /团队/ }))
    const posMenuBtn = await screen.findByRole('button', { name: '质量保障 岗位操作' })
    fireEvent.pointerDown(posMenuBtn, { button: 0, ctrlKey: false, pointerType: 'mouse' })
    await user.click(await screen.findByRole('menuitem', { name: '在此岗位新建员工' }))

    const createDialog = await screen.findByRole('dialog', { name: '新建员工' })
    expect(within(createDialog).getByRole('button', { name: '岗位' })).toHaveTextContent('质量保障')
  })

  it('无登录/无 CLI 且 channel.inspect 失败时仍可手填或留空模型并保存员工', async () => {
    const user = userEvent.setup()
    const fixture = setupApp(seedProject(), (orig) => async (raw) => {
      const req = JSON.parse(raw) as { op: string }
      if (req.op === 'channel.inspect') {
        return JSON.stringify({
          ok: false,
          error: { code: 'cli_unavailable', message: '未检测到本机 CLI' },
        })
      }
      return orig(raw)
    })

    await user.click(await screen.findByRole('button', { name: /员工/ }))
    await user.click(await screen.findByRole('button', { name: '新建员工' }))

    const dialog = await screen.findByRole('dialog', { name: '新建员工' })
    // 切换到一个无 catalog 的渠道（antigravity）验证空候选标注
    await user.click(within(dialog).getByRole('button', { name: '订阅渠道' }))
    await user.click(await screen.findByRole('option', { name: /Antigravity/ }))

    expect(
      await within(dialog).findByText('未能读取模型候选，可直接输入模型标识；留空将使用渠道默认'),
    ).toBeInTheDocument()

    // 切回 Codex
    await user.click(within(dialog).getByRole('button', { name: '订阅渠道' }))
    await user.click(await screen.findByRole('option', { name: /Codex/ }))

    await user.type(within(dialog).getByLabelText(/员工名字/), '新架构师')
    await user.type(within(dialog).getByRole('combobox', { name: '模型型号' }), 'custom-gpt')
    await user.click(within(dialog).getByRole('button', { name: '创建员工' }))

    await waitFor(() => expect(screen.queryByRole('dialog', { name: '新建员工' })).not.toBeInTheDocument())
    const saveCall = fixture.state.dispatchCalls.find((c) => c.op === 'employee.save')
    expect(saveCall?.data).toMatchObject({
      project_id: 'p1',
      name: '新架构师',
      channel_id: 'codex',
      model: 'custom-gpt',
      enabled: true,
    })
    const matches = await screen.findAllByText('新架构师')
    expect(matches.length).toBeGreaterThanOrEqual(2)
    expect(screen.getAllByRole('status').at(-1)).toHaveTextContent('已添加员工「新架构师」')
  })

  it('停用渠道渲染 ChannelIcon + 短名与行内启用提示，点击启用保留草稿', async () => {
    const user = userEvent.setup()
    const fixture = setupApp()

    await user.click(await screen.findByRole('button', { name: /员工/ }))
    await user.click(await screen.findByRole('button', { name: '新建员工' }))

    const dialog = await screen.findByRole('dialog', { name: '新建员工' })
    expect(dialog.querySelector('[data-channel-icon]')).toBeInTheDocument()

    await user.type(within(dialog).getByLabelText(/员工名字/), '测试员')
    await user.click(within(dialog).getByRole('button', { name: '订阅渠道' }))
    const agOption = await screen.findByRole('option', { name: /Antigravity/ })
    expect(agOption).toHaveTextContent('已停用')
    await user.click(agOption)

    expect(
      await within(dialog).findByText(/Antigravity 当前已停用，仍可保存员工配置；派发任务前需先启用/),
    ).toBeInTheDocument()

    await user.click(within(dialog).getByRole('button', { name: '启用渠道' }))
    await waitFor(() => {
      expect(
        within(dialog).queryByText(/Antigravity 当前已停用/),
      ).not.toBeInTheDocument()
    })
    expect(fixture.state.dispatchCalls.some((c) => c.op === 'channel.enable')).toBe(true)
    expect(within(dialog).getByLabelText(/员工名字/)).toHaveValue('测试员')
    expect(document.querySelector('.ui-toast')).toHaveTextContent('已启用渠道 Antigravity')
  })

  it('轮询隔离：面板打开修改草稿期间，外部状态刷新不重置用户输入', async () => {
    const user = userEvent.setup()
    setupApp()

    await user.click(await screen.findByRole('button', { name: /员工/ }))
    await user.click(await screen.findByRole('button', { name: '编辑' }))

    const dialog = await screen.findByRole('dialog', { name: '编辑员工' })
    const nameInput = within(dialog).getByLabelText(/员工名字/)
    await user.clear(nameInput)
    await user.type(nameInput, '林岚-草稿')

    // 触发一次 window focus / 轮询期间草稿仍保留
    fireEvent.focus(window)
    expect(nameInput).toHaveValue('林岚-草稿')
  })
})
