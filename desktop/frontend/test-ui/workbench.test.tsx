import '@testing-library/jest-dom/vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { Root } from '../src/app/Root'
import { createMVPClient } from '../src/features/bridge'
import Workbench from '../src/features/Workbench'
import type {
  AuditCase,
  BriefPickResult,
  CaseDispatchAssignmentResult,
  Channel,
  Employee,
  MVPDesktopBridge,
  Position,
  Project,
  Task,
} from '../src/features/types'

interface FixtureState {
  projects: Project[]
  channelsByProject: Record<string, Channel[]>
  positionsByProject: Record<string, Position[]>
  employeesByProject: Record<string, Employee[]>
  tasksByProject: Record<string, Task[]>
  casesByProject: Record<string, AuditCase[]>
  artifacts: Record<string, string>
  pickDirectoryQueue: string[]
  pickBriefQueue: Array<BriefPickResult | ''>
  dispatchCalls: Array<{ op: string; request_id?: string; data: Record<string, unknown> }>
}

function createFixtureBridge(seed?: Partial<FixtureState>): {
  bridge: MVPDesktopBridge
  state: FixtureState
} {
  const state: FixtureState = {
    projects: [],
    channelsByProject: {},
    positionsByProject: {},
    employeesByProject: {},
    tasksByProject: {},
    casesByProject: {},
    artifacts: {},
    pickDirectoryQueue: [],
    pickBriefQueue: [],
    dispatchCalls: [],
    ...seed,
  }
  let seq = 1
  const nextId = (prefix: string) => `${prefix}-${seq++}`

  const ok = (data: unknown) => JSON.stringify({ ok: true, data })
  const fail = (code: string, message: string) =>
    JSON.stringify({ ok: false, error: { code, message } })

  const bridge: MVPDesktopBridge = {
    async PickProjectDirectory() {
      return state.pickDirectoryQueue.shift() ?? ''
    },
    async PickMVPBrief() {
      const next = state.pickBriefQueue.shift()
      if (!next) return ''
      return JSON.stringify(next)
    },
    async CallMVP(rawRequest: string) {
      const req = JSON.parse(rawRequest) as {
        op: string
        request_id?: string
        data: Record<string, unknown>
      }
      state.dispatchCalls.push(req)
      const d = req.data

      switch (req.op) {
        case 'workspace.read':
          return ok({ projects: state.projects })

        case 'project.create': {
          const id = nextId('mvp-project')
          const project: Project = {
            id,
            name: String(d.name),
            directory: String(d.directory),
          }
          state.projects.push(project)
          state.channelsByProject[id] = [
            { id: 'codex', name: 'Codex 订阅', provider: 'codex', enabled: true },
            { id: 'antigravity', name: 'Antigravity 订阅', provider: 'antigravity', enabled: true },
          ]
          state.positionsByProject[id] = []
          state.employeesByProject[id] = []
          state.tasksByProject[id] = []
          state.casesByProject[id] = []
          return ok({ project_id: id })
        }

        case 'project.read': {
          const pid = String(d.project_id)
          const project = state.projects.find((p) => p.id === pid)
          if (!project) return fail('not_found', '找不到所选项目。')
          return ok({
            project,
            channels: state.channelsByProject[pid] ?? [],
            positions: state.positionsByProject[pid] ?? [],
            employees: state.employeesByProject[pid] ?? [],
            tasks: state.tasksByProject[pid] ?? [],
            cases: (state.casesByProject[pid] ?? []).map((c) => ({
              id: c.id,
              title: c.title,
              state: c.state,
            })),
          })
        }

        case 'position.create': {
          const pid = String(d.project_id)
          const id = nextId('mvp-position')
          state.positionsByProject[pid] = [
            ...(state.positionsByProject[pid] ?? []),
            { id, name: String(d.name) },
          ]
          return ok({ position_id: id })
        }

        case 'employee.save': {
          const pid = String(d.project_id)
          const list = state.employeesByProject[pid] ?? []
          const existingId = d.employee_id ? String(d.employee_id) : ''
          const emp: Employee = {
            id: existingId || nextId('mvp-employee'),
            position_id: String(d.position_id),
            name: String(d.name),
            channel_id: String(d.channel_id),
            model: String(d.model ?? ''),
            effort: String(d.effort ?? ''),
            instructions: String(d.instructions ?? ''),
            enabled: d.enabled !== undefined ? Boolean(d.enabled) : true,
          }
          if (existingId) {
            state.employeesByProject[pid] = list.map((e) => (e.id === existingId ? emp : e))
          } else {
            state.employeesByProject[pid] = [...list, emp]
          }
          return ok({ employee_id: emp.id })
        }

        case 'channel.enable': {
          const pid = String(d.project_id)
          const cid = String(d.channel_id)
          state.channelsByProject[pid] = (state.channelsByProject[pid] ?? []).map((c) =>
            c.id === cid ? { ...c, enabled: Boolean(d.enabled) } : c,
          )
          return ok({ channel_id: cid })
        }

        case 'task.create': {
          const pid = String(d.project_id)
          const id = nextId('mvp-task')
          const task: Task = {
            id,
            title: String(d.title),
            objective: String(d.objective),
            acceptance: (d.acceptance as string[]) ?? [],
            state: 'queued',
            executions: [],
          }
          state.tasksByProject[pid] = [...(state.tasksByProject[pid] ?? []), task]
          return ok({ task_id: id })
        }

        case 'task.dispatch': {
          const pid = String(d.project_id)
          const tid = String(d.task_id)
          const eid = String(d.employee_id)
          const emp = (state.employeesByProject[pid] ?? []).find((e) => e.id === eid)
          if (!emp || !emp.enabled) {
            return fail('employee_unavailable', '所选员工不可用。')
          }
          const ch = (state.channelsByProject[pid] ?? []).find((c) => c.id === emp.channel_id)
          if (!ch || !ch.enabled) {
            return fail('channel_disabled', '所选员工的订阅渠道已停用。')
          }
          const runId = nextId('mvp-run')
          const artifactId = 'reply'
          const version = `v${seq}`
          state.artifacts[`${pid}:${tid}:${runId}:${artifactId}`] =
            `防御性代码审查报告（执行 ${runId}，员工 ${emp.name}）`
          state.tasksByProject[pid] = (state.tasksByProject[pid] ?? []).map((t) =>
            t.id === tid
              ? {
                  ...t,
                  state: 'awaiting_review',
                  executions: [
                    ...t.executions,
                    {
                      id: runId,
                      employee_id: emp.id,
                      channel_id: emp.channel_id,
                      state: 'delivered',
                      session_id: `sess-${runId}`,
                      artifact: { id: artifactId, version },
                    },
                  ],
                }
              : t,
          )
          return ok({ execution_id: runId })
        }

        case 'artifact.read': {
          const key = `${d.project_id}:${d.task_id}:${d.execution_id}:${d.artifact_id}`
          const text = state.artifacts[key]
          if (text === undefined) return fail('not_found', '找不到对应产物。')
          const task = (state.tasksByProject[String(d.project_id)] ?? []).find(
            (t) => t.id === d.task_id,
          )
          const exec = task?.executions.find((e) => e.id === d.execution_id)
          return ok({ text, artifact: exec?.artifact ?? { id: String(d.artifact_id), version: '1' } })
        }

        case 'task.review': {
          const pid = String(d.project_id)
          const tid = String(d.task_id)
          const execId = String(d.execution_id)
          const outcome = d.outcome as 'accepted' | 'returned'
          const note = String(d.note ?? '')
          if (outcome === 'returned' && !note.trim()) {
            return fail('invalid_request', '退回任务时请说明原因。')
          }
          const nextReview = { outcome, note, execution_id: execId }
          state.tasksByProject[pid] = (state.tasksByProject[pid] ?? []).map((t) =>
            t.id === tid
              ? {
                  ...t,
                  state: outcome,
                  review: nextReview,
                  executions: t.executions.map((e) =>
                    e.id === execId ? { ...e, review: nextReview } : e,
                  ),
                }
              : t,
          )
          return ok({ task_id: tid })
        }

        case 'case.create': {
          const pid = String(d.project_id)
          const id = nextId('mvp-case')
          const c: AuditCase = {
            id,
            title: String(d.title),
            manager_id: String(d.manager_id),
            employee_ids: (d.employee_ids as string[]) ?? [],
            brief: d.brief as BriefPickResult,
            state: 'discussing',
            turns: [],
          }
          state.casesByProject[pid] = [...(state.casesByProject[pid] ?? []), c]
          return ok({ case_id: id })
        }

        case 'case.roster': {
          const pid = String(d.project_id)
          const cid = String(d.case_id)
          const found = (state.casesByProject[pid] ?? []).find((c) => c.id === cid)
          if (!found) return fail('not_found', '找不到任务书记录。')
          found.employee_ids = (d.employee_ids as string[]) ?? []
          return ok({ case_id: cid })
        }

        case 'case.read': {
          const pid = String(d.project_id)
          const cid = String(d.case_id)
          const found = (state.casesByProject[pid] ?? []).find((c) => c.id === cid)
          if (!found) return fail('not_found', '找不到任务书记录。')
          return ok(found)
        }

        case 'case.message': {
          const pid = String(d.project_id)
          const cid = String(d.case_id)
          const text = String(d.text ?? '')
          const action = d.action as 'discuss' | 'dispatch'
          const found = (state.casesByProject[pid] ?? []).find((c) => c.id === cid)
          if (!found) return fail('not_found', '找不到任务书记录。')
          const turnId = nextId('turn')
          const runId = nextId('mgr-run')
          const mgr = (state.employeesByProject[pid] ?? []).find(
            (e) => e.id === found.manager_id,
          )
          const [empA, empB] = found.employee_ids

          if (action === 'discuss' && text.trim() === '') {
            found.turns.push({
              id: turnId,
              text,
              action,
              execution: {
                id: runId,
                employee_id: found.manager_id,
                channel_id: mgr?.channel_id ?? 'codex',
                state: 'delivered',
                session_id: `mgr-sess-${runId}`,
              },
              reply: '已读取任务书，但交付格式与严重级别口径尚不明确。',
              questions: ['请确认输出格式（如 Markdown）与严重级别划分'],
            })
            found.state = 'discussing'
          } else {
            const version = found.turns.length + 1
            const trigger =
              action === 'dispatch' ? 'user_instruction' : 'requirements_clear'
            found.turns.push({
              id: turnId,
              text,
              action,
              execution: {
                id: runId,
                employee_id: found.manager_id,
                channel_id: mgr?.channel_id ?? 'codex',
                state: 'delivered',
                session_id: `mgr-sess-${runId}`,
              },
              reply:
                trigger === 'user_instruction'
                  ? '已按用户显式指令结束沟通并完成岗位拆分。'
                  : '需求已明确，已生成防御性代码审查分工方案。',
            })
            found.state = 'ready_to_dispatch'
            const makeAssign = (eid: string, idx: number) => ({
              employee_id: eid,
              task_id: `case-${cid}-${eid}`,
              title: idx === 0 ? '权限边界审查' : '隐私与日志审查',
              scope: idx === 0 ? '模块 A：权限与鉴权配置' : '模块 B：日志脱敏约定',
              objective: idx === 0 ? '审查权限边界风险与修复建议' : '审查日志隐私风险与脱敏建议',
              brief_excerpt: idx === 0 ? '任务书剪裁：仅审查权限边界片段' : '任务书剪裁：仅审查日志脱敏片段',
              constraints: ['只读审查'],
              acceptance: [idx === 0 ? '至少给出 1 项权限边界修复建议' : '至少给出 1 项隐私脱敏建议'],
              context_digest: `digest-v${version}-${eid}`,
            })
            const assignments = [makeAssign(empA, 0), ...(empB ? [makeAssign(empB, 1)] : [])]
            found.plan = {
              version,
              trigger,
              objective: '开展合成小项目防御性代码审查',
              constraints: ['仅防御性审查', '不制作漏洞利用'],
              acceptance: ['定位文件路径并给出修复建议'],
              assignments,
            }
            for (const a of found.plan.assignments) {
              const exists = (state.tasksByProject[pid] ?? []).some((t) => t.id === a.task_id)
              if (!exists) {
                state.tasksByProject[pid] = [
                  ...(state.tasksByProject[pid] ?? []),
                  {
                    id: a.task_id,
                    title: a.title,
                    objective: `派单上下文版本：${version}\n分工范围：${a.scope}\n${a.brief_excerpt}`,
                    acceptance: a.acceptance,
                    state: 'queued',
                    executions: [],
                  },
                ]
              }
            }
          }
          return ok({ case_id: cid, execution_id: runId })
        }

        case 'case.dispatch': {
          const pid = String(d.project_id)
          const cid = String(d.case_id)
          const found = (state.casesByProject[pid] ?? []).find((c) => c.id === cid)
          if (!found || !found.plan) return fail('conflict', '缺少有效方案。')
          const results: CaseDispatchAssignmentResult[] = []
          for (const a of found.plan.assignments) {
            const task = (state.tasksByProject[pid] ?? []).find((t) => t.id === a.task_id)
            if (task && task.executions.length > 0) {
              results.push({
                employee_id: a.employee_id,
                task_id: a.task_id,
                execution_id: task.executions[0].id,
              })
              continue
            }
            const emp = (state.employeesByProject[pid] ?? []).find(
              (e) => e.id === a.employee_id,
            )
            const ch = (state.channelsByProject[pid] ?? []).find(
              (c) => c.id === emp?.channel_id,
            )
            if (!emp || !emp.enabled || !ch || !ch.enabled) {
              results.push({
                employee_id: a.employee_id,
                task_id: a.task_id,
                error: { code: 'channel_disabled', message: '所选员工的订阅渠道已停用。' },
              })
              continue
            }
            const runId = nextId('emp-run')
            if (task) {
              task.state = 'running'
              task.executions.push({
                id: runId,
                employee_id: emp.id,
                channel_id: emp.channel_id,
                state: 'running',
                session_id: `sess-${runId}`,
                claim: {
                  state: 'pending',
                  case_id: cid,
                  task_id: a.task_id,
                  employee_id: emp.id,
                  plan_version: found.plan.version,
                  context_digest: a.context_digest ?? 'digest',
                },
              })
            }
            results.push({
              employee_id: a.employee_id,
              task_id: a.task_id,
              execution_id: runId,
            })
          }
          if (results.every((r) => Boolean(r.execution_id))) {
            found.state = 'dispatched'
          }
          return ok({ case_id: cid, assignments: results })
        }

        default:
          return fail('invalid_request', `未知操作：${req.op}`)
      }
    },
  }

  return { bridge, state }
}

