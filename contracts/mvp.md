# Crew MVP 前端桥契约 · SQLite v19

使用 `window.go.main.Desktop.PickProjectDirectory(): Promise<string>` 和 `window.go.main.Desktop.CallMVP(request: string): Promise<string>`。前者复用系统目录选择框，取消返回 `""`。后者是薄桥，沿用 Go domain/projectrun 持久化、执行和产物，前端无需构造旧三层组织或旧 `crew.v1` 信封。无需调用 `ReadSetupDraft`、`ScanApplications` 或验证接口解锁保存。Go 方法已接入，验收结果请看交付回执。

`request = JSON.stringify({op, request_id, data})`。读请求可省略 `request_id`。每次用户写操作提供字符串 UUID（如 `crypto.randomUUID()`）；同一操作在通信异常后重发时保留原 ID 及相同 `data`，修改内容后生成新 ID。Wails Promise rejection 表示桥接或系统错误，建议回读确认写入状态。ID 使用后端返回的字符串。

| `op` | `data` | 成功 `data` |
|---|---|---|
| `workspace.read` | `{include_archived?}` | `Workspace` |
| `workspace.employees.read` | `{enabled?, query?, team_id?, channel_id?, position_id?, group?, models?, limit?, page_cursor?}` | `EmployeePage`，按员工 ID 升序 |
| `master.overview.read` | `{}` | `MasterOverview`，只读本机跨团队总览 |
| `project.create` | `{name, directory}`，目录须是可访问的绝对路径 | `{project_id}` |
| `project.update` | `{project_id, name?, directory?}`，至少提供一项变更 | `{project_id}` |
| `project.archive` | `{project_id, archived}` | `{project_id, archived}` |
| `project.read` | `{project_id, include_archived?}` | `{project, channels: Channel[], employees: Employee[], teams: Team[], tasks: Task[], cases: CaseSummary[]}` |
| `position.create` | `{name, group, prompt?}` | `{position_id}` |
| `position.update` | `{position_id, name?, prompt?}`，至少提供一项变更；分组在 `position.create` 时固定，传 `group` 按未知字段拒绝 | `{position_id}` |
| `position.archive` | `{position_id, archived}` | `{position_id, archived}` |
| `employee.save` | `{employee_id?, position_id, name, channel_id, model?, effort?, instructions?, enabled?}` | `{employee_id}` |
| `team.create` | `{name, description?, roles?: {position_id}[]}` | `{team_id}` |
| `team.update` | `{team_id, name?, description?, roles?: {position_id}[]}`，至少提供一项变更 | `{team_id}` |
| `team.archive` | `{team_id, archived}` | `{team_id, archived}` |
| `team.member.set` | `{team_id, employee_id}` | `{team_id, employee_id}` |
| `team.member.remove` | `{team_id, employee_id}` | `{team_id, employee_id}` |
| `channel.add` | `{app_id: 'codex' \| 'antigravity'}`，登记并启用全局订阅渠道 | `{channel_id}` |
| `channel.enable` | `{channel_id, enabled}`，切换已连接的全局订阅渠道 | `{channel_id}` |
| `channel.models` | `{channel_id, refresh?}`，使用公开工具 ID | `ChannelModelCatalog` |
| `task.create` | `{project_id, title, objective, acceptance: string[], employee_id}`，旧固定目标入口，须有至少一条非空验收条件 | `{task_id}` |
| `task.dispatch` | `{project_id, task_id, employee_id, expected_execution_id?}`，首次派单或已启动分工的接续 | `{execution_id}`，真实启动或交付通过 `project.read` 回读 |
| `artifact.read` | `{project_id, task_id, execution_id, artifact_id}` | `{text, artifact}` |
| `task.review` | `{project_id, task_id, execution_id, artifact_id, version, outcome, note?}`；`outcome` 为 `accepted` 或 `returned`，退回须填原因 | `{task_id}` |
| `task.events.read` | `{project_id, from, to, tz?, limit?, page_cursor?}` | `TaskEventPage`，按项目事件序号升序 |
| `usage.history.read` | `{from, to, tz, channel_ids?, project_id?}` | `TokenUsageHistory`，默认查询本机全部已采样请求用量 |
| `quota.machine.read` | 无参数 | `{tools: MachineQuotaTool[]}`，三个本机工具的检测、设置与最近额度 |
| `quota.status.read` | `{project_id, channel_id}` | 本机订阅的额度窗口与来源状态 |
| `quota.history.read` | `{channel_id, from, to, project_id?}` | `{channel_id, readings: QuotaReading[]}`，本地额度历史 |
| `quota.refresh` | `{channel_id, project_id?}` | 额度状态，30 秒内复用已有读数，并发请求共用一次采集 |
| `quota.settings.update` | `{channel_id, web_read_enabled, project_id?}` | 额度状态及更新后的网页读取开关 |

