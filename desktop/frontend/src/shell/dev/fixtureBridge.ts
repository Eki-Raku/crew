import type {
  AuditCase,
  BriefPickResult,
  CaseDispatchAssignmentResult,
  Channel,
  ChannelCatalogItem,
  ChannelModelCandidate,
  ChannelModelsResult,
  Employee,
  EmployeeDirectoryRow,
  MVPDesktopBridge,
  MachineQuotaTool,
  MasterOverview,
  MasterOverviewCounts,
  MasterOverviewProjectRef,
  Position,
  PositionGroup,
  Project,
  ProviderKind,
  QuotaReading,
  QuotaStatusResult,
  Task,
  Team,
  TokenUsageHistory,
} from '@/features/types'

export const PRESET_AGILE_POSITIONS: Position[] = [
  {
    id: 'pos-po',
    name: '产品负责人',
    group: 'management',
    preset: true,
    prompt: '澄清业务目标、梳理需求优先级、定义验收标准并统筹需求变更',
  },
  {
    id: 'pos-sm',
    name: '项目经理（Scrum Master）',
    group: 'management',
    preset: true,
    prompt: '拆解里程碑与任务书分工、协调阻塞、推进执行组交付与验收把关',
  },
  {
    id: 'pos-arch',
    name: '架构师',
    group: 'execution',
    preset: true,
    prompt: '界定系统边界、数据结构与接口契约，输出可执行的技术设计方案',
  },
  {
    id: 'pos-fe',
    name: '前端开发',
    group: 'execution',
    preset: true,
    prompt: '依据设计规范与接口契约实现界面交互、状态管理与前端测试',
  },
  {
    id: 'pos-be',
    name: '后端开发',
    group: 'execution',
    preset: true,
    prompt: '实现服务端业务逻辑、数据持久化、契约接口与单元测试',
  },
  {
    id: 'pos-qa',
    name: '测试工程师',
    group: 'execution',
    preset: true,
    prompt: '编写并执行自动化/回归测试，核验边界条件与验收标准达成度',
  },
  {
    id: 'pos-ops',
    name: '运维工程师（DevOps）',
    group: 'execution',
    preset: true,
    prompt: '负责构建打包、环境配置、发布流水线与运行期监控排查',
  },
]

export function createPresetAgileTeam(): Team {
  return {
    id: 'team-agile',
    name: '敏捷软件开发团队',
    description: '预置软件工程敏捷开发组织模板，覆盖管理与执行全链路岗位',
    preset: true,
    roles: PRESET_AGILE_POSITIONS.map((p) => ({ position_id: p.id, group: p.group })),
    members: [],
  }
}

export interface FixtureState {
  projects: Project[]
  channels: Channel[]
  positions: Position[]
  employees: Employee[]
  teams: Team[]
  channelsByProject?: Record<string, Channel[]>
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
  /** 仅用于测试/预览的订阅渠道目录夹具 */
  channelCatalog?: ChannelCatalogItem[]
  cliFoundByApp?: Partial<Record<ProviderKind, boolean>>
  omitChannelCatalog?: boolean
}

export function createFirstRunFixture(seed?: Partial<FixtureState>) {
  return createFixtureBridge({
    projects: [],
    channels: [],
    positions: PRESET_AGILE_POSITIONS.map((p) => ({ ...p })),
    employees: [],
    teams: [createPresetAgileTeam()],
    ...seed,
  })
}

