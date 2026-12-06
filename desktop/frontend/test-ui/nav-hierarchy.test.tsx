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

describe('左栏 6 项导航、快捷键与顶栏作用域（§19.5 #1）', () => {
  it('左栏核心导航严格渲染 6 项且顺序为：首页 → 主控对话 → 项目空间 → 团队 → 员工 → 岗位池', async () => {
    const { bridge } = createFirstRunFixture()
    mountShell(bridge)

    await screen.findByRole('heading', { name: '首页' })
    const labels = Array.from(document.querySelectorAll('.cw-shell__nav-pages .cw-shell__nav-label')).map(
      (el) => el.textContent,
    )
    expect(labels).toEqual(['首页', '主控对话', '项目空间', '团队', '员工', '岗位池'])
  })

  it('⌘1–⌘6（及 Ctrl+1–6）依次切至对应页面，焦点在输入框时不误触发', async () => {
    const { bridge } = createFirstRunFixture()
    mountShell(bridge)
    await screen.findByRole('heading', { name: '首页' })

    const expected: Array<[string, string]> = [
      ['2', '主控对话'],
      ['3', '项目空间'],
      ['4', '团队'],
      ['5', '员工'],
      ['6', '岗位池'],
      ['1', '首页'],
    ]
    for (const [key, heading] of expected) {
      fireEvent.keyDown(window, { key, metaKey: true })
      expect(await screen.findByRole('heading', { name: heading })).toBeVisible()
    }

    // 焦点在输入框时不误触发
    fireEvent.keyDown(window, { key: '6', ctrlKey: true })
    await screen.findByRole('heading', { name: '岗位池' })
    const searchInput = screen.getByPlaceholderText('按岗位名或提示词搜索')
    searchInput.focus()
    fireEvent.keyDown(searchInput, { key: '1', metaKey: true })
    expect(screen.getByRole('heading', { name: '岗位池' })).toBeVisible()
  })

  it('零项目态下主控对话、团队、员工、岗位池均正常渲染且不被本机还没有项目阻断', async () => {
    const user = userEvent.setup()
    const { bridge } = createFirstRunFixture()
    mountShell(bridge)
    await screen.findByRole('heading', { name: '首页' })

    for (const navName of ['主控对话', '团队', '员工', '岗位池']) {
      await user.click(screen.getByText(navName, { selector: '.cw-shell__nav-label' }))
      expect(await screen.findByRole('heading', { name: navName })).toBeVisible()
      expect(screen.queryByRole('heading', { name: '本机还没有项目' })).toBeNull()
    }
  })

  it('切换顶栏项目不重置全局 4 页当前状态', async () => {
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

    await user.click(screen.getByText('岗位池', { selector: '.cw-shell__nav-label' }))
    await user.click(await screen.findByText('产品负责人'))
    expect(within(document.querySelector('.cw-shell__inspector') as HTMLElement).getByText('产品负责人')).toBeVisible()

    await user.click(screen.getByRole('button', { name: /项目甲/ }))
    await user.click(await screen.findByRole('menuitem', { name: /项目乙/ }))
    expect(screen.getByRole('heading', { name: '岗位池' })).toBeVisible()
    expect(within(document.querySelector('.cw-shell__inspector') as HTMLElement).getByText('产品负责人')).toBeVisible()
  })
})