```ts
type Project = { id: string; name: string; directory: string; archived?: true };
type Channel = { id: string; name: string; provider: 'codex' | 'antigravity'; enabled: boolean;
  quota?: {status: string; remaining?: string; sampled_at?: string; source?: string} };
type ChannelCatalogEntry = { app_id: 'codex' | 'antigravity'; name: string; connected: boolean;
  enabled: boolean | null; cli_found: boolean };
type PositionGroup = 'management' | 'execution';
type Position = { id: string; name: string; prompt: string; group: PositionGroup; archived: boolean };
type Employee = { id: string; position_id: string; position_name: string; name: string; channel_id: string;
  model: string; effort: string; instructions: string; enabled: boolean };
type Team = { id: string; name: string; description: string; archived: boolean;
  roles: {position_id: string; group: PositionGroup}[];
  members: {employee_id: string; group: PositionGroup}[] };
type Onboarding = { channels_enabled: number; employees: number; teams_with_members: number };
type Workspace = { projects: Project[]; positions: Position[]; employees: Employee[]; teams: Team[];
  channels: Channel[]; channel_catalog: ChannelCatalogEntry[]; onboarding: Onboarding };
type CaseBinding = {kind: 'team'; team_id: string} | {kind: 'employee'; employee_id: string};
type TaskBinding = {kind: 'team'; team_id: string; case_id: string} | {kind: 'employee'; employee_id: string};
type Artifact = { id: string; version: string };
type Claim = { state: 'pending' | 'claimed' | 'failed'; case_id: string; task_id: string; employee_id: string;
  plan_version: number; context_digest: string;
  evidence?: {kind: 'structured_ack'; session_id: string; artifact_id: string; version: string; at: string} };
type ExecutionReview = { outcome: 'accepted' | 'returned'; note: string; execution_id: string };
type Execution = { id: string; employee_id: string; channel_id: string; state: string; session_id?: string;
  model?: string; effort?: string; artifact?: Artifact; error?: string; claim?: Claim; review?: ExecutionReview };
type Task = { id: string; binding: TaskBinding; title: string; objective: string; acceptance: string[]; state: string; executions: Execution[]; case_id?: string; case_title?: string; case_version?: number; review?: ExecutionReview };
```

`session_id` 为该执行的实际原生会话标识。`artifact` 仅来自已注册的实际产物。`executions` 按创建时间排序，接续生成新执行并保留原 `task_id`、目标、验收要求、既有交付和退回记录；每次接续使用新登记的执行与原生会话。

### 项目、岗位、员工和团队

- 保存名称时去掉首尾空白。项目名在 MVP 项目之间唯一，未归档团队之间名称唯一。岗位和员工均可重名，也允许配置完全相同。引用、选择、更新和历史关联均按各自的主键。
- 岗位的 `group` 必填，取值为 `management`（管理组）或 `execution`（执行组）。员工和团队岗位、团队成员的分组都从岗位即时推导。更新岗位分组或将员工调到另一分组时，若涉及未完成团队任务的经理或执行名单则返回 `conflict`。同组移岗不受此限制。
- 岗位提示词默认空字符串，去首尾空白后最多 8000 个 Unicode 码点。员工工作说明与岗位提示词均有内容时，按「岗位提示词、空行、工作说明」拼接。已派工记录使用当时的快照。
- `employee.save` 更新时提交完整配置。省略 `enabled` 时，新员工默认启用，更新保留当前状态。保存员工须选未归档岗位和已连接的本机订阅渠道。只有停用员工且保留其原渠道时，才可保留已停用的渠道。员工在任何项目仍有进行中或待对账的执行时不能停用。岗位上仍有启用员工时不能归档。空模型或强度使用渠道默认值，首尾去空白后以 `-` 开头的模型或强度无效。
- `team.update.roles` 提供时替换全部岗位槽位，`[]` 清空。每个槽位须引用不重复的未归档岗位。团队可以配置模板之外的员工，也可在多个团队配置同一员工。未完成团队任务会阻止团队归档，并阻止移除该任务的经理或执行名单成员。
- 首次启动预置敏捷岗位和团队模板，由用户先用 `channel.add` 登记渠道，再创建员工与填充团队。保存岗位、团队与员工时不会调用渠道验证。模型候选使用渠道的 `provider`，员工保存使用渠道实际 `id`。
- `workspace.read` 默认列出未归档的项目、岗位及团队。传 `include_archived:true` 可查归档项。员工列表含停用员工。引导字段统计启用的全局渠道、全部全局员工及至少有一名成员的未归档团队。项目旧额度渠道记录不计入引导。
- 项目登记只需要名称和目录，绑定发生在任务上。目录保存时解析符号链接并拒绝重复目录。归档或换目录前，项目须无进行中或待对账的执行。已登记项目均可按 ID 读取，`project.read.include_archived` 保留兼容，历史引用始终可读。回读返回任务所引用的员工和团队以及被引用团队的成员。项目视图继续显示项目额度渠道，员工工作配置和引导使用全局渠道。执行入口使用任务项目原有的用量和额度路由，启动前检查其已钉住的员工全局渠道。
- 写入成功后在同一事务保存回执。相同操作和数据使用相同 `request_id` 返回原回执，同一 ID 配不同操作或数据返回 `conflict`。失败请求回滚，不写成功回执。
- 本机 v15 → v16 迁移清空旧组织和执行投影，保留项目登记、项目事件日志、机器设置、渠道与绑定、用量历史和检查点、额度样本与设置。工作台重新登记员工和组队。版本化 `crew.v1` 的旧控制器继续服务历史入口，MVP 总览直接读取本机组织与任务。
- v16 → v17 只给任务书加 `created_at`、`updated_at`，保留全部数据。新建任务书两者同时写入；调整名单、发送沟通、经理回复和派发都会刷新 `updated_at`，被拒的请求不改。v17 之前的任务书两项回 `null`。`case.read` 与 `project.read` 的任务书摘要都带这两项。

组织读写示例由 [MVP 组织 schema](mvp-organization.schema.json) 校验。桌面通道模型详情仍可通过 `channel.inspect` 查询。

### 绑定全局渠道

`channel.add` 只接受 `codex` 和 `antigravity`，其他 `app_id` 返回带中文消息的 `invalid_request`。新渠道以 `app_id` 为 ID，登记对应的 `os-profile:<app_id>-default` 引用并启用。已登记的同一渠道只更新启用状态。如果 ID 已被其他渠道占用，返回 `conflict`。登记过程只保存本机登录引用，无需读取凭据、运行 CLI 或访问网络。

