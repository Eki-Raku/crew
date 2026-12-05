import { readFileSync, readdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildAgenda, buildFooter, itemTime, selectionText } from '../src/frame/chrome'
import type { FrameChrome, SnapProject } from '../src/frame/chrome'
import { COMPACT_QUERY, FrameShell } from '../src/frame/FrameShell'
import snapshot from '../src/frame/snapshot.json'

const real = snapshot.projects[0] as SnapProject
const realChrome: FrameChrome = {
  projects: snapshot.projects as SnapProject[],
  sync: { kind: 'snapshot', at: snapshot.sampledAt, source: snapshot.label },
}

function viewport(compact: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === COMPACT_QUERY ? compact : false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }))
}

function project(patch: Partial<SnapProject>): SnapProject {
  return { id: 'p', name: '测试项目', cases: [], tasks: [], channels: [], ...patch }
}

describe('页眉待办口径（真实快照）', () => {
  it('按 待回复 → 待派发 → 执行失败 → 待签收 排序，下一件落到准确对象', () => {
    const agenda = buildAgenda(real)
    expect(agenda.groups.map((g) => g.kind)).toEqual(['dispatch', 'failed', 'review'])
    expect(agenda.next).toMatchObject({ kind: 'dispatch', targetType: 'case', title: '白鹭安全审计 · 审查口径' })
    expect(agenda.groups.find((g) => g.kind === 'review')?.items).toHaveLength(6)
    expect(agenda.groups.find((g) => g.kind === 'failed')?.items[0]).toMatchObject({ targetType: 'task', title: '日志隐私约束审查' })
  })

  it('已定稿方案的分工任务由案件整体派发，不重复列出；独立未指派任务单列', () => {
    const dispatch = buildAgenda(real).groups.find((g) => g.kind === 'dispatch')!.items
    expect(dispatch.map((i) => i.title)).toEqual(['白鹭安全审计 · 审查口径', '门禁验收 · 关闭渠道'])
    expect(dispatch[1]).toMatchObject({ targetType: 'task', meta: '固定目标 · 尚未指派' })
    expect(buildAgenda(real).total).toBe(9)
  })

  it('待回复只计经理已回复且未失败的讨论；新建未回复与失败轮不计', () => {
    const agenda = buildAgenda(
      project({
        cases: [
          { id: 'a', title: '未回复', state: 'discussing', lastTurn: { replied: false, failed: false }, planVersion: null, assignmentTaskIds: [] },
          { id: 'b', title: '经理失败', state: 'discussing', lastTurn: { replied: true, failed: true }, planVersion: null, assignmentTaskIds: [] },
          { id: 'c', title: '等我回复', state: 'discussing', lastTurn: { replied: true, failed: false, at: '2026-12-04T12:00:00Z' }, planVersion: null, assignmentTaskIds: [] },
          { id: 'd', title: '新建', state: 'discussing', lastTurn: null, planVersion: null, assignmentTaskIds: [] },
        ],
      }),
    )
    expect(agenda.total).toBe(1)
    expect(agenda.next).toMatchObject({ kind: 'reply', targetId: 'c' })
  })

  it('同名待办（含跨分组）标记为重复并各自带来源任务书', () => {
    const items = buildAgenda(real).groups.flatMap((g) => g.items)
    const same = items.filter((i) => i.title === '工作台权限边界审查')
    expect(same.map((i) => i.source)).toEqual(['白鹭项目安全审计任务书', '白鹭安全审计 · 交付格式确认'])
    expect(same.every((i) => i.duplicate)).toBe(true)
    expect(items.filter((i) => i.title === '日志隐私约束审查').every((i) => i.duplicate)).toBe(true)
    expect(items.find((i) => i.title === '日志隐私审查')?.duplicate).toBeUndefined()
    expect(selectionText(same[1])).toBe('签收「工作台权限边界审查」 · 来自「白鹭安全审计 · 交付格式确认」')
  })

  it('无待办时不生成下一件', () => {
    const agenda = buildAgenda(project({ tasks: [{ id: 't', title: '已签收', state: 'accepted', latest: null }] }))
    expect(agenda).toEqual({ groups: [], total: 0 })
  })

  it('列表时间常态到分；同组同分钟才到秒；跨日带日期', () => {
    const now = new Date('2026-12-05T09:00:00')
    const t = (id: string, at: string) => ({
      id, title: id, state: 'awaiting_review',
      latest: { id: `${id}-e`, ordinal: 1, state: 'delivered', deliveredAt: at },
    })
    const sameDay = new Date('2026-12-05T08:00:00')
    const local = (h: number, m: number, s: number) => new Date(2026, 11, 5, h, m, s).toISOString()
    const group = buildAgenda(project({ tasks: [t('a', local(7, 10, 5)), t('b', local(7, 10, 40)), t('c', local(7, 30, 0))] })).groups[0]
    expect(itemTime(group.items[0], group, sameDay)).toBe('交付于 07:10:05')
    expect(itemTime(group.items[2], group, sameDay)).toBe('交付于 07:30')
    expect(itemTime(group.items[2], group, now)).toBe('交付于 07:30')
    const nextDay = new Date(2026, 11, 6, 9, 0, 0)
    expect(itemTime(group.items[2], group, nextDay)).toBe('交付于 12-05 07:30')
  })
})