export function createFixtureBridge(seed?: Partial<FixtureState>): {
  bridge: MVPDesktopBridge
  state: FixtureState
} {
  const state: FixtureState = {
    projects: [],
    channels: [
      { id: 'codex', name: 'Codex 订阅', provider: 'codex', enabled: true },
      { id: 'antigravity', name: 'Antigravity 订阅', provider: 'antigravity', enabled: true },
    ],
    positions: [],
    employees: [],
    teams: [],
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

  const getPositionGroup = (positionId: string): PositionGroup => {
    return state.positions.find((p) => p.id === positionId)?.group ?? 'execution'
  }

  const enrichTeam = (team: Team): Team => ({
    ...team,
    roles: team.roles.map((r) => ({
      position_id: r.position_id,
      group: getPositionGroup(r.position_id),
    })),
    members: team.members.map((m) => ({
      employee_id: m.employee_id,
      group: (() => {
        const emp = state.employees.find((e) => e.id === m.employee_id)
        return emp ? getPositionGroup(emp.position_id) : 'execution'
      })(),
    })),
  })

  const classifyTaskState = (taskState: string): 'active' | 'waiting_review' | 'done' | null => {
    if (taskState === 'accepted') return 'done'
    if (taskState === 'awaiting_review') return 'waiting_review'
    if (['queued', 'starting', 'running', 'returned', 'failed', 'stopped'].includes(taskState)) {
      return 'active'
    }
    return null
  }

  const emptyCounts = (): MasterOverviewCounts => ({
    total: 0,
    active: 0,
    waiting_review: 0,
    done: 0,
  })

  const bumpCounts = (counts: MasterOverviewCounts, bucket: 'active' | 'waiting_review' | 'done' | null) => {
    if (!bucket) return
    counts[bucket] += 1
    counts.total += 1
  }

  const computeMasterOverview = (): MasterOverview => {
    const empById = new Map(state.employees.map((e) => [e.id, e]))
    const teamCounts = new Map<string, MasterOverviewCounts>()
    const teamProjects = new Map<string, Map<string, MasterOverviewProjectRef>>()
    const projectCounts = new Map<string, MasterOverviewCounts>()
    const soloCounts = emptyCounts()

    for (const t of state.teams) {
      teamCounts.set(t.id, emptyCounts())
      teamProjects.set(t.id, new Map())
    }
    for (const p of state.projects) {
      projectCounts.set(p.id, emptyCounts())
    }

    for (const proj of state.projects) {
      const pCounts = projectCounts.get(proj.id) ?? emptyCounts()
      projectCounts.set(proj.id, pCounts)
      const cases = state.casesByProject[proj.id] ?? []
      const tasks = state.tasksByProject[proj.id] ?? []
      const tasksById = new Map(tasks.map((t) => [t.id, t]))

      for (const c of cases) {
        const isTeam = c.binding?.kind === 'team' || Boolean(c.team_id)
        const teamId = c.binding?.kind === 'team' ? c.binding.team_id : c.team_id
        let bucket: 'active' | 'waiting_review' | 'done' | null = null
        if (c.state === 'discussing' || c.state === 'manager_running' || c.state === 'ready_to_dispatch') {
          bucket = 'active'
        } else if (c.plan && c.plan.assignments.length > 0) {
          const subStates = c.plan.assignments.map((a) => tasksById.get(a.task_id)?.state ?? 'queued')
          if (subStates.every((s) => s === 'accepted')) {
            bucket = 'done'
          } else if (
            subStates.some((s) =>
              ['queued', 'starting', 'running', 'returned', 'failed', 'stopped'].includes(s),
            )
          ) {
            bucket = 'active'
          } else if (subStates.some((s) => s === 'awaiting_review')) {
            bucket = 'waiting_review'
          }
        } else {
          bucket = 'active'
        }
        bumpCounts(pCounts, bucket)
        if (isTeam && teamId) {
          const tc = teamCounts.get(teamId)
          if (tc) bumpCounts(tc, bucket)
          const tp = teamProjects.get(teamId)
          if (tp && !tp.has(proj.id)) tp.set(proj.id, { id: proj.id, name: proj.name })
        } else {
          bumpCounts(soloCounts, bucket)
        }
      }

      const caseTaskIds = new Set<string>()
      for (const c of cases) {
        c.plan?.assignments.forEach((a) => caseTaskIds.add(a.task_id))
      }

      for (const task of tasks) {
        if (caseTaskIds.has(task.id)) continue
        const bucket = classifyTaskState(task.state)
        bumpCounts(pCounts, bucket)
        if (task.binding?.kind === 'team') {
          const tc = teamCounts.get(task.binding.team_id)
          if (tc) bumpCounts(tc, bucket)
        } else {
          bumpCounts(soloCounts, bucket)
        }
      }
    }

    return {
      generated_at: new Date().toISOString(),
      teams: state.teams
        .filter((t) => !t.archived)
        .map((team) => {
          const enriched = enrichTeam(team)
          let mgmtMembers = 0
          let mgmtEnabled = 0
          let execMembers = 0
          let execEnabled = 0
          const filledPositions = new Set<string>()

          for (const m of enriched.members) {
            const emp = empById.get(m.employee_id)
            if (!emp) continue
            const grp = getPositionGroup(emp.position_id)
            if (grp === 'management') {
              mgmtMembers += 1
              if (emp.enabled) mgmtEnabled += 1
            } else {
              execMembers += 1
              if (emp.enabled) execEnabled += 1
            }
            if (emp.enabled) {
              filledPositions.add(emp.position_id)
            }
          }

          const rolesUnfilled = enriched.roles
            .map((r) => r.position_id)
            .filter((posId) => !filledPositions.has(posId))

          return {
            id: team.id,
            name: team.name,
            management: { members: mgmtMembers, enabled: mgmtEnabled },
            execution: { members: execMembers, enabled: execEnabled },
            roles_unfilled: rolesUnfilled,
            tasks: teamCounts.get(team.id) ?? emptyCounts(),
            projects: Array.from(teamProjects.get(team.id)?.values() ?? []),
          }
        }),
      solo: { tasks: soloCounts },
      projects: state.projects.map((p) => ({
        id: p.id,
        name: p.name,
        tasks: projectCounts.get(p.id) ?? emptyCounts(),
      })),
    }
  }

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
      const d = req.data ?? {}

      switch (req.op) {
        case 'workspace.read': {
          const includeArchived = Boolean(d.include_archived)
          const visibleTeams = state.teams.filter((t) => includeArchived || !t.archived).map(enrichTeam)
          const catalogApps: Array<{ app_id: ProviderKind; name: string }> = [
            { app_id: 'codex', name: 'Codex' },
            { app_id: 'antigravity', name: 'Antigravity' },
          ]
          const channelCatalog: ChannelCatalogItem[] =
            state.channelCatalog ??
            catalogApps.map(({ app_id, name }) => {
              const ch = state.channels.find((c) => c.id === app_id || c.provider === app_id)
              return {
                app_id,
                name,
                connected: Boolean(ch),
                enabled: ch ? ch.enabled : null,
                cli_found: state.cliFoundByApp?.[app_id] ?? true,
              }
            })
          return ok({
            projects: state.projects.filter((p) => includeArchived || !p.archived),
            positions: state.positions.filter((p) => includeArchived || !p.archived),
            employees: state.employees.map((e) => ({
              ...e,
              position_name: state.positions.find((p) => p.id === e.position_id)?.name ?? e.position_name ?? '',
            })),
            teams: visibleTeams,
            channels: state.channels,
            ...(state.omitChannelCatalog ? {} : { channel_catalog: channelCatalog }),
            onboarding: {
              channels_enabled: state.channels.filter((c) => c.enabled).length,
              employees: state.employees.length,
              teams_with_members: state.teams.filter((t) => !t.archived && t.members.length > 0).length,
            },
          })
        }

        case 'master.overview.read': {
          return ok(computeMasterOverview())
        }

        case 'workspace.employees.read': {
          const groupFilter = d.group
          if (groupFilter !== undefined) {
            if (!d.team_id) {
              return fail('invalid_request', '按分组筛选目录时必须同时提供 team_id。')
            }
            if (groupFilter !== 'management' && groupFilter !== 'execution') {
              return fail('invalid_request', '所属分组只能是 管理组 或 执行组。')
            }
          }
          if (d.team_id && !state.teams.some((t) => t.id === String(d.team_id))) {
            return fail('not_found', '找不到所选团队。')
          }

          const rows: EmployeeDirectoryRow[] = []
          for (const emp of state.employees) {
            if (d.enabled !== undefined && d.enabled !== null && emp.enabled !== Boolean(d.enabled)) continue
            if (d.channel_id && emp.channel_id !== String(d.channel_id)) continue
            if (d.position_id && emp.position_id !== String(d.position_id)) continue
            const empGroup = getPositionGroup(emp.position_id)
            const empTeams = state.teams
              .filter((t) => t.members.some((m) => m.employee_id === emp.id))
              .sort((a, b) => a.id.localeCompare(b.id))
              .map((t) => ({ team_id: t.id, team_name: t.name, group: empGroup }))

            if (d.team_id && !empTeams.some((t) => t.team_id === String(d.team_id))) continue
            if (groupFilter && empGroup !== groupFilter) continue
            if (d.query && !emp.name.toLowerCase().includes(String(d.query).trim().toLowerCase())) continue

            const pos = state.positions.find((p) => p.id === emp.position_id)
            const ch = state.channels.find((c) => c.id === emp.channel_id)
            rows.push({
              id: emp.id,
              name: emp.name,
              enabled: emp.enabled,
              channel_id: emp.channel_id,
              channel_key: emp.channel_id,
              channel_name: ch?.name ?? emp.channel_id,
              position_id: emp.position_id,
              position_name: pos?.name ?? '未知',
              teams: empTeams,
              model: emp.model || null,
              quota: { status: 'unknown' },
              activity_state: null,
              last_activity_at: null,
            })
          }
          rows.sort((a, b) => a.id.localeCompare(b.id))
          return ok({
            generated_at: new Date().toISOString(),
            revision: 'fixture-v16-1',
            total: rows.length,
            employees: rows,
            next_page_cursor: null,
          })
        }

        case 'project.create': {
          const id = nextId('mvp-project')
          const rawName = String(d.name ?? '').trim()
          if (!rawName) return fail('invalid_request', '请输入项目名称')
          if (state.projects.some((p) => p.name === rawName)) {
            return fail('conflict', '已存在同名项目，请更换名称')
          }
          const project: Project = {
            id,
            name: rawName,
            directory: String(d.directory),
          }
          state.projects.push(project)
          state.tasksByProject[id] = []
          state.casesByProject[id] = []
          return ok({ project_id: id })
        }

        case 'project.update': {
          const pid = String(d.project_id)
          const idx = state.projects.findIndex((p) => p.id === pid)
          if (idx < 0) return fail('not_found', '找不到所选项目。')
          const nextName = d.name !== undefined ? String(d.name).trim() : state.projects[idx].name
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
          const projectChannels = state.channelsByProject?.[pid] ?? state.channels
          const cases = (state.casesByProject[pid] ?? []).map((c) => {
            const team = c.team_id ? state.teams.find((t) => t.id === c.team_id) : undefined
            const binding =
              c.binding ??
              (c.team_id
                ? ({ kind: 'team', team_id: c.team_id } as const)
                : ({ kind: 'employee', employee_id: c.manager_id } as const))
            return {
              id: c.id,
              title: c.title,
              state: c.state,
              manager_id: c.manager_id,
              employee_ids: c.employee_ids,
              binding,
              ...(team ? { team_id: team.id, team_name: team.name } : c.team_id ? { team_id: c.team_id, team_name: c.team_name } : {}),
              created_at: c.created_at,
              updated_at: c.updated_at,
            }
          })
          return ok({
            project,
            channels: projectChannels,
            employees: state.employees,
            teams: state.teams.filter((t) => !t.archived).map(enrichTeam),
            tasks: state.tasksByProject[pid] ?? [],
            cases,
          })
        }

        case 'position.create': {
          const rawName = String(d.name ?? '').trim()
          if (!rawName) return fail('invalid_request', '请输入岗位名称')
          if (state.positions.some((p) => !p.archived && p.name === rawName)) {
            return fail('conflict', '岗位池已存在同名岗位')
          }
          if (d.group !== 'management' && d.group !== 'execution') {
            return fail('invalid_request', '请选择岗位所属分组')
          }
          const prompt = d.prompt !== undefined ? String(d.prompt).trim() : ''
          if ([...prompt].length > 8000) {
            return fail('invalid_request', '岗位提示词最多 8000 个字符')
          }
          const id = nextId('mvp-position')
          state.positions = [
            ...state.positions,
            { id, name: rawName, group: d.group, prompt },
          ]
          return ok({ position_id: id })
        }

        case 'position.update': {
          const posId = String(d.position_id)
          if (d.group !== undefined) {
            return fail('invalid_request', '岗位分组在建岗时已固定，不能更改。')
          }
          if (d.name === undefined && d.prompt === undefined) {
            return fail('invalid_request', '请至少提供一项岗位更改。')
          }
          const existing = state.positions.find((p) => p.id === posId)
          if (!existing) return fail('not_found', '找不到所选岗位。')
          const nextName = d.name !== undefined ? String(d.name).trim() : existing.name
          if (!nextName) return fail('invalid_request', '请输入岗位名称')
          const nextPrompt = d.prompt !== undefined ? String(d.prompt).trim() : existing.prompt
          if ([...nextPrompt].length > 8000) {
            return fail('invalid_request', '岗位提示词最多 8000 个字符')
          }
          if (d.name !== undefined && state.positions.some((p) => p.id !== posId && !p.archived && p.name === nextName)) {
            return fail('conflict', '岗位池已存在同名岗位')
          }
          state.positions = state.positions.map((p) =>
            p.id === posId ? { ...p, name: nextName, prompt: nextPrompt } : p,
          )
          return ok({ position_id: posId })
        }

        case 'position.archive': {
          const posId = String(d.position_id)
          const archived = Boolean(d.archived)
          if (!state.positions.some((p) => p.id === posId)) {
            return fail('not_found', '找不到所选岗位。')
          }
          if (archived) {
            const enabledMembers = state.employees.filter((e) => e.position_id === posId && e.enabled)
            if (enabledMembers.length > 0) {
              return fail(
                'conflict',
                `该岗位仍有 ${enabledMembers.length} 位启用中的员工，请先为这些员工更换岗位或停用后再归档。`,
              )
            }
            state.positions = state.positions.map((p) => (p.id === posId ? { ...p, archived: true } : p))
            state.teams = state.teams.map((t) => ({
              ...t,
              roles: t.roles.filter((r) => r.position_id !== posId),
            }))
          } else {
            state.positions = state.positions.map((p) => {
              if (p.id !== posId) return p
              const { archived: _a, ...rest } = p
              return rest
            })
          }
          return ok({ position_id: posId, archived })
        }

        case 'employee.save': {
          const posId = String(d.position_id ?? '')
          const pos = state.positions.find((p) => p.id === posId && !p.archived)
          if (!pos) {
            return fail('invalid_request', '请选择所属岗位')
          }
          const rawName = String(d.name ?? '').trim()
          if (!rawName) return fail('invalid_request', '请输入员工名字')
          const existingId = d.employee_id ? String(d.employee_id) : ''
          const prev = existingId ? state.employees.find((e) => e.id === existingId) : undefined
          const emp: Employee = {
            id: existingId || nextId('mvp-employee'),
            position_id: posId,
            position_name: pos.name,
            name: rawName,
            channel_id: String(d.channel_id),
            model: String(d.model ?? '').trim(),
            effort: String(d.effort ?? '').trim(),
            instructions: String(d.instructions ?? '').trim(),
            enabled: d.enabled !== undefined ? Boolean(d.enabled) : prev ? prev.enabled : true,
          }
          if (existingId && prev) {
            state.employees = state.employees.map((e) => (e.id === existingId ? emp : e))
          } else {
            state.employees = [...state.employees, emp]
          }
          return ok({ employee_id: emp.id })
        }

        case 'team.create': {
          const rawName = String(d.name ?? '').trim()
          if (!rawName) return fail('invalid_request', '请输入团队名称')
          if (state.teams.some((t) => !t.archived && t.name === rawName)) {
            return fail('conflict', '已存在同名团队，请更换名称')
          }
          const roles = Array.isArray(d.roles)
            ? (d.roles as Array<{ position_id: string }>).map((r) => ({
                position_id: r.position_id,
                group: getPositionGroup(r.position_id),
              }))
            : []
          const id = nextId('mvp-team')
          state.teams = [
            ...state.teams,
            {
              id,
              name: rawName,
              description: String(d.description ?? '').trim(),
              roles,
              members: [],
            },
          ]
          return ok({ team_id: id })
        }

        case 'team.update': {
          const tid = String(d.team_id)
          const existing = state.teams.find((t) => t.id === tid)
          if (!existing) return fail('not_found', '找不到所选团队。')
          const nextName = d.name !== undefined ? String(d.name).trim() : existing.name
          if (!nextName) return fail('invalid_request', '请输入团队名称')
          if (state.teams.some((t) => t.id !== tid && !t.archived && t.name === nextName)) {
            return fail('conflict', '已存在同名团队，请更换名称')
          }
          const nextDesc =
            d.description !== undefined ? String(d.description).trim() : existing.description
          const nextRoles = Array.isArray(d.roles)
            ? (d.roles as Array<{ position_id: string }>).map((r) => ({
                position_id: r.position_id,
                group: getPositionGroup(r.position_id),
              }))
            : existing.roles
          state.teams = state.teams.map((t) =>
            t.id === tid ? { ...t, name: nextName, description: nextDesc, roles: nextRoles } : t,
          )
          return ok({ team_id: tid })
        }

        case 'team.archive': {
          const tid = String(d.team_id)
          const archived = Boolean(d.archived)
          if (!state.teams.some((t) => t.id === tid)) {
            return fail('not_found', '找不到所选团队。')
          }
          state.teams = state.teams.map((t) => (t.id === tid ? { ...t, archived } : t))
          return ok({ team_id: tid, archived })
        }

        case 'team.member.set': {
          const tid = String(d.team_id)
          const eid = String(d.employee_id)
          const team = state.teams.find((t) => t.id === tid)
          if (!team) return fail('not_found', '找不到所选团队。')
          const emp = state.employees.find((e) => e.id === eid)
          if (!emp) return fail('not_found', '找不到所选员工。')
          if (!team.members.some((m) => m.employee_id === eid)) {
            team.members = [
              ...team.members,
              { employee_id: eid, group: getPositionGroup(emp.position_id) },
            ]
          }
          return ok({ team_id: tid, employee_id: eid })
        }

        case 'team.member.remove': {
          const tid = String(d.team_id)
          const eid = String(d.employee_id)
          const team = state.teams.find((t) => t.id === tid)
          if (!team) return fail('not_found', '找不到所选团队。')
          team.members = team.members.filter((m) => m.employee_id !== eid)
          return ok({ team_id: tid, employee_id: eid })
        }

        case 'channel.add': {
          const appId = String(d.app_id ?? '') as ProviderKind
          if (appId !== 'codex' && appId !== 'antigravity') {
            return fail('invalid_request', '不支持的订阅渠道。')
          }
          const catalogEntry = state.channelCatalog?.find((c) => c.app_id === appId)
          const cliFound = catalogEntry ? catalogEntry.cli_found : (state.cliFoundByApp?.[appId] ?? true)
          if (!cliFound) {
            return fail(
              'cli_missing',
              appId === 'codex'
                ? '本机未找到 codex 命令，请先安装并登录 Codex CLI'
                : '本机未找到 agy 命令，请先安装并登录 Antigravity',
            )
          }
          const existing = state.channels.find((c) => c.id === appId || c.provider === appId)
          if (existing) {
            state.channels = state.channels.map((c) =>
              c.id === existing.id ? { ...c, enabled: true } : c,
            )
          } else {
            state.channels = [
              ...state.channels,
              {
                id: appId,
                name: appId === 'codex' ? 'Codex 订阅' : 'Antigravity 订阅',
                provider: appId,
                enabled: true,
                models: appId === 'codex' ? ['gpt-5.4'] : ['gemini-2.5-pro'],
              },
            ]
          }
          if (state.channelCatalog) {
            state.channelCatalog = state.channelCatalog.map((c) =>
              c.app_id === appId ? { ...c, connected: true, enabled: true } : c,
            )
          }
          return ok({ channel_id: existing?.id ?? appId })
        }

        case 'channel.enable': {
          const cid = String(d.channel_id)
          const enabled = Boolean(d.enabled)
          state.channels = state.channels.map((c) => (c.id === cid ? { ...c, enabled } : c))
          if (state.channelCatalog) {
            state.channelCatalog = state.channelCatalog.map((c) =>
              c.app_id === cid && c.connected ? { ...c, enabled } : c,
            )
          }
          if (d.project_id && state.channelsByProject?.[String(d.project_id)]) {
            const pid = String(d.project_id)
            state.channelsByProject[pid] = state.channelsByProject[pid].map((c) =>
              c.id === cid ? { ...c, enabled } : c,
            )
          }
          return ok({ channel_id: cid })
        }

        case 'channel.inspect': {
          const pid = d.project_id ? String(d.project_id) : ''
          const cid = String(d.channel_id)
          const slug = String(d.model ?? '')
          const list = (pid && state.channelsByProject?.[pid]) || state.channels
          const ch = list.find((c) => c.id === cid)
          const catalogItem = ch?.model_catalog?.find((m) => m.slug === slug) ?? ch?.model_catalog?.[0]
          return ok({
            model: catalogItem ?? { status: 'unknown', slug },
            quota: ch?.quota,
          })
        }

        case 'channel.models': {
          const cid = String(d.channel_id ?? '')
          const seeded = state.channelModelsByChannel?.[cid]
          if (seeded) {
            return ok(seeded)
          }
          const matchingChannel = state.channels.find((c) => c.id === cid)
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
          const eid = d.employee_id ? String(d.employee_id) : ''
          const task: Task = {
            id,
            ...(eid ? { binding: { kind: 'employee', employee_id: eid } } : {}),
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
          const emp = state.employees.find((e) => e.id === eid)
          if (!emp || !emp.enabled) {
            return fail('employee_unavailable', '所选员工不可用。')
          }
          const projectChannels = state.channelsByProject?.[pid] ?? state.channels
          const ch = projectChannels.find((c) => c.id === emp.channel_id)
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
          const isSolo = Boolean(d.employee_id && !d.team_id)
          if (isSolo) {
            const eid = String(d.employee_id)
            const emp = state.employees.find((e) => e.id === eid && e.enabled)
            if (!emp) return fail('employee_unavailable', '所选员工不可用。')
            const c: AuditCase = {
              id,
              title: String(d.title),
              manager_id: eid,
              employee_ids: [],
              binding: { kind: 'employee', employee_id: eid },
              brief: d.brief as BriefPickResult,
              state: 'discussing',
              turns: [],
              created_at: new Date().toISOString(),
              updated_at: null,
            }
            c.updated_at = c.created_at
            state.casesByProject[pid] = [...(state.casesByProject[pid] ?? []), c]
            return ok({ case_id: id })
          }

          const tid = String(d.team_id ?? '')
          const team = state.teams.find((t) => t.id === tid && !t.archived)
          if (!team) return fail('not_found', '找不到所选团队。')
          const mid = String(d.manager_id ?? '')
          const mgr = state.employees.find((e) => e.id === mid && e.enabled)
          if (!mgr || getPositionGroup(mgr.position_id) !== 'management') {
            return fail('invalid_request', '负责人必须是所选团队管理组的启用成员。')
          }
          if (!team.members.some((m) => m.employee_id === mid)) {
            return fail('invalid_request', '负责人必须是所选团队的成员。')
          }
          const eids = Array.isArray(d.employee_ids) ? (d.employee_ids as string[]) : []
          for (const eid of eids) {
            const emp = state.employees.find((e) => e.id === eid && e.enabled)
            if (!emp || getPositionGroup(emp.position_id) !== 'execution') {
              return fail('invalid_request', '执行成员必须是所选团队执行组的启用成员。')
            }
            if (!team.members.some((m) => m.employee_id === eid)) {
              return fail('invalid_request', '执行成员必须是所选团队的成员。')
            }
          }
          const c: AuditCase = {
            id,
            title: String(d.title),
            manager_id: mid,
            employee_ids: eids,
            binding: { kind: 'team', team_id: team.id },
            team_id: team.id,
            team_name: team.name,
            brief: d.brief as BriefPickResult,
            state: 'discussing',
            turns: [],
            created_at: new Date().toISOString(),
            updated_at: null,
          }
          c.updated_at = c.created_at
          state.casesByProject[pid] = [...(state.casesByProject[pid] ?? []), c]
          return ok({ case_id: id })
        }

        case 'case.roster': {
          const pid = String(d.project_id)
          const cid = String(d.case_id)
          const found = (state.casesByProject[pid] ?? []).find((c) => c.id === cid)
          if (!found) return fail('not_found', '找不到任务书记录。')
          if (found.binding?.kind === 'employee') {
            return fail('conflict', '单人任务不支持调整执行名单。')
          }
          found.employee_ids = (d.employee_ids as string[]) ?? []
          found.updated_at = new Date().toISOString()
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
          found.updated_at = new Date().toISOString()
          const mgr = state.employees.find((e) => e.id === found.manager_id)
          const isSolo = found.binding?.kind === 'employee'
          const targetIds = isSolo ? [found.manager_id] : found.employee_ids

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
            const trigger = action === 'dispatch' ? 'user_instruction' : 'requirements_clear'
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
                  ? '已按用户显式指令结束沟通并完成分工。'
                  : '需求已明确，已生成可执行方案。',
            })
            found.state = 'ready_to_dispatch'
            const makeAssign = (eid: string, idx: number) => ({
              employee_id: eid,
              task_id: `case-${cid}-${eid}`,
              title: isSolo ? found.title : idx === 0 ? '权限边界审查' : '隐私与日志审查',
              scope: isSolo ? '独立执行与交付' : idx === 0 ? '模块 A：权限与鉴权配置' : '模块 B：日志脱敏约定',
              objective: isSolo ? found.brief.markdown.slice(0, 80) : idx === 0 ? '审查权限边界风险与修复建议' : '审查日志隐私风险与脱敏建议',
              brief_excerpt: '任务书剪裁上下文',
              constraints: ['只读审查'],
              acceptance: ['给出可执行结论与交付'],
              context_digest: `digest-v${version}-${eid}`,
            })
            const assignments = targetIds.filter(Boolean).map((eid, idx) => makeAssign(eid, idx))
            found.plan = {
              version,
              trigger,
              objective: found.title,
              constraints: ['按任务书执行'],
              acceptance: ['按约定验收'],
              assignments,
            }
            for (const a of found.plan.assignments) {
              const exists = (state.tasksByProject[pid] ?? []).some((t) => t.id === a.task_id)
              if (!exists) {
                state.tasksByProject[pid] = [
                  ...(state.tasksByProject[pid] ?? []),
                  {
                    id: a.task_id,
                    binding: found.team_id
                      ? { kind: 'team', team_id: found.team_id, case_id: cid }
                      : { kind: 'employee', employee_id: a.employee_id },
                    case_id: cid,
                    case_title: found.title,
                    case_version: version,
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
          const projectChannels = state.channelsByProject?.[pid] ?? state.channels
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
            const emp = state.employees.find((e) => e.id === a.employee_id)
            const ch = projectChannels.find((c) => c.id === emp?.channel_id)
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
          found.updated_at = new Date().toISOString()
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