`workspace.read.data.channel_catalog` 依次返回 Codex 和 Antigravity。`connected` 表示对应的默认全局订阅已登记。已登记时 `enabled` 为当前的布尔状态，尚未登记时为 `null`。`cli_found` 只反映 `exec.LookPath` 能否找到可执行的 `codex` 或 `agy`，可用于显示安装提示。即使 CLI 尚未找到，也可以登记渠道和保存员工。

### 渠道模型候选

`channel.models` 在空工作区也可调用，无需 `request_id`，若携带 `project_id` 则忽略。`channel_id` 须为非空白字符串，公开渠道 ID 为 `codex`、`antigravity` 和 `claude`。`refresh` 如提供须为布尔值。参数格式无效时返回 `invalid_request`。

```ts
type ChannelModelCatalog = {
  channel_id: string;
  status: 'known' | 'unavailable';
  reason?: 'no_cache' | 'invalid_cache' | 'cli_missing' | 'timeout' | 'command_failed' | 'parse_failed' | 'unsupported';
  source_label: string;
  fetched_at?: string;
  models: Array<{
    slug: string; label: string; description?: string;
    efforts?: string[]; default_effort?: string; hidden?: false;
  }>;
};
```

- Codex 每次读取 `$CODEX_HOME/models_cache.json`，默认目录为 `~/.codex`。`fetched_at` 沿用缓存时间，候选仅含 `visibility: "list"`，按 `priority` 升序排列，同优先级保留文件顺序。名称取 `display_name`，缺省时用 `slug`。强度沿用缓存中的顺序及默认值。缺失或无法读取返回 `no_cache`，格式无效、超过 4 MiB 或文件类型不合格返回 `invalid_cache`。
- Antigravity 通过 `agy models` 读取候选。保留 CLI 顺序和原始 slug，重复 slug 取首条有效记录。以 `-low`、`-medium`、`-high`、`-xhigh` 结尾的候选附上对应的单项 `efforts`。`fetched_at` 是 UTC RFC 3339 采样时间，`source_label` 为 `Antigravity CLI（agy models）`。采样限时 20 秒，进程内缓存 10 分钟，并发共用一次采样。`refresh:true` 可提前刷新，两次执行至少间隔 30 秒。找不到 CLI、超时、命令失败、输出没有有效候选时分别返回 `cli_missing`、`timeout`、`command_failed`、`parse_failed`。
- `claude` 和其他渠道返回 `unsupported`。所有来源不可用的情况仍返回 `ok:true`，其中 `status: "unavailable"`、`reason` 和 `models: []` 供编辑器回退到自由输入。

### 任务执行与验收

`project.read` 的每条执行可携带 `review`，其中 `execution_id` 等于该执行的 `id`，`outcome` 与 `note` 保留原签收或退回结论。轨迹按 `executions` 的顺序读取各自的 `review`，产物版本沿用同一执行的 `artifact.version`。无历史验收记录时省略执行级 `review`，验收记录未保存专用时间字段。`task.review` 仍汇总最后一条已有验收结论的执行，后续执行待验收时可以继续指向前一条。

任务状态为 `queued` 待派发、`starting` 等待上游回执、`running` 已取得上游回执、`awaiting_review` 已交付、`accepted` 已签收、`returned` 已退回、`failed` 执行失败。其他运行端状态原样返回。执行状态另有 `delivered`，表示产物可读取。建议每秒轮询 `project.read`，窗口启动及每次写操作后回读；回读会对账，退出时无需主动停止。状态未知时等待回读，避免重复派发。旧桥入口仍保留。

```json
{"op":"task.dispatch","request_id":"af827a87-f31f-409a-b4a9-35d187964e2e","data":{"project_id":"project-01","task_id":"task-01","employee_id":"employee-02"}}
```
```json
{"ok":true,"data":{"execution_id":"mvp-run-…"}}
```
```json
{"ok":false,"error":{"code":"channel_disabled","message":"所选员工的订阅渠道已停用。"}}
```

界面使用 `error.message`，分支可用 `code`。可能返回 `invalid_request`、`not_found`、`conflict`、`employee_unavailable`、`channel_disabled`、`cli_unavailable`、`directory_unavailable`、`launch_unconfirmed`、`unavailable`。失败后回读项目，继续显示原任务和已保存配置。

## 任务事件历史

`task.events.read` 通过只读事务查询项目历史，可省略 `request_id`。`from` 和 `to` 必须是带偏移的 RFC 3339 时间，组成包含起点、排除终点的半开区间。`tz` 为 IANA 时区，默认 `Asia/Taipei`。起点须早于终点，区间最多为该时区的 31 个自然日。`limit` 为 1 至 500 的整数，默认 100。

```ts
type TaskEventPage = {
  project_id: string; tz: string; high_seq: number; generated_at: string;
  events: Array<{
    project_id: string; event_id: string; seq: number;
    type: 'claimed' | 'delivered' | 'review_passed' | 'returned' | 'failed';
    task_id: string; task_title: string; execution_id: string; execution_version: number;
    at: string; recorded_at: string | null;
    time_basis: 'claim_evidence_at' | 'occurred_at' | 'review_recorded_at' | 'host_confirmed_at';
    source_offset: string | null;
  }>;
  coverage: {
    from: string; to: string; verified_from: string | null; verified_to: string | null;
    status: 'complete' | 'partial' | 'unknown'; undated_results: number;
  };
  results: {passed: number; returned: number; failed: number; success_rate: number | null};
  next_page_cursor: string | null;
};
```

事件按 `seq` 升序返回，公开身份为 `(project_id, event_id)`。`execution_version` 是同一任务按执行创建顺序排列的 1 基序号。领取以已核验的原生确认时刻归日，交付以产物匹配的执行结束时刻归日，签收和退回以桌面核验的入库时刻归日。运行失败使用已登记的发生时间，宿主关闭未启动预留时使用该事务的确认时间。经理讨论轮次、停止、未知、等待额度和验收证据均不计作任务失败。

