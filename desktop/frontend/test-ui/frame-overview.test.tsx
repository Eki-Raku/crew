import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FrameChrome, SnapProject } from '../src/frame/chrome'
import { buildActivity, buildLanes, lanePhases, materialRefs, orderLanes, projectPhase, goalRows } from '../src/frame/overview'
import { COMPACT_QUERY, FrameShell } from '../src/frame/FrameShell'
import snapshot from '../src/frame/snapshot.json'

const projects = snapshot.projects as SnapProject[]
const real = projects[0]
const blank = projects[1]
const chrome: FrameChrome = { projects, sync: { kind: 'snapshot', at: snapshot.sampledAt, source: snapshot.label } }

function viewport(compact: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === COMPACT_QUERY ? compact : false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }))
}

const nav = () => screen.getByRole('navigation', { name: '导航' })
const main = () => screen.getByRole('main', { name: '工作区' })
const inspector = () => screen.getByRole('complementary', { name: '检查器' })
const inspectorTitle = () => within(inspector()).getByRole('heading', { level: 2 })

describe('总览口径（真实快照）', () => {
  it('任务书按需要你推进的程度排序：待派发 → 有失败 → 待签收', () => {
    const lanes = orderLanes(buildLanes(real))
    expect(lanes.map((l) => [l.c.title, l.focus.word])).toEqual([
      ['白鹭安全审计 · 审查口径', '待派发'],
      ['白鹭项目安全审计任务书', '有失败'],
      ['白鹭安全审计 · 范围确认', '待签收'],
      ['白鹭安全审计 · 交付格式确认', '待签收'],
      ['白鹭安全审计 · 用户主动派发', '待签收'],
    ])
  })

  it('阶段如实：失败标在执行，未全部签收不算核验完成', () => {
    const lanes = buildLanes(real)
    const first = lanes.find((l) => l.c.title === '白鹭项目安全审计任务书')!
    expect(lanePhases(first)).toEqual({ talk: 'done', dispatch: 'done', exec: 'danger', review: 'active' })
    const ready = lanes.find((l) => l.c.state === 'ready_to_dispatch')!
    expect(lanePhases(ready)).toEqual({ talk: 'done', dispatch: 'active', exec: 'pending', review: 'pending' })
    expect(projectPhase(real, lanes, goalRows(real)).title).toBe('进行中：派发、执行、核验')
  })

  it('动态只用对象自身的事件时间，新的在前；失败轮没有时间就不出现', () => {
    const feed = buildActivity(real)
    const times = feed.map((a) => Date.parse(a.at))
    expect([...times].sort((a, b) => b - a)).toEqual(times)
    expect(feed[0].text).toBe('经理回复 · 白鹭安全审计 · 审查口径')
    // 范围确认有一轮经理失败：沟通动态只有 2 条
    expect(feed.filter((a) => a.text.endsWith('白鹭安全审计 · 范围确认') && a.text.startsWith('经理'))).toHaveLength(2)
    // 同名任务在动态里带任务书
    expect(feed.some((a) => a.text === '权限审查甲 交付 「工作台权限边界审查」（白鹭安全审计 · 交付格式确认） v1')).toBe(true)
  })

  it('材料引用区分随附快照与只登记路径', () => {
    const refs = materialRefs(real, '设计材料/工作台配置说明.md')
    expect(refs.map((r) => r.caseTitle)).toEqual([
      '白鹭安全审计 · 用户主动派发',
      '白鹭安全审计 · 交付格式确认',
      '白鹭安全审计 · 范围确认',
      '白鹭安全审计 · 审查口径',
    ])
    expect(refs.every((r) => r.version === real.materials![0].version)).toBe(true)
  })
})

