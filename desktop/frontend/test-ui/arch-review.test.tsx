/**
 * 架构审校独立测试（MiniMax-M4，20:1x）。
 *
 * 夹具边界：全部用例运行在 jsdom + 模拟 matchMedia 上，属于「夹具验证」，
 * 不等于 Wails 真机实窗验收；真机结论必须另由实窗截图与真实回执给出。
 * 覆盖：Header 可点击实跳、Footer 缺口（记录在案）、侧栏与右栏优先级、
 * 当前查看/最新版本（执行版本主操作约定）、真实时间层级、执行页逐级披露、
 * 1240 与 820 两档视口、键盘与 DOM 顺序。
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AppShell } from '../src/app/AppShell'
import { compareEventOrder, formatEventTime, formatEventTimeRaw, parseEventTime, pickPrecision, sameMinute } from '../src/app/time'
import { ActionBar, Disclosure, Inspector, InspectorSection, Workspace } from '../src/app/workspace'
import type { WorkAction } from '../src/app/workspace'
import { ActivityTime, SelectableList } from '../src/components'

const originalMatchMedia = window.matchMedia

afterEach(() => {
  window.matchMedia = originalMatchMedia
  window.localStorage.clear()
  delete document.documentElement.dataset.theme
  delete window.go
})

/** 模拟视口宽度：仅用于夹具验证，AppShell 以 (max-width: 960px) 判定右栏形态。 */
function mockViewport(width: number): void {
  window.matchMedia = ((query: string) => {
    const matched = /max-width:\s*(\d+)px/.exec(query)
    const matches = matched ? width <= Number(matched[1]) : false
    return {
      matches,
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    } as unknown as MediaQueryList
  }) as typeof window.matchMedia
}

function noop(): void {}

const primaryAction = (overrides: Partial<WorkAction> = {}): WorkAction => ({
  id: 'primary',
  label: '派发 v2 给 2 人',
  onRun: noop,
  ...overrides,
})

describe('Header：可点击入口必须真实可导航', () => {
  it('提供 onTitleClick 时项目名是真实按钮，点击触发切换项目', () => {
    const onTitleClick = vi.fn()
    render(
      <AppShell mode="desktop" config={{ title: '审计项目', onTitleClick }}>
        <div>中栏</div>
      </AppShell>,
    )
    const switcher = screen.getByRole('button', { name: '审计项目' })
    expect(switcher).toHaveAttribute('aria-haspopup', 'dialog')
    fireEvent.click(switcher)
    expect(onTitleClick).toHaveBeenCalledTimes(1)
  })

  it('未提供 onTitleClick 时项目名不可点击，避免假入口', () => {
    render(
      <AppShell mode="desktop" config={{ title: '审计项目' }}>
        <div>中栏</div>
      </AppShell>,
    )
    expect(screen.queryByRole('button', { name: '审计项目' })).toBeNull()
    expect(screen.getByRole('heading', { level: 1, name: '审计项目' })).toBeInTheDocument()
  })

  it('外壳自身不提供「刷新状态」类操作（靠轮询，出错才在 ActionBar 重试）', () => {
    render(
      <AppShell mode="desktop" config={{ title: '审计项目', nav: [{ key: 'team', label: '团队' }] }}>
        <div>中栏</div>
      </AppShell>,
    )
    expect(screen.queryByRole('button', { name: /刷新/ })).toBeNull()
  })
})

