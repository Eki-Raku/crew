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

function setupFixture(seed?: Parameters<typeof createFixtureBridge>[0]) {
  const fixture = createFixtureBridge(seed)
  window.go = {
    main: {
      Desktop: {
        PickProjectDirectory: () => fixture.bridge.PickProjectDirectory!(),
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

describe('新建与编辑项目面板（§18.5.1 / §18.6 / §18.7 / §18.9）', () => {
  it('首页零项目提示条、顶栏切换菜单、项目空间页三个入口均可打开新建项目抽屉', async () => {
    const user = userEvent.setup()
    setupFixture({ projects: [] })

    // 1. 首页零项目提示条
    const homeNewBtn = await screen.findByRole('button', { name: '新建项目' })
    await user.click(homeNewBtn)
    const panel1 = await screen.findByRole('dialog', { name: '新建项目' })
    expect(panel1).toBeInTheDocument()
    expect(panel1.querySelectorAll('.ui-side-panel__footer .ui-button')).toHaveLength(2)
    expect(panel1.querySelectorAll('.ui-side-panel__footer .ui-button--primary')).toHaveLength(1)
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '新建项目' })).not.toBeInTheDocument())

    // 2. 顶栏项目切换菜单
    const switcher = screen.getByRole('button', { name: /本机还没有项目/ })
    fireEvent.pointerDown(switcher, { button: 0, ctrlKey: false, pointerType: 'mouse' })
    const newItem = await screen.findByRole('menuitem', { name: '新建项目' })
    await user.click(newItem)
    expect(await screen.findByRole('dialog', { name: '新建项目' })).toBeInTheDocument()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '新建项目' })).not.toBeInTheDocument())

    // 3. 项目空间页零项目空状态
    await user.click(screen.getByRole('button', { name: /项目空间/ }))
    const projNewBtn = await screen.findByRole('button', { name: '新建项目' })
    await user.click(projNewBtn)
    expect(await screen.findByRole('dialog', { name: '新建项目' })).toBeInTheDocument()
  })

  it('表单校验精确报错且不发起 CallMVP；选择目录写入并在取消时保留原值', async () => {
    const user = userEvent.setup()
    const { state } = setupFixture({
      projects: [],
      pickDirectoryQueue: ['/Users/test/crew-app', ''],
    })

    const homeNewBtn = await screen.findByRole('button', { name: '新建项目' })
    await user.click(homeNewBtn)
    const dialog = await screen.findByRole('dialog', { name: '新建项目' })

    const callsBefore = state.dispatchCalls.length
    await user.click(within(dialog).getByRole('button', { name: '创建项目' }))

    expect(await within(dialog).findByText('请输入项目名称')).toBeInTheDocument()
    expect(within(dialog).getByText('请选择或输入项目工作目录')).toBeInTheDocument()
    expect(state.dispatchCalls.length).toBe(callsBefore)

    await user.type(within(dialog).getByLabelText(/项目名称/), 'Crew')
    await user.type(within(dialog).getByLabelText(/工作目录/), 'relative/path')
    await user.click(within(dialog).getByRole('button', { name: '创建项目' }))
    expect(await within(dialog).findByText('请填写以 / 开头的绝对目录路径')).toBeInTheDocument()
    expect(state.dispatchCalls.length).toBe(callsBefore)

    // 选择目录写入
    await user.click(within(dialog).getByRole('button', { name: '选择目录' }))
    const dirInput = within(dialog).getByLabelText(/工作目录/)
    await waitFor(() => expect(dirInput).toHaveValue('/Users/test/crew-app'))

    // 取消选择保留原值
    await user.click(within(dialog).getByRole('button', { name: '选择目录' }))
    await waitFor(() => expect(dirInput).toHaveValue('/Users/test/crew-app'))
  })

  it('新建项目成功调用 project.create，回读切换新项目、提示条消失并弹出 Toast', async () => {
    const user = userEvent.setup()
    const { state } = setupFixture({ projects: [] })

    await user.click(await screen.findByRole('button', { name: '新建项目' }))
    const dialog = await screen.findByRole('dialog', { name: '新建项目' })
    await user.type(within(dialog).getByLabelText(/项目名称/), '新桌面项目')
    await user.type(within(dialog).getByLabelText(/工作目录/), '/Users/test/new-desktop')
    await user.click(within(dialog).getByRole('button', { name: '创建项目' }))

    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: '新建项目' })).not.toBeInTheDocument()
    })

    const createCall = state.dispatchCalls.find((c) => c.op === 'project.create')
    expect(createCall).toBeDefined()
    expect(createCall?.request_id).toMatch(/^[0-9a-f-]{8,}|^req-/)
    expect(createCall?.data).toEqual({ name: '新桌面项目', directory: '/Users/test/new-desktop' })

    expect(await screen.findByRole('button', { name: /新桌面项目/ })).toBeVisible()
    expect(document.querySelector('.cw-shell__empty-project-banner')).toBeNull()
    expect(screen.getByRole('status')).toHaveTextContent('已创建项目「新桌面项目」')
  })

  it('编辑项目失败保留草稿并复用 request_id，改名后生成新 request_id；支持归档二次确认', async () => {
    const user = userEvent.setup()
    const fixture = createFixtureBridge({
      projects: [
        { id: 'p1', name: '项目甲', directory: '/Users/test/p1' },
        { id: 'p2', name: '项目乙', directory: '/Users/test/p2' },
      ],
      channelsByProject: { p1: [], p2: [] },
      positionsByProject: { p1: [], p2: [] },
      employeesByProject: { p1: [], p2: [] },
      tasksByProject: { p1: [], p2: [] },
      casesByProject: { p1: [], p2: [] },
    })

    let failNextUpdate = true
    const origCall = fixture.bridge.CallMVP!
    window.go = {
      main: {
        Desktop: {
          PickProjectDirectory: () => fixture.bridge.PickProjectDirectory!(),
          CallMVP: async (raw: string) => {
            const req = JSON.parse(raw) as { op: string; request_id?: string; data: Record<string, unknown> }
            if (req.op === 'project.update' && failNextUpdate) {
              fixture.state.dispatchCalls.push(req)
              failNextUpdate = false
              return JSON.stringify({
                ok: false,
                error: { code: 'directory_unavailable', message: '指定目录不存在或无法访问，请重新选择' },
              })
            }
            return origCall(raw)
          },
        },
      },
    }

    render(
      <UiProvider>
        <ShellApp />
      </UiProvider>,
    )

    await user.click(await screen.findByRole('button', { name: /项目空间/ }))
    await user.click(await screen.findByRole('button', { name: '编辑项目' }))

    const dialog = await screen.findByRole('dialog', { name: '编辑项目' })
    const dirInput = within(dialog).getByLabelText(/工作目录/)
    expect(within(dialog).getByLabelText(/项目名称/)).toHaveValue('项目甲')
    expect(dirInput).toHaveValue('/Users/test/p1')

    await user.clear(dirInput)
    await user.type(dirInput, '/Users/test/bad-dir')
    await user.click(within(dialog).getByRole('button', { name: '保存' }))

    expect(await within(dialog).findByText('指定目录不存在或无法访问，请重新选择')).toBeInTheDocument()
    expect(dirInput).toHaveValue('/Users/test/bad-dir')

    // 未改字段直接重试 -> 复用 request_id
    await user.click(within(dialog).getByRole('button', { name: '保存' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '编辑项目' })).not.toBeInTheDocument())

    const updateCalls = fixture.state.dispatchCalls.filter((c) => c.op === 'project.update')
    expect(updateCalls).toHaveLength(2)
    expect(updateCalls[0].request_id).toBe(updateCalls[1].request_id)

    // 再次编辑改名 -> 生成新 request_id
    await user.click(screen.getByRole('button', { name: '编辑项目' }))
    const dialog2 = await screen.findByRole('dialog', { name: '编辑项目' })
    const nameInput = within(dialog2).getByLabelText(/项目名称/)
    await user.clear(nameInput)
    await user.type(nameInput, '项目甲-改')
    await user.click(within(dialog2).getByRole('button', { name: '保存' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '编辑项目' })).not.toBeInTheDocument())

    const updateCallsAfter = fixture.state.dispatchCalls.filter((c) => c.op === 'project.update')
    expect(updateCallsAfter).toHaveLength(3)
    expect(updateCallsAfter[2].request_id).not.toBe(updateCallsAfter[1].request_id)

    // 归档二次确认
    await user.click(screen.getByRole('button', { name: '编辑项目' }))
    const dialog3 = await screen.findByRole('dialog', { name: '编辑项目' })
    await user.click(within(dialog3).getByRole('button', { name: '归档项目' }))

    const confirmDialog = await screen.findByRole('dialog', { name: '归档项目「项目甲-改」' })
    expect(within(confirmDialog).getByRole('button', { name: '取消' })).toHaveFocus()
    expect(within(confirmDialog).getByText('/Users/test/bad-dir')).toBeInTheDocument()

    await user.click(within(confirmDialog).getByRole('button', { name: '归档项目' }))
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    })
    expect(await screen.findByRole('button', { name: /项目乙/ })).toBeVisible()
    expect(screen.getAllByRole('status').at(-1)).toHaveTextContent('已归档项目「项目甲-改」')
  })

  it('宿主返回未知操作时提示「当前宿主版本暂不支持该操作」', async () => {
    const user = userEvent.setup()
    const fixture = createFixtureBridge({
      projects: [{ id: 'p1', name: '项目甲', directory: '/Users/test/p1' }],
      channelsByProject: { p1: [] },
      positionsByProject: { p1: [] },
      employeesByProject: { p1: [] },
      tasksByProject: { p1: [] },
      casesByProject: { p1: [] },
    })
    const origCall = fixture.bridge.CallMVP!
    window.go = {
      main: {
        Desktop: {
          CallMVP: async (raw: string) => {
            const req = JSON.parse(raw) as { op: string }
            if (req.op === 'project.update') {
              return JSON.stringify({
                ok: false,
                error: { code: 'invalid_request', message: 'unknown operation: project.update' },
              })
            }
            return origCall(raw)
          },
        },
      },
    }

    render(
      <UiProvider>
        <ShellApp />
      </UiProvider>,
    )

    await user.click(await screen.findByRole('button', { name: /项目空间/ }))
    await user.click(await screen.findByRole('button', { name: '编辑项目' }))
    const dialog = await screen.findByRole('dialog', { name: '编辑项目' })
    const nameInput = within(dialog).getByLabelText(/项目名称/)
    await user.clear(nameInput)
    await user.type(nameInput, '项目甲-新')
    await user.click(within(dialog).getByRole('button', { name: '保存' }))

    expect(await within(dialog).findByText('当前宿主版本暂不支持该操作')).toBeInTheDocument()
  })
})