所有时刻均返回 RFC 3339 UTC。未知的原始偏移返回 `null`。无法确定时间的旧签收、退回和失败按执行及结果去重后汇入 `undated_results`，不分摊到请求区间或具体日期。现有 v9 数据库缺少可证明完整记账的起点，`verified_from` 和 `verified_to` 均为 `null`。查到缺时结果时，覆盖状态为 `partial`，否则为 `unknown`。

| 原始日志字段 | 时钟来源和用途 |
|---|---|
| `recorded_at` | Crew 将事实写入项目日志的 UTC 时间。桌面签收和退回按同一核验事务的入库时间归日。 |
| `occurred_at` | 事实实际发生或由宿主首次确认的 UTC 时间。新失败事实用 `time_basis: "source"` 表示原生终态时间，用 `"host_confirmed"` 表示宿主当场确认。离线补读仅知道入库时间时保留 `null`。可核验的原始来源偏移另存 `source_offset`，`-00:00` 代表偏移未知，原始日志省略偏移。 |
| `checked_at` | 检查产物或验收证据的 UTC 时间，位于证据记录中。例如检查工作产物的时间可晚于执行实际结束的时间。 |

首页固定 `high_seq`。后续请求沿用同一项目、区间和时区，原样传回 `next_page_cursor`。每页的 `results` 和 `coverage` 汇总整个固定区间，`next_page_cursor: null` 表示读完。宿主重启后从首页重新查询。`success_rate` 为 `passed / (passed + returned + failed)`，分母为零时为 `null`，仅供复核。无事件时 `events` 返回 `[]`。

参数无效返回 `invalid_request`，项目不存在返回 `not_found`，游标无效或与查询不匹配返回 `cursor_invalid`。Go 测试生成的请求、成功响应和错误样例位于 [`testdata/mvp-monitor`](testdata/mvp-monitor/)。

## 全局员工目录

`workspace.employees.read` 使用一个 SQLite 只读事务。员工停用和渠道停用分别记录。目录的 `channel_id` 与兼容字段 `channel_key` 均为实际渠道 ID。

`enabled` 默认 `true`，`false` 只查停用员工，`null` 查全部。姓名 `query` 去空白后大小写无关。按 `team_id`、`channel_id`、`position_id` 精确匹配，`group` 须搭配 `team_id` 并按该团队内员工岗位分组筛选。各筛选取交集。模型筛选在数组内取并集，`null` 匹配未知模型，`[]` 无匹配。

```ts
type EmployeePage = {
  generated_at: string; revision: string; total: number; next_page_cursor: string | null;
  employees: {
    id: string; name: string; enabled: boolean;
    channel_id: string; channel_key: string; channel_name: string;
    position_id: string; position_name: string;
    teams: {team_id: string; team_name: string; group: PositionGroup}[];
    model: string | null; quota: {status: 'unknown'};
    activity_state: null; last_activity_at: null;
  }[];
};
```

成员所属团队（含归档）按团队 ID 排序。目录先筛选再按员工 ID 分页，`limit` 可为 1 到 200，默认为 100。续页保持相同筛选并原样传回 `next_page_cursor`。`revision` 覆盖整个可读目录（含员工团队分组），不含生成时间。目录变化或游标无效返回 `cursor_invalid`，所选团队不存在返回 `not_found`。

## 主控总览

`master.overview.read {}` 使用一个只读事务，每台机器一个汇总视图。

```ts
type Counts = {total: number; active: number; waiting_review: number; done: number};
type ProjectRef = {id: string; name: string};
type GroupCounts = {members: number; enabled: number};
type MasterOverview = {
  generated_at: string;
  teams: {id: string; name: string; archived?: true; management: GroupCounts;
    execution: GroupCounts; roles_unfilled: string[]; tasks: Counts; projects: ProjectRef[]}[];
  solo: {tasks: Counts};
  projects: (ProjectRef & {tasks: Counts})[];
};
```

按团队和项目归集，归档团队与项目仍可汇总。一份任务书只计一次。单人任务书和有绑定员工的旧固定目标任务计入 `solo`，任务书产生的分工及沟通轮次不另加到总数。团队各组人数从成员当前岗位取得，`enabled` 仅统计启用员工；团队没有启用员工担任某岗位时，该槽位列为 `roles_unfilled`。团队项目列表按实际绑定去重。

任务书在讨论、沟通执行中为 `active`。已有方案时按现有分工状态归集：任一分工待派发、执行中、等待输入或额度、停止请求中、执行失败或停止、已退回或仅退出未有交付，计为 `active`。无上述分工且有待签收交付时计为 `waiting_review`。全部分工已签收时计为 `done`。旧固定目标任务用同样的执行状态分类。没有可归类状态时跳过，`total` 等于三类之和；归档及成员变更只以全部签收为任务书完成。


## 请求用量历史

`usage.history.read` 可省略 `request_id`。`from` 和 `to` 为带偏移的 RFC 3339 时刻，区间左闭右开，起始须早于结束。`tz` 为必填的 IANA 时区名，例如 `Asia/Taipei`。截止不得晚于起始的当地时间加 31 天，响应中的起止时刻统一为 UTC。省略 `project_id` 查询本机 Claude、Codex 和 Antigravity 的已采样用量，包含 Crew 内外的会话。指定 `project_id` 时仅查询归属该项目的 Crew 用量。`channel_ids` 按公开渠道 ID 筛选，例如 `codex`，省略时查询全部渠道，空数组匹配零条记录。筛选同时作用于桶和覆盖信息。参数无效返回 `invalid_request`，指定的项目不存在返回 `not_found`。

