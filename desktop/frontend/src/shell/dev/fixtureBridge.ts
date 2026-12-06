import type {
  AuditCase,
  BriefPickResult,
  CaseDispatchAssignmentResult,
  Channel,
  ChannelModelCandidate,
  ChannelModelsResult,
  Employee,
  EmployeeDirectoryRow,
  EmployeeGroup,
  MVPDesktopBridge,
  MachineQuotaTool,
  Position,
  Project,
  QuotaReading,
  QuotaStatusResult,
  Task,
  TokenUsageHistory,
} from '@/features/types'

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
  tokenHistory?: TokenUsageHistory
  quotaStatusByChannel?: Record<string, QuotaStatusResult>
  quotaHistoryByChannel?: Record<string, QuotaReading[]>
  machineQuotaTools?: MachineQuotaTool[]
  /** 仅用于预览/测试的渠道模型候选夹具；真实环境由宿主 channel.models 提供 */
  channelModelsByChannel?: Record<string, ChannelModelsResult>
}

export function createFixtureBridge(seed?: Partial<FixtureState>): {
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

        case 'workspace.employees.read': {
          const groupFilter = d.group
          if (
            groupFilter !== undefined &&
            groupFilter !== 'management' &&
            groupFilter !== 'execution'
          ) {
            return fail('invalid_request', '所属分组只能是 管理组 或 执行组。')
          }
          const rows: EmployeeDirectoryRow[] = []
          for (const proj of state.projects) {
            if (d.project_id && proj.id !== String(d.project_id)) continue
            const positions = state.positionsByProject[proj.id] ?? []
            const channels = state.channelsByProject[proj.id] ?? []
            for (const emp of state.employeesByProject[proj.id] ?? []) {
              if (d.enabled !== undefined && d.enabled !== null && emp.enabled !== Boolean(d.enabled)) continue
              if (d.channel_id && emp.channel_id !== String(d.channel_id)) continue
              if (d.position_id && emp.position_id !== String(d.position_id)) continue
              if (groupFilter && emp.group !== groupFilter) continue
              if (d.query && !emp.name.toLowerCase().includes(String(d.query).trim().toLowerCase())) continue
              const pos = positions.find((p) => p.id === emp.position_id)
              const ch = channels.find((c) => c.id === emp.channel_id)
              rows.push({
                id: emp.id,
                name: emp.name,
                enabled: emp.enabled,
                project_id: proj.id,
                project_name: proj.name,
                channel_id: emp.channel_id,
                channel_key: emp.channel_id,
                channel_name: ch?.name ?? emp.channel_id,
                position_id: emp.position_id,
                position_name: pos?.name ?? '未知',
                group: emp.group,
                model: emp.model || null,
                quota: { status: 'unknown' },
                activity_state: null,
                last_activity_at: null,
              })
            }
          }
          return ok({
            generated_at: new Date().toISOString(),
            revision: 'fixture-1',
            total: rows.length,
            employees: rows,
            next_page_cursor: null,
          })
        }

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

        case 'project.update': {
          const pid = String(d.project_id)
          const idx = state.projects.findIndex((p) => p.id === pid)
          if (idx < 0) return fail('not_found', '找不到所选项目。')
          const nextName = d.name !== undefined ? String(d.name) : state.projects[idx].name
          const nextDir = d.directory !== undefined ? String(d.directory) : state.projects[idx].directory
          if (state.projects.some((p) => p.id !== pid && p.name === nextName)) {
            return fail('conflict', '已存在同名项目，请更换名称')
          }
          state.projects[idx] = { ...state.projects[idx], name: nextName, directory: nextDir }
          return ok({ project_id: pid })
        }

        case 'project.archive': {
          const pid = String(d.project_id)
          const idx = state.projects.findIndex((p) => p.id === pid)
          if (idx < 0) return fail('not_found', '找不到所选项目。')
          const archived = Boolean(d.archived)
          if (archived) {
            state.projects.splice(idx, 1)
          }
          return ok({ project_id: pid, archived })
        }

        case 'project.read': {
          const pid = String(d.project_id)
          const project = state.projects.find((p) => p.id === pid)
          if (!project) return fail('not_found', '找不到所选项目。')
          const includeArchived = Boolean(d.include_archived)
          return ok({
            project,
            channels: state.channelsByProject[pid] ?? [],
            positions: (state.positionsByProject[pid] ?? []).filter((p) => includeArchived || !p.archived),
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
          const rawName = String(d.name ?? '').trim()
          if (!rawName) return fail('invalid_request', '请输入岗位名称')
          const list = state.positionsByProject[pid] ?? []
          if (list.some((p) => !p.archived && p.name === rawName)) {
            return fail('conflict', '当前项目已存在同名岗位')
          }
          let defaultGroup: EmployeeGroup = 'execution'
          if (d.default_group !== undefined) {
            if (d.default_group !== 'management' && d.default_group !== 'execution') {
              return fail('invalid_request', '默认分组只能是 管理组 或 执行组。')
            }
            defaultGroup = d.default_group
          }
          const prompt = d.prompt !== undefined ? String(d.prompt).trim() : ''
          if ([...prompt].length > 8000) {
            return fail('invalid_request', '岗位提示词最多 8000 个字符')
          }
          const id = nextId('mvp-position')
          state.positionsByProject[pid] = [
            ...list,
            { id, name: rawName, prompt, default_group: defaultGroup },
          ]
          return ok({ position_id: id })
        }

        case 'position.update': {
          const pid = String(d.project_id)
          const posId = String(d.position_id)
          if (d.name === undefined && d.prompt === undefined && d.default_group === undefined) {
            return fail('invalid_request', '请至少提供一项岗位更改。')
          }
          if (
            d.default_group !== undefined &&
            d.default_group !== 'management' &&
            d.default_group !== 'execution'
          ) {
            return fail('invalid_request', '默认分组只能是 管理组 或 执行组。')
          }
          const list = state.positionsByProject[pid] ?? []
          const existing = list.find((p) => p.id === posId)
          if (!existing) return fail('not_found', '找不到所选岗位。')
          const nextName = d.name !== undefined ? String(d.name).trim() : existing.name
          if (!nextName) return fail('invalid_request', '请输入岗位名称')
          const nextPrompt = d.prompt !== undefined ? String(d.prompt).trim() : existing.prompt
          if ([...nextPrompt].length > 8000) {
            return fail('invalid_request', '岗位提示词最多 8000 个字符')
          }
          const nextDefaultGroup: EmployeeGroup =
            d.default_group !== undefined ? (d.default_group as EmployeeGroup) : existing.default_group
          if (d.name !== undefined && list.some((p) => p.id !== posId && !p.archived && p.name === nextName)) {
            return fail('conflict', '当前项目已存在同名岗位')
          }
          state.positionsByProject[pid] = list.map((p) =>
            p.id === posId
              ? { ...p, name: nextName, prompt: nextPrompt, default_group: nextDefaultGroup }
              : p,
          )
          return ok({ position_id: posId })
        }

        case 'position.archive': {
          const pid = String(d.project_id)
          const posId = String(d.position_id)
          const archived = Boolean(d.archived)
          const list = state.positionsByProject[pid] ?? []
          if (!list.some((p) => p.id === posId)) return fail('not_found', '找不到所选岗位。')
          if (archived) {
            const enabledMembers = (state.employeesByProject[pid] ?? []).filter(
              (e) => e.position_id === posId && e.enabled,
            )
            if (enabledMembers.length > 0) {
              return fail('conflict', `该岗位仍关联 ${enabledMembers.length} 位启用中的员工，请先为这些员工更换岗位或停用后再归档。`)
            }
            state.positionsByProject[pid] = list.map((p) =>
              p.id === posId ? { ...p, archived: true } : p,
            )
          } else {
            state.positionsByProject[pid] = list.map((p) => {
              if (p.id !== posId) return p
              const { archived: _a, ...rest } = p
              return rest
            })
          }
          return ok({ position_id: posId, archived })
        }

        case 'employee.save': {
          const pid = String(d.project_id)
          if (d.group === undefined || d.group === '') {
            return fail('invalid_request', '请选择所属分组。')
          }
          if (d.group !== 'management' && d.group !== 'execution') {
            return fail('invalid_request', '所属分组只能是 管理组 或 执行组。')
          }
          const posId = String(d.position_id ?? '')
          const pos = (state.positionsByProject[pid] ?? []).find((p) => p.id === posId && !p.archived)
          if (!pos) {
            return fail('invalid_request', '请选择所属岗位。')
          }
          const list = state.employeesByProject[pid] ?? []
          const existingId = d.employee_id ? String(d.employee_id) : ''
          const emp: Employee = {
            id: existingId || nextId('mvp-employee'),
            position_id: posId,
            group: d.group,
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

        case 'channel.inspect': {
          const pid = String(d.project_id)
          const cid = String(d.channel_id)
          const slug = String(d.model ?? '')
          const ch = (state.channelsByProject[pid] ?? []).find((c) => c.id === cid)
          const catalogItem = ch?.model_catalog?.find((m) => m.slug === slug) ?? ch?.model_catalog?.[0]
          return ok({
            model: catalogItem ?? { status: 'unknown', slug },
            quota: ch?.quota,
          })
        }

        // 仅用于预览/测试的渠道模型候选夹具；真实数据由宿主 channel.models 提供
        case 'channel.models': {
          const cid = String(d.channel_id ?? '')
          const seeded = state.channelModelsByChannel?.[cid]
          if (seeded) {
            return ok(seeded)
          }
          const matchingChannel = Object.values(state.channelsByProject)
            .flat()
            .find((c) => c.id === cid)
          const catalog = matchingChannel?.model_catalog ?? []
          const plainModels = matchingChannel?.models ?? []
          if (catalog.length > 0 || plainModels.length > 0) {
            const seen = new Set<string>()
            const models: ChannelModelCandidate[] = []
            for (const item of catalog) {
              if (!item.slug || seen.has(item.slug)) continue
              seen.add(item.slug)
              models.push({
                slug: item.slug,
                label: item.slug,
                description: item.description,
              })
            }
            for (const slug of plainModels) {
              if (!slug || seen.has(slug)) continue
              seen.add(slug)
              models.push({ slug, label: slug })
            }
            return ok({
              channel_id: cid,
              status: 'known',
              source_label: matchingChannel?.source_label ?? cid,
              fetched_at: matchingChannel?.fetched_at,
              models,
            })
          }
          const reason =
            cid === 'codex'
              ? 'no_cache'
              : cid === 'antigravity'
                ? 'cli_missing'
                : 'unsupported'
          return ok({
            channel_id: cid,
            status: 'unavailable',
            reason,
            source_label: cid,
            models: [],
          })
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

        case 'usage.history.read': {
          if (state.tokenHistory) return ok(state.tokenHistory)
          const previewTokens =
            import.meta.env.DEV &&
            typeof window !== 'undefined' &&
            new URLSearchParams(window.location.search).get('preview') === 'tokens'
          if (previewTokens) {
            const { default: history } = await import('../../../test-ui/fixtures/token-usage-history.json')
            return ok(history)
          }
          return fail('invalid_request', `未知操作：${req.op}`)
        }

        case 'quota.machine.read': {
          if (state.machineQuotaTools) {
            return ok({ tools: state.machineQuotaTools })
          }
          const tools: MachineQuotaTool[] = (['codex', 'claude', 'antigravity'] as const).map((cid) => {
            const existing = state.quotaStatusByChannel?.[cid]
            if (existing) {
              return {
                channel_id: cid,
                detected: true,
                detection: cid === 'claude' ? 'credential_file' : 'cli',
                settings: existing.settings,
                readings: existing.readings,
                channel_sample_state: existing.channel_sample_state,
              }
            }
            return {
              channel_id: cid,
              detected: false,
              detection: 'none',
              settings: { web_read_enabled: true, disabled_reason: null },
              readings: [],
              channel_sample_state: [],
            }
          })
          return ok({ tools })
        }

        case 'quota.status.read': {
          const cid = String(d.channel_id)
          const existing = state.quotaStatusByChannel?.[cid]
          if (existing) return ok(existing)
          return ok({
            channel_id: cid,
            settings: { web_read_enabled: true, disabled_reason: null },
            readings: [],
            channel_sample_state: [],
          } satisfies QuotaStatusResult)
        }

        case 'quota.refresh': {
          const cid = String(d.channel_id)
          const machineTool = !d.project_id
            ? state.machineQuotaTools?.find((t) => t.channel_id === cid)
            : undefined
          if (machineTool) {
            return ok({
              channel_id: machineTool.channel_id,
              settings: machineTool.settings,
              readings: machineTool.readings,
              channel_sample_state: machineTool.channel_sample_state,
            } satisfies QuotaStatusResult)
          }
          const existing = state.quotaStatusByChannel?.[cid] ?? {
            channel_id: cid,
            settings: { web_read_enabled: true, disabled_reason: null },
            readings: [],
            channel_sample_state: [],
          }
          return ok(existing)
        }

        case 'quota.settings.update': {
          const cid = String(d.channel_id)
          const enabled = Boolean(d.web_read_enabled)
          if (!d.project_id && state.machineQuotaTools) {
            const idx = state.machineQuotaTools.findIndex((t) => t.channel_id === cid)
            if (idx >= 0) {
              const prevTool = state.machineQuotaTools[idx]
              const nextSettings = {
                web_read_enabled: enabled,
                disabled_reason:
                  enabled && prevTool.settings.disabled_reason === 'tos_blocked'
                    ? null
                    : prevTool.settings.disabled_reason ?? null,
              }
              const updatedTool: MachineQuotaTool = { ...prevTool, settings: nextSettings }
              state.machineQuotaTools[idx] = updatedTool
              return ok({
                channel_id: updatedTool.channel_id,
                settings: updatedTool.settings,
                readings: updatedTool.readings,
                channel_sample_state: updatedTool.channel_sample_state,
              } satisfies QuotaStatusResult)
            }
          }
          state.quotaStatusByChannel = state.quotaStatusByChannel ?? {}
          const prev = state.quotaStatusByChannel[cid] ?? {
            channel_id: cid,
            settings: { web_read_enabled: enabled, disabled_reason: null },
            readings: [],
            channel_sample_state: [],
          }
          const updated: QuotaStatusResult = {
            ...prev,
            settings: {
              web_read_enabled: enabled,
              disabled_reason: enabled && prev.settings.disabled_reason === 'tos_blocked' ? null : prev.settings.disabled_reason ?? null,
            },
          }
          state.quotaStatusByChannel[cid] = updated
          return ok(updated)
        }

        case 'quota.history.read': {
          const cid = String(d.channel_id)
          return ok({
            channel_id: cid,
            readings: state.quotaHistoryByChannel?.[cid] ?? [],
          })
        }

        default:
          return fail('invalid_request', `未知操作：${req.op}`)
      }
    },
  }

  return { bridge, state }
}
