/**
 * 版本与办理语义（三稿细则第四节）。纯函数、结构类型，可直接传 features/types 的 Task。
 * 原则：办理控件只作用于「当前查看」版本；旧版只能查看；签收前须在本会话打开过该版报告。
 */

export interface VersionReview {
  outcome: 'accepted' | 'returned'
  execution_id?: string
}

export interface VersionExecution {
  id: string
  state?: string
  artifact?: { id: string; version: string }
  review?: VersionReview
}

export interface VersionTask {
  state: string
  executions: VersionExecution[]
  review?: VersionReview
}

export interface TaskVersion {
  executionId: string
  /** v{ordinal}，从 1 起，与「第 n 次执行」一致 */
  ordinal: number
  isLatest: boolean
  outcome?: 'accepted' | 'returned'
}

export type ReviewStanceKind =
  | 'queued'
  | 'running'
  | 'history'
  | 'needs-report'
  | 'decide'
  | 'returned'
  | 'settled'
  | 'failed'

export interface ReviewStance {
  kind: ReviewStanceKind
  /** 当前查看的版本（queued 时为空） */
  viewing?: TaskVersion
  /** 最新版本（queued 时为空） */
  latest?: TaskVersion
  /** 最新版本是否待签收，用于 history 态决定「转到最新待签收 v{m}」的文案 */
  latestAwaitingReview: boolean
}

function outcomeOf(task: VersionTask, exec: VersionExecution): VersionReview['outcome'] | undefined {
  if (exec.review?.outcome) return exec.review.outcome
  if (task.review && task.review.execution_id === exec.id) return task.review.outcome
  return undefined
}

export function taskVersions(task: VersionTask): TaskVersion[] {
  const last = task.executions.length - 1
  return task.executions.map((exec, index) => ({
    executionId: exec.id,
    ordinal: index + 1,
    isLatest: index === last,
    outcome: outcomeOf(task, exec),
  }))
}

export function latestExecution(task: VersionTask): VersionExecution | undefined {
  return task.executions.at(-1)
}

/** 「已打开报告」记录键：执行 + 产物版本；产物更新后需重新查看。 */
export function reportKey(exec: Pick<VersionExecution, 'id' | 'artifact'>): string {
  return `${exec.id}@${exec.artifact?.version ?? ''}`
}

export function reviewStance(
  task: VersionTask,
  viewingId: string | undefined,
  seenReports: ReadonlySet<string>,
): ReviewStance {
  const versions = taskVersions(task)
  const latest = versions.at(-1)
  const latestAwaitingReview = task.state === 'awaiting_review'
  if (!latest) return { kind: 'queued', latestAwaitingReview: false }

  const viewing = versions.find((v) => v.executionId === viewingId) ?? latest
  if (!viewing.isLatest) {
    return { kind: 'history', viewing, latest, latestAwaitingReview }
  }

  const exec = task.executions[latest.ordinal - 1]
  switch (task.state) {
    case 'awaiting_review':
      return {
        kind: seenReports.has(reportKey(exec)) ? 'decide' : 'needs-report',
        viewing,
        latest,
        latestAwaitingReview,
      }
    case 'returned':
      return { kind: 'returned', viewing, latest, latestAwaitingReview }
    case 'accepted':
      return { kind: 'settled', viewing, latest, latestAwaitingReview }
    case 'failed':
      return { kind: 'failed', viewing, latest, latestAwaitingReview }
    case 'queued':
      return { kind: 'queued', viewing, latest, latestAwaitingReview }
    default:
      // starting / running 及运行端原样返回的其他状态：不提供办理
      return { kind: 'running', viewing, latest, latestAwaitingReview }
  }
}

/** 两个有效时间是否落在同一本机分钟；任一无效返回 false。用于决定是否显示到秒。 */
export function sameLocalMinute(a?: string, b?: string): boolean {
  if (!a || !b) return false
  const x = new Date(a)
  const y = new Date(b)
  if (Number.isNaN(x.getTime()) || Number.isNaN(y.getTime())) return false
  return (
    x.getFullYear() === y.getFullYear() &&
    x.getMonth() === y.getMonth() &&
    x.getDate() === y.getDate() &&
    x.getHours() === y.getHours() &&
    x.getMinutes() === y.getMinutes()
  )
}
