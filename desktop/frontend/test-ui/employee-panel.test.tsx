import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { UiProvider } from '@/ui'
import { ShellApp } from '@/shell/ShellApp'
import type { Channel } from '@/features/types'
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
      ] as Channel[],
    },
    positionsByProject: {
      p1: [
        { id: 'pos-fe', name: '前端架构', dimension: 'execution' as const },
        { id: 'pos-qa', name: '质量保障', dimension: 'execution' as const },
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
  seed: Parameters<typeof createFixtureBridge>[0] = seedProject(),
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
      await within(dialog).findByText('找不到 Antigravity CLI，请确认已安装，或直接输入模型标识'),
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

  it('channel.models 加载中不阻塞表单，加载后显示 label+slug+description，手填非候选模型提示按原样保存', async () => {
    const user = userEvent.setup()
    let resolveModels: ((v: string) => void) | undefined
    setupApp(seedProject(), (orig) => async (raw) => {
      const req = JSON.parse(raw) as { op: string; data?: { channel_id?: string } }
      if (req.op === 'channel.models' && req.data?.channel_id === 'codex') {
        return new Promise<string>((resolve) => {
          resolveModels = resolve
        })
      }
      return orig(raw)
    })

    await user.click(await screen.findByRole('button', { name: /员工/ }))
    await user.click(await screen.findByRole('button', { name: '新建员工' }))

    const dialog = await screen.findByRole('dialog', { name: '新建员工' })
    expect(within(dialog).getByText('正在读取模型候选…')).toBeInTheDocument()

    // 加载中表单仍可正常输入
    const nameInput = within(dialog).getByLabelText(/员工名字/)
    await user.type(nameInput, '并发输入员')
    expect(nameInput).toHaveValue('并发输入员')

    resolveModels?.(
      JSON.stringify({
        ok: true,
        data: {
          channel_id: 'codex',
          status: 'known',
          source_label: 'Codex 本地缓存',
          models: [
            {
              slug: 'gpt-test-alpha',
              label: 'Test Alpha',
              description: '测试候选说明',
              efforts: ['low', 'medium', 'high', 'xhigh'],
              default_effort: 'high',
            },
          ],
        },
      }),
    )

    const combo = within(dialog).getByRole('combobox', { name: '模型型号' })
    await user.click(combo)
    const option = await screen.findByRole('option', { name: /Test Alpha/ })
    expect(option).toHaveTextContent('gpt-test-alpha')
    expect(option).toHaveTextContent('测试候选说明')
    await user.click(option)
    expect(combo).toHaveValue('gpt-test-alpha')

    // 手填不在候选列表的模型
    await user.clear(combo)
    await user.type(combo, 'custom-local-model')
    expect(within(dialog).getByText('不在候选列表中，将按原样保存')).toBeInTheDocument()
  })

  it.each([
    ['no_cache', 'codex', '尚未读取到 Codex 的模型缓存（运行一次 Codex 后会生成），可直接输入模型标识'],
    ['invalid_cache', 'codex', 'Codex 模型缓存格式异常，可直接输入模型标识'],
    ['cli_missing', 'antigravity', '找不到 Antigravity CLI，请确认已安装，或直接输入模型标识'],
    ['timeout', 'codex', '读取失败，可直接输入模型标识'],
    ['command_failed', 'codex', '读取失败，可直接输入模型标识'],
    ['parse_failed', 'codex', '读取失败，可直接输入模型标识'],
    ['unsupported', 'codex', '该渠道暂无候选列表，可直接输入模型标识'],
  ] as const)('channel.models unavailable reason=%s 时显示对应诚实提示', async (reason, channelId, expectedText) => {
    const user = userEvent.setup()
    const seed = seedProject()
    seed.channelsByProject.p1 = seed.channelsByProject.p1.map((c) => ({
      ...c,
      enabled: c.id === channelId ? true : c.enabled,
      model_catalog: undefined,
    }))
    setupApp(
      {
        ...seed,
        channelModelsByChannel: {
          [channelId]: {
            channel_id: channelId,
            status: 'unavailable',
            reason,
            source_label: channelId,
            models: [],
          },
        },
      },
    )

    await user.click(await screen.findByRole('button', { name: /员工/ }))
    await user.click(await screen.findByRole('button', { name: '新建员工' }))
    const dialog = await screen.findByRole('dialog', { name: '新建员工' })

    if (channelId !== 'codex') {
      await user.click(within(dialog).getByRole('button', { name: '订阅渠道' }))
      await user.click(await screen.findByRole('option', { name: /Antigravity/ }))
    }

    expect(await within(dialog).findByText(expectedText)).toBeInTheDocument()
  })

  it('切换渠道重取并缓存于面板会话，点击重新读取传 refresh:true 且 30 秒内显示冷却', async () => {
    const user = userEvent.setup()
    let nowMs = 1_000_000
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => nowMs)
    const modelCalls: Array<{ channel_id: string; refresh?: boolean }> = []

    const fixture = setupApp(seedProject(), (orig) => async (raw) => {
      const req = JSON.parse(raw) as { op: string; data?: { channel_id?: string; refresh?: boolean } }
      if (req.op === 'channel.models') {
        modelCalls.push({
          channel_id: String(req.data?.channel_id ?? ''),
          refresh: req.data?.refresh,
        })
      }
      return orig(raw)
    })

    try {
      await user.click(await screen.findByRole('button', { name: /员工/ }))
      await user.click(await screen.findByRole('button', { name: '新建员工' }))
      const dialog = await screen.findByRole('dialog', { name: '新建员工' })

      await waitFor(() => {
        expect(modelCalls.some((c) => c.channel_id === 'codex' && !c.refresh)).toBe(true)
      })

      // 切换到 antigravity 触发首次读取
      await user.click(within(dialog).getByRole('button', { name: '订阅渠道' }))
      await user.click(await screen.findByRole('option', { name: /Antigravity/ }))
      await waitFor(() => {
        expect(modelCalls.some((c) => c.channel_id === 'antigravity')).toBe(true)
      })

      // 切回 codex 命中会话缓存，不重复请求
      const countBeforeSwitchBack = modelCalls.length
      await user.click(within(dialog).getByRole('button', { name: '订阅渠道' }))
      await user.click(await screen.findByRole('option', { name: /Codex/ }))
      expect(modelCalls.length).toBe(countBeforeSwitchBack)

      // 点击「重新读取」触发 refresh: true
      const refreshBtn = within(dialog).getByRole('button', { name: '重新读取' })
      await user.click(refreshBtn)
      await waitFor(() => {
        expect(modelCalls.some((c) => c.channel_id === 'codex' && c.refresh === true)).toBe(true)
      })

      // 10 秒后重复点击显示冷却且不再发请求
      nowMs += 10_000
      const countAfterRefresh = modelCalls.length
      await user.click(refreshBtn)
      expect(within(dialog).getByText('请 20 秒后再重新读取')).toBeInTheDocument()
      expect(modelCalls.length).toBe(countAfterRefresh)

      expect(fixture.state.dispatchCalls.some((c) => c.op === 'channel.models')).toBe(true)
    } finally {
      nowSpy.mockRestore()
    }
  })

  it('思考强度联动：列举模型 efforts 与 default_effort，切换不支持强度的模型清空并提示，Antigravity 后缀提示已包含强度', async () => {
    const user = userEvent.setup()
    const seed = seedProject()
    setupApp({
      ...seed,
      channelModelsByChannel: {
        codex: {
          channel_id: 'codex',
          status: 'known',
          source_label: 'Codex 缓存',
          models: [
            {
              slug: 'model-with-ultra',
              label: 'Model Ultra',
              efforts: ['medium', 'high', 'ultra'],
              default_effort: 'high',
            },
            {
              slug: 'model-basic-only',
              label: 'Model Basic',
              efforts: ['low', 'medium'],
              default_effort: 'medium',
            },
          ],
        },
        antigravity: {
          channel_id: 'antigravity',
          status: 'known',
          source_label: 'Antigravity CLI',
          models: [
            {
              slug: 'gemini-4-hydrogen-medium',
              label: 'Gemini 4 Hydrogen (Medium)',
            },
          ],
        },
      },
    })

    await user.click(await screen.findByRole('button', { name: /员工/ }))
    await user.click(await screen.findByRole('button', { name: '新建员工' }))
    const dialog = await screen.findByRole('dialog', { name: '新建员工' })

    const combo = within(dialog).getByRole('combobox', { name: '模型型号' })
    await user.click(combo)
    await user.click(await screen.findByRole('option', { name: /Model Ultra/ }))

    // 思考强度仅列 efforts + 沿用渠道默认（标注 default_effort）
    const effortTrigger = within(dialog).getByRole('button', { name: '思考强度' })
    expect(effortTrigger).toHaveTextContent('沿用渠道默认（high）')
    await user.click(effortTrigger)
    expect(await screen.findByRole('option', { name: /极速 · 超强推理/ })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: /低 · 轻量快速/ })).not.toBeInTheDocument()
    await user.click(screen.getByRole('option', { name: /极速 · 超强推理/ }))
    expect(effortTrigger).toHaveTextContent('极速 · 超强推理')

    // 切换到不支持 ultra 的模型时，清空强度并提示
    await user.clear(combo)
    await user.click(await screen.findByRole('option', { name: /Model Basic/ }))
    expect(effortTrigger).toHaveTextContent('沿用渠道默认（medium）')
    expect(
      within(dialog).getByText('当前模型不支持思考强度「ultra」，已清空为沿用渠道默认'),
    ).toBeInTheDocument()

    // 切换到 Antigravity，选带强度后缀的 slug，显示「该型号已包含思考强度」
    await user.click(within(dialog).getByRole('button', { name: '订阅渠道' }))
    await user.click(await screen.findByRole('option', { name: /Antigravity/ }))
    await user.click(combo)
    await user.click(await screen.findByRole('option', { name: /Gemini 4 Hydrogen/ }))
    expect(within(dialog).getByText('该型号已包含思考强度')).toBeInTheDocument()
    expect(effortTrigger).toHaveTextContent('沿用渠道默认')
  })

  it('编辑已有员工时，当前保存的模型即使不在候选里也原样保留显示', async () => {
    const user = userEvent.setup()
    const seed = seedProject()
    seed.employeesByProject.p1[0] = {
      ...seed.employeesByProject.p1[0],
      model: 'legacy-private-model',
    }
    setupApp({
      ...seed,
      channelModelsByChannel: {
        codex: {
          channel_id: 'codex',
          status: 'known',
          source_label: 'Codex 缓存',
          models: [{ slug: 'gpt-5.4', label: 'GPT-5.4' }],
        },
      },
    })

    await user.click(await screen.findByRole('button', { name: /员工/ }))
    await user.click(await screen.findByRole('button', { name: '编辑' }))

    const editDialog = await screen.findByRole('dialog', { name: '编辑员工' })
    await waitFor(() => {
      expect(within(editDialog).getByText('不在候选列表中，将按原样保存')).toBeInTheDocument()
    })
    expect(within(editDialog).getByRole('combobox', { name: '模型型号' })).toHaveValue(
      'legacy-private-model',
    )
  })
})
