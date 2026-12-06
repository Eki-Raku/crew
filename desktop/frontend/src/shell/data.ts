/**
 * 新外壳数据适配层：将 MVP bridge 的 ProjectSnapshot 转换为 frame/chrome.ts 的 SnapProject。
 * 对不上的字段留空，不编造。
 */
import type { ProjectSnapshot } from '@/features/types'
import type {
  SnapProject,
  SnapCase,
  SnapTask,
  SnapEmployee,
  SnapExecution,
  SnapChannel,
  SnapMaterial,
  SyncState,
} from '@/frame/chrome'

/** 将 MVP ProjectSnapshot 转换为外壳所需的 SnapProject */
export function adaptProjectSnapshot(snapshot: ProjectSnapshot): SnapProject {
  const { project, channels, positions, employees, tasks, cases } = snapshot

  const adaptedCases: SnapCase[] = cases.map((c) => ({
    id: c.id,
    title: c.title,
    state: c.state,
    lastTurn: null, // cases 只是摘要，完整数据需 readCase
    planVersion: null,
    assignmentTaskIds: [],
    managerId: undefined,
    employeeIds: [],
    brief: undefined,
    turns: undefined,
    plan: undefined,
  }))

  const adaptedTasks: SnapTask[] = tasks.map((t) => {
    const executions: SnapExecution[] = t.executions.map((exec, idx) => {
      const ordinal = idx + 1
      return {
        id: exec.id,
        ordinal,
        employeeId: exec.employee_id,
        employee: employees.find((e) => e.id === exec.employee_id)?.name ?? null,
        channelId: exec.channel_id ?? null,
        model: exec.model ?? null,
        state: exec.state,
        error: exec.error ?? null,
        claim: exec.claim
          ? {
              state: exec.claim.state,
              planVersion: exec.claim.plan_version ?? null,
              at: exec.claim.evidence?.at ?? null,
              seq: exec.claim.event_seq ?? null,
              digest: exec.claim.context_digest ?? null,
            }
          : null,
        delivery: exec.delivery
          ? {
              at: exec.delivery.occurred_at ?? null,
              recordedAt: exec.delivery.recorded_at ?? null,
              seq: exec.delivery.event_seq ?? null,
            }
          : null,
        review: exec.review
          ? {
              outcome: exec.review.outcome,
              note: exec.review.note,
              at: exec.review.recorded_at ?? null,
              seq: exec.review.event_seq ?? null,
            }
          : null,
        artifactVersion: exec.artifact?.version ?? null,
      }
    })

    const latest = executions[executions.length - 1]
    return {
      id: t.id,
      title: t.title,
      state: t.state,
      caseTitle: null, // MVP ProjectSnapshot 未提供 case 关联
      latest: latest
        ? {
            id: latest.id,
            ordinal: latest.ordinal,
            state: latest.state,
            employee: latest.employee,
            channelId: latest.channelId,
            model: latest.model,
            deliveredAt: latest.delivery?.at ?? null,
          }
        : null,
      caseId: null,
      caseVersion: null,
      objective: t.objective,
      acceptance: t.acceptance,
      executions,
    }
  })

  const adaptedEmployees: SnapEmployee[] = employees.map((e) => ({
    id: e.id,
    name: e.name,
    positionId: e.position_id,
    group: e.group,
    channelId: e.channel_id,
    model: e.model ?? null,
    duty: e.instructions || undefined,
    enabled: e.enabled,
  }))

  const adaptedChannels: SnapChannel[] = channels.map((c) => ({
    id: c.id,
    name: c.name,
    enabled: c.enabled,
    quota: c.quota
      ? {
          status: c.quota.status,
          sampled_at: c.quota.sampled_at,
          estimated: c.quota.estimated,
          source: c.quota.source,
          group: c.quota.group,
          windows: c.quota.windows?.map((w) => ({
            group: w.group,
            label: w.label,
            window: w.window,
            remaining: w.remaining,
            remaining_fraction: w.remaining_fraction,
            reset_time: w.reset_time,
          })),
        }
      : undefined,
  }))

  const adaptedMaterials: SnapMaterial[] = []

  return {
    id: project.id,
    name: project.name,
    directory: project.directory,
    positions: positions.map((p) => ({
      id: p.id,
      name: p.name,
      prompt: p.prompt,
      defaultGroup: p.default_group,
      ...(p.archived ? { archived: true as const } : {}),
    })),
    employees: adaptedEmployees,
    cases: adaptedCases,
    tasks: adaptedTasks,
    channels: adaptedChannels,
    materials: adaptedMaterials,
  }
}

/** 桌面模式的 SyncState：live */
export function createLiveSyncState(lastOkAt?: string, error?: string): SyncState {
  return { kind: 'live', lastOkAt, error }
}

export function adaptCase(detail: import('@/features/types').AuditCase): SnapCase {
  const turns = detail.turns.map(turn => ({
    id: turn.id, action: turn.action, text: turn.text, reply: turn.reply, questions: turn.questions,
    failed: Boolean(turn.error || turn.execution.state === 'failed'),
    at: turn.execution.delivery?.occurred_at, recordedAt: turn.execution.delivery?.recorded_at,
    seq: turn.execution.delivery?.event_seq,
  }))
  const last = turns.at(-1)
  const plan = detail.plan
  return {
    id: detail.id, title: detail.title, state: detail.state, turns,
    lastTurn: last ? { replied: Boolean(last.reply || last.questions?.length), failed: last.failed, at: last.at } : null,
    managerId: detail.manager_id, employeeIds: detail.employee_ids,
    brief: { ...detail.brief, bytes: new TextEncoder().encode(detail.brief.markdown).length },
    planVersion: plan?.version ?? null,
    assignmentTaskIds: plan?.assignments.map(a => a.task_id) ?? [],
    plan: plan ? { ...plan, assignments: plan.assignments.map(a => ({
      employeeId: a.employee_id, taskId: a.task_id, scope: a.scope, title: a.title, digest: a.context_digest,
    })) } : null,
  }
}