describe('页脚读数口径', () => {
  const now = new Date('2026-12-04T13:50:00Z')

  it('快照模式：说明来源与采样时刻，不冒充同步；额度未采样如实显示', () => {
    const readings = buildFooter(realChrome, real, now)
    expect(readings.map((r) => r.id)).toEqual(['sync', 'quota'])
    expect(readings[0].short).toMatch(/^只读快照 · /)
    expect(readings[0].details.find((d) => d.label === '原始记录')?.value).toBe(snapshot.sampledAt)
    expect(readings[1]).toMatchObject({ short: '额度未采样', tone: 'neutral' })
  })

  it('同步失败保留上次成功时间并标红；从未成功则说明', () => {
    const ok = '2026-12-04T13:40:00Z'
    const fail = buildFooter({ projects: [], sync: { kind: 'live', lastOkAt: ok, error: '连接中断' } }, undefined, now)[0]
    expect(fail.tone).toBe('danger')
    expect(fail.short).toMatch(/^同步失败 · 上次成功 /)
    expect(fail.details[0]).toEqual({ label: '错误', value: '连接中断' })
    const never = buildFooter({ projects: [], sync: { kind: 'live', error: 'x' } }, undefined, now)[0]
    expect(never.short).toBe('同步失败 · 尚未成功读取')
    expect(buildFooter({ projects: [], sync: { kind: 'live' } }, undefined, now)).toEqual([])
  })

  it('运行中合计员工执行与经理回复，0 时不显示', () => {
    const p = project({
      tasks: [{ id: 'a', title: 'a', state: 'running', latest: null }, { id: 'b', title: 'b', state: 'starting', latest: null }],
      cases: [{ id: 'c', title: 'c', state: 'manager_running', lastTurn: null, planVersion: null, assignmentTaskIds: [] }],
    })
    const running = buildFooter({ projects: [p], sync: { kind: 'live', lastOkAt: '2026-12-04T13:49:00Z' } }, p, now).find((r) => r.id === 'running')
    expect(running?.short).toBe('运行中 3')
    expect(buildFooter({ projects: [real], sync: { kind: 'live' } }, real, now).some((r) => r.id === 'running')).toBe(false)
  })

  it('额度只显示有数值且未过重置时间的实测窗口；失败、过期、估算分别如实', () => {
    const withQuota = (quota: SnapProject['channels'][number]['quota']) =>
      buildFooter({ projects: [], sync: { kind: 'live' } }, project({ channels: [{ id: 'g', name: 'Antigravity 订阅', quota }] }), now)[0]
    const measured = withQuota({
      status: 'ok', sampled_at: '2026-12-04T13:47:00Z', source: 'agy usage',
      windows: [
        { label: '每周', remaining_fraction: 0.62, reset_time: '2026-12-08T06:00:00Z' },
        { label: '五小时', remaining_fraction: 0.18, reset_time: '2026-12-04T15:00:00Z' },
      ],
    })
    expect(measured).toMatchObject({ short: 'Antigravity 订阅 · 五小时 剩余 18%', tone: 'danger' })
    expect(measured.details[0].value).toMatch(/采样 2026-12-04 .* · 来源 agy usage/)
    expect(withQuota({ status: 'failed' }).short).toBe('额度读取失败')
    expect(withQuota({ status: 'ok', windows: [{ label: '五小时', remaining_fraction: 0.5, reset_time: '2026-12-04T12:00:00Z' }] }).short).toBe('额度已过期')
    expect(withQuota({ status: 'ok', estimated: true, windows: [{ label: 'x', remaining_fraction: 0.5 }] }).short).toBe('额度仅有估算')
    expect(withQuota({ status: 'ok', windows: [{ label: 'x', remaining: '充足' }] }).short).toBe('额度未采样')
  })
})

