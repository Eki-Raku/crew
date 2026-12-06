export type ProviderKind = 'codex' | 'antigravity'

export interface Project {
  id: string
  name: string
  directory: string
  archived?: true
}

export type TaskBindingKind = 'team' | 'employee'

export interface ChannelModelInfo {
  status?: string
  slug: string
  description?: string
  fetched_at?: string
  source?: string
  source_url?: string
}

export type ChannelModelsStatus = 'known' | 'unavailable'

export type ChannelModelsUnavailableReason =
  | 'no_cache'
  | 'invalid_cache'
  | 'cli_missing'
  | 'timeout'
  | 'command_failed'
  | 'parse_failed'
  | 'unsupported'

export interface ChannelModelCandidate {
  slug: string
  label: string
  description?: string
  efforts?: string[]
  default_effort?: string
}

export interface ChannelModelsResult {
  channel_id: string
  status: ChannelModelsStatus
  reason?: ChannelModelsUnavailableReason
  source_label: string
  fetched_at?: string
  models: ChannelModelCandidate[]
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

export type QuotaErrorCode =
  | 'auth_expired'
  | 'request_failed'
  | 'parse_failed'
  | 'not_signed_in'
  | 'cli_missing'
  | 'rate_limited'
  | 'tos_blocked'
  | 'disabled'
  | 'keychain_denied'
  | 'credential_incomplete'
  | string

export interface QuotaSettings {
  web_read_enabled: boolean
  disabled_reason?: QuotaErrorCode | null
}

export interface QuotaReading {
  channel_id: string
  source: string
  window: string
  label: string
  remaining_fraction: number
  sampled_at: string
  reset_time: string | null
  group?: string
  account_ref?: string | null
}

export interface QuotaSampleState {
  source: string
  latest_attempt_at?: string | null
  last_success_at?: string | null
  last_error_code?: QuotaErrorCode | null
  last_error_at?: string | null
  last_success_event_id?: string | null
  binding_revision?: string | null
  binding_identity?: string | null
  account_ref?: string | null
}

export interface QuotaStatusResult {
  channel_id: string
  settings: QuotaSettings
  readings: QuotaReading[]
  channel_sample_state: QuotaSampleState[]
}

export interface MachineQuotaTool {
  channel_id: string
  detected: boolean
  detection: 'cli' | 'credential_file' | 'none' | string
  settings: QuotaSettings
  readings: QuotaReading[]
  channel_sample_state: QuotaSampleState[]
}

export interface MachineQuotaResult {
  tools: MachineQuotaTool[]
}

export interface QuotaHistoryResult {
  channel_id: string
  readings: QuotaReading[]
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
  /** 桌面端补充：员工未设模型时订阅应用实际使用的默认模型（Codex 取 config.toml 顶层 model）；未知则缺省 */
  default_model?: string
  source_label?: string
  fetched_at?: string
  quota?: ChannelQuota
}

export type PositionGroup = 'management' | 'execution'
export type EmployeeGroup = PositionGroup

export interface Position {
  id: string
  name: string
  prompt: string
  group: PositionGroup
  archived?: boolean
  preset?: boolean
}

export interface Employee {
  id: string
  position_id: string
  position_name?: string
  name: string
  channel_id: string
  model: string
  effort: string
  instructions: string
  enabled: boolean
}

export interface TeamRole {
  position_id: string
  group?: PositionGroup
}

export interface TeamMember {
  employee_id: string
  group?: PositionGroup
}

export interface Team {
  id: string
  name: string
  description: string
  archived?: boolean
  preset?: boolean
  roles: TeamRole[]
  members: TeamMember[]
}

export interface OnboardingStatus {
  channels_enabled: number
  employees: number
  teams_with_members: number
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

export type CaseBinding =
  | { kind: 'team'; team_id: string }
  | { kind: 'employee'; employee_id: string }

export type TaskBinding =
  | { kind: 'team'; team_id: string; case_id: string }
  | { kind: 'employee'; employee_id: string }

export interface Task {
  id: string
  binding?: TaskBinding
  title: string
  objective: string
  acceptance: string[]
  state: string
  executions: Execution[]
  case_id?: string
  case_title?: string
  case_version?: number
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
  manager_id?: string
  employee_ids?: string[]
  binding?: CaseBinding
  team_id?: string
  team_name?: string
  /** UTC 时间；v17 之前的任务书为 null */
  created_at: string | null
  updated_at: string | null
}

export interface AuditCase {
  id: string
  title: string
  manager_id: string
  employee_ids: string[]
  binding?: CaseBinding
  team_id?: string
  team_name?: string
  brief: {
    name: string
    markdown: string
  }
  state: CaseState
  turns: CaseTurn[]
  plan?: CasePlan
  created_at: string | null
  updated_at: string | null
}

export interface ProjectSnapshot {
  project: Project
  channels: Channel[]
  employees: Employee[]
  teams: Team[]
  tasks: Task[]
  cases: CaseSummary[]
}

export interface ChannelCatalogItem {
  app_id: ProviderKind
  name: string
  connected: boolean
  enabled: boolean | null
  cli_found: boolean
}

export interface WorkspaceSnapshot {
  projects: Project[]
  positions: Position[]
  employees: Employee[]
  teams: Team[]
  channels: Channel[]
  channel_catalog?: ChannelCatalogItem[]
  onboarding: OnboardingStatus
}

export interface MasterOverviewCounts {
  total: number
  active: number
  waiting_review: number
  done: number
}

export interface MasterOverviewProjectRef {
  id: string
  name: string
}

export interface MasterOverviewGroupCounts {
  members: number
  enabled: number
}

export interface MasterOverviewTeam {
  id: string
  name: string
  archived?: true
  management: MasterOverviewGroupCounts
  execution: MasterOverviewGroupCounts
  roles_unfilled: string[]
  tasks: MasterOverviewCounts
  projects: MasterOverviewProjectRef[]
}

export interface MasterOverview {
  generated_at: string
  teams: MasterOverviewTeam[]
  solo: { tasks: MasterOverviewCounts }
  projects: Array<MasterOverviewProjectRef & { tasks: MasterOverviewCounts }>
}

export interface BriefPickResult {
  name: string
  markdown: string
}

/** Token 用量桶（本机全部用量）— 一个桶 = 一小时的一个渠道×模型的用量 */
export interface TokenUsageBucket {
  /** 小时开始时刻（UTC instant） */
  start: string
  /** 渠道 ID */
  channel_id: string
  /** 模型名（null = 所有模型混合） */
  model: string | null
  /** 请求数（null = 未采集） */
  requests: number | null
  /** 新增输入 tokens（不含缓存）（null = 未采集） */
  fresh_input: number | null
  /** 缓存命中 tokens（null = 未采集） */
  cache_read: number | null
  /** 缓存写入 tokens（null = 未采集） */
  cache_write: number | null
  /** 输出 tokens（null = 未采集） */
  output: number | null
  /** 输入语义：includes_cache = 供应商原始值含缓存，excludes_cache = 已分离 */
  input_semantics: 'includes_cache' | 'excludes_cache'
  /** 输出是否含推理 tokens */
  output_includes_reasoning: boolean | null
  /** 是否为估算值 */
  estimated: boolean
}

/** 用量数据覆盖情况 */
export interface TokenUsageCoverage {
  /** 覆盖状态 */
  status: 'complete' | 'partial' | 'unknown'
  /** 未计入趋势的未分日会话数 */
  undated_sessions: number
  /** 有桶缺失的分项字段 */
  missing_fields: Array<'requests' | 'fresh_input' | 'cache_read' | 'cache_write' | 'output'>
  /** 不报告缓存写入的渠道 ID 列表 */
  cache_write_unreported_channels: string[]
}

/** Token 用量历史（后端返回，小时粒度） */
export interface TokenUsageHistory {
  /** 时区（例如 Asia/Taipei） */
  tz: string
  /** 起始时刻（UTC instant） */
  from: string
  /** 结束时刻（UTC instant） */
  to: string
  /** 粒度（当前只有 hour） */
  granularity: 'hour'
  /** 用量桶列表 */
  buckets: TokenUsageBucket[]
  /** 覆盖情况 */
  coverage: TokenUsageCoverage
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
  | 'cursor_invalid'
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

export interface ProjectUpdateInput {
  project_id: string
  name?: string
  directory?: string
}

export interface ProjectArchiveInput {
  project_id: string
  archived: boolean
}

export interface PositionCreateInput {
  name: string
  group: PositionGroup
  prompt?: string
}

export interface PositionUpdateInput {
  position_id: string
  name?: string
  prompt?: string
}

export interface PositionArchiveInput {
  position_id: string
  archived: boolean
}

export interface EmployeeSaveInput {
  employee_id?: string
  position_id: string
  name: string
  channel_id: string
  model?: string
  effort?: string
  instructions?: string
  enabled?: boolean
}

export interface TeamCreateInput {
  name: string
  description?: string
  roles?: Array<{ position_id: string }>
}

export interface TeamUpdateInput {
  team_id: string
  name?: string
  description?: string
  roles?: Array<{ position_id: string }>
}

export interface TeamArchiveInput {
  team_id: string
  archived: boolean
}

export interface TeamMemberInput {
  team_id: string
  employee_id: string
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

export type CaseCreateInput =
  | {
      project_id: string
      title: string
      brief: BriefPickResult
      team_id: string
      manager_id: string
      employee_ids?: string[]
    }
  | {
      project_id: string
      title: string
      brief: BriefPickResult
      employee_id: string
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

export interface EmployeeDirectoryRow {
  id: string
  name: string
  enabled: boolean
  channel_id: string
  channel_key: string
  channel_name: string
  position_id: string
  position_name: string
  teams: Array<{
    team_id: string
    team_name: string
    group: PositionGroup
  }>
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