```ts
type TokenUsageBucket = {
  start: string;
  channel_id: string;
  model: string | null;
  requests: number | null;
  crew_requests?: number;
  fresh_input: number | null;
  cache_read: number | null;
  cache_write: number | null;
  output: number | null;
  input_semantics: 'includes_cache' | 'excludes_cache';
  output_includes_reasoning: boolean | null;
  estimated: boolean;
};
type TokenUsageCoverage = {
  status: 'complete' | 'partial' | 'unknown';
  undated_sessions: number;
  missing_fields: Array<'requests' | 'fresh_input' | 'cache_read' | 'cache_write' | 'output'>;
  cache_write_unreported_channels: string[];
  notes?: string[];
};
type TokenUsageHistory = {
  tz: string; from: string; to: string; granularity: 'hour';
  buckets: TokenUsageBucket[]; coverage: TokenUsageCoverage;
};
```

每个桶按当地小时、公开渠道 ID、原生模型及 `estimated` 聚合。`start` 是当地小时起点对应的 UTC 时刻，包含查询起点的桶可早于 `from`。夏令时回拨时重复的小时有各自的 UTC 起点。依次按 `start`、`channel_id`、`model`（`null` 在最后）、`estimated`（实测在前）升序排列。未知模型和编排器别名回 `null`。每个返回的桶都有实际记录，`requests` 是去重后的总条数，`crew_requests` 是其中有 Crew 归属的条数。四项 token 分别求和，桶内任何记录缺少某项即回 `null`。实测的零仍返回 `0`。`fresh_input` 已剔除缓存命中。`input_semantics` 记录原生输入口径，Codex 的 `includes_cache` 表示原生值含缓存命中。桶内记录的 `output_includes_reasoning` 不一致或有未知值时，该字段回 `null`。

有归时记录、四个分项均已知且无未归时会话时，`status` 为 `complete`。无已归时记录且无未归时用量证据时为 `unknown`，其余为 `partial`。`undated_sessions` 在筛选范围内按渠道和原生会话去重，Crew 用量使用物理渠道，其他本机用量使用公开渠道。其发生时间未知，无法判断是否落在所选区间内，因此计入覆盖提示。`missing_fields` 汇总桶中缺失的字段。`cache_write_unreported_channels` 列出本区间有归时记录且缓存写入全部未知的渠道。全机查询的 `notes` 说明用量范围。桶、缺失字段和未报告渠道的列表无内容时返回 `[]`。请求、成功响应和错误样例位于 [`testdata/mvp-monitor`](testdata/mvp-monitor/)。

受信宿主通过 Go `Store.RecordRequestUsage` 提交已解析的单请求增量。提供项目、物理渠道、原生会话和稳定原生回执，员工由 Crew 会话绑定确定。相同键和归一化内容可重放，异值报冲突，无法归属的会话返回 `UsageSessionUnattributedError`。日志解析方负责识别原生回执、处理累计计数及分叉，以及识别编排器别名。`resource.observed` 用 `data.request_usage` 保存员工和原生会话归属。可靠时刻以 UTC 保存，已知的来源偏移一并保存。缺时记录的 `occurred_at` 和 `sampled_at` 均为 `null`。

本机扫描器独立导入三个渠道的日志。有可信 Crew 绑定的请求保留项目、员工及可唯一确定的执行归属，标为 `crew`。无可信绑定的请求标为 `non_crew`，只参与全机历史。已保存的请求保留首次入库的来源和归属。

Codex 用量来源为运行自己的 `codex-stream-json`（`turn.completed.usage`）或原生会话的 `codex-rollout`。同一已归属会话中，主机使用启动至完成的时间区间关联运行回执与可归时的 rollout 计数，先入库的来源保留。若 rollout 先入库，保留原生的逐请求增量。输出已含回执报告的推理 token，缓存写入未报告时保留为空。自定义 Codex provider 沿用相同来源标记。模型目录 `/models` 用于核验模型许可。

Claude 的 `claude-result` 来源来自已绑定业务执行的 `result`。优先采用 `modelUsage`，每个实际模型记一条。缺少可用的按模型分项时采用 `result.usage`。输入口径为 `excludes_cache`，包括缓存写入在内的未报告分项为空。项目日志标为 `claude-project-log`，按原生消息 ID 和可用的请求 ID 与运行回执核对，缺少匹配键时可用同会话中启动至结果的时间区间。先入库的来源保留，日志获先时保留逐请求记录。无法用原生键或时间区分的记录沿用该会话中已入库的来源。验证探测不产生业务用量。Claude 网页额度和运行流额度分别保留 `web` 和 `stream-json` 标记。

## 安全审计任务书与项目经理沟通（18:17 正式验收增量）

沿用 `CallMVP`。新增 `window.go.main.Desktop.PickMVPBrief(): Promise<string>`。系统文件选择框限本地 `.md`，取消返回空字符串，成功返回 JSON 字符串 `{"name":"安全审计任务书.md","markdown":"# 任务书\n..."}`，由 `case.create` 持久化原文。普通文本错误以 Promise rejection 返回。用 Unicode UTF-8，文件上限 128 KiB。