describe('页眉 / 页脚交互', () => {
  beforeEach(() => {
    window.localStorage.clear()
    viewport(false)
  })
  afterEach(() => vi.unstubAllGlobals())

  it('真实快照：显示当前项目与下一件；点击只标记所选对象并注明业务页未接入', async () => {
    const user = userEvent.setup()
    render(<FrameShell chrome={realChrome} />)
    const header = screen.getByRole('banner', { name: '页眉' })
    expect(within(header).getByRole('button', { name: '当前项目：白鹭审计验收，切换项目' })).toBeInTheDocument()
    const next = within(header).getByRole('button', { name: '下一件：派发「白鹭安全审计 · 审查口径」' })
    expect(next).toHaveAttribute('aria-pressed', 'false')
    await user.click(next)
    expect(next).toHaveAttribute('aria-pressed', 'true')
    expect(within(header).getByRole('status')).toHaveTextContent('已选中：派发「白鹭安全审计 · 审查口径」 · 业务页未接入')
    // 右栏联动到同一对象；页眉不冒充已执行
    const inspector = screen.getByRole('complementary', { name: '检查器' })
    expect(within(inspector).getByRole('heading', { level: 2 })).toHaveTextContent('白鹭安全审计 · 审查口径')
    expect(within(inspector).getByRole('note', { name: '正式版可办' })).toHaveTextContent('评审版不执行')
  })

  it('全部待办按组展开，方向键移动，选中具体对象后关闭并回焦', async () => {
    const user = userEvent.setup()
    render(<FrameShell chrome={realChrome} />)
    const all = screen.getByRole('button', { name: '全部待办 9 项' })
    await user.click(all)
    const dialog = screen.getByRole('dialog', { name: '待处理事项' })
    const groups = within(dialog).getAllByRole('region')
    expect(groups.map((g) => g.getAttribute('aria-label'))).toEqual(['待派发 2 项', '执行失败 1 项', '待签收 6 项'])
    expect(document.activeElement).toHaveTextContent('白鹭安全审计 · 审查口径')
    await user.keyboard('{ArrowDown}{ArrowDown}')
    expect(document.activeElement).toHaveTextContent('日志隐私约束审查')
    await user.keyboard('{Enter}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(all).toHaveFocus()
    await user.click(all)
    const failedItem = within(screen.getByRole('region', { name: '执行失败 1 项' })).getByRole('button')
    expect(failedItem).toHaveAttribute('aria-current', 'true')
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(all).toHaveFocus()
  })

  it('页脚读数可展开来源与精确时间', async () => {
    const user = userEvent.setup()
    render(<FrameShell chrome={realChrome} />)
    const footer = screen.getByRole('contentinfo', { name: '状态栏' })
    await user.click(within(footer).getByRole('button', { name: /^只读快照 · / }))
    const dialog = screen.getByRole('dialog', { name: '数据来源' })
    expect(dialog).toHaveTextContent(snapshot.label)
    expect(dialog).toHaveTextContent(snapshot.sampledAt)
    expect(within(footer).getByRole('button', { name: '额度未采样' })).toBeInTheDocument()
  })

  it('无项目数据：页眉只剩栏位开关，页脚为空', () => {
    const { container } = render(<FrameShell />)
    expect(container.textContent).toBe('')
    expect(screen.getByRole('contentinfo', { name: '状态栏' })).toBeEmptyDOMElement()
    expect(screen.getAllByRole('button')).toHaveLength(2)
  })

  it('窄窗下页眉仍提供项目、下一件与全部待办', () => {
    viewport(true)
    render(<FrameShell chrome={realChrome} />)
    expect(screen.getByRole('button', { name: /^当前项目：/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^下一件：/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '全部待办 9 项' })).toBeInTheDocument()
  })

  it('总数按钮可见地写明「待办」，不会被读成下一件的数字', () => {
    render(<FrameShell chrome={realChrome} />)
    const all = screen.getByRole('button', { name: '全部待办 9 项' })
    expect(all).toHaveTextContent(/^待办9$/)
    expect(screen.getByRole('button', { name: /^下一件：/ })).not.toHaveTextContent('9')
  })

  it('同名条目可见地显示来源；键盘选中非首项后，顶栏写明实际对象与来源，下一件不再亮起', async () => {
    const user = userEvent.setup()
    render(<FrameShell chrome={realChrome} />)
    const header = screen.getByRole('banner', { name: '页眉' })
    const next = within(header).getByRole('button', { name: /^下一件：/ })
    const all = screen.getByRole('button', { name: '全部待办 9 项' })
    await user.click(all)
    const review = screen.getByRole('region', { name: '待签收 6 项' })
    const same = within(review).getAllByRole('button', { name: /^工作台权限边界审查/ })
    expect(same).toHaveLength(2)
    // 可访问名称（键盘 / 读屏）与悬停提示都带来源
    expect(same[0]).toHaveAccessibleName(/来自「白鹭项目安全审计任务书」/)
    expect(same[1]).toHaveAccessibleName(/来自「白鹭安全审计 · 交付格式确认」/)
    expect(same[1]).toHaveAttribute('title', '工作台权限边界审查 · 来自「白鹭安全审计 · 交付格式确认」')
    // 键盘：下一件 → 门禁验收 → 失败 → 待签收第 1 → 第 2 → 第 3（第二条同名）
    await user.keyboard('{ArrowDown}{ArrowDown}{ArrowDown}{ArrowDown}{ArrowDown}')
    expect(document.activeElement).toBe(same[1])
    await user.keyboard('{Enter}')
    const status = within(header).getByRole('status')
    expect(status).toHaveTextContent('已选中：签收「工作台权限边界审查」 · 来自「白鹭安全审计 · 交付格式确认」 · 业务页未接入')
    expect(status.getAttribute('title')).toContain('来自「白鹭安全审计 · 交付格式确认」')
    expect(next).toHaveAttribute('aria-pressed', 'false')
    // 重新展开：已选项打勾并获得焦点，另一条同名项不标记
    await user.click(all)
    const reopened = within(screen.getByRole('region', { name: '待签收 6 项' })).getAllByRole('button', { name: /^工作台权限边界审查/ })
    expect(reopened[1]).toHaveAttribute('aria-current', 'true')
    expect(reopened[1]).toHaveFocus()
    expect(reopened[0]).not.toHaveAttribute('aria-current')
    // 右栏显示的正是第二条同名任务
    const inspector = screen.getByRole('complementary', { name: '检查器' })
    expect(inspector).toHaveTextContent('来自「白鹭安全审计 · 交付格式确认」')
  })
})

describe('隔离', () => {
  it('框架源码只引用公共时间工具，不引用业务或桥接', () => {
    const dir = resolve(dirname(fileURLToPath(import.meta.url)), '../src/frame')
    for (const file of readdirSync(dir).filter((f) => /\.tsx?$/.test(f))) {
      const source = readFileSync(resolve(dir, file), 'utf8')
      const imports = [...source.matchAll(/from ['"]([^'"]+)['"]/g)].map((m) => m[1])
      for (const spec of imports) {
        expect(spec === 'react' || spec === 'react-dom/client' || spec.startsWith('./') || spec === '@/app/time').toBe(true)
      }
      expect(source).not.toMatch(/window\.go\b|CallMVP/)
    }
  })

  it('快照已脱敏：不含本机路径或完整标识', () => {
    const raw = JSON.stringify(snapshot)
    expect(raw).not.toMatch(/\/Users\/|mvp-(project|case|run|employee)-/)
  })
})