describe('总览交互', () => {
  beforeEach(() => {
    window.localStorage.clear()
    viewport(false)
  })
  afterEach(() => vi.unstubAllGlobals())

  it('首次进入：左栏在项目总览，中栏是推进看板，右栏是项目与最近动态', () => {
    render(<FrameShell chrome={chrome} />)
    expect(within(nav()).getByRole('button', { name: '项目总览' })).toHaveAttribute('aria-current', 'page')
    expect(within(main()).getByRole('heading', { level: 2 })).toHaveTextContent('进行中：派发、执行、核验')
    const lanes = within(main()).getByRole('region', { name: '推进中的任务书' })
    expect(within(lanes).getAllByRole('article').map((a) => a.getAttribute('aria-label'))[0]).toBe('白鹭安全审计 · 审查口径')
    expect(inspectorTitle()).toHaveTextContent('白鹭审计验收')
    expect(within(inspector()).getByRole('region', { name: '最近动态' })).toBeInTheDocument()
  })

  it('左栏换到另一份任务书：中栏变成该任务书视图，右栏随之说明它', async () => {
    const user = userEvent.setup()
    render(<FrameShell chrome={chrome} />)
    await user.click(within(nav()).getByRole('button', { name: /^白鹭安全审计 · 范围确认/ }))
    expect(within(nav()).getByRole('button', { name: /^白鹭安全审计 · 范围确认/ })).toHaveAttribute('aria-current', 'page')
    expect(within(main()).getByRole('heading', { level: 2 })).toHaveTextContent('白鹭安全审计 · 范围确认')
    // 三轮沟通，其中一轮失败且没有时间
    const talk = within(main()).getByRole('region', { name: '与经理沟通' })
    expect(within(talk).getAllByRole('listitem').filter((li) => li.classList.contains('ov-turn'))).toHaveLength(3)
    expect(talk).toHaveTextContent('经理回复失败 · 无回复记录')
    expect(inspectorTitle()).toHaveTextContent('白鹭安全审计 · 范围确认')
    expect(inspector()).toHaveTextContent('另有 1 轮经理回复失败')
  })

  it('中栏点选同名任务：右栏写明来源、方案版本与负责人；右栏可回到它的任务书', async () => {
    const user = userEvent.setup()
    render(<FrameShell chrome={chrome} />)
    const row = within(main()).getByRole('button', { name: /^工作台权限边界审查 · 来自「白鹭安全审计 · 交付格式确认」/ })
    await user.click(row)
    expect(row).toHaveAttribute('aria-current', 'true')
    expect(inspectorTitle()).toHaveTextContent('工作台权限边界审查')
    expect(inspector()).toHaveTextContent('来自「白鹭安全审计 · 交付格式确认」 · 方案 v2')
    expect(inspector()).toHaveTextContent('权限审查甲')
    expect(within(inspector()).getByRole('note', { name: '正式版可办' })).toHaveTextContent('签收 v1')
    await user.click(within(inspector()).getByRole('button', { name: '在中栏打开「白鹭安全审计 · 交付格式确认」' }))
    expect(within(main()).getByRole('heading', { level: 2 })).toHaveTextContent('白鹭安全审计 · 交付格式确认')
    // 选中对象保留
    expect(inspectorTitle()).toHaveTextContent('工作台权限边界审查')
  })

  it('多版本任务：默认看最新；切到历史版标明「当前查看」与只读，退回意见带自己的时间', async () => {
    const user = userEvent.setup()
    render(<FrameShell chrome={chrome} />)
    await user.click(within(main()).getByRole('button', { name: /^工作台权限边界审查 · 来自「白鹭安全审计 · 用户主动派发」/ }))
    const versions = within(inspector()).getByRole('list', { name: '交付版本' })
    const [v2, v1] = within(versions).getAllByRole('button')
    expect(v2).toHaveAttribute('aria-pressed', 'true')
    expect(v2).toHaveTextContent('v2隐私审查乙已签收最新当前查看')
    await user.click(v1)
    expect(v1).toHaveAttribute('aria-pressed', 'true')
    expect(v1).toHaveTextContent('当前查看')
    expect(v1).not.toHaveTextContent('最新')
    expect(within(inspector()).getByLabelText('v1 详情')).toHaveTextContent('历史版本 · 只读')
    expect(within(inspector()).getByLabelText('v1 详情')).toHaveTextContent('在原稿的验收条件中补充')
  })

  it('失败任务：右栏说明原因并列出正式版可办的接续动作', async () => {
    const user = userEvent.setup()
    render(<FrameShell chrome={chrome} />)
    await user.click(within(main()).getByRole('button', { name: /^日志隐私约束审查 · 来自「白鹭项目安全审计任务书」/ }))
    expect(inspector()).toHaveTextContent('员工原生输出未确认本人领取了此派单版本。')
    expect(within(inspector()).getByRole('note', { name: '正式版可办' })).toHaveTextContent('换员工或渠道接续')
  })

  it('团队与材料：卡片点选后右栏给出员工未结工作、材料引用', async () => {
    const user = userEvent.setup()
    render(<FrameShell chrome={chrome} />)
    await user.click(within(nav()).getByRole('button', { name: /^团队与渠道/ }))
    await user.click(within(main()).getByRole('button', { name: /^隐私审查乙/ }))
    expect(inspectorTitle()).toHaveTextContent('隐私审查乙')
    const open = within(inspector()).getByRole('region', { name: '未结工作' })
    expect(within(open).getAllByRole('button').length).toBeGreaterThan(0)
    await user.click(within(nav()).getByRole('button', { name: /^项目材料/ }))
    await user.click(within(main()).getByRole('button', { name: /^设计材料\/日志约定\.md/ }))
    const refs = within(inspector()).getByRole('region', { name: '引用它的派单' })
    expect(within(refs).getAllByRole('button')).toHaveLength(4)
    expect(refs).toHaveTextContent('随附版本与现有文件一致')
    // 从材料可回到具体派单
    await user.click(within(refs).getAllByRole('button')[0])
    expect(inspectorTitle()).toHaveTextContent('日志隐私约束审查')
    expect(inspector()).toHaveTextContent('来自「白鹭安全审计 · 用户主动派发」')
  })

  it('页眉选中待办会联动右栏；中栏选中的待办对象同样在页眉标出', async () => {
    const user = userEvent.setup()
    render(<FrameShell chrome={chrome} />)
    await user.click(screen.getByRole('button', { name: /^下一件：/ }))
    expect(inspectorTitle()).toHaveTextContent('白鹭安全审计 · 审查口径')
    await user.click(within(main()).getByRole('button', { name: /^日志隐私约束审查 · 来自「白鹭项目安全审计任务书」/ }))
    expect(within(screen.getByRole('banner', { name: '页眉' })).getByRole('status')).toHaveTextContent(
      '已选中：处理「日志隐私约束审查」 · 来自「白鹭项目安全审计任务书」 · 业务页未接入',
    )
  })

  it('左栏、中栏可用方向键在条目间移动', async () => {
    const user = userEvent.setup()
    render(<FrameShell chrome={chrome} />)
    within(nav()).getByRole('button', { name: '项目总览' }).focus()
    await user.keyboard('{ArrowDown}')
    expect(document.activeElement).toHaveAccessibleName('白鹭安全审计 · 审查口径 · 待派发')
    await user.keyboard('{End}')
    expect(document.activeElement).toHaveAccessibleName('项目材料 · 2 项')
    await user.keyboard('{Enter}')
    expect(within(main()).getByRole('heading', { level: 2 })).toHaveTextContent('项目材料')
  })

  it('空白项目：中栏给出开工顺序，右栏列出导入任务书还缺什么', async () => {
    const user = userEvent.setup()
    render(<FrameShell chrome={chrome} />)
    await user.click(screen.getByRole('button', { name: /^当前项目：/ }))
    await user.click(screen.getByRole('button', { name: blank.name }))
    expect(screen.queryByRole('button', { name: /^下一件：/ })).not.toBeInTheDocument()
    expect(within(main()).getByRole('heading', { level: 2 })).toHaveTextContent('尚未配置团队')
    const steps = within(main()).getByRole('list', { name: '开工步骤' })
    await user.click(within(steps).getByRole('button', { name: '配置团队' }))
    expect(inspectorTitle()).toHaveTextContent('配置团队')
    await user.click(within(nav()).getByRole('button', { name: /^团队与渠道/ }))
    expect(within(inspector()).getByRole('list', { name: '开工条件' })).toHaveTextContent('○项目经理还没有员工未满足')
    expect(inspector()).toHaveTextContent('Codex 订阅、Antigravity 订阅 已启用')
  })

  it('窄窗：选中后中栏顶部给出选中条，右栏改为覆盖面板打开', async () => {
    viewport(true)
    const user = userEvent.setup()
    render(<FrameShell chrome={chrome} />)
    expect(screen.queryByRole('complementary', { name: '检查器' })).not.toBeInTheDocument()
    await user.click(within(main()).getByRole('button', { name: /^门禁验收 · 关闭渠道/ }))
    const bar = within(main()).getByRole('status')
    expect(bar).toHaveTextContent('已选：「门禁验收 · 关闭渠道」 · 固定目标')
    await user.click(within(bar).getByRole('button', { name: '查看详情' }))
    expect(inspectorTitle()).toHaveTextContent('门禁验收 · 关闭渠道')
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('complementary', { name: '检查器' })).not.toBeInTheDocument()
  })
})
