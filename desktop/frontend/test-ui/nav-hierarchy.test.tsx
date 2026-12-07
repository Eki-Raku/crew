import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it } from 'vitest'
import { UiProvider } from '@/ui'
import { ShellApp } from '@/shell/ShellApp'
import { createFirstRunFixture, createFixtureBridge } from '@/shell/dev/fixtureBridge'

afterEach(() => {
  cleanup()
  delete window.go
  window.history.replaceState({}, '', '/')
})

function mountShell(bridge: ReturnType<typeof createFixtureBridge>['bridge']) {
  window.go = {
    main: {
      Desktop: {
        CallMVP: (raw: string) => bridge.CallMVP!(raw),
      },
    },
  }
  return render(
    <UiProvider>
      <ShellApp />
    </UiProvider>,
  )
}

describe('左栏 5 项核心导航、对话栏、快捷键与面包屑（UX-WHITEPAPER v1.1.0）', () => {
  it('左栏核心导航严格渲染 5 项且顺序为：首页 → 项目空间 → 团队 → 员工 → 岗位池', async () => {
    const { bridge } = createFirstRunFixture()
    mountShell(bridge)

    await screen.findByRole('heading', { name: '首页' })
    const labels = Array.from(document.querySelectorAll('.cw-shell__nav-pages .cw-shell__nav-label')).map(
      (el) => el.textContent,
    )
    expect(labels).toEqual(['首页', '项目空间', '团队', '员工', '岗位池'])
  })

  it('⌘1–⌘5（及 Ctrl+1–5）依次切至对应页面，焦点在输入框时不误触发', async () => {
    const { bridge } = createFirstRunFixture()
    mountShell(bridge)
    await screen.findByRole('heading', { name: '首页' })

    const expected: Array<[string, string]> = [
      ['2', '项目空间'],
      ['3', '团队'],
      ['4', '员工'],
      ['5', '岗位池'],
      ['1', '首页'],
    ]
    for (const [key, heading] of expected) {
      fireEvent.keyDown(window, { key, metaKey: true })
      expect(await screen.findByRole('heading', { name: heading })).toBeVisible()
    }

    // 焦点在输入框时不误触发
    fireEvent.keyDown(window, { key: '5', ctrlKey: true })
    await screen.findByRole('heading', { name: '岗位池' })
    const searchInput = screen.getByPlaceholderText('按岗位名或提示词搜索')
    searchInput.focus()
    fireEvent.keyDown(searchInput, { key: '1', metaKey: true })
    expect(screen.getByRole('heading', { name: '岗位池' })).toBeVisible()
  })

  it('零项目态下项目空间、团队、员工、岗位池均正常渲染且不被阻断；初始配置渠道后主控对话永久置顶于对话栏', async () => {
    const user = userEvent.setup()
    const { bridge } = createFixtureBridge({
      projects: [],
      channels: [{ id: 'codex', name: 'Codex 订阅', enabled: true, provider: 'codex' }],
    })
    mountShell(bridge)
    await screen.findByRole('heading', { name: '首页' })

    // 首次配置渠道完成后，主控对话永久置顶在左栏对话栏中
    const convRail = document.querySelector('.cw-shell__nav-conversations') as HTMLElement
    expect(convRail).toHaveTextContent('主控对话')

    await user.click(screen.getByText('主控对话', { selector: '.cw-shell__nav-label' }))
    expect(await screen.findByRole('heading', { name: '主控对话', level: 1 })).toBeVisible()

    for (const navName of ['项目空间', '团队', '员工', '岗位池']) {
      await user.click(screen.getByText(navName, { selector: '.cw-shell__nav-label' }))
      expect(await screen.findByRole('heading', { name: navName })).toBeVisible()
    }
  })

  it('顶栏使用可点击面包屑展示层级，不再渲染割裂的项目下拉切换器', async () => {
    const user = userEvent.setup()
    const { bridge } = createFixtureBridge({
      projects: [
        { id: 'p1', name: '项目甲', directory: '/tmp/p1' },
        { id: 'p2', name: '项目乙', directory: '/tmp/p2' },
      ],
      positions: [
        { id: 'pos-po', name: '产品负责人', group: 'management', prompt: '目标' },
      ],
      teams: [
        { id: 't1', name: '敏捷软件开发团队', description: '', roles: [{ position_id: 'pos-po' }], members: [] },
      ],
    })
    mountShell(bridge)
    await screen.findByRole('heading', { name: '首页' })

    // 顶栏不含项目下拉按钮
    expect(document.querySelector('.cw-shell__project-btn')).toBeNull()

    // 进入项目空间 L1 -> 点击项目甲进入 L2 -> 面包屑显示「项目空间 / 项目甲」-> 点击面包屑回到 L1
    await user.click(screen.getByText('项目空间', { selector: '.cw-shell__nav-label' }))
    await user.click(await screen.findByLabelText(/进入项目 项目甲/))
    expect(await screen.findByRole('heading', { name: '项目甲', level: 1 })).toBeVisible()

    const nav = screen.getByRole('navigation', { name: '当前位置' })
    expect(nav).toHaveTextContent('项目空间')
    expect(nav).toHaveTextContent('项目甲')

    await user.click(within(nav).getByRole('button', { name: '项目空间' }))
    expect(await screen.findByRole('heading', { name: '项目空间' })).toBeVisible()
  })
})