describe('外壳：模式、右栏优先级与两档视口', () => {
  const config = {
    title: '审计项目',
    nav: [
      { key: 'case', label: '任务书与经理' },
      { key: 'delivery', label: '执行与交付' },
      { key: 'team', label: '团队与渠道' },
    ],
    activeKey: 'delivery',
    asideTitle: '对象检查器',
    asideContext: '执行版本 · v2',
    aside: <div>右栏内容</div>,
  }

  it('workMode 写入 data-mode，供布局与滚动归属使用', () => {
    const { container } = render(
      <AppShell mode="desktop" config={{ ...config, workMode: 'review' }}>
        <div>中栏</div>
      </AppShell>,
    )
    expect(container.querySelector('.cw-app')).toHaveAttribute('data-mode', 'review')
  })

  it('1240 宽：右栏内联显示，且顺序为 左栏导航 → 中栏 → 右栏', () => {
    mockViewport(1240)
    const { container } = render(
      <AppShell mode="desktop" config={config}>
        <div>中栏</div>
      </AppShell>,
    )
    const nav = container.querySelector('.cw-nav')
    const main = container.querySelector('.cw-main')
    const aside = container.querySelector('.cw-aside')
    expect(aside).not.toBeNull()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(nav?.compareDocumentPosition(main as Node)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
    expect(main?.compareDocumentPosition(aside as Node)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
    // 右栏标题旁显示当前选中对象，身份只出现一次
    expect(within(aside as HTMLElement).getByText('对象检查器')).toBeInTheDocument()
    expect(within(aside as HTMLElement).getByText('执行版本 · v2')).toBeInTheDocument()
  })

  it('820 窄：右栏改为抽屉，默认收起；选中对象变化时自动打开', () => {
    mockViewport(820)
    const { container, rerender } = render(
      <AppShell mode="desktop" config={{ ...config, asideRevealKey: 'exec-1' }}>
        <div>中栏</div>
      </AppShell>,
    )
    expect(container.querySelector('.cw-aside')).toBeNull()
    expect(screen.queryByRole('dialog')).toBeNull()

    rerender(
      <AppShell mode="desktop" config={{ ...config, asideRevealKey: 'exec-2' }}>
        <div>中栏</div>
      </AppShell>,
    )
    const dialog = screen.getByRole('dialog')
    expect(dialog).toHaveTextContent('对象检查器')
    expect(within(dialog).getByText('右栏内容')).toBeInTheDocument()
  })

  it('选中项除颜色外还有非颜色标记与 aria 状态', () => {
    render(
      <AppShell mode="desktop" config={config}>
        <div>中栏</div>
      </AppShell>,
    )
    const current = screen.getByRole('button', { name: '执行与交付' })
    expect(current).toHaveAttribute('aria-current', 'page')
  })
})

describe('ActionBar：唯一主操作与执行版本主操作约定', () => {
  it('次操作最多 2 个，超出截断并告警', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { container } = render(
      <ActionBar
        status={{ label: '待派发' }}
        primary={primaryAction()}
        secondary={[
          { id: 'a', label: '次一', onRun: noop },
          { id: 'b', label: '次二', onRun: noop },
          { id: 'c', label: '次三', onRun: noop },
        ]}
      />,
    )
    expect(container.querySelectorAll('.cw-btn--primary')).toHaveLength(1)
    expect(screen.queryByRole('button', { name: '次三' })).toBeNull()
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })

  it('需要确认的操作：未确认不执行', () => {
    const onRun = vi.fn()
    render(
      <ActionBar
        status={{ label: '可派发' }}
        primary={primaryAction({ onRun, confirm: { title: '确认派发', body: '逐行列出每人范围', confirmLabel: '确认派发' } })}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: '派发 v2 给 2 人' }))
    expect(onRun).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog')).toHaveTextContent('逐行列出每人范围')
    fireEvent.click(screen.getByRole('button', { name: '确认派发' }))
    expect(onRun).toHaveBeenCalledTimes(1)
  })

  it('执行中互斥：同一时刻只有一个操作在跑', async () => {
    let release: (() => void) | undefined
    const blocking = new Promise<void>((resolve) => {
      release = resolve
    })
    render(
      <ActionBar
        status={{ label: '执行中' }}
        primary={primaryAction({ id: 'run', label: '派发', onRun: () => blocking })}
        secondary={[{ id: 'other', label: '换人接续', onRun: noop }]}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: '派发' }))
    await waitFor(() => expect(screen.getByRole('button', { name: '换人接续' })).toBeDisabled())
    release?.()
  })

  it('⌘/Ctrl+Enter 触发带 shortcut 的操作', () => {
    const onRun = vi.fn()
    render(<ActionBar status={{ label: '讨论中' }} primary={primaryAction({ label: '发送', onRun, shortcut: 'mod+enter' })} />)
    fireEvent.keyDown(screen.getByRole('region', { name: '当前操作' }), { key: 'Enter', metaKey: true })
    expect(onRun).toHaveBeenCalledTimes(1)
  })

  it('禁用原因同时作为 title 与可见弱文字', () => {
    render(<ActionBar status={{ label: '不可派发' }} primary={primaryAction({ disabled: true, reason: '所选员工不可用' })} />)
    expect(screen.getByRole('button', { name: '派发 v2 给 2 人' })).toHaveAttribute('title', '所选员工不可用')
    expect(screen.getByText('所选员工不可用')).toBeInTheDocument()
  })

  it('无操作时 ActionBar 不渲染任何按钮（历史版只读态依赖此能力）', () => {
    render(<ActionBar status={{ label: '正在查看 v1（只读）' }} primary={null} secondary={[]} />)
    const region = screen.getByRole('region', { name: '当前操作' })
    expect(within(region).queryAllByRole('button')).toHaveLength(0)
  })

  it('执行版本主操作约定夹具：查看历史版时只给「查看这版报告」与「转到最新」，不出现任何写决定', () => {
    // 夹具示例，非业务实现：业务页必须按此模式接入，避免对最新版误签收。
    render(
      <ActionBar
        status={{ label: '正在查看 v1（只读）', tone: 'neutral' }}
        context="最新为 v2 · 待签收"
        primary={{ id: 'view', label: '查看这版报告', onRun: noop }}
        secondary={[{ id: 'goto-latest', label: '转到最新待签收版本', onRun: noop }]}
      />,
    )
    const buttons = within(screen.getByRole('region', { name: '当前操作' })).getAllByRole('button')
    expect(buttons.map((button) => button.textContent)).toEqual(['转到最新待签收版本', '查看这版报告'])
    // 「转到最新待签收版本」是导航而非写决定，因此只匹配写决定动词本身
    expect(buttons.some((button) => /(签收 v|退回|派发|返工)/.test(button.textContent ?? ''))).toBe(false)
  })
})

