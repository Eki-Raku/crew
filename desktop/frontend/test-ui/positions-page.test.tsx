import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it } from 'vitest'
import { UiProvider } from '@/ui'
import { ShellApp } from '@/shell/ShellApp'
import { PRESET_AGILE_POSITIONS, createFixtureBridge, createPresetAgileTeam } from '@/shell/dev/fixtureBridge'

afterEach(() => {
  cleanup()
  delete window.go
  window.history.replaceState({}, '', '/')
})

describe('岗位池页与 PositionPanel（§19.5 #3）', () => {
  it('默认展示 7 个预置敏捷软件开发岗位（管理组 2 + 执行组 5），支持筛选与搜索；全页 primary 数量 === 1', async () => {
    const user = userEvent.setup()
    const { bridge } = createFixtureBridge({
      positions: PRESET_AGILE_POSITIONS.map((p) => ({ ...p })),
      teams: [createPresetAgileTeam()],
    })
    window.go = { main: { Desktop: { CallMVP: (raw) => bridge.CallMVP!(raw) } } }
    render(
      <UiProvider>
        <ShellApp />
      </UiProvider>,
    )

    await user.click(await screen.findByText('岗位池', { selector: '.cw-shell__nav-label' }))
    expect(await screen.findByText('管理组 · 2 个岗位')).toBeVisible()
    expect(screen.getByText('执行组 · 5 个岗位')).toBeVisible()
    expect(screen.getByText('共 7 个岗位')).toBeVisible()
    expect(screen.getByText('产品负责人')).toBeVisible()
    expect(screen.getByText('架构师')).toBeVisible()
    expect(screen.queryByText(/建议分组/)).toBeNull()

    const primaries = Array.from(document.querySelectorAll<HTMLButtonElement>('button.ui-button--primary')).filter(
      (b) => !b.disabled,
    )
    expect(primaries).toHaveLength(1)
    expect(primaries[0]).toHaveTextContent('新建岗位')

    await user.click(screen.getByRole('radio', { name: '管理组' }))
    expect(screen.getByText('共 2 个岗位')).toBeVisible()
    expect(screen.queryByText('架构师')).toBeNull()

    await user.click(screen.getByRole('radio', { name: '全部' }))
    await user.type(screen.getByPlaceholderText('按岗位名或提示词搜索'), '架构')
    expect(screen.getByText('共 1 个岗位')).toBeVisible()
  })

  it('PositionPanel 必填岗位名称与固定所属分组，归档受启用员工硬阻止', async () => {
    const user = userEvent.setup()
    const { bridge } = createFixtureBridge({
      positions: [
        { id: 'pos-arch', name: '架构师', group: 'execution', prompt: '边界' },
        { id: 'pos-qa', name: '测试工程师', group: 'execution', prompt: '' },
      ],
      employees: [
        {
          id: 'e1',
          name: '陈实',
          position_id: 'pos-arch',
          channel_id: 'codex',
          model: '',
          effort: '',
          instructions: '',
          enabled: true,
        },
      ],
    })
    window.go = { main: { Desktop: { CallMVP: (raw) => bridge.CallMVP!(raw) } } }
    render(
      <UiProvider>
        <ShellApp />
      </UiProvider>,
    )

    await user.click(await screen.findByText('岗位池', { selector: '.cw-shell__nav-label' }))
    await user.click(await screen.findByRole('button', { name: '更多操作：架构师' }))
    await user.click(await screen.findByRole('menuitem', { name: '归档岗位' }))
    const blockedDialog = await screen.findByRole('dialog', { name: '归档岗位「架构师」' })
    expect(within(blockedDialog).getByText(/仍有 1 位启用中的员工/)).toBeVisible()
    expect(within(blockedDialog).getByRole('button', { name: '归档岗位' })).toBeDisabled()
    await user.click(within(blockedDialog).getByRole('button', { name: '取消' }))

    await user.click(screen.getByRole('button', { name: '更多操作：测试工程师' }))
    await user.click(await screen.findByRole('menuitem', { name: '归档岗位' }))
    const okDialog = await screen.findByRole('dialog', { name: '归档岗位「测试工程师」' })
    expect(within(okDialog).getByRole('button', { name: '归档岗位' })).toBeEnabled()
    await user.click(within(okDialog).getByRole('button', { name: '归档岗位' }))
    await waitFor(() => expect(screen.queryByText('测试工程师')).toBeNull())
  })
  it('编辑岗位时所属分组已固定、不可更改；提交不带分组，宿主拒绝改分组', async () => {
    const user = userEvent.setup()
    const { bridge } = createFixtureBridge({
      positions: [{ id: 'pos-arch', name: '架构师', group: 'execution', prompt: '边界' }],
    })
    const sent: Array<{ op: string; data: Record<string, unknown> }> = []
    window.go = {
      main: {
        Desktop: {
          CallMVP: (raw) => {
            sent.push(JSON.parse(raw as string).request ?? JSON.parse(raw as string))
            return bridge.CallMVP!(raw)
          },
        },
      },
    }
    render(
      <UiProvider>
        <ShellApp />
      </UiProvider>,
    )
    await user.click(await screen.findByText('岗位池', { selector: '.cw-shell__nav-label' }))
    await user.click(await screen.findByRole('button', { name: '更多操作：架构师' }))
    await user.click(await screen.findByRole('menuitem', { name: '编辑岗位' }))
    const group = await screen.findByRole('radiogroup', { name: '所属分组' })
    for (const radio of within(group).getAllByRole('radio')) expect(radio).toBeDisabled()
    expect(screen.getByText(/分组在建岗时已固定，创建后不能更改/)).toBeVisible()
    const prompt = screen.getByRole('textbox', { name: /岗位提示词/ })
    await user.clear(prompt)
    await user.type(prompt, '新边界')
    await user.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(sent.some((r) => r.op === 'position.update')).toBe(true))
    const update = sent.find((r) => r.op === 'position.update')!
    expect(update.data).toEqual({ position_id: 'pos-arch', name: '架构师', prompt: '新边界' })
    const reply = JSON.parse(
      (await bridge.CallMVP!(
        JSON.stringify({ op: 'position.update', data: { position_id: 'pos-arch', group: 'management' }, request_id: 'x1' }),
      )) as string,
    )
    expect(reply.ok).toBe(false)
    expect(reply.problem?.code ?? reply.error?.code).toBe('invalid_request')
  })
})