| `op` | `data` | 成功 `data` |
|---|---|---|
| `case.create` | 团队 `{project_id, title, brief, team_id, manager_id, employee_ids?}`，单人 `{project_id, title, brief, employee_id}`。 `brief = {name, markdown}` | `{case_id}`，保存原始任务书并停在讨论状态 |
| `case.roster` | `{project_id, case_id, employee_ids}`；仅团队任务书在讨论状态下补选或修改执行员工 | `{case_id}` |
| `case.read` | `{project_id, case_id}` | `Case`，窗口重开及讨论期间轮询 |
| `case.message` | `{project_id, case_id, text?, action}`，action 取 `discuss` 或 `dispatch`。第一轮可传空 `text`，对话员工读取已保存任务书。显式请求结束讨论时使用 `"dispatch"`；普通消息使用 `"discuss"` | `{case_id, execution_id}`；按对话员工的实际配置启动 |
| `case.dispatch` | `{project_id, case_id, version}`。派发当前经理方案；相同方案版本、员工组合唯一，重复提交复用原执行，未入队的分工可修复配置后另发请求 | `{case_id, assignments: [{employee_id, task_id, execution_id?, error?:{code,message}}]}` |

`project.read.cases` 返回任务书摘要 `{id,title,state,manager_id,employee_ids,binding,team_id?,team_name?}`。两个团队字段仅团队任务书提供。单人任务书将绑定员工记录在 `manager_id`，`employee_ids` 固定为 `[]`；该员工无论岗位分组都直接与用户沟通，且方案只可派给本人。团队任务书仅与本队管理组中的指定经理对话，方案必须覆盖本队中选定且不重复的执行组名单。`case.dispatch` 在产生任何执行前复核所有绑定。

```ts
type Case = {
  id: string; title: string; manager_id: string; employee_ids: string[];
  binding: CaseBinding; team_id?: string; team_name?: string;
  brief: {name: string; markdown: string};
  state: 'discussing' | 'manager_running' | 'ready_to_dispatch' | 'dispatched' | 'unknown';
  turns: {id: string; text: string; action: 'discuss' | 'dispatch'; execution: Execution;
    reply?: string; questions?: string[]; error?: string}[];
  plan?: {version: number; trigger: 'requirements_clear' | 'user_instruction';
    objective: string; constraints: string[]; acceptance: string[];
    assignments: {employee_id: string; task_id: string; title: string; scope: string;
      objective: string; brief_excerpt: string; constraints: string[]; acceptance: string[]; context_digest: string; input_files?: string[];
      sources?: {path: string; version: string; text: string}[]}[]};
};
```

`discussing` 可继续澄清，`manager_running` 显示真实执行进度，`ready_to_dispatch` 可按当前版本向经理方案中的执行员工派单。普通沟通中需求不足时，经理须给出澄清问题，状态回到 `discussing`；经理明确完整时记录 `requirements_clear`。用户显式要求结束讨论的轮次记录 `user_instruction`，同样需要经理实际回执及结构完整的分工。员工只接自己的任务上下文。分工下对应的 `task_id` 在 `project.read` 中回读执行、原生会话和产物。各执行用 session_id 表示原生启动。领取单独读取 claim.state；仅 claimed 可显示已领取，pending 显示等待领取，failed 显示领取未确认。claimed 来自该员工原生回复中与本人、任务、版本和上下文摘要匹配的结构化确认。claim.evidence 的 artifact_id 可用 artifact.read 查看原始回执，工作产物使用 execution.artifact，二者版本独立。员工先在原生会话回复结构化领取。通过身份验证后，Crew 立即登记领取，再从同一原生会话继续正式工作；工作回复单独存为产物。在领取回复抵达前可先显示已启动且等待领取。用户可用原有 `artifact.read`、`task.review`、`task.dispatch` 签收、退回或接续这些子任务。

显式结束沟通时，若经理仍发现关键资料不足，会返回澄清问题并恢复 discussing，保留本轮 action 和真实执行。经理完成版分工生成为不可变快照，使用同一 case_id + version + employee_id 去重。收到派单后，任一员工的失败不影响其他合格员工启动。

团队任务书可以先空名单开始讨论，显式要求派单前须通过 `case.roster` 填充执行名单。首次派发走 `case.dispatch`。后续执行可选择本团队当前启用的执行组成员，单人分工和固定目标任务可选任一启用员工。桌面传所见上一执行的 `expected_execution_id`，首次为空字符串，旧窗口的重复派工会被拒绝。接手人沿用原任务、目标、输入材料、历次交付和退回意见。讨论记录和分工计划保留原执行者，各次执行保留实际员工、模型、渠道和原生会话。

## 右栏系统能力

`window.go.main.Desktop.OpenMVPProjectDirectory(projectId: string): Promise<void>` 从已登记项目 ID 解析工作目录，在 macOS Finder 中打开。只传项目 ID。目录已移走、被重定向或无法访问时，Promise rejection 说明原因，界面保留原路径。

`Channel.quota.status` 为 `unknown` 时显示当前额度未知。默认项目读回无需外部请求，返回未知；右栏可按下方方法获得实际模型说明和额度采样。

经理可从已登记工作目录中的 Markdown 相对路径选出各员工所需文件。Crew 限定于工作目录内的普通文本，固化选择的原始字节、路径和 SHA-256 并纳入对应派单摘要。该员工只收到本分工的原文快照，可直接阅读与引用。

### 模型说明及渠道额度

`CallMVP({op:"channel.inspect",data:{project_id,channel_id,model?,refresh?}})` 为右栏回读接口（沿用 JSON 字符串信封，不需要 request_id）。将当前编辑或正在查看的配置传入，模型说明来自该模型自身的供应商来源。仅用户点击「刷新额度」时传 `refresh:true`；Antigravity 手动刷新使用与后台相同的 `agy --print /usage --output-format json` 采集器，同渠道 30 秒内复用已有状态。普通回读读取本地采集状态。

```ts
type ChannelDetails = {
  model: {status: 'known' | 'unknown'; slug?: string; description?: string; source?: string; source_url?: string; fetched_at?: string};
  quota: {status: 'sampled' | 'unknown'; group?: string; source?: string; sampled_at?: string;
    windows?: {group: string; label: string; window: string; remaining_fraction: number; reset_time?: string}[]};
};
```