afterEach(() => {
  window.localStorage.clear()
  delete (window as unknown as { go?: unknown }).go

  window.history.replaceState(null, '', '/')
})

describe('Crew Workbench 业务全流程', () => {
  it('顶栏按实际待办定位首个对象，草稿与失败回复不计入；静默回读失败保留上次成功时间', async () => {
    const project = { id: 'jump-project', name: '待办验收', directory: '/tmp/jump-project' }
    const makeCase = (id: string, state: AuditCase['state'], reply?: string): AuditCase => ({
      id, title: id, state, manager_id: 'manager', employee_ids: [],
      brief: { name: id + '.md', markdown: id },
      turns: reply ? [{ id: id + '-turn', action: 'discuss', text: '', reply,
        execution: { id: id + '-run', state: 'delivered', employee_id: 'manager', channel_id: 'codex' },
      }] : [],
    })
    const erroneous = makeCase('失败的讨论', 'discussing', '尚未完成')
    erroneous.turns[0].error = '回复失败'
    const cases = [makeCase('空白草案', 'discussing'), erroneous, makeCase('首个待答', 'discussing', '范围确定吗？'),
      makeCase('第二个待答', 'discussing', '请确认'), makeCase('待发方案', 'ready_to_dispatch'),
      makeCase('经理运行中', 'manager_running')]
    const makeTask = (id: string, state: string): Task => ({
      id, title: id, state, objective: id, acceptance: [], executions: [],
    })
    const { bridge } = createFixtureBridge({
      projects: [project], casesByProject: { [project.id]: cases },
      tasksByProject: { [project.id]: [makeTask('签收目标', 'awaiting_review'), makeTask('失败目标', 'failed'),
        makeTask('第二项失败', 'failed'), makeTask('员工运行中', 'running')] },
    })
    const client = createMVPClient(() => bridge)
    const readProject = client.readProject
    let offline = false
    client.readProject = async (id) => {
      if (offline) throw new Error('同步测试断线')
      return readProject(id)
    }
    // 旧路径测试：需 legacy=1
    window.history.replaceState(null, '', '/?legacy=1')
    render(<Root modules={{ './features/Workbench.tsx': async () => ({
      default: () => <Workbench client={client} pollIntervalMs={60} />,
    }) }} />)
    const nav = await screen.findByRole('navigation', { name: '待办跳转' })
    const jump = async (name: RegExp) => fireEvent.click(await within(nav).findByRole('button', { name }))
    await jump(/^待回复 2，/)
    await waitFor(() => expect(screen.getByLabelText('下一步：回复项目经理')).toHaveFocus())
    expect(screen.getByLabelText('切换任务书案件')).toHaveValue('首个待答')
    await jump(/^待派发 1，/)
    await waitFor(() => expect(screen.getByLabelText('切换任务书案件')).toHaveValue('待发方案'))
    await jump(/^待签收 1，/)
    fireEvent.click(screen.getByRole('button', { name: '待签收 1' }))
    await jump(/^失败 2，/)
    expect(within(screen.getByTestId('right-aside-delivery')).getByText('失败目标')).toBeInTheDocument()
    expect(screen.getByRole('option', { name: /第二项失败/ })).toBeInTheDocument()
    const footer = screen.getByRole('contentinfo', { name: '状态读数' })
    expect(footer).toHaveTextContent('执行中2')
    expect(footer).not.toHaveTextContent('剩余')
    expect(within(footer).getByText('已同步')).toBeInTheDocument()
    offline = true
    await waitFor(() => expect(footer).toHaveTextContent(/失败 · 上次成功 .*\d{2}:\d{2}:\d{2}/))
    expect(within(footer).queryByText('已同步')).toBeNull()
    offline = false
    await waitFor(() => expect(within(footer).getByText('已同步')).toBeInTheDocument())
  })

  it('未连接桌面桥时展示真实提示且不使用样例数据', async () => {
    // 旧路径测试：需 legacy=1
    window.history.replaceState(null, '', '/?legacy=1')

    const client = createMVPClient(() => undefined)
    render(<Workbench client={client} pollIntervalMs={0} />)

    await waitFor(() => expect(screen.getByText('未连接桌面宿主')).toBeInTheDocument())
    expect(screen.queryByText(/样例员工|样例项目/)).toBeNull()
  })

  it('通过正式入口 Root 与 AppShell 三栏插槽接线，导航、右栏与浅色默认正常渲染', async () => {
    const { bridge } = createFixtureBridge({
      projects: [{ id: 'p-root', name: '集成验证项目', directory: '/Users/xieyile/桌面/集成验证' }],
      channelsByProject: {
        'p-root': [
          { id: 'codex', name: 'Codex 订阅', provider: 'codex', enabled: true },
          { id: 'antigravity', name: 'Antigravity 订阅', provider: 'antigravity', enabled: true },
        ],
      },
      positionsByProject: { 'p-root': [{ id: 'pos1', name: '后端工程师' }] },
      employeesByProject: {
        'p-root': [
          {
            id: 'e1',
            position_id: 'pos1',
            name: '成员甲',
            channel_id: 'codex',
            model: '',
            effort: '',
            instructions: '负责接口实现',
            enabled: true,
          },
        ],
      },
      tasksByProject: { 'p-root': [] },
      casesByProject: { 'p-root': [] },
    })
    ;(window as unknown as { go?: { main?: { Desktop?: MVPDesktopBridge } } }).go = {
      main: { Desktop: bridge },
    }

    // 旧路径测试：需 legacy=1
    window.history.replaceState(null, '', '/?legacy=1')

    render(
      <Root
        modules={{
          './features/Workbench.tsx': async () => await import('../src/features/Workbench'),
        }}
      />,
    )

    await waitFor(() =>
      expect(screen.getByRole('button', { name: '选择本地 .md 任务书' })).toBeInTheDocument(),
    )
    expect(screen.getByText('集成验证项目')).toBeInTheDocument()
    expect(document.documentElement.dataset.theme).toBe('light')
    expect(screen.getByRole('navigation', { name: '主导航' })).toBeInTheDocument()
    expect(screen.getByTestId('right-aside-case')).toBeInTheDocument()

    // 顶栏标题点击可打开项目切换器（去除冗余顶栏刷新/切换按钮）
    fireEvent.click(screen.getByRole('button', { name: /集成验证项目/ }))
    expect(screen.getByRole('dialog', { name: '切换或新建项目工作区' })).toBeInTheDocument()
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '关闭' }))

    fireEvent.click(screen.getByRole('button', { name: /^团队/ }))
    const teamAside = screen.getByTestId('right-aside-team')
    // 选中项目根节点时：右栏仅展示项目上下文，不得落到任意 Codex 员工的模型与额度
    expect(within(teamAside).getByText('当前项目')).toBeInTheDocument()
    expect(within(teamAside).queryByText(/供应商模型资料/)).toBeNull()
    expect(within(teamAside).queryByText(/真实渠道额度/)).toBeNull()

    // 主动点击右栏 Codex 渠道行后：右栏展示 Codex 模型文档与资料
    fireEvent.click(within(teamAside).getByRole('button', { name: /Codex 订阅/ }))
    expect(within(teamAside).getByRole('link', { name: 'OpenAI Codex 官方模型文档' })).toHaveAttribute(
      'href',
      'https://developers.openai.com/codex/models/',
    )
  })

  it('空工作区支持中文目录选择及取消保留、自建岗位与同岗双员工独立配置、失败保留与重开签收接续', async () => {
    // 旧路径测试：需 legacy=1
    window.history.replaceState(null, '', '/?legacy=1')

    const { bridge, state } = createFixtureBridge({
      pickDirectoryQueue: ['', '/Users/xieyile/桌面测试/合成 安全项目'],
    })
    const client = createMVPClient(() => bridge)

    const { unmount } = render(<Workbench client={client} pollIntervalMs={0} />)

    await waitFor(() => expect(screen.getByText('当前工作区暂无项目')).toBeInTheDocument())

    // 先填写项目名，再取消选择目录：保留项目名并提示取消
    fireEvent.change(screen.getByLabelText(/项目名称/), { target: { value: '中文审计项目' } })
    fireEvent.click(screen.getByRole('button', { name: '选择项目目录' }))
    await waitFor(() =>
      expect(screen.getByText('已取消选择目录，原有草稿已保留。')).toBeInTheDocument(),
    )
    expect(screen.getByLabelText(/项目名称/)).toHaveValue('中文审计项目')

    // 再次选择中文空格目录并创建项目
    fireEvent.click(screen.getByRole('button', { name: '选择项目目录' }))
    await waitFor(() =>
      expect(screen.getByLabelText(/本地项目目录/)).toHaveValue(
        '/Users/xieyile/桌面测试/合成 安全项目',
      ),
    )
    fireEvent.click(screen.getByRole('button', { name: '创建并进入项目' }))

    await waitFor(() =>
      expect(screen.getAllByText('中文审计项目').length).toBeGreaterThanOrEqual(1),
    )

    // 停用 antigravity 渠道以验证“未验证/停用草案可保存，派发时才拦截”
    const teamAside0 = screen.getByTestId('right-aside-team')
    const antigravityRow = within(teamAside0)
      .getByRole('button', { name: /Antigravity 订阅/ })
      .closest('.cw-wb__channel-row') as HTMLElement
    fireEvent.click(within(antigravityRow).getByRole('switch'))
    await waitFor(() => expect(within(antigravityRow).getByText('已停用')).toBeInTheDocument())

    // 自建岗位“安全审计员”并在同一岗位招两人（独立配置）：点 ActionBar「新建岗位」→ 右栏填表保存
    fireEvent.click(screen.getByRole('button', { name: '新建岗位' }))
    fireEvent.change(within(teamAside0).getByLabelText(/岗位名称/), {
      target: { value: '安全审计员' },
    })
    fireEvent.click(within(teamAside0).getByRole('button', { name: '保存岗位' }))
    await waitFor(() => expect(screen.getByText('0 位成员')).toBeInTheDocument())

    // 点击 ActionBar「给「安全审计员」增员」添加第 1 位员工（审计员甲）
    fireEvent.click(screen.getByRole('button', { name: '给「安全审计员」增员' }))
    fireEvent.change(within(teamAside0).getByLabelText(/员工名称/), { target: { value: '审计员甲' } })
    fireEvent.change(within(teamAside0).getByLabelText(/订阅渠道/), { target: { value: 'antigravity' } })
    fireEvent.change(within(teamAside0).getByLabelText(/模型型号/), { target: { value: 'gemini-pro' } })
    fireEvent.change(within(teamAside0).getByLabelText(/思考强度/), { target: { value: 'high' } })
    fireEvent.click(within(teamAside0).getByRole('button', { name: '添加成员' }))
    await waitFor(() => expect(screen.getAllByText(/审计员甲/).length).toBeGreaterThanOrEqual(1))

    // 点击 ActionBar「在同岗位增员」添加第 2 位员工（审计员乙）
    fireEvent.click(screen.getByRole('button', { name: '在同岗位增员' }))
    fireEvent.change(within(teamAside0).getByLabelText(/员工名称/), { target: { value: '审计员乙' } })
    fireEvent.change(within(teamAside0).getByLabelText(/订阅渠道/), { target: { value: 'codex' } })
    fireEvent.click(within(teamAside0).getByRole('button', { name: '添加成员' }))
    await waitFor(() => expect(screen.getAllByText(/审计员乙/).length).toBeGreaterThanOrEqual(1))
    expect(state.employeesByProject[state.projects[0].id]).toHaveLength(2)

    // 切到执行与交付，创建带验收条件的固定目标
    fireEvent.click(screen.getByRole('button', { name: /执行与交付/ }))
    fireEvent.change(screen.getByLabelText(/任务标题/), { target: { value: '审查认证模块' } })
    fireEvent.change(screen.getByLabelText(/固定目标原文/), {
      target: { value: '只读审查认证逻辑并给出修复建议' },
    })
    fireEvent.change(screen.getByLabelText(/验收条件/), {
      target: { value: '定位具体文件\n给出防御修复方案' },
    })
    fireEvent.click(screen.getByRole('button', { name: '保存固定目标任务' }))
    await waitFor(() =>
      expect(screen.getAllByText('审查认证模块').length).toBeGreaterThanOrEqual(1),
    )

    // 派发给渠道已停用的审计员甲：必须报错并保留任务与员工配置
    fireEvent.click(screen.getByRole('button', { name: '派发给…' }))
    fireEvent.change(screen.getByLabelText('选择 审查认证模块 的执行员工'), {
      target: { value: state.employeesByProject[state.projects[0].id][0].id },
    })
    await waitFor(() => expect(screen.getByRole('button', { name: '确认派发' })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: '确认派发' }))
    await waitFor(() =>
      expect(screen.getByText('所选员工的订阅渠道已停用。')).toBeInTheDocument(),
    )
    expect(screen.getAllByText('审查认证模块').length).toBeGreaterThanOrEqual(1)

    // 改派渠道已启用的审计员乙并成功交付
    fireEvent.change(screen.getByLabelText('选择 审查认证模块 的执行员工'), {
      target: { value: state.employeesByProject[state.projects[0].id][1].id },
    })
    fireEvent.click(screen.getByRole('button', { name: '确认派发' }))
    await waitFor(() => expect(screen.getByText(/第 1 次执行 · 审计员乙/)).toBeInTheDocument())

    // 模拟退出应用重开：卸载并重新挂载 Workbench，恢复同一执行和产物
    unmount()
    window.history.replaceState(null, '', '/?legacy=1')
    render(<Workbench client={client} pollIntervalMs={0} />)
    fireEvent.click(await screen.findByRole('button', { name: /执行与交付/ }))
    await waitFor(() => expect(screen.getByText(/第 1 次执行 · 审计员乙/)).toBeInTheDocument())
    // 右栏折叠展示项目工作目录并显示“未知”真实额度状态（无伪造数据）
    const deliveryAside = screen.getByTestId('right-aside-delivery')
    const dirToggle = within(deliveryAside).getByRole('button', { name: /项目工作目录/ })
    expect(dirToggle).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(dirToggle)
    expect(within(deliveryAside).getByText('/Users/xieyile/桌面测试/合成 安全项目')).toBeInTheDocument()
    fireEvent.click(within(deliveryAside).getByRole('button', { name: /^渠道真实额度/ }))
    expect(within(deliveryAside).getByText(/未知（尚未取得可归属的本机实测额度样本）/)).toBeInTheDocument()

    // 打开产物并退回（退回必填原因）
    fireEvent.click(screen.getByRole('button', { name: /^核验 v\d+ 报告$/ }))
    await waitFor(() => expect(screen.getByText(/防御性代码审查报告/)).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: '退回返工（Returned）' }))
    fireEvent.click(screen.getByRole('button', { name: '确认退回任务' }))
    expect(screen.getByText('退回返工时必须填写具体退回原因与修改要求。')).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText(/退回原因与返工要求/), {
      target: { value: '缺少接口路径清单' },
    })
    fireEvent.click(screen.getByRole('button', { name: '确认退回任务' }))
    await waitFor(() =>
      expect(screen.getByText(/验收结论：已退回返工（第 1 次 · 审计员乙）/)).toBeInTheDocument(),
    )

    // 重新启用 antigravity 后换员工审计员甲接续同一任务，并签收通过
    fireEvent.click(screen.getByRole('button', { name: /^团队/ }))
    const teamAside = screen.getByTestId('right-aside-team')
    fireEvent.click(screen.getByRole('button', { name: /中文审计项目/ }))
    fireEvent.click(within(teamAside).getByRole('button', { name: /Antigravity 订阅/ }))
    expect(within(teamAside).getByText(/未知（未取得本地缓存或供应商目录/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '启用' }))
    await waitFor(() => expect(screen.getByRole('button', { name: '停用' })).toBeInTheDocument())

    fireEvent.click(screen.getByRole('button', { name: /执行与交付/ }))
    fireEvent.click(screen.getByRole('button', { name: '换人接续' }))
    fireEvent.change(screen.getByLabelText('选择 审查认证模块 的执行员工'), {
      target: { value: state.employeesByProject[state.projects[0].id][0].id },
    })
    await waitFor(() => expect(screen.getByRole('button', { name: '确认换人接续' })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: '确认换人接续' }))
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /^第 2 次执行 · 审计员甲/ })).toBeInTheDocument(),
    )

    fireEvent.click(screen.getByRole('button', { name: /^核验 v\d+ 报告$/ }))
    await waitFor(() => expect(screen.getByText(/员工 审计员甲/)).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: '确认签收通过' }))
    await waitFor(() =>
      expect(screen.getByText(/验收结论：已签收通过（第 2 次 · 审计员甲）/)).toBeInTheDocument(),
    )
  })

  it('安全审计任务书主路径：沟通澄清保留、两种结束转换、仅 session_id 不误报已领取、部分失败恢复与重开恢复', async () => {
    const projectId = 'mvp-project-1'
    const { bridge, state } = createFixtureBridge({
      projects: [{ id: projectId, name: '审计项目', directory: '/tmp/审计项目' }],
      channelsByProject: {
        [projectId]: [
          { id: 'codex', name: 'Codex 订阅', provider: 'codex', enabled: true },
          { id: 'antigravity', name: 'Antigravity 订阅', provider: 'antigravity', enabled: false },
        ],
      },
      positionsByProject: {
        [projectId]: [
          { id: 'pos-mgr', name: '项目经理' },
          { id: 'pos-sec', name: '安全审查' },
        ],
      },
      employeesByProject: {
        [projectId]: [
          {
            id: 'emp-mgr',
            position_id: 'pos-mgr',
            name: '经理老张',
            channel_id: 'codex',
            model: '',
            effort: '',
            instructions: '统筹审查',
            enabled: true,
          },
          {
            id: 'emp-a',
            position_id: 'pos-sec',
            name: '审查员A',
            channel_id: 'codex',
            model: '',
            effort: '',
            instructions: '权限审查',
            enabled: true,
          },
          {
            id: 'emp-b',
            position_id: 'pos-sec',
            name: '审查员B',
            channel_id: 'antigravity',
            model: '',
            effort: '',
            instructions: '隐私审查',
            enabled: true,
          },
        ],
      },
      tasksByProject: { [projectId]: [] },
      casesByProject: { [projectId]: [] },
      pickBriefQueue: [
        '',
        {
          name: '安全审计任务书.md',
          markdown: '# 合成小项目安全审计\n仅做防御性代码审查，不制作漏洞利用。',
        },
        {
          name: '需求清晰任务书.md',
          markdown: '# 清晰范围安全审计\n已指定范围与 Markdown 交付。',
        },
      ],
    })
    const client = createMVPClient(() => bridge)

    const { unmount } = render(<Workbench client={client} pollIntervalMs={0} />)
    await waitFor(() => expect(screen.getByText('审计项目')).toBeInTheDocument())

    // 取消选择 .md 保留表单；再次选择 .md 自动带出标题，且绝不静默默认选首位员工当项目经理
    fireEvent.click(screen.getByRole('button', { name: '选择本地 .md 任务书' }))
    await waitFor(() =>
      expect(screen.getByText('已取消选择任务书，当前表单内容已保留。')).toBeInTheDocument(),
    )
    fireEvent.click(screen.getByRole('button', { name: '选择本地 .md 任务书' }))
    await waitFor(() =>
      expect(screen.getByLabelText(/任务书主题名称/)).toHaveValue('合成小项目安全审计'),
    )
    expect(screen.getByLabelText(/指定项目经理/)).toHaveValue('')
    fireEvent.click(screen.getByRole('button', { name: '保存并先与经理沟通' }))
    await waitFor(() => expect(screen.getByText('请选择项目经理。')).toBeInTheDocument())

    // 显式选择经理老张，再勾选执行员工（经理自动排除在执行候选之外）
    fireEvent.change(screen.getByLabelText(/指定项目经理/), { target: { value: 'emp-mgr' } })
    fireEvent.click(screen.getByRole('checkbox', { name: /审查员A/ }))
    fireEvent.click(screen.getByRole('checkbox', { name: /审查员B/ }))
    fireEvent.click(screen.getByRole('button', { name: '保存并先与经理沟通' }))

    // 第一轮空文本沟通：信息不足留在 discussing 并显示待澄清问题
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '发送' })).toBeInTheDocument(),
    )
    fireEvent.click(screen.getByRole('button', { name: '发送' }))
    await waitFor(() =>
      expect(screen.getByText('待澄清问题（仍停留在讨论阶段）：')).toBeInTheDocument(),
    )
    expect(screen.getByText('已回复')).toBeInTheDocument()
    expect(screen.queryByText('已交付产物')).toBeNull()
    expect(
      screen.getAllByText('请确认输出格式（如 Markdown）与严重级别划分').length,
    ).toBeGreaterThanOrEqual(1)

    // 通过 ActionBar「结束沟通并生成派单」两步确认生成第 2 版方案（定稿后无「继续沟通」，旧问题归入历史澄清记录）
    fireEvent.change(screen.getByLabelText(/下一步：回复项目经理/), {
      target: { value: '按 Markdown 输出，直接派发' },
    })
    fireEvent.click(screen.getByRole('button', { name: '结束沟通并生成派单' }))
    fireEvent.click(screen.getByRole('button', { name: '生成派单' }))
    await waitFor(() => expect(screen.getByText('方案 v2 已定稿')).toBeInTheDocument())
    expect(screen.queryByRole('button', { name: '继续沟通' })).toBeNull()
    expect(screen.getAllByText('结束沟通生成派单').length).toBeGreaterThanOrEqual(1)
    const caseAsideAfterPlan = screen.getByTestId('right-aside-case')
    expect(within(caseAsideAfterPlan).queryByText(/当前待澄清要点/)).toBeNull()
    expect(
      within(caseAsideAfterPlan).getByText(/历史澄清记录（已确认 · 1 条）/),
    ).toBeInTheDocument()

    // 派发：ActionBar 确认弹层列出每人范围 → 审查员A启动，审查员B因 antigravity 停用失败
    fireEvent.click(screen.getByRole('button', { name: '派发 v2 给 2 人' }))
    fireEvent.click(screen.getByRole('button', { name: '确认派发' }))
    await waitFor(() => expect(screen.getByText(/派发门禁失败/)).toBeInTheDocument())

    // 关键核查：审查员A 仅有 session_id（无独立 claim_receipt），不能显示“员工已领取”
    expect(screen.getByText('已启动 · 等待确认')).toBeInTheDocument()
    expect(
      screen.getByText('已取得原生启动会话，尚未收到员工侧绑定派单与版本的独立确认回执（等待确认）'),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '补派未启动成员（v2）' })).toBeInTheDocument()

    // 模拟重开应用并恢复全部原始任务书、沟通记录、上下文版本和员工侧状态；并模拟后端收到员工A的真实结构化领取回执
    const caseObj = state.casesByProject[projectId][0]
    const taskA = state.tasksByProject[projectId].find(
      (t) => t.id === caseObj.plan!.assignments[0].task_id,
    )!
    const execA = taskA.executions[0]
    state.artifacts[`${projectId}:${taskA.id}:${execA.id}:native-reply`] = JSON.stringify({
      claim: {
        case_id: caseObj.id,
        task_id: taskA.id,
        employee_id: 'emp-a',
        plan_version: 2,
        context_digest: caseObj.plan!.assignments[0].context_digest,
      },
      deliverable: '已收到权限审查上下文并开始只读检查。',
    })
    execA.claim = {
      state: 'claimed',
      case_id: caseObj.id,
      task_id: taskA.id,
      employee_id: 'emp-a',
      plan_version: 2,
      context_digest: caseObj.plan!.assignments[0].context_digest ?? 'digest-v2-emp-a',
      evidence: {
        kind: 'structured_ack',
        session_id: execA.session_id!,
        artifact_id: 'native-reply',
        version: 'ack-sha-1',
        at: '2026-12-04T18:26:00Z',
      },
    }

    unmount()
    render(<Workbench client={client} pollIntervalMs={0} />)
    await waitFor(() => expect(screen.getByText('方案 v2 已定稿')).toBeInTheDocument())
    expect(screen.getByText('已领取 · 执行中')).toBeInTheDocument()
    expect(
      screen.getByText(/已领取 · 执行中（已核验第 2 版分工与摘要 · 含确认回执）/),
    ).toBeInTheDocument()

    // 展开审查员A分工卡片内 Disclosure 并查看员工领取原生回执（artifact.read native-reply）
    const cardExecA = screen.getByText(/审查员A · 权限边界审查/).closest('section')!
    fireEvent.click(
      within(cardExecA).getByRole('button', { name: '核对该成员收到的剪裁材料、约束与回执' }),
    )
    fireEvent.click(within(cardExecA).getByRole('button', { name: '查看领取原生回执' }))
    await waitFor(() =>
      expect(screen.getByText(/已收到权限审查上下文并开始只读检查/)).toBeInTheDocument(),
    )
    fireEvent.click(screen.getByRole('button', { name: '关闭' }))

    // 启用 antigravity 后恢复未启动的审查员B（仅恢复未启动者）
    state.channelsByProject[projectId][1].enabled = true
    const dispatchBtn = await screen.findByRole('button', { name: '补派未启动成员（v2）' })
    fireEvent.click(dispatchBtn)
    fireEvent.click(screen.getByRole('button', { name: '确认派发' }))
    await waitFor(() => expect(screen.queryByText(/派发门禁失败/)).toBeNull())
    const dispatchOps = state.dispatchCalls.filter((c) => c.op === 'case.dispatch')
    expect(dispatchOps).toHaveLength(2)
    expect(screen.getByText('已拆单派发')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '去交付跟进' })).toBeInTheDocument()

    // 通过统一下拉的「＋ 新任务书…」切到新建态；允许先留空执行员工，并在右栏补选参与人
    fireEvent.change(screen.getByLabelText('切换任务书案件'), { target: { value: '__new__' } })
    fireEvent.click(screen.getByRole('button', { name: '选择本地 .md 任务书' }))
    await waitFor(() =>
      expect(screen.getByLabelText(/任务书主题名称/)).toHaveValue('清晰范围安全审计'),
    )
    // 回显上次选定的项目经理（经理老张）
    expect(screen.getByLabelText(/指定项目经理/)).toHaveValue('emp-mgr')
    // 不选执行员工直接保存任务书
    fireEvent.click(screen.getByRole('button', { name: '保存并先与经理沟通' }))
    await waitFor(() =>
      expect(screen.getByText('尚未选择执行员工')).toBeInTheDocument(),
    )
    // 右栏默认折叠原任务书，点击展开可找回原文
    const caseAside = screen.getByTestId('right-aside-case')
    const briefToggle = within(caseAside).getByRole('button', {
      name: /原始任务书：需求清晰任务书\.md/,
    })
    expect(briefToggle).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(briefToggle)
    expect(within(caseAside).getByText(/已指定范围与 Markdown 交付/)).toBeInTheDocument()

    // 右栏直接勾选 1 位执行员工并保存（D-057 不设>=2硬门槛）
    fireEvent.click(within(caseAside).getByRole('checkbox', { name: /审查员A/ }))
    fireEvent.click(within(caseAside).getByRole('button', { name: '保存参与人' }))
    await waitFor(() =>
      expect(within(caseAside).getByText('执行参与人（1 位）')).toBeInTheDocument(),
    )

    fireEvent.change(screen.getByLabelText(/下一步：回复项目经理/), {
      target: { value: '输出 Markdown 报告，高/中/低分级，可派发' },
    })
    fireEvent.click(screen.getByRole('button', { name: '发送' }))
    await waitFor(() =>
      expect(screen.getAllByText(/需求已明确/).length).toBeGreaterThanOrEqual(1),
    )
    expect(within(screen.getByTestId('right-aside-case')).getByText(/第 1 版（需求明确定稿）/)).toBeInTheDocument()
  })

  it('执行页右栏支持 OpenMVPProjectDirectory、白名单外链、模型简介与分层额度、已启动后失败不误导恢复', async () => {
    const openedProjectIds: string[] = []
    const openedExternalUrls: string[] = []
    const runtimeHolder = window as unknown as {
      runtime?: { BrowserOpenURL?: (url: string) => void }
    }
    const prevRuntime = runtimeHolder.runtime
    runtimeHolder.runtime = {
      BrowserOpenURL: (url: string) => {
        openedExternalUrls.push(url)
      },
    }

    try {
      const projectId = 'mvp-proj-open'
      const { bridge } = createFixtureBridge({
        projects: [{ id: projectId, name: '有目录接口项目', directory: '/Users/xieyile/合成审计代码' }],
        channelsByProject: {
          [projectId]: [
            {
              id: 'codex',
              name: 'Codex 订阅',
              provider: 'codex',
              enabled: true,
              models: ['gpt-6.2-sol'],
              model_catalog: [
                {
                  slug: 'gpt-6.2-sol',
                  description: 'Codex 本地缓存提供的公开模型说明',
                  fetched_at: '2026-12-04T18:35:00Z',
                  source: '~/.codex/models_cache.json',
                },
              ],
              source_label: '~/.codex/models_cache.json',
              quota: {
                status: 'available',
                group: 'Gemini Models',
                windows: [
                  {
                    label: '5 小时窗口',
                    remaining_fraction: 0.85,
                    reset_time: '2026-12-04T22:00:00Z',
                  },
                  {
                    label: '周窗口',
                    remaining_fraction: 0.92,
                    reset_time: '2026-12-11T00:00:00Z',
                  },
                ],
                sampled_at: '2026-12-04T18:40:00Z',
                source: 'agy usage --json',
              },
            },
            {
              id: 'antigravity',
              name: 'Antigravity 订阅',
              provider: 'antigravity',
              enabled: true,
              models: ['gemini-2.5-pro'],
            },
          ],
        },
        positionsByProject: { [projectId]: [{ id: 'p1', name: '安全审查' }] },
        employeesByProject: {
          [projectId]: [
            {
              id: 'e-mgr',
              position_id: 'p1',
              name: '经理老林',
              channel_id: 'codex',
              model: 'gpt-6.2-sol',
              effort: 'high',
              instructions: '统筹审查',
              enabled: true,
            },
            {
              id: 'e1',
              position_id: 'p1',
              name: '审查员甲',
              channel_id: 'codex',
              model: 'gpt-6.2-sol',
              effort: 'high',
              instructions: '只读审查',
              enabled: true,
            },
          ],
        },
        tasksByProject: {
          [projectId]: [
            {
              id: 't1',
              title: '审查认证代码',
              objective: '输出防御性建议',
              acceptance: ['定位代码行'],
              state: 'failed',
              executions: [
                {
                  id: 'r1',
                  employee_id: 'e1',
                  channel_id: 'codex',
                  state: 'failed',
                  session_id: 'sess-r1',
                  error: '员工原生输出未确认本人领取了此派单版本。',
                  claim: {
                    state: 'failed',
                    case_id: 'case-claim-fail',
                    task_id: 't1',
                    employee_id: 'e1',
                    plan_version: 1,
                    context_digest: 'sha256-digest-1',
                  },
                },
              ],
            },
          ],
        },
        casesByProject: {
          [projectId]: [
            {
              id: 'case-claim-fail',
              title: '领取失败校准任务书',
              manager_id: 'e-mgr',
              employee_ids: ['e1'],
              brief: { name: 'check.md', markdown: '# 领取失败校准\n' },
              state: 'dispatched',
              turns: [],
              plan: {
                version: 1,
                trigger: 'user_instruction',
                objective: '校验失败不误显示恢复未启动',
                constraints: [],
                acceptance: ['定位代码行'],
                assignments: [
                  {
                    employee_id: 'e1',
                    task_id: 't1',
                    title: '审查认证代码',
                    scope: 'auth',
                    objective: '输出防御性建议',
                    brief_excerpt: 'auth',
                    constraints: [],
                    acceptance: ['定位代码行'],
                    context_digest: 'sha256-digest-1',
                  },
                ],
              },
            },
          ],
        },
      })
      bridge.OpenMVPProjectDirectory = async (pid: string) => {
        openedProjectIds.push(pid)
      }
      const client = createMVPClient(() => bridge)

      render(<Workbench client={client} pollIntervalMs={0} />)
      await waitFor(() => expect(screen.getByText('有目录接口项目')).toBeInTheDocument())

      // 已启动后领取失败：显示“已启动 · 领取未确认”，绝不渲染“恢复未启动派单”按钮
      await waitFor(() => expect(screen.getByText('已启动 · 领取未确认')).toBeInTheDocument())
      expect(screen.queryByRole('button', { name: /恢复未启动派单/ })).toBeNull()
      expect(screen.getByText('部分成员待接续')).toBeInTheDocument()
      expect(screen.getByText(/有成员领取未确认或执行失败/)).toBeInTheDocument()

      // 组织页右栏：选中项目不泄露渠道信息；选中 Codex 渠道或员工后展示真实模型说明、分组额度与官方链接
      fireEvent.click(screen.getByRole('button', { name: /^团队/ }))
      const teamAside = screen.getByTestId('right-aside-team')
      expect(within(teamAside).getByText('当前项目')).toBeInTheDocument()
      expect(within(teamAside).queryByText(/gpt-6\.2-sol/)).toBeNull()
      expect(within(teamAside).queryByText(/真实渠道额度/)).toBeNull()

      fireEvent.click(within(teamAside).getByRole('button', { name: /Codex 订阅/ }))
      expect(within(teamAside).getAllByText(/gpt-6\.2-sol/).length).toBeGreaterThanOrEqual(1)
      expect(within(teamAside).getByText(/Codex 本地缓存提供的公开模型说明/)).toBeInTheDocument()
      expect(within(teamAside).getByText(/共享额度组：Gemini Models/)).toBeInTheDocument()
      expect(within(teamAside).getByText('5 小时窗口')).toBeInTheDocument()
      expect(within(teamAside).getByText('剩余 85%')).toBeInTheDocument()
      expect(within(teamAside).getByText('剩余 92%')).toBeInTheDocument()
      expect(within(teamAside).getByRole('meter', { name: '5 小时窗口' })).toHaveAttribute(
        'aria-valuenow',
        '85',
      )
      expect(within(teamAside).getByText(/agy usage --json/)).toBeInTheDocument()

      const docLink = within(teamAside).getByRole('link', { name: 'OpenAI Codex 官方模型文档' })
      expect(docLink).toHaveAttribute('href', 'https://developers.openai.com/codex/models/')
      fireEvent.click(docLink)
      expect(openedExternalUrls).toEqual(['https://developers.openai.com/codex/models/'])

      // 先点组织图项目根节点回到项目检查，再点 Antigravity 渠道：仅提供模型名称时不假冒模型文字介绍
      fireEvent.click(screen.getByRole('button', { name: /有目录接口项目/ }))
      fireEvent.click(within(teamAside).getByRole('button', { name: /Antigravity 订阅/ }))
      expect(
        within(teamAside).getByText(/暂无该型号本地简介，可查看下方官方文档/),
      ).toBeInTheDocument()
      const agyLink = within(teamAside).getByRole('link', { name: 'Antigravity 官方模型文档' })
      expect(agyLink).toHaveAttribute('href', 'https://antigravity.google/docs/models')

      // 执行页右栏：OpenMVPProjectDirectory 只传 project.id，展示任务来源与真实额度条（目录默认折叠）
      fireEvent.click(screen.getByRole('button', { name: /执行与交付/ }))
      const deliveryAside = screen.getByTestId('right-aside-delivery')
      expect(within(deliveryAside).getByText('来自任务书：领取失败校准任务书')).toBeInTheDocument()
      fireEvent.click(within(deliveryAside).getByRole('button', { name: /^渠道真实额度/ }))
      expect(within(deliveryAside).getByText('剩余 85%')).toBeInTheDocument()
      const dirToggle = within(deliveryAside).getByRole('button', { name: /项目工作目录/ })
      expect(dirToggle).toHaveAttribute('aria-expanded', 'false')
      fireEvent.click(dirToggle)
      fireEvent.click(within(deliveryAside).getByRole('button', { name: '打开项目文件夹' }))
      await waitFor(() => expect(openedProjectIds).toEqual([projectId]))
    } finally {
      runtimeHolder.runtime = prevRuntime
    }
  })

  it('跨员工退回续作按执行归属不张冠李戴、弹窗决定重置不重开、Google 型号与额度池按选择精准匹配', async () => {
    const projectId = 'proj-rework-pools'
    const digestA = 'sha256-digest-auth-review-1'
    const shaA = '9250825952fa31eecc14bdf11fb8a353e0bf3188bff10c7290c5b4b91621f0c7'
    const shaB = '89cff6f673fd983e974702b89f593b4438407ec0a71e9214ba09fbb054d711c6'
    const taskId = 'mvp-case-task-34e69f'
    const execAId = 'mvp-run-240d8e'
    const execBId = 'mvp-run-ce916f'
    const caseId = 'case-egret'

    let pollCount = 0
    const { bridge, state } = createFixtureBridge({
      projects: [{ id: projectId, name: '白鹭集成验证项目', directory: '/Users/xieyile/白鹭项目' }],
      channelsByProject: {
        [projectId]: [
          {
            id: 'codex',
            name: 'Codex 订阅',
            provider: 'codex',
            enabled: true,
            models: ['gpt-6.2-sol'],
            model_catalog: [
              {
                status: 'known',
                slug: 'gpt-6.2-sol',
                description: 'Codex 深度编码与评审模型',
                source: 'Codex 供应商模型缓存（models_cache.json）',
                fetched_at: '2026-12-04T18:45:00Z',
              },
            ],
          },
          {
            id: 'antigravity',
            name: 'Antigravity 订阅',
            provider: 'antigravity',
            enabled: true,
            models: ['gemini-4-neon-medium', 'claude-4-sonnet'],
            quota: { status: 'unknown' },
          },
        ],
      },
      positionsByProject: {
        [projectId]: [
          { id: 'pos-mgr', name: '项目经理' },
          { id: 'pos-sec', name: '安全审查员' },
        ],
      },
      employeesByProject: {
        [projectId]: [
          {
            id: 'emp-mgr',
            position_id: 'pos-mgr',
            name: '总控经理',
            channel_id: 'codex',
            model: 'gpt-6.2-sol',
            effort: 'high',
            instructions: '澄清拆分',
            enabled: true,
          },
          {
            id: 'emp-alpha',
            position_id: 'pos-sec',
            name: '权限审查甲',
            channel_id: 'codex',
            model: 'gpt-6.2-sol',
            effort: 'high',
            instructions: '权限核查',
            enabled: true,
          },
          {
            id: 'emp-beta',
            position_id: 'pos-sec',
            name: '隐私审查乙',
            channel_id: 'antigravity',
            model: 'gemini-4-neon-medium',
            effort: 'medium',
            instructions: '隐私核查',
            enabled: true,
          },
        ],
      },
      tasksByProject: {
        [projectId]: [
          {
            id: taskId,
            title: '权限边界核查',
            objective: '派单上下文版本：1\n分工范围：auth\n分工目标：输出防御性修复建议\n\n已核实的本地材料快照\n[{"path":"auth.go"}]',
            acceptance: ['补充未登录成员预期结果'],
            state: 'awaiting_review',
            executions: [
              {
                id: execAId,
                employee_id: 'emp-alpha',
                channel_id: 'codex',
                state: 'exited',
                session_id: '01a240aa-codex',
                model: 'gpt-6.2-sol',
                artifact: { id: 'reply', version: shaA },
                review: {
                  outcome: 'returned',
                  note: '补充未登录成员预期结果',
                  execution_id: execAId,
                },
                claim: {
                  state: 'claimed',
                  case_id: caseId,
                  task_id: taskId,
                  employee_id: 'emp-alpha',
                  plan_version: 1,
                  context_digest: digestA,
                  evidence: {
                    kind: 'structured_ack',
                    session_id: '01a240aa-codex',
                    artifact_id: 'native-reply',
                    version: 'ack-alpha',
                    at: '2026-12-04T18:50:00Z',
                  },
                },
              },
              {
                id: execBId,
                employee_id: 'emp-beta',
                channel_id: 'antigravity',
                state: 'delivered',
                session_id: 'd33f8a04-agy',
                model: 'gemini-4-neon-medium',
                artifact: { id: 'reply', version: shaB },
                claim: {
                  state: 'claimed',
                  case_id: caseId,
                  task_id: taskId,
                  employee_id: 'emp-beta',
                  plan_version: 1,
                  context_digest: digestA,
                  evidence: {
                    kind: 'structured_ack',
                    session_id: 'd33f8a04-agy',
                    artifact_id: 'native-reply',
                    version: 'ack-beta',
                    at: '2026-12-04T18:53:00Z',
                  },
                },
              },
            ],
            review: {
              outcome: 'returned',
              note: '补充未登录成员预期结果',
              execution_id: execAId,
            },
          },
        ],
      },
      casesByProject: {
        [projectId]: [
          {
            id: caseId,
            title: '白鹭安全审计',
            manager_id: 'emp-mgr',
            employee_ids: ['emp-alpha'],
            brief: { name: 'audit.md', markdown: '# 白鹭安全审计\n' },
            state: 'dispatched',
            turns: [],
            plan: {
              version: 1,
              trigger: 'user_instruction',
              objective: '完成权限审计与返工修复',
              constraints: ['仅只读审查'],
              acceptance: ['补充未登录成员预期结果'],
              assignments: [
                {
                  employee_id: 'emp-alpha',
                  task_id: taskId,
                  title: '权限边界核查',
                  scope: 'auth',
                  objective: '完成登录与未登录权限检查',
                  brief_excerpt: 'auth excerpt',
                  constraints: ['仅只读审查'],
                  acceptance: ['补充未登录成员预期结果'],
                  context_digest: digestA,
                },
              ],
            },
          },
        ],
      },
      artifacts: {
        [`${projectId}:${taskId}:${execAId}:native-reply`]: JSON.stringify({ employee: 'emp-alpha', ack: 'alpha' }),
        [`${projectId}:${taskId}:${execAId}:reply`]: '# 权限审查甲初稿\n蓝桥复核-84\n',
        [`${projectId}:${taskId}:${execBId}:reply`]: '# 隐私审查乙终稿\n返工核对-C7 蓝桥复核-84\n',
      },
    })

    // 包装 CallMVP 以真实模拟：channel.refresh 返回双模型组 windows，后续 project.read 返回 unknown（测试轮询不抹除）
    const origCallMVP = bridge.CallMVP!
    bridge.CallMVP = async (raw: string) => {
      const req = JSON.parse(raw) as { op: string; data: Record<string, unknown> }
      if (req.op === 'channel.refresh') {
        return JSON.stringify({
          ok: true,
          data: {
            channels: [
              state.channelsByProject[projectId][0],
              {
                ...state.channelsByProject[projectId][1],
                quota: {
                  status: 'sampled',
                  source: 'Antigravity CLI（agy usage --json）',
                  sampled_at: '2026-12-04T18:57:00Z',
                  windows: [
                    {
                      group: 'Gemini Models',
                      label: 'Gemini 5 小时窗口',
                      window: '5h',
                      remaining_fraction: 0.78,
                      reset_time: '2026-12-04T23:00:00Z',
                    },
                    {
                      group: 'Gemini Models',
                      label: 'Gemini 周窗口',
                      window: 'weekly',
                      remaining_fraction: 0.91,
                      reset_time: '2026-12-11T00:00:00Z',
                    },
                    {
                      group: 'Claude and GPT models',
                      label: 'Claude/GPT 5 小时窗口',
                      window: '5h',
                      remaining_fraction: 0.42,
                      reset_time: '2026-12-04T22:00:00Z',
                    },
                  ],
                },
              },
            ],
          },
        })
      }
      if (req.op === 'project.read') {
        pollCount += 1
      }
      return origCallMVP(raw)
    }

    const client = createMVPClient(() => bridge)
    render(<Workbench client={client} pollIntervalMs={0} />)

    // 1. pm-review #14：在经理页（权限审查甲名下）不得贴上继任者乙的 89cff6... 或误写“尚未收到独立确认”/“已领取 · 执行中”
    await waitFor(() => expect(screen.getByText(/权限审查甲 · 权限边界核查/)).toBeInTheDocument())
    const cardAlpha = screen.getByText(/权限审查甲 · 权限边界核查/).closest('section')!
    expect(
      within(cardAlpha).getByText(/已确认领取（第 1 版分工与摘要 · 含确认回执，已完成交付）/),
    ).toBeInTheDocument()
    expect(within(cardAlpha).getByText('已交付（版本 92508259…）')).toBeInTheDocument()
    expect(within(cardAlpha).queryByText(/尚未收到员工侧/)).toBeNull()
    expect(within(cardAlpha).queryByText(/已领取 · 执行中/)).toBeNull()
    // 清晰单独标出后续接续进展
    expect(cardAlpha).toHaveTextContent(/任务已由\s*隐私审查乙\s*接续/)
    expect(within(cardAlpha).getByText(/继任产物：版本 89cff6f6…/)).toBeInTheDocument()

    // 点权限审查甲卡片展开回执并点击“查看领取原生回执”，必须读到甲自己的确认
    fireEvent.click(within(cardAlpha).getByRole('button', { name: '核对该成员收到的剪裁材料、约束与回执' }))
    fireEvent.click(within(cardAlpha).getByRole('button', { name: '查看领取原生回执' }))
    await waitFor(() => expect(screen.getByText(/alpha/)).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: '关闭' }))

    // 参与人的分工直接进入对应子任务，再由来源任务书返回同一个案件。
    const openAssignment = () => fireEvent.click(within(screen.getByTestId('right-aside-case')).getByRole('button', { name: /权限审查甲：查看「权限边界核查」/ }))
    openAssignment()
    fireEvent.click(within(screen.getByTestId('right-aside-delivery')).getByRole('button', { name: /^来自任务书/ }))
    await waitFor(() => expect(within(screen.getByTestId('right-aside-case')).getByRole('button', { name: /权限审查甲：查看/ })).toBeInTheDocument())
    openAssignment()
    const deliveryAside = screen.getByTestId('right-aside-delivery')
    expect(within(deliveryAside).getByText('隐私审查乙')).toBeInTheDocument()
    expect(within(deliveryAside).getAllByText(/gemini-4-neon-medium/).length).toBeGreaterThanOrEqual(1)
    fireEvent.click(within(deliveryAside).getByRole('button', { name: /^模型说明/ }))
    expect(within(deliveryAside).getByText(/每一步都需要深入推理/)).toBeInTheDocument()

    // 在任务列表测试真实键盘方向键（Home/End/ArrowDown）选中切换
    const taskOption = screen.getByRole('option', { name: /权限边界核查/ })
    taskOption.focus()
    fireEvent.keyDown(taskOption, { key: 'ArrowDown' })
    expect(taskOption).toHaveAttribute('aria-selected', 'true')

    // 点击“第 1 次执行 · 权限审查甲”时间线节点：ActionBar 明确提示历史只读且签收对象仍是第 2 次；右栏同步切换为第 1 次成员与 Codex 模型（绝不残留隐私审查乙）
    fireEvent.click(screen.getByRole('button', { name: /^第 1 次执行 · 权限审查甲/ }))
    expect(screen.getByText('v1 · 当前查看（历史只读）· 最新 v2')).toBeInTheDocument()
    expect(within(deliveryAside).getByText('权限审查甲')).toBeInTheDocument()
    expect(within(deliveryAside).getAllByText(/gpt-6\.2-sol/).length).toBeGreaterThanOrEqual(1)
    expect(within(deliveryAside).queryByText('隐私审查乙')).toBeNull()

    // P0：第 1 次执行为已退回历史版本，从 ActionBar「打开产物」打开第 1 次报告必须严格只读（显示该版本退回结论与原因，无签收/退回决定控件）
    fireEvent.click(screen.getByRole('button', { name: '查看 v1 报告' }))
    await waitFor(() => expect(screen.getByText(/权限审查甲初稿/)).toBeInTheDocument())
    expect(screen.getByText('该版本结论：已退回返工（只读）')).toBeInTheDocument()
    expect(
      within(screen.getByRole('dialog')).getAllByText('补充未登录成员预期结果').length,
    ).toBeGreaterThanOrEqual(1)
    expect(screen.queryByRole('button', { name: '确认签收通过' })).toBeNull()
    expect(screen.queryByRole('button', { name: '退回返工（Returned）' })).toBeNull()
    // 目标应仅显示干净业务摘要，不包含原始材料数组文本，详细材料折叠按需展开
    expect(screen.queryByText(/auth\.go/)).toBeNull()
    fireEvent.click(within(screen.getByRole('dialog')).getAllByRole('button', { name: '关闭' })[0])

    // 点击“第 2 次执行 · 隐私审查乙”节点切换回待签收版本
    expect(screen.queryByRole('button', { name: '签收 v2' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '转到最新待签收 v2' }))
    expect(within(deliveryAside).getByText('隐私审查乙')).toBeInTheDocument()

    // 第 2 次产物处于待签收状态：先选退回并填临时备注后关闭（不提交），再次打开必须重置回“确认签收通过”且清空备注
    fireEvent.click(screen.getByRole('button', { name: /^核验 v\d+ 报告$/ }))
    await waitFor(() => expect(screen.getByText(/隐私审查乙终稿/)).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: '退回返工（Returned）' }))
    fireEvent.change(screen.getByLabelText(/退回原因与返工要求/), {
      target: { value: '临时未提交退回备注' },
    })
    fireEvent.click(within(screen.getByRole('dialog')).getAllByRole('button', { name: '关闭' })[0])

    fireEvent.click(screen.getByRole('button', { name: /^核验 v\d+ 报告$/ }))
    await waitFor(() => expect(screen.getByText(/隐私审查乙终稿/)).toBeInTheDocument())
    expect(screen.getByRole('button', { name: '确认签收通过' })).toBeInTheDocument()
    expect(screen.queryByLabelText(/退回原因与返工要求/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '确认签收通过' }))
    await waitFor(() =>
      expect(screen.getByText(/验收结论：已签收通过（第 2 次 · 隐私审查乙）/)).toBeInTheDocument(),
    )
    // 同任务两次真实退回（Execution.review）与签收必须同时保留在时间线中
    expect(screen.getByText(/验收结论：已退回返工（第 1 次 · 权限审查甲）/)).toBeInTheDocument()

    // P0（已签收态两旧一新只读）：选中第 1 次后从 ActionBar「打开产物」，第 1 次（已退回）仍只读
    fireEvent.click(screen.getByRole('button', { name: /^第 1 次执行 · 权限审查甲/ }))
    fireEvent.click(screen.getByRole('button', { name: '查看 v1 报告' }))
    await waitFor(() => expect(screen.getByText(/权限审查甲初稿/)).toBeInTheDocument())
    expect(screen.getByText('该版本结论：已退回返工（只读）')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '确认签收通过' })).toBeNull()
    expect(screen.queryByRole('button', { name: '退回返工（Returned）' })).toBeNull()
    fireEvent.click(within(screen.getByRole('dialog')).getAllByRole('button', { name: '关闭' })[0])

    // 选中第 2 次执行（隐私审查乙）后从 ActionBar「打开产物」，也必须为只读（已签收通过）
    fireEvent.click(screen.getByRole('button', { name: /^第 2 次执行 · 隐私审查乙/ }))
    expect(within(deliveryAside).getByText('隐私审查乙')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '查看 v2 报告' }))
    await waitFor(() => expect(screen.getByText(/隐私审查乙终稿/)).toBeInTheDocument())
    expect(screen.getByText('该版本结论：已签收通过（只读）')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '确认签收通过' })).toBeNull()
    expect(screen.queryByRole('button', { name: '退回返工（Returned）' })).toBeNull()
    fireEvent.click(within(screen.getByRole('dialog')).getAllByRole('button', { name: '关闭' })[0])
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    fireEvent.click(screen.getByRole('button', { name: /^团队/ }))
    fireEvent.click(screen.getByRole('button', { name: /^执行与交付/ }))
    expect(screen.queryByRole('dialog')).toBeNull()

    // 3. field-alignment & OrgGraph：节点只保留姓名、身份与状态（隐藏职责与路径），键盘/点击选中“隐私审查乙”后右栏匹配 Google Neon 说明与专属额度池
    fireEvent.click(screen.getByRole('button', { name: /^团队/ }))
    const teamAside = screen.getByTestId('right-aside-team')
    expect(within(teamAside).getByText('当前项目')).toBeInTheDocument()
    expect(within(teamAside).queryByText(/真实渠道额度/)).toBeNull()

    const betaNode = screen.getByRole('button', { name: /隐私审查乙/ })
    expect(within(betaNode).queryByText(/隐私核查/)).toBeNull()
    expect(within(betaNode).queryByText(/gemini-4-neon-medium/)).toBeNull()

    // 测试组织图键盘焦点导航：从项目根节点按 ArrowDown 移动焦点，点选隐私审查乙
    const projectNode = screen.getByRole('button', { name: /白鹭集成验证项目/ })
    projectNode.focus()
    fireEvent.keyDown(projectNode, { key: 'ArrowDown' })
    expect(document.activeElement).not.toBe(projectNode)

    fireEvent.click(betaNode)
    expect(betaNode).toHaveAttribute('aria-pressed', 'true')
    expect(within(teamAside).getByText(/隐私核查/)).toBeInTheDocument()
    expect(within(teamAside).getByText(/每一步都需要深入推理/)).toBeInTheDocument()
    expect(within(teamAside).getByText('核对日期：2026-12-04')).toBeInTheDocument()
    expect(
      within(teamAside).getByRole('link', { name: 'Google Antigravity 官方模型说明' }),
    ).toHaveAttribute('href', 'https://antigravity.google/docs/models#when-to-use-orchestrator')

    // 主动点击刷新模型与额度后：后续即使 project.read 返回 unknown 仍保留本项目 sampled 额度，且只显示 Gemini Models 池（不显示 Claude/GPT 42%）
    const prevPolls = pollCount
    fireEvent.click(within(teamAside).getByRole('button', { name: '刷新模型与额度' }))
    await waitFor(() => expect(pollCount).toBeGreaterThan(prevPolls))
    expect(within(teamAside).getByText(/共享额度组：Gemini Models/)).toBeInTheDocument()
    expect(within(teamAside).getByText('剩余 78%')).toBeInTheDocument()
    expect(within(teamAside).queryByText(/42%/)).toBeNull()

    // 切回第 1 次执行节点（权限审查甲 Codex）时，执行页右栏按甲的渠道归属额度（不得混入 Antigravity Gemini 78%），切回第 2 次执行节点（隐私审查乙）显示 Gemini 78%
    fireEvent.click(screen.getByRole('button', { name: /执行与交付/ }))
    fireEvent.click(screen.getByRole('button', { name: /^第 1 次执行 · 权限审查甲/ }))
    const deliveryAfterRefresh = screen.getByTestId('right-aside-delivery')
    expect(within(deliveryAfterRefresh).getByText('权限审查甲')).toBeInTheDocument()
    fireEvent.click(within(deliveryAfterRefresh).getByRole('button', { name: /^渠道真实额度/ }))
    expect(within(deliveryAfterRefresh).queryByText(/78%/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /^第 2 次执行 · 隐私审查乙/ }))
    expect(within(deliveryAfterRefresh).getByText('隐私审查乙')).toBeInTheDocument()
    expect(within(deliveryAfterRefresh).getByText(/78%/)).toBeInTheDocument()

    // 回到团队页，在右栏新增表单中切换到 claude-4-sonnet：只显示 Claude and GPT models 池（42%），绝不把 Gemini 78% 误当 Claude 池
    fireEvent.click(screen.getByRole('button', { name: /^团队/ }))
    const teamAsideReturned = screen.getByTestId('right-aside-team')
    fireEvent.click(screen.getByRole('button', { name: '在同岗位增员' }))
    fireEvent.change(within(teamAsideReturned).getByLabelText(/订阅渠道/), {
      target: { value: 'antigravity' },
    })
    fireEvent.change(within(teamAsideReturned).getByLabelText(/模型型号/), {
      target: { value: 'claude-4-sonnet' },
    })
    expect(within(teamAsideReturned).getByText(/共享额度组：Claude and GPT models/)).toBeInTheDocument()
    expect(within(teamAsideReturned).getByText('剩余 42%')).toBeInTheDocument()
    expect(within(teamAsideReturned).queryByText(/78%/)).toBeNull()

    // 切回执行与交付页右栏，也能看到保留下来的 Gemini 额度池
    fireEvent.click(screen.getByRole('button', { name: /执行与交付/ }))
    fireEvent.click(within(screen.getByTestId('right-aside-delivery')).getByRole('button', { name: /^渠道真实额度/ }))
    expect(within(screen.getByTestId('right-aside-delivery')).getByText(/78%/)).toBeInTheDocument()
  })

  it('真实 7 任务与 4 案件首屏排布、筛选/键盘/空列表同步及额度未知刷新诚实提示', async () => {
    const projectId = 'proj-7tasks-final'
    const refreshQueue: Array<'unknown' | 'sampled'> = ['unknown', 'sampled']

    const tasks = Array.from({ length: 7 }, (_, i) => {
      const idx = i + 1
      if (idx === 1) {
        return {
          id: 't-1',
          title: '工作台权限边界审查',
          objective: '报告一项可能遗漏的权限边界约束，并写出受影响对象与修复建议。',
          acceptance: ['列出文件位置', '说明受影响对象', '给出修复建议'],
          state: 'accepted',
          executions: [
            {
              id: 'run-1-a',
              employee_id: 'emp-a',
              channel_id: 'codex',
              state: 'delivered',
              model: 'gpt-6.2-sol',
              artifact: { id: 'reply', version: 'sha256-v1-alpha' },
              review: { outcome: 'returned' as const, note: '补充未登录预期行为', execution_id: 'run-1-a' },
            },
            {
              id: 'run-1-b',
              employee_id: 'emp-b',
              channel_id: 'antigravity',
              state: 'delivered',
              model: 'gemini-4-neon-medium',
              artifact: { id: 'reply', version: 'sha256-v2-beta' },
              review: { outcome: 'accepted' as const, note: '已补全', execution_id: 'run-1-b' },
            },
          ],
          review: { outcome: 'accepted' as const, note: '已补全', execution_id: 'run-1-b' },
        }
      }
      if (idx === 2) {
        return {
          id: 't-2',
          title: '日志隐私约束审查',
          objective: '核查日志脱敏规范。',
          acceptance: ['列出敏感字段'],
          state: 'awaiting_review',
          executions: [
            {
              id: 'run-2-a',
              employee_id: 'emp-a',
              channel_id: 'codex',
              state: 'delivered',
              model: 'gpt-6.2-sol',
              artifact: { id: 'reply', version: 'sha256-t2-v1' },
            },
          ],
        }
      }
      return {
        id: `t-${idx}`,
        title: `并发任务项 ${idx}`,
        objective: `任务目标 ${idx}`,
        acceptance: [`验收 ${idx}`],
        state: 'queued',
        executions: [],
      }
    })

    const cases = [1, 2, 3, 4].map((n) => ({
      id: `case-${n}`,
      title: `审计案件 ${n}`,
      manager_id: 'emp-mgr',
      employee_ids: ['emp-a', 'emp-b'],
      brief: { name: `case-${n}.md`, markdown: `# 案件 ${n}\n详情` },
      state: (n === 4 ? 'discussing' : 'dispatched') as AuditCase['state'],
      turns: [
        {
          id: `turn-${n}`,
          text: '',
          action: 'discuss' as const,
          execution: {
            id: `mgr-exec-${n}`,
            employee_id: 'emp-mgr',
            channel_id: 'codex',
            state: 'delivered',
            session_id: `sess-mgr-${n}`,
          },
          reply: `经理第 ${n} 条澄清回复。`,
          questions: n === 4 ? ['请确认交付范围'] : undefined,
        },
      ],
    }))

    const { bridge } = createFixtureBridge({
      projects: [{ id: projectId, name: '七任务压测项目', directory: '/Users/xieyile/七任务项目' }],
      channelsByProject: {
        [projectId]: [
          {
            id: 'codex',
            name: 'Codex 订阅',
            provider: 'codex',
            enabled: true,
            models: ['gpt-6.2-sol'],
          },
          {
            id: 'antigravity',
            name: 'Antigravity 订阅',
            provider: 'antigravity',
            enabled: true,
            models: ['gemini-4-neon-medium'],
            quota: { status: 'unknown' },
          },
        ],
      },
      positionsByProject: {
        [projectId]: [
          { id: 'pos-mgr', name: '项目经理' },
          { id: 'pos-sec', name: '安全审查' },
        ],
      },
      employeesByProject: {
        [projectId]: [
          { id: 'emp-mgr', position_id: 'pos-mgr', name: '总控经理', channel_id: 'codex', model: 'gpt-6.2-sol', effort: 'high', instructions: '澄清与拆分', enabled: true },
          { id: 'emp-a', position_id: 'pos-sec', name: '审查甲', channel_id: 'codex', model: 'gpt-6.2-sol', effort: 'high', instructions: '权限审查', enabled: true },
          { id: 'emp-b', position_id: 'pos-sec', name: '审查乙', channel_id: 'antigravity', model: 'gemini-4-neon-medium', effort: 'medium', instructions: '隐私审查', enabled: true },
        ],
      },
      tasksByProject: { [projectId]: tasks },
      casesByProject: { [projectId]: cases },
      artifacts: {
        [`${projectId}:t-1:run-1-a:reply`]: '# 第一次报告',
        [`${projectId}:t-1:run-1-b:reply`]: '# 第二次终稿',
        [`${projectId}:t-2:run-2-a:reply`]: '# 待签收日志报告',
      },
    })

    const origCallMVP = bridge.CallMVP!
    bridge.CallMVP = async (raw: string) => {
      const req = JSON.parse(raw) as { op: string; data: Record<string, unknown> }
      if (req.op === 'channel.refresh') {
        const mode = refreshQueue.shift() ?? 'unknown'
        return JSON.stringify({
          ok: true,
          data: {
            channels: [
              { id: 'codex', name: 'Codex 订阅', provider: 'codex', enabled: true, models: ['gpt-6.2-sol'] },
              {
                id: 'antigravity',
                name: 'Antigravity 订阅',
                provider: 'antigravity',
                enabled: true,
                models: ['gemini-4-neon-medium'],
                quota:
                  mode === 'unknown'
                    ? { status: 'unknown' }
                    : {
                        status: 'sampled',
                        source: 'Antigravity CLI（agy usage --json）',
                        sampled_at: '2026-12-04T19:45:00Z',
                        windows: [
                          { group: 'Gemini Models', label: 'Gemini 5 小时窗口', window: '5h', remaining_fraction: 0.64 },
                          { group: 'Gemini Models', label: 'Gemini 周窗口', window: 'weekly', remaining_fraction: 0.31 },
                        ],
                      },
              },
            ],
          },
        })
      }
      return origCallMVP(raw)
    }

    const client = createMVPClient(() => bridge)
    window.history.replaceState(null, '', '/?legacy=1')
    render(<Root modules={{ './features/Workbench.tsx': async () => ({
      default: () => <Workbench client={client} pollIntervalMs={0} />,
    }) }} />)

    // 1. 经理页：4 个案件收敛在单一下拉选择器中，不铺开多行按钮；讨论态回复显示“已回复”
    await waitFor(() => expect(screen.getByLabelText('切换任务书案件')).toBeInTheDocument())
    fireEvent.change(screen.getByLabelText('切换任务书案件'), { target: { value: 'case-4' } })
    await waitFor(() => expect(screen.getByText('经理第 4 条澄清回复。')).toBeInTheDocument())
    expect(screen.getByText('已回复')).toBeInTheDocument()
    expect(screen.queryByText('已交付产物')).toBeNull()
    expect(screen.getByRole('button', { name: '结束沟通并生成派单' })).toBeInTheDocument()

    // 2. 团队页：刷新返回 unknown 时，绝不能弹绿条“已更新渠道模型资料与额度采样”，而是明确提示“已更新模型资料；额度暂未取得”
    fireEvent.click(screen.getByRole('button', { name: /^团队/ }))
    fireEvent.click(screen.getByRole('button', { name: /审查乙/ }))
    const teamAside = screen.getByTestId('right-aside-team')
    fireEvent.click(within(teamAside).getByRole('button', { name: '主动采样额度' }))
    await waitFor(() => expect(screen.getByText('已更新模型资料；额度暂未取得')).toBeInTheDocument())
    expect(screen.queryByText('已更新渠道模型资料与额度采样')).toBeNull()
    expect(within(teamAside).queryByText('剩余 64%')).toBeNull()

    // 第二次主动采样成功获得双窗口：才显示采样成功与 Gemini 64% / 31%
    fireEvent.click(within(teamAside).getByRole('button', { name: '主动采样额度' }))
    await waitFor(() => expect(within(teamAside).getByText('剩余 64%')).toBeInTheDocument())
    expect(within(teamAside).getByText('剩余 31%')).toBeInTheDocument()
    expect(screen.getByText('已更新渠道模型资料与额度采样')).toBeInTheDocument()

    const footer = screen.getByRole('contentinfo', { name: '状态读数' })
    expect(footer).toHaveTextContent('Gemini Models · Gemini 周窗口剩余 31%')
    expect(within(footer).queryByText(/剩余 64%/)).toBeNull()

    // 3. 执行与交付页（7 条真实任务 + 双历史 Execution.review + 筛选/方向键同步）
    fireEvent.click(screen.getByRole('button', { name: /^执行与交付/ }))
    const listbox = screen.getByRole('listbox', { name: '任务执行列表' })
    expect(listbox).toHaveClass('cw-list--compact')
    expect(within(listbox).getAllByRole('option')).toHaveLength(6)
    const deliveryAside = screen.getByTestId('right-aside-delivery')
    expect(within(deliveryAside).getByText('日志隐私约束审查')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '展开已签收 1' }))
    expect(within(listbox).getAllByRole('option')).toHaveLength(7)
    fireEvent.click(within(listbox).getByRole('option', { name: /工作台权限边界审查/ }))
    expect(screen.getByText(/验收结论：已退回返工（第 1 次 · 审查甲）/)).toBeInTheDocument()
    expect(screen.getByText(/验收结论：已签收通过（第 2 次 · 审查乙）/)).toBeInTheDocument()
    const acceptedOption = within(listbox).getByRole('option', { name: /工作台权限边界审查/ })
    fireEvent.keyDown(acceptedOption, { key: 'Home' })
    expect(within(deliveryAside).getByText('日志隐私约束审查')).toBeInTheDocument()

    // 切到第 1 条已签收后点击“待签收 1”筛选器：中栏与右栏必须同步切换为仅剩的待签收任务“日志隐私约束审查”
    fireEvent.click(within(listbox).getByRole('option', { name: /工作台权限边界审查/ }))
    expect(within(deliveryAside).getByText('工作台权限边界审查')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '待签收 1' }))
    expect(within(deliveryAside).getByText('日志隐私约束审查')).toBeInTheDocument()

    // 通过顶部唯一 ActionBar 两步确认签收后，“待签收”过滤态变为空列表：中右必须同时置空（绝不残留旧任务）
    fireEvent.click(screen.getByRole('button', { name: '签收 v1' }))
    fireEvent.click(screen.getByRole('button', { name: '确认签收' }))
    await waitFor(() => expect(screen.getByText('当前筛选下无匹配任务')).toBeInTheDocument())
    expect(within(deliveryAside).getByText('未选中任务')).toBeInTheDocument()
  })

  it('同一员工的两次退回各自绑定报告和登记时间，最新执行缺产物时不能借用旧稿签收', async () => {
    const project = { id: 'same-member', name: '同员工版本核验', directory: '/tmp/same-member' }
    const task: Task = {
      id: 'review-t', title: '报告', objective: '核对版本', acceptance: ['核对范围'],
      state: 'awaiting_review',
      executions: [1, 2].map((n) => ({
        id: `run-${n}`, state: 'delivered', employee_id: 'worker', channel_id: 'codex',
        artifact: { id: 'reply', version: `hash-${n}` },
        review: { execution_id: `run-${n}`, outcome: 'returned', note: `第 ${n} 稿的原因`,
          recorded_at: `2026-12-04T10:4${n}:30.123456Z` },
      })),
    }
    task.executions.push({ id: 'run-3', state: 'starting', employee_id: 'worker', channel_id: 'codex' })
    const { bridge, state } = createFixtureBridge({
      projects: [project], tasksByProject: { [project.id]: [task] },
      artifacts: { 'same-member:review-t:run-1:reply': '第一稿原文', 'same-member:review-t:run-2:reply': '第二稿原文' },
    })
    render(<Workbench client={createMVPClient(() => bridge)} pollIntervalMs={0} />)
    fireEvent.click(await screen.findByRole('button', { name: /^执行与交付/ }))
    const aside = screen.getByTestId('right-aside-delivery')
    for (const n of [1, 2]) {
      fireEvent.click(screen.getByRole('button', { name: new RegExp('^第 ' + n + ' 次执行') }))
      expect(within(aside).getByText('退回记录于')).toBeInTheDocument()
      expect(within(aside).getByText(new RegExp('第 ' + n + ' 稿的原因'))).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: /^签收 v/ })).toBeNull()
      fireEvent.click(screen.getByRole('button', { name: `查看 v${n} 报告` }))
      const dialog = await screen.findByRole('dialog')
      expect(await within(dialog).findByText(n === 1 ? '第一稿原文' : '第二稿原文')).toBeInTheDocument()
      expect(within(dialog).queryByRole('button', { name: '确认签收通过' })).toBeNull()
      fireEvent.click(within(dialog).getAllByRole('button', { name: '关闭' })[0])
    }
    fireEvent.click(screen.getByRole('button', { name: /^转到最新.*v3$/ }))
    expect(within(aside).getByText('v3 · 最新')).toBeInTheDocument()
    expect(within(aside).queryByText('退回记录于')).toBeNull()
    expect(screen.queryByRole('button', { name: /^签收 v/ })).toBeNull()
    expect(state.dispatchCalls.filter((call) => call.op === 'task.review')).toHaveLength(0)
  })

  it('时间本地化同分钟秒级精度、缺省时间戳不借用、单一 ActionBar 与主按钮约束校验', async () => {
    const projectId = 'proj-v3-time-rules'
    const iso1 = '2026-12-04T11:20:08Z'
    const iso2 = '2026-12-04T11:20:42Z'
    const { bridge } = createFixtureBridge({
      projects: [{ id: projectId, name: '时间与结构规范项目', directory: '/tmp/v3-rules' }],
      channelsByProject: {
        [projectId]: [{ id: 'codex', name: 'Codex 订阅', provider: 'codex', enabled: true }],
      },
      positionsByProject: { [projectId]: [{ id: 'pos', name: '开发' }] },
      employeesByProject: {
        [projectId]: [
          { id: 'e1', position_id: 'pos', name: '成员一', channel_id: 'codex', model: '', effort: '', instructions: '', enabled: true },
          { id: 'e2', position_id: 'pos', name: '成员二', channel_id: 'codex', model: '', effort: '', instructions: '', enabled: true },
        ],
      },
      tasksByProject: {
        [projectId]: [
          {
            id: 't-same-min',
            title: '同分钟两次领取',
            objective: '检查同分钟秒级升精度与缺失时间戳不借用',
            acceptance: ['时间显示规范'],
            state: 'awaiting_review',
            executions: [
              {
                id: 'run-a',
                employee_id: 'e1',
                channel_id: 'codex',
                state: 'delivered',
                artifact: { id: 'reply', version: 'v1' },
                delivery: { recorded_at: '2026-12-04T11:21:10Z', event_seq: 75 },
                review: { execution_id: 'run-a', outcome: 'returned', note: '补全范围', recorded_at: '2026-12-04T11:22:30.987654Z', event_seq: 80 },
                claim: {
                  state: 'claimed',
                  case_id: '',
                  task_id: 't-same-min',
                  employee_id: 'e1',
                  plan_version: 1,
                  context_digest: 'd1',
                  evidence: {
                    kind: 'structured_ack',
                    session_id: 's1',
                    artifact_id: 'a1',
                    version: 'v1',
                    at: iso1,
                  },
                },
              },
              {
                id: 'run-b',
                employee_id: 'e2',
                channel_id: 'codex',
                state: 'delivered',
                artifact: { id: 'reply', version: 'v2' },
                delivery: { occurred_at: '2026-12-04T11:20:51.123456Z', recorded_at: '2026-12-04T11:25:02Z', event_seq: 81 },
                claim: {
                  state: 'claimed',
                  case_id: '',
                  task_id: 't-same-min',
                  employee_id: 'e2',
                  plan_version: 1,
                  context_digest: 'd1',
                  evidence: {
                    kind: 'structured_ack',
                    session_id: 's2',
                    artifact_id: 'a2',
                    version: 'v2',
                    at: iso2,
                  },
                },
              },
            ],
          },
          {
            id: 't-no-time',
            title: '缺少时间戳任务',
            objective: '不得从其他对象借用时间',
            acceptance: ['缺时间时省略'],
            state: 'queued',
            executions: [],
          },
        ],
      },
      casesByProject: { [projectId]: [] },
    })

    ;(window as unknown as { go?: { main?: { Desktop?: MVPDesktopBridge } } }).go = {
      main: { Desktop: bridge },
    }

    window.history.replaceState(null, '', '/?legacy=1')
    render(
      <Root
        modules={{
          './features/Workbench.tsx': async () => await import('../src/features/Workbench'),
        }}
      />,
    )

    await waitFor(() => expect(screen.getByText('时间与结构规范项目')).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: /^执行与交付/ }))

    // 同一页仅一个 .cw-actionbar，且主按钮不超过 1 个
    const bars = document.querySelectorAll('.cw-actionbar')
    expect(bars).toHaveLength(1)
    expect(bars[0]!.querySelectorAll('.cw-btn--primary').length).toBeLessThanOrEqual(1)

    // 同分钟内两条领取记录升为秒级，但默认不渲染原始 Z 字符串；展开技术回执后可见原始 ISO
    expect(document.body.textContent).not.toContain('2026-12-04T11:20:42Z')
    const timeline = screen.getByRole('list', { name: '执行与交付轨迹' })
    expect(timeline).not.toHaveTextContent(/:20:08|:22:30/)
    expect(timeline).toHaveTextContent(/:20:42/)
    expect(timeline).toHaveTextContent(/:20:51/)
    expect(screen.getAllByText(/:42/).length).toBeGreaterThanOrEqual(1)

    const deliveryAside = screen.getByTestId('right-aside-delivery')
    expect(within(deliveryAside).getByText('交付于')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /^第 1 次执行 · 成员一/ }))
    expect(within(deliveryAside).getByText('交付记录于')).toBeInTheDocument()
    expect(within(deliveryAside).getByText('退回记录于')).toBeInTheDocument()
    fireEvent.click(within(screen.getByRole('navigation', { name: '待办跳转' })).getByRole('button', { name: /^待签收 1/ }))
    expect(within(deliveryAside).getByText('成员二')).toBeInTheDocument()
    fireEvent.click(within(deliveryAside).getByRole('button', { name: '技术回执与原始时间' }))
    expect(within(deliveryAside).getByText(iso2)).toBeInTheDocument()

    // 切换到无时间戳任务，右栏不显示任何「领取时间」也不显示占位时间
    fireEvent.click(screen.getByRole('option', { name: /缺少时间戳任务/ }))
    expect(within(deliveryAside).queryByText('领取时间')).toBeNull()
  })
})
