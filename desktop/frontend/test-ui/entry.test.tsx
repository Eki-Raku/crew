import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { useShellSlot, useShellSlotAvailable } from '../src/app/AppShell'
import { resolveWorkbench } from '../src/app/loadWorkbench'
import { Root } from '../src/app/Root'

// 以源码文本方式读取入口与应用骨架，避免依赖 Node 路径解析。
const appSources = import.meta.glob('../src/{main.tsx,app/*.ts,app/*.tsx}', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>

afterEach(() => {
  window.localStorage.clear()
  delete document.documentElement.dataset.theme
  delete window.go

  window.history.replaceState(null, '', '/')
})

describe('入口接线', () => {
  it('没有业务页时返回 null，入口继续运行', async () => {
    await expect(resolveWorkbench({})).resolves.toBeNull()
  })

  it('业务页必须提供默认导出', async () => {
    const modules = {
      './features/Workbench/index.tsx': async () => ({ named: 1 }),
    }
    await expect(resolveWorkbench(modules)).rejects.toThrow(/默认导出/)
  })

  it('命中 ./features/Workbench 默认导出并读取 shell 配置', async () => {
    const Component = () => null
    const modules = {
      './features/Workbench/index.tsx': async () => ({ default: Component, shell: { title: '真实工作台' } }),
    }
    const loaded = await resolveWorkbench(modules)
    expect(loaded?.Component).toBe(Component)
    expect(loaded?.shell?.title).toBe('真实工作台')
    expect(loaded?.source).toContain('/features/Workbench/index.tsx')
  })

  it('默认渲染新外壳，?legacy=1走旧路径', async () => {
    // 默认：新外壳
    const { unmount } = render(<Root modules={{}} />)
    await waitFor(() => {
      expect(document.querySelector('.cw-shell')).toBeInTheDocument()
    })
    expect(document.documentElement.dataset.theme).toBe('light')
    expect(screen.queryByText(/样例员工/)).toBeNull()
    unmount()

    // legacy=1：旧路径
    window.history.replaceState(null, '', '/?legacy=1')
    render(<Root modules={{}} />)
    await waitFor(() => expect(screen.getByText('业务页尚未接入')).toBeInTheDocument())
  })

  it('业务页通过 useShellSlot 动态同步左导航与右栏，且随路由切换与收起展开', async () => {
    // 旧路径测试：需 legacy=1
    window.history.replaceState(null, '', '/?legacy=1')

    function DynamicWorkbench() {
      const [tab, setTab] = useState<'team' | 'case'>('team')
      const available = useShellSlotAvailable()
      useShellSlot({
        title: '真实项目工作台',
        activeKey: tab,
        onNavigate: (key) => setTab(key as 'team' | 'case'),
        nav: [
          { key: 'team', label: '团队与渠道' },
          { key: 'case', label: '任务书与经理' },
        ],
        asideTitle: tab === 'team' ? '渠道与模型资料' : '任务书上下文',
        aside: <div>{tab === 'team' ? '当前供应商模型说明' : '任务书原文与派发版本 v1'}</div>,
      })
      return <div>主工作区：{tab}（slot={String(available)}）</div>
    }

    render(
      <Root
        modules={{
          './features/Workbench.tsx': async () => ({ default: DynamicWorkbench }),
        }}
      />,
    )

    await waitFor(() => expect(screen.getByText('主工作区：team（slot=true）')).toBeInTheDocument())
    expect(screen.getByText('当前供应商模型说明')).toBeInTheDocument()

    // 切换导航：右栏内容同步跟随变化
    fireEvent.click(screen.getByRole('button', { name: '任务书与经理' }))
    expect(screen.getByText('主工作区：case（slot=true）')).toBeInTheDocument()
    expect(screen.getByText('任务书原文与派发版本 v1')).toBeInTheDocument()

    // 宽屏右栏支持收起并再次打开
    fireEvent.click(screen.getAllByRole('button', { name: '收起任务书上下文' })[0])
    expect(screen.queryByText('任务书原文与派发版本 v1')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '打开任务书上下文' }))
    expect(screen.getByText('任务书原文与派发版本 v1')).toBeInTheDocument()
  })

  it('正式桌面环境移除“桌面宿主”技术标识且保持可访问性；导航切换回顶、后台轮询保持滚动', async () => {
    // 旧路径测试：需 legacy=1
    window.history.replaceState(null, '', '/?legacy=1')
    window.go = { main: { Desktop: {} } }

    function ScrollableWorkbench() {
      const [tab, setTab] = useState<'case' | 'team'>('case')
      const [tick, setTick] = useState(0)
      useShellSlot({
        title: '真实桌面项目',
        subtitle: '/Users/xieyile/.local/state/crew-mvp-team/acceptance/验收项目 A',
        activeKey: tab,
        onNavigate: (key) => setTab(key as 'case' | 'team'),
        nav: [
          { key: 'case', label: '任务书与经理' },
          { key: 'team', label: '团队' },
        ],
        asideTitle: tab === 'case' ? '任务书上下文' : '渠道资料',
        aside: <div>右栏内容：{tab}（轮询 {tick}）</div>,
      })
      return (
        <div>
          <button type="button" onClick={() => setTick((n) => n + 1)}>
            模拟后台轮询
          </button>
          <div>当前页：{tab}（轮询 {tick}）</div>
        </div>
      )
    }

    const { container } = render(
      <Root
        modules={{
          './features/Workbench.tsx': async () => ({ default: ScrollableWorkbench }),
        }}
      />,
    )

    await waitFor(() => expect(screen.getByRole('heading', { name: '真实桌面项目' })).toBeInTheDocument())

    // 正式桌面不出现“桌面宿主”或“浏览器预览”技术标识；长路径自动收敛并保留完整 title；左导航自动配备线框 SVG 图标
    expect(screen.queryByText('桌面宿主')).toBeNull()
    expect(screen.queryByText(/浏览器预览/)).toBeNull()
    expect(screen.getByText('…/acceptance/验收项目 A')).toHaveAttribute(
      'title',
      '/Users/xieyile/.local/state/crew-mvp-team/acceptance/验收项目 A',
    )
    expect(container.querySelectorAll('nav.cw-nav svg').length).toBeGreaterThanOrEqual(2)
    expect(screen.getByRole('navigation', { name: '主导航' })).toBeInTheDocument()
    expect(screen.getByRole('complementary', { name: '任务书上下文' })).toBeInTheDocument()

    const mainContent = container.querySelector('.cw-main__content') as HTMLElement
    const asideBody = container.querySelector('.cw-aside__body') as HTMLElement
    expect(mainContent).not.toBeNull()
    expect(asideBody).not.toBeNull()

    // 模拟用户滚动到页面中部
    mainContent.scrollTop = 360
    asideBody.scrollTop = 180

    // 普通后台轮询刷新（activeKey 未变）：保持当前滚动位置
    fireEvent.click(screen.getByRole('button', { name: '模拟后台轮询' }))
    expect(screen.getByText('当前页：case（轮询 1）')).toBeInTheDocument()
    expect(mainContent.scrollTop).toBe(360)
    expect(asideBody.scrollTop).toBe(180)

    // 切换左侧导航（activeKey 变化）：中央与右栏均回到顶部
    fireEvent.click(screen.getByRole('button', { name: '团队' }))
    expect(screen.getByText('当前页：team（轮询 1）')).toBeInTheDocument()
    expect(mainContent.scrollTop).toBe(0)
    expect(asideBody.scrollTop).toBe(0)
  })
})

describe('样例数据隔离', () => {
  it('入口与应用骨架不引用预览样例，也不注入模拟桥接', () => {
    const keys = Object.keys(appSources)
    expect(keys.length).toBeGreaterThan(3)
    for (const key of keys) {
      expect(appSources[key], key).not.toMatch(/preview\/sample/)
      expect(appSources[key], key).not.toMatch(/setDesktopMock/)
    }
  })
})