Codex 模型说明返回本机供应商模型缓存的原始描述及抓取时间。Antigravity 的 Gemini 4 Hydrogen 和 Neon 返回已核对的官网用途、原始链接与核对日期。其他型号没有可回查说明时返回 unknown。Antigravity 的 Gemini 与 Claude/GPT 额度组分别展示，已明确模型类别时只回对应组，每条周期保留实测比例与重置时间。Codex 当前额度无可核验采样时保持 unknown。

`workspace.read` 和 `project.read` 的 Codex 渠道可附 `default_model`：员工未设模型时订阅应用实际使用的模型，取 Codex 主目录 `config.toml` 的顶层 `model`；读不到即省略，界面显示「渠道默认模型」。Antigravity 暂不提供。

`project.read` 的 Codex 渠道可附 `model_catalog`（已配置模型的真实供应商说明）、`fetched_at` 和 `source_label`。查询编辑中的新模型可使用 channel.inspect。

`project.read` 中的分工任务可返回 case_id、case_title、case_version。其 objective 为经理给出的业务目标，完整的来源及工作说明通过同一 case.read 的方案版本查看。

右栏「刷新模型与额度」使用 `channel.refresh`，数据为 `{project_id, channel_id?}`，返回 `{channels: Channel[]}`；后续 project.read 复用同一缓存。传 codex 时只回读模型源，传 antigravity 或省略渠道时可主动采样一次，两种额度组及其各自时窗均保留。

经理页核对原分工时，用 assignment.task_id 找到任务，按 execution.employee_id 等于 assignment.employee_id 筛选该员工自己的记录。已换人时旧运行、旧领取和旧产物跟随原员工保留。执行总览可独立使用同一任务的最新执行展示继任者。

## 渠道额度状态

首页、机器用量和设置调用 `quota.machine.read`，可省略 `data` 或传 `{}`。`tools` 固定包含 `codex`、`claude`、`antigravity`，每项返回 `channel_id`、`detected`、`detection`、`settings`、`readings` 和 `channel_sample_state`。`detection` 为 `cli`、`credential_file` 或 `none`。文件检测涵盖 Codex 的 `auth.json`、Claude 的配置目录以及 Antigravity CLI 的配置目录，只检查存在性。可执行文件优先。检测和状态读取无需启动 CLI、读取钥匙串或访问网络。未检测到的工具返回 `detected=false`，读数和状态均为空，可在界面省略。已检测但未成功采样的工具返回空读数，数值继续显示未知。查看 [额度桥接 Schema](mvp-quota.schema.json) 和 [机器额度示例](testdata/mvp-monitor/quota-machine.response.json)。

项目和员工视图调用 `quota.status.read`，传 `project_id` 和物理 `channel_id`。项目物理 ID 可从员工目录的 `channel_key` 取得。MVP 项目内置渠道使用 `<project_id>:codex` 或 `<project_id>:antigravity`。该操作只读已保存的项目额度，可省略 `request_id`。

`quota.refresh`、`quota.settings.update` 和 `quota.history.read` 均接受同样的项目参数，或只传机器工具的公共 `channel_id` 并省略 `project_id`。刷新和设置操作返回与 `quota.status.read` 相同的额度状态形状，渠道 ID 与调用范围一致。设置只写本机并回读状态。后台对已检测工具按默认 15 分钟间隔采集。相同默认 OS 账户的项目渠道与机器工具共用一次采集、30 秒手动刷新下限、退避和 403 自动禁用状态。项目偏好独立保存，关闭项目开关会停止向该项目写入主动订阅读数。机器开关控制共享采集，明确开启项目订阅读取也可解除该账户的 `tos_blocked`。未检测的工具跳过主动采集，既有项目读数和两种范围的历史继续可读。

响应的 `settings` 包含 `web_read_enabled` 和 `disabled_reason`。`web_read_enabled` 沿用原字段名，默认开启，表示该范围是否允许主动订阅读取。Codex 控制网页接口，Claude 控制网页接口和过期时的原生缓存回落，Antigravity 控制 `agy --print /usage --output-format json`。关闭后仍可查看历史和被动读数，Codex 仍可使用 app-server。403 明确表示厂商封禁时，网页读取自动关闭，`disabled_reason` 为 `tos_blocked`，用户可用 `quota.settings.update` 重新开启。

每条 `readings` 有剩余比例、采样时间、窗口、来源和可空的重置时间，已核验账号以 `account_ref` 哈希表示。来源包括 `web`、`app-server`、`rollout`、`agy-usage`、`stream-json` 和 `claude-usage`。`claude-usage` 的采样时间来自当前登录账号的 Claude Code 缓存。Claude 的超额用量已启用且供应商报告使用比例时，可另外产生 `extra_usage` 窗口。Antigravity 的独立窗口为 `agy_gemini_five_hour`、`agy_gemini_weekly`、`agy_gemini_argon_weekly`、`agy_third_party_five_hour`、`agy_third_party_weekly`。旧版 Antigravity 窗口仍可在历史中查询。Codex 的窗口按时长识别，300 分钟为 `five_hour`，10080 分钟为 `seven_day`，其余为 `other` 并标注分钟数。命名额度组独立保存。Rollout 只接受相同渠道、窗口和账号下时间更新的样本，身份缺失时留空。