describe('Workspace / Inspector：执行页逐级披露', () => {
  it('review 模式顺序为 对象栏 → 当前操作 → 主体', () => {
    const { container } = render(
      <Workspace
        mode="review"
        objectsLabel="任务列表"
        objects={<div>对象区</div>}
        action={<ActionBar status={{ label: '待签收' }} primary={primaryAction({ label: '签收 v2' })} />}
      >
        <div>时间线主体</div>
      </Workspace>,
    )
    const objects = container.querySelector('.cw-ws__objects')
    const action = container.querySelector('.cw-actionbar')
    const body = container.querySelector('.cw-ws__body')
    expect(objects).toHaveAttribute('aria-label', '任务列表')
    expect(objects?.compareDocumentPosition(action as Node)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
    expect(action?.compareDocumentPosition(body as Node)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
  })

  it('converse 模式：对话流是 log 区域，操作条在其后', () => {
    const { container } = render(
      <Workspace mode="converse" header={<div>案件切换器</div>} action={<ActionBar status={{ label: '讨论中' }} placement="bottom" />}>
        <div>消息</div>
      </Workspace>,
    )
    const stream = screen.getByRole('log', { name: '对话记录' })
    const action = container.querySelector('.cw-actionbar')
    expect(stream.compareDocumentPosition(action as Node)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
  })

  it('Inspector：身份行一次、关键事实最多 6 行、原文与回执默认折叠', () => {
    const { container } = render(
      <Inspector
        kind="执行版本"
        title="v2 · 权限审查乙"
        status={{ label: '待签收', tone: 'warning' }}
        facts={Array.from({ length: 8 }, (_, index) => ({ label: `事实${index + 1}`, value: `值${index + 1}` }))}
      >
        <InspectorSection title="验收条件">
          <div>条件列表</div>
        </InspectorSection>
        <Disclosure title="原始任务书">
          <div>原文正文</div>
        </Disclosure>
        <Disclosure title="技术回执">
          <div>回执原文</div>
        </Disclosure>
      </Inspector>,
    )
    expect(container.querySelectorAll('.cw-insp__fact')).toHaveLength(6)
    expect(screen.getAllByRole('heading', { level: 2, name: 'v2 · 权限审查乙' })).toHaveLength(1)
    expect(screen.getByText('待签收')).toBeInTheDocument()
    expect(screen.queryByText('原文正文')).toBeNull()
    expect(screen.queryByText('回执原文')).toBeNull()
    expect(screen.getByRole('button', { name: /原始任务书/ })).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(screen.getByRole('button', { name: /原始任务书/ }))
    expect(screen.getByText('原文正文')).toBeInTheDocument()
  })
})

describe('对象列表：键盘与非颜色选中标记', () => {
  it('方向键移动选中，选中项带 ▸ 标记与 aria-selected', () => {
    const onSelect = vi.fn()
    const { container } = render(
      <SelectableList
        ariaLabel="任务列表"
        selectedId="t1"
        onSelect={onSelect}
        items={[
          { id: 't1', title: '任务一' },
          { id: 't2', title: '任务二' },
        ]}
      />,
    )
    const first = screen.getByRole('option', { name: /任务一/ })
    expect(first).toHaveAttribute('aria-selected', 'true')
    expect(container.querySelector('.cw-list__row--selected .cw-list__mark')?.textContent).toBe('▸')
    fireEvent.keyDown(first, { key: 'ArrowDown' })
    expect(onSelect).toHaveBeenCalledWith('t2')
  })
})

describe('事件时间口径（事件时间契约 + 20:05 补充）', () => {
  const now = new Date(2026, 11, 4, 18, 0, 0)

  it('缺时间或非法时间返回 null，由调用方省略，不借用其他时间', () => {
    expect(parseEventTime(undefined)).toBeNull()
    expect(parseEventTime(null)).toBeNull()
    expect(parseEventTime('')).toBeNull()
    expect(parseEventTime('not-a-time')).toBeNull()
    expect(formatEventTime(undefined)).toBeNull()
    expect(formatEventTime('not-a-time')).toBeNull()
  })

  it('同日摘要到分；需要分辨先后时到秒；跨日带日期', () => {
    const sameDay = new Date(2026, 11, 4, 10, 47, 49).toISOString()
    expect(formatEventTime(sameDay, { now })).toBe('10:47')
    expect(formatEventTime(sameDay, { now, precision: 'second' })).toBe('10:47:49')
    const prevDay = new Date(2026, 11, 3, 9, 5, 0).toISOString()
    expect(formatEventTime(prevDay, { now })).toBe('12-03 09:05')
    const prevYear = new Date(2025, 0, 2, 9, 5, 0).toISOString()
    expect(formatEventTime(prevYear, { now })).toBe('2025-01-02 09:05')
  })

  it('技术详情保留原值（含小数秒），不做时区换算', () => {
    expect(formatEventTimeRaw('2026-12-04T10:47:49.883984Z')).toBe('2026-12-04T10:47:49.883984Z')
    expect(formatEventTimeRaw('  ')).toBeNull()
  })

  it('同分钟事件自动提升到秒级精度', () => {
    const a = new Date(2026, 11, 4, 10, 42, 8).toISOString()
    const b = new Date(2026, 11, 4, 10, 42, 49).toISOString()
    expect(sameMinute(a, b)).toBe(true)
    expect(pickPrecision([a, b])).toBe('second')
    expect(pickPrecision([a, new Date(2026, 11, 4, 11, 0, 0).toISOString()])).toBe('minute')
    expect(pickPrecision([a, null, undefined])).toBe('minute')
  })

  it('排序：先事件时间，同秒或缺时间用 event_seq，都不可靠时保持原顺序', () => {
    const t1 = '2026-12-04T10:47:49.883984Z'
    const t2 = '2026-12-04T10:50:52.982951Z'
    expect(compareEventOrder({ at: t1 }, { at: t2 })).toBeLessThan(0)
    expect(compareEventOrder({ at: t1, seq: 72 }, { at: t1, seq: 80 })).toBeLessThan(0)
    expect(compareEventOrder({ seq: 86 }, { seq: 88 })).toBeLessThan(0)
    expect(compareEventOrder({}, {})).toBe(0)
    expect(compareEventOrder({ at: t1 }, {})).toBe(0)
  })
})

describe('ActivityTime：跨页时间显示组件（时间显示组件.md 指派架构师实装）', () => {
  it('没有有效证据时不渲染任何时间', () => {
    const { container } = render(<ActivityTime at={undefined} />)
    expect(container.querySelector('time')).toBeNull()
  })

  it('非法时间同样不渲染，不借用其他事件的时间', () => {
    const { container } = render(<ActivityTime at='not-a-time' />)
    expect(container.querySelector('time')).toBeNull()
  })

  it('普通视图：本机时区到分，今天 HH:mm，跨日带日期', () => {
    const now = new Date()
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 10, 47, 49)
    const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 9, 5, 0)
    render(
      <>
        <ActivityTime at={today.toISOString()} />
        <ActivityTime at={yesterday.toISOString()} />
      </>,
    )
    const mm = String(yesterday.getMonth() + 1).padStart(2, '0')
    const dd = String(yesterday.getDate()).padStart(2, '0')
    expect(screen.getByText('10:47')).toBeInTheDocument()
    expect(screen.getByText(`${mm}-${dd} 09:05`)).toBeInTheDocument()
  })

  it('核对视图：日期 + 时分秒 + 时区，并保留原始 UTC ISO', () => {
    const local = new Date(2026, 11, 4, 10, 47, 49)
    const iso = local.toISOString()
    const offset = -local.getTimezoneOffset()
    const sign = offset >= 0 ? '+' : '-'
    const abs = Math.abs(offset)
    const zone = `UTC${sign}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`
    render(<ActivityTime at={iso} detail />)
    const node = screen.getByText(`2026-12-04 10:47:49 ${zone}`)
    expect(node.tagName).toBe('TIME')
    expect(node).toHaveAttribute('datetime', iso)
    expect(node).toHaveAttribute('title', iso)
  })
})
