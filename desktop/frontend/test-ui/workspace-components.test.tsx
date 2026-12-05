import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import {
  ConversationPane,
  ExecutionTimeline,
  OrgGraph,
  QuotaBarList,
  SelectableList,
  StageTrack,
} from '../src/components'

describe('桌面视觉重做组件', () => {
  it('OrgGraph 展示项目→岗位→并列成员结构，支持节点选择、非空岗位增员与空岗位处理', () => {
    const onSelectProject = vi.fn()
    const onSelectPosition = vi.fn()
    const onSelectMember = vi.fn()
    const onAddMember = vi.fn()

    render(
      <OrgGraph
        projectName="审计项目"
        selectedType="member"
        selectedId="m-1"
        onSelectProject={onSelectProject}
        onSelectPosition={onSelectPosition}
        onSelectMember={onSelectMember}
        onAddMember={onAddMember}
        positions={[
          {
            id: 'p-1',
            name: '安全审计',
            members: [
              { id: 'm-1', name: '审计甲', channelLabel: 'Codex', modelLabel: 'gpt-6.2-sol', enabled: true },
              { id: 'm-2', name: '审计乙', channelLabel: 'Antigravity', enabled: false },
            ],
          },
          {
            id: 'p-empty',
            name: '待招聘岗位',
            members: [],
          },
        ]}
      />,
    )

    expect(screen.getByRole('button', { name: /审计甲/ })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByText('该岗位暂无成员')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /审计项目/ }))
    expect(onSelectProject).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('button', { name: /^安全审计/ }))
    expect(onSelectPosition).toHaveBeenCalledWith('p-1')

    fireEvent.click(screen.getByRole('button', { name: /审计乙/ }))
    expect(onSelectMember).toHaveBeenCalledWith('m-2')

    fireEvent.click(screen.getByRole('button', { name: '向安全审计添加成员' }))
    expect(onAddMember).toHaveBeenCalledWith('p-1')
  })

  it('OrgGraph 支持方向键上下左右与 Home/End 跨项目/岗位/并列成员导航与选中', () => {
    const onSelectProject = vi.fn()
    const onSelectPosition = vi.fn()
    const onSelectMember = vi.fn()

    render(
      <OrgGraph
        projectName="审计项目"
        selectedType="project"
        onSelectProject={onSelectProject}
        onSelectPosition={onSelectPosition}
        onSelectMember={onSelectMember}
        positions={[
          {
            id: 'p-1',
            name: '安全审计',
            members: [
              { id: 'm-1', name: '审计甲', channelLabel: 'Codex', enabled: true },
              { id: 'm-2', name: '审计乙', channelLabel: 'Antigravity', enabled: true },
            ],
          },
          {
            id: 'p-2',
            name: '项目经理',
            members: [{ id: 'm-3', name: '经理丙', channelLabel: 'Codex', enabled: true }],
          },
        ]}
      />,
    )

    const projBtn = screen.getByRole('button', { name: /审计项目/ })
    const pos1Btn = screen.getByRole('button', { name: /^安全审计/ })
    const m1Btn = screen.getByRole('button', { name: /审计甲/ })
    const m2Btn = screen.getByRole('button', { name: /审计乙/ })
    const m3Btn = screen.getByRole('button', { name: /经理丙/ })

    // 项目 -> ArrowRight 进入首岗位
    fireEvent.keyDown(projBtn, { key: 'ArrowRight' })
    expect(onSelectPosition).toHaveBeenCalledWith('p-1')
    expect(document.activeElement).toBe(pos1Btn)

    // 岗位 -> ArrowRight 进入首成员 -> ArrowRight 到同岗并列下一成员
    fireEvent.keyDown(pos1Btn, { key: 'ArrowRight' })
    expect(onSelectMember).toHaveBeenCalledWith('m-1')
    expect(document.activeElement).toBe(m1Btn)

    fireEvent.keyDown(m1Btn, { key: 'ArrowRight' })
    expect(onSelectMember).toHaveBeenCalledWith('m-2')
    expect(document.activeElement).toBe(m2Btn)

    // 成员 -> ArrowLeft 回到同岗前一成员 -> 再 ArrowLeft 回到所属岗位 -> 再 ArrowLeft 回到项目
    fireEvent.keyDown(m2Btn, { key: 'ArrowLeft' })
    expect(document.activeElement).toBe(m1Btn)
    fireEvent.keyDown(m1Btn, { key: 'ArrowLeft' })
    expect(document.activeElement).toBe(pos1Btn)
    fireEvent.keyDown(pos1Btn, { key: 'ArrowLeft' })
    expect(onSelectProject).toHaveBeenCalled()
    expect(document.activeElement).toBe(projBtn)

    // End 跳至末尾节点，ArrowUp 退一步，Home 回项目根
    fireEvent.keyDown(projBtn, { key: 'End' })
    expect(onSelectMember).toHaveBeenCalledWith('m-3')
    expect(document.activeElement).toBe(m3Btn)

    fireEvent.keyDown(m3Btn, { key: 'ArrowUp' })
    expect(onSelectPosition).toHaveBeenCalledWith('p-2')

    fireEvent.keyDown(m3Btn, { key: 'Home' })
    expect(document.activeElement).toBe(projBtn)
  })

  it('StageTrack 渲染紧凑单行阶段轨迹并标记当前步骤', () => {
    render(
      <StageTrack
        items={[
          { key: '1', label: '任务书', status: 'done' },
          { key: '2', label: '澄清沟通', meta: '第 1 轮', status: 'current' },
          { key: '3', label: '拆单方案', status: 'pending' },
        ]}
      />,
    )
    const current = screen.getByText('澄清沟通').closest('li')
    expect(current).toHaveAttribute('aria-current', 'step')
  })

  it('ConversationPane 渲染顶部头、可播报对话流与固定底部输入区，长消息贴底跟随、上翻保留位置', () => {
    const messages = Array.from({ length: 20 }, (_, i) => `历史消息 ${i + 1}`)
    const { container, rerender } = render(
      <ConversationPane header={<div>阶段头</div>} composer={<div>底部输入区</div>} autoScrollKey={messages.length} resetScrollKey="case-1">
        {messages.map((m) => (
          <div key={m}>{m}</div>
        ))}
      </ConversationPane>,
    )
    expect(screen.getByText('阶段头')).toBeInTheDocument()
    expect(screen.getByText('底部输入区')).toBeInTheDocument()
    const stream = container.querySelector('.cw-conv__stream') as HTMLDivElement
    expect(stream).toHaveAttribute('aria-live', 'polite')

    // 模拟长消息滚动几何尺寸
    let mockScrollHeight = 1200
    Object.defineProperty(stream, 'clientHeight', { configurable: true, get: () => 300 })
    Object.defineProperty(stream, 'scrollHeight', { configurable: true, get: () => mockScrollHeight })

    // 1) 读者停在底部：新消息到达后自动跟随到最新底部
    stream.scrollTop = 900
    fireEvent.scroll(stream)
    mockScrollHeight = 1400
    rerender(
      <ConversationPane header={<div>阶段头</div>} composer={<div>底部输入区</div>} autoScrollKey={21} resetScrollKey="case-1">
        {[...messages, '经理最新追问 21'].map((m) => (
          <div key={m}>{m}</div>
        ))}
      </ConversationPane>,
    )
    expect(stream.scrollTop).toBe(1400)

    // 2) 读者上翻查看历史：新消息到达后保留原滚动位置，不跳回底部
    stream.scrollTop = 240
    fireEvent.scroll(stream)
    mockScrollHeight = 1600
    rerender(
      <ConversationPane header={<div>阶段头</div>} composer={<div>底部输入区</div>} autoScrollKey={22} resetScrollKey="case-1">
        {[...messages, '经理最新追问 21', '经理最新追问 22'].map((m) => (
          <div key={m}>{m}</div>
        ))}
      </ConversationPane>,
    )
    expect(stream.scrollTop).toBe(240)

    // 3) 读者滚回底部附近：后续新消息恢复自动跟随
    stream.scrollTop = 1280
    fireEvent.scroll(stream)
    mockScrollHeight = 1800
    rerender(
      <ConversationPane header={<div>阶段头</div>} composer={<div>底部输入区</div>} autoScrollKey={23} resetScrollKey="case-1">
        {[...messages, '经理最新追问 21', '经理最新追问 22', '经理最新追问 23'].map((m) => (
          <div key={m}>{m}</div>
        ))}
      </ConversationPane>,
    )
    expect(stream.scrollTop).toBe(1800)
  })

  it('ExecutionTimeline 支持点选轨迹节点切换对象，空数组渲染自然空态', () => {
    const onSelect = vi.fn()
    const { rerender } = render(
      <ExecutionTimeline
        selectedId="run-2"
        onSelect={onSelect}
        items={[
          { id: 'run-1', title: '第 1 次执行', actor: '审计甲', statusLabel: '已退回', tone: 'warning' },
          { id: 'run-2', title: '第 2 次执行', actor: '审计乙', statusLabel: '已签收', tone: 'success' },
        ]}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: /第 1 次执行/ }))
    expect(onSelect).toHaveBeenCalledWith('run-1')

    rerender(<ExecutionTimeline items={[]} />)
    expect(screen.getByText('暂无执行轨迹')).toBeInTheDocument()
  })

  it('QuotaBarList 严格区分真实 0% 与未知，不画伪进度条，支持过期标识', () => {
    render(
      <QuotaBarList
        items={[
          { id: 'q-zero', label: 'Zero Window', remainingPercent: 0 },
          { id: 'q-ok', label: 'Weekly Limit', remainingPercent: 27, stale: true },
          { id: 'q-unknown', label: 'Unknown Window', remainingPercent: undefined },
        ]}
      />,
    )

    const meters = screen.getAllByRole('meter')
    expect(meters).toHaveLength(2)
    expect(meters[0]).toHaveAttribute('aria-valuenow', '0')
    expect(meters[1]).toHaveAttribute('aria-valuenow', '27')
    expect(screen.getByText(/剩余 27%/)).toBeInTheDocument()
    expect(screen.getByText('已过期')).toBeInTheDocument()
    expect(screen.getByText('未知')).toBeInTheDocument()
  })

  it('SelectableList 支持键盘上下方向键与 Home/End 切换焦点和选中项', () => {
    const onSelect = vi.fn()
    render(
      <SelectableList
        selectedId="t-1"
        onSelect={onSelect}
        items={[
          { id: 't-1', title: '任务一' },
          { id: 't-2', title: '任务二' },
          { id: 't-3', title: '任务三' },
        ]}
      />,
    )

    const opt1 = screen.getByRole('option', { name: /任务一/ })
    expect(opt1).toHaveAttribute('aria-selected', 'true')

    fireEvent.keyDown(opt1, { key: 'ArrowDown' })
    expect(onSelect).toHaveBeenCalledWith('t-2')

    fireEvent.keyDown(opt1, { key: 'End' })
    expect(onSelect).toHaveBeenCalledWith('t-3')
  })

  it('SelectableList 支持 compact 与 maxHeight，适合 7 条真实任务在首屏限高滚动露出下方轨迹', () => {
    const sevenTasks = Array.from({ length: 7 }, (_, i) => ({
      id: `task-${i + 1}`,
      title: `审计任务 ${i + 1}`,
    }))
    render(
      <SelectableList
        ariaLabel="7 条真实任务"
        selectedId="task-1"
        onSelect={() => {}}
        items={sevenTasks}
        compact
        maxHeight={220}
      />,
    )
    const listbox = screen.getByRole('listbox', { name: '7 条真实任务' })
    expect(listbox).toHaveClass('cw-list--compact', 'cw-list--scrollable')
    expect(listbox).toHaveStyle({ maxHeight: '220px' })
    expect(screen.getAllByRole('option')).toHaveLength(7)
  })
})