`channel_sample_state` 每个来源返回最近一次尝试、最近成功时间与事件 ID，以及最近错误。失败仅记录状态，已有采样可继续显示。错误码为 `auth_expired`、`request_failed`、`parse_failed`、`not_signed_in`、`keychain_denied`、`credential_incomplete`、`cli_missing`、`rate_limited`、`tos_blocked` 或 `disabled`。Claude 的 Keychain 读取被拒绝时，可同时返回凭据文件采集到的读数。Claude 过期但可由 CLI 刷新时可返回 `credential_incomplete`，失效登录返回 `auth_expired`。Antigravity 网关启用时记 `not_signed_in`，CLI 未安装时记 `cli_missing`，Keychain 条目不可用时记 `auth_expired`。额度状态用于展示。查看 [Codex 额度状态示例](testdata/mvp-monitor/quota-status.response.json) 和 [Antigravity 上次成功读数与最近失败示例](testdata/mvp-monitor/quota-status.antigravity.response.json)。

`quota.history.read` 只读本地额度历史，可省略 `request_id`。`from` 和 `to` 为带时区偏移的 RFC 3339 时间，包含起点、排除终点，起点须早于终点，区间最长为 31 天。近 90 天返回原始读数，更早的数据读取按小时保留的最低和最后读数。每条读数包含 `channel_id`、`source`、`window`、`label`、`remaining_fraction`、`sampled_at` 和可空的 `reset_time`，按 `sampled_at` 再按 `window` 升序排列。无读数时返回 `[]`，参数无效返回 `invalid_request`，项目或对应渠道不存在时返回 `not_found`。查看 [项目额度历史](testdata/mvp-monitor/quota-history.response.json) 和 [机器额度历史](testdata/mvp-monitor/quota-history.machine.response.json) 示例。

## 项目空间、资料与全局记忆（schema v19）

写操作使用 `request_id`。同一请求重放返回原回执。资料、任务和执行都按主键定位，重名不会合并。项目归档后仍可读取历史。所有版本号均为正整数，引用集初始版本为 0。

| 操作 | data 字段 | 返回与用途 |
|---|---|---|
| `material.create` | `project_id, title`，正文输入二选一 `markdown` 或 `relative_path`，可带 `source, source_task_id` | 返回 `material_id, revision, archived`。支持在项目内先登记，再由任务引用。 |
| `material.revise` | 创建字段以及 `material_id, expected_revision` | 写新版本。当前版本与预期不符返回 `conflict`。 |
| `material.archive` | `project_id, material_id, expected_revision, archived` | 归档或恢复形成新修订，已有引用可回读。 |
| `material.list` / `material.read` | 列表用 `project_id, include_archived?`。详情用 `project_id, material_id, revision?` | 列表返回 `materials` 摘要；详情返回指定版原文、摘要、来源、该版及当前修订与归档状态。省略修订号时读取当前版本。 |
| `task.materials.set` | `project_id, task_id, expected_revision, references: [{material_id, revision}]` | 原子替换任务引用集，返回其 `revision`。空数组清除，新版本仅影响以后派发。 |
| `task.materials.read` | `project_id, task_id, execution_id?` | 返回引用集版本及 `references`，含每份资料固定的修订、正文与当前版本。提供执行主键时读取那次派发冻结的输入，`project_memory` 同时返回执行当时选用的全局记忆。 |
| `material.references` | `project_id, material_id, revision?, limit?, offset?` | `references` 中 `kind=current` 表示任务当前引用，`kind=execution` 表示某次已登记派发的输入。 |
| `project.sources.list` | `project_id, limit?, offset?` | 返回 `sources`。四类来源为任务书 `case_brief`、分工快照 `assignment_source`、工作交付 `work_artifact`、当前项目资料 `project_material`。列表不含正文。 |
| `project.source.read` | 原项目的 `project_id` 及列表返回的 `source_id, version` | 对任务书、分工快照和项目资料返回 `markdown`；正式交付返回 `artifact_read` 的四个主键，由 `artifact.read` 校验并读取原文。 |

`relative_path` 使用已登记工作目录内可选的相对 Markdown 路径。导入保存当时的正文；外部文件改动不会改写已有版本。单份 UTF-8 正文上限 24 KiB，任务可固定最多 8 份、合计 64 KiB。标题和出处分别最多 256、1024 个 Unicode 码点。`source_task_id` 可用于登记整理自本项目任务的经验，修订时省略沿用、传空串移除。分页默认 50、最多 100 条；若返回非空 `next_offset`，用它继续读取。`source_id` 是不透明定位符，`version` 使用列表返回的原值。

### 用户确认发布与项目选用

| 操作 | data 字段 | 效果 |
|---|---|---|
| `memory.publish` | `project_id, material_id, revision, digest` | 本机用户确认后，将审阅的项目资料版本发布到全局目录。正文、标题及摘要取自该不可变版本。发布后的 `memory_id` 对同一来源资料稳定，`revision` 等于来源修订号。 |
| `memory.list` / `memory.read` | 列表用 `limit?, offset?`；详情用 `memory_id, revision` | 可选用版本的分页摘要和指定版本的公开正文。只发布选定内容，来源项目的其他资料和任务记录不会随之公开。 |
| `project.memory.set` | `project_id, memory_id, expected_revision, revision` | 该项目选择一份已发布的具体版本。`expected_revision` 为该项目原选择，未选择时填 0；新 `revision=0` 表示取消选用。发布更新版本后项目可自行升级。 |
| `project.memory.list` | `project_id` | 返回本项目选用的版本及生效状态。每个项目最多 8 份，正文合计 64 KiB。 |
| `memory.withdraw` | `memory_id, revision, digest` | 本机用户确认后撤回指定版本。公共目录和公开正文接口停止提供该版本，项目保留已撤回的引用状态，后续派发不再传入正文。撤回前已派发的执行保留原快照。 |

普通执行端直接调用发布或撤回返回 `confirmation_required`。桌面宿主处理用户确认，取消返回 `cancelled`；成功回执可幂等重放。资料归档和全局撤回分别生效，以便项目整理自己的资料时保留其他项目已明确选用的规则。
