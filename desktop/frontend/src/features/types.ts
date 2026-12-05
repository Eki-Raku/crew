export type ProviderKind = 'codex' | 'antigravity'

export interface Project {
  id: string
  name: string
  directory: string
}

export interface ChannelModelInfo {
  status?: string
  slug: string
  description?: string
  fetched_at?: string
  source?: string
  source_url?: string
}

export interface ChannelQuotaWindow {
  group?: string
  label: string
  window?: string
  remaining?: string
  remaining_fraction?: number
  reset_time?: string
}

export interface ChannelQuota {
  status?: string
  group?: string
  remaining?: string
  sampled_at?: string
  source?: string
  estimated?: boolean
  windows?: ChannelQuotaWindow[]
}

export interface ChannelInspectResult {
  model?: ChannelModelInfo
  quota?: ChannelQuota
}

export interface Channel {
  id: string
  name: string
  provider: ProviderKind
  enabled: boolean
  models?: string[]
  model_catalog?: ChannelModelInfo[]
  model_notes?: string
  source_label?: string
  fetched_at?: string
  quota?: ChannelQuota
}

export interface Position {
  id: string
  name: string
}

export interface Employee {
  id: string
  position_id: string
  name: string
  channel_id: string
  model: string
  effort: string
  instructions: string
  enabled: boolean
}

export interface Artifact {
  id: string
  version: string
}

export interface ClaimEvidence {
  kind: 'structured_ack'
  session_id: string
  artifact_id: string
  version: string
  at: string
}

export interface Claim {
  event_seq?: number
  state: 'pending' | 'claimed' | 'failed'
  case_id: string
  task_id: string
  employee_id: string
  plan_version: number
  context_digest: string
  evidence?: ClaimEvidence
}

export interface Execution {
  id: string
  employee_id: string
  channel_id: string
  state: string
  session_id?: string
  model?: string
  effort?: string
  artifact?: Artifact
  error?: string
  delivery?: { occurred_at?: string; recorded_at?: string; event_seq?: number }
  claim?: Claim
  review?: TaskReview
}

export interface TaskReview {
  recorded_at?: string
  event_seq?: number
  outcome: 'accepted' | 'returned'
  note: string
  execution_id: string
}

export interface Task {
  id: string
  title: string
  objective: string
  acceptance: string[]
  state: string
  executions: Execution[]
  review?: TaskReview
}

export type CaseState = 'discussing' | 'manager_running' | 'ready_to_dispatch' | 'dispatched'

export interface CaseTurn {
  id: string
  text: string
  action: 'discuss' | 'dispatch'
  execution: Execution
  reply?: string
  questions?: string[]
  error?: string
}

export interface CaseAssignment {
  employee_id: string
  task_id: string
  title: string
  scope: string
  objective: string
  brief_excerpt: string
  constraints: string[]
  acceptance: string[]
  context_digest?: string
}

export interface CasePlan {
  version: number
  trigger: 'requirements_clear' | 'user_instruction'
  objective: string
  constraints: string[]
  acceptance: string[]
  assignments: CaseAssignment[]
}

export interface CaseSummary {
  id: string
  title: string
  state: CaseState
}

export interface AuditCase {
  id: string
  title: string
  manager_id: string
  employee_ids: string[]
  brief: {
    name: string
    markdown: string
  }
  state: CaseState
  turns: CaseTurn[]
  plan?: CasePlan
}

export interface ProjectSnapshot {
  project: Project
  channels: Channel[]
  positions: Position[]
  employees: Employee[]
  tasks: Task[]
  cases: CaseSummary[]
}

export interface BriefPickResult {
  name: string
  markdown: string
}

export type MVPErrorCode =
  | 'invalid_request'
  | 'not_found'
  | 'conflict'
  | 'employee_unavailable'
  | 'channel_disabled'
  | 'cli_unavailable'
  | 'directory_unavailable'
  | 'launch_unconfirmed'
  | 'unavailable'
  | string

export interface MVPErrorPayload {
  code: MVPErrorCode
  message: string
}

export type MVPResponse<T> =
  | { ok: true; data: T }
  | { ok: false; error: MVPErrorPayload }

export interface MVPDesktopBridge {
  PickProjectDirectory?: () => Promise<string>
  PickMVPBrief?: () => Promise<string>
  CallMVP?: (request: string) => Promise<string>
  OpenMVPProjectDirectory?: (projectId: string) => Promise<void>
}

export interface EmployeeSaveInput {
  project_id: string
  employee_id?: string
  position_id: string
  name: string
  channel_id: string
  model?: string
  effort?: string
  instructions?: string
  enabled?: boolean
}

export interface TaskCreateInput {
  project_id: string
  title: string
  objective: string
  acceptance: string[]
}

export interface TaskReviewInput {
  project_id: string
  task_id: string
  execution_id: string
  artifact_id: string
  version: string
  outcome: 'accepted' | 'returned'
  note?: string
}

export interface CaseCreateInput {
  project_id: string
  title: string
  manager_id: string
  employee_ids: string[]
  brief: BriefPickResult
}

export interface CaseDispatchAssignmentResult {
  employee_id: string
  task_id: string
  execution_id?: string
  error?: MVPErrorPayload
}

export interface CaseDispatchResult {
  case_id: string
  assignments: CaseDispatchAssignmentResult[]
}

export interface TaskEvent {
  project_id: string
  event_id: string
  seq: number
  type: 'claimed' | 'delivered' | 'review_passed' | 'returned' | 'failed'
  task_id: string
  task_title: string
  execution_id: string
  execution_version: number
  at: string
  recorded_at: string | null
  time_basis: 'claim_evidence_at' | 'occurred_at' | 'review_recorded_at' | 'host_confirmed_at'
  source_offset: string | null
}

export interface TaskEventPage {
  project_id: string
  tz: string
  high_seq: number
  generated_at: string
  events: TaskEvent[]
  coverage: {
    from: string
    to: string
    verified_from: string | null
    verified_to: string | null
    status: 'complete' | 'partial' | 'unknown'
    undated_results: number
  }
  results: { passed: number; returned: number; failed: number; success_rate: number | null }
  next_page_cursor: string | null
}

/** Crew-attributed usage for one local calendar day, channel and model. */
export interface TokenUsageRow {
  day: string
  channel_id: string
  model: string | null
  /** The host has already removed cache tokens from this count. */
  fresh_input: number | null
  cache_read: number | null
  cache_write: number | null
  output: number | null
  input_semantics: 'includes_cache' | 'excludes_cache'
  output_includes_reasoning: boolean | null
  estimated: boolean
}

export interface TokenUsagePage {
  tz: string
  from: string
  to: string
  rows: TokenUsageRow[]
  coverage: {
    status: 'complete' | 'partial' | 'unknown'
    undated_sessions: number
    missing_fields: Array<'fresh_input' | 'cache_read' | 'cache_write' | 'output'>
  }
}

export interface EmployeeDirectoryRow {
  id: string
  name: string
  enabled: boolean
  project_id: string
  project_name: string
  channel_id: string
  channel_key: string
  channel_name: string
  position_id: string
  position_name: string
  model: string | null
  quota: { status: 'unknown' | string }
  activity_state: string | null
  last_activity_at: string | null
}

export interface EmployeePage {
  generated_at: string
  revision: string
  total: number
  employees: EmployeeDirectoryRow[]
  next_page_cursor: string | null
}
