# Crew Mac MVP 前端桥契约 v1

使用 `window.go.main.Desktop.PickProjectDirectory(): Promise<string>` 和 `window.go.main.Desktop.CallMVP(request: string): Promise<string>`。前者复用系统目录选择框，取消返回 `""`。后者是薄桥，沿用 Go domain/projectrun 持久化、执行和产物，前端无需构造旧三层组织或旧 `crew.v1` 信封。无需调用 `ReadSetupDraft`、`ScanApplications` 或验证接口解锁保存。Go 方法已接入，验收结果请看交付回执。

`request = JSON.stringify({op, request_id, data})`。读请求可省略 `request_id`。每次用户写操作提供字符串 UUID（如 `crypto.randomUUID()`）；同一操作在通信异常后重发时保留原 ID 及相同 `data`，修改内容后生成新 ID。Wails Promise rejection 表示桥接或系统错误，建议回读确认写入状态。ID 使用后端返回的字符串。

| `op` | `data` | 成功 `data` |
|---|---|---|
| `workspace.read` | `{include_archived?}` | `{projects: Project[]}`，默认只列出未归档项目，空工作区返回 `{"projects":[]}` |
| `workspace.employees.read` | `{enabled?, query?, project_id?, channel_id?, position_id?, group?, models?, limit?, page_cursor?}` | `EmployeePage`，按项目 ID、员工 ID 升序 |
| `project.create` | `{name, directory}`，必须为可访问的绝对目录，支持中文及空格 | `{project_id}` |
| `project.update` | `{project_id, name?, directory?}`，至少提供一项更改 | `{project_id}` |
| `project.archive` | `{project_id, archived}`，`true` 归档，`false` 恢复 | `{project_id, archived}` |
| `project.read` | `{project_id, include_archived?}` | `{project, channels: Channel[], positions: Position[], employees: Employee[], tasks: Task[], cases: Case[]}`，默认不列出归档岗位，空数组返回 `[]` |
| `position.create` | `{project_id, name, prompt?, default_group?}` | `{position_id}` |
| `position.update` | `{project_id, position_id, name?, prompt?, default_group?}`，至少提供一项更改 | `{position_id}` |
| `position.archive` | `{project_id, position_id, archived}`，`true` 归档，`false` 恢复 | `{position_id, archived}` |
| `employee.save` | `{project_id, employee_id?, position_id, group, name, channel_id, model?, effort?, instructions?, enabled?}`。新建省略 `employee_id`，更新传完整配置，可变更岗位和分组，`enabled` 默认 `true` | `{employee_id}` |
| `channel.enable` | `{project_id, channel_id, enabled}` | `{channel_id}` |
| `channel.models` | `{channel_id, refresh?}`，使用公开渠道 ID | `ChannelModelCatalog`，供员工编辑器显示模型候选 |
| `task.create` | `{project_id, title, objective, acceptance: string[]}`，至少一条非空验收条件 | `{task_id}` |
| `task.dispatch` | `{project_id, task_id, employee_id}`；用于首次派发及同任务接续，绑定所选员工及当前独立配置 | `{execution_id}`，表示已记录派发请求；显示真实启动或交付须等待 `project.read` |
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
type EmployeeGroup = 'management' | 'execution';
type Position = { id: string; name: string; prompt: string; default_group: EmployeeGroup; archived?: true };
type Employee = { id: string; position_id: string; group: EmployeeGroup; name: string; channel_id: string; model: string; effort: string; instructions: string; enabled: boolean };
type Artifact = { id: string; version: string };
type Claim = { state: 'pending' | 'claimed' | 'failed'; case_id: string; task_id: string; employee_id: string;
  plan_version: number; context_digest: string;
  evidence?: {kind: 'structured_ack'; session_id: string; artifact_id: string; version: string; at: string} };
type ExecutionReview = { outcome: 'accepted' | 'returned'; note: string; execution_id: string };
type Execution = { id: string; employee_id: string; channel_id: string; state: string; session_id?: string;
  model?: string; effort?: string; artifact?: Artifact; error?: string; claim?: Claim; review?: ExecutionReview };
type Task = { id: string; title: string; objective: string; acceptance: string[]; state: string; executions: Execution[]; case_id?: string; case_title?: string; case_version?: number; review?: ExecutionReview };
```

`session_id` 为该执行的实际原生会话标识。`artifact` 仅来自已注册的实际产物。`executions` 按创建时间排序，接续生成新执行并保留原 `task_id`、目标、验收要求、既有交付和退回记录；切员工或渠道可产生新的 `session_id`。

### 项目、岗位和员工

- 保存名称时去掉首尾空白，结果须非空。项目名称在 MVP 项目间唯一，岗位名称在项目内唯一，归档记录仍保留其名称。启用员工的新建、改名和恢复检查项目内的启用员工名称。名称按大小写精确匹配，无单独的长度上限。已有重名记录可保留原名称。
- 团队只有管理组 `management` 和执行组 `execution`。每次 `employee.save` 都须显式提交 `group` 并选择同项目岗位。缺少 `group` 返回 `invalid_request`「请选择所属分组。」其他值返回「所属分组只能是 管理组 或 执行组。」
- 岗位是项目内的标签。新建岗位时，`default_group` 缺省为 `execution`。客户端可用它预填员工分组。更新建议分组只影响后续预填。传入其他值（包括 `null`）返回 `invalid_request`「默认分组只能是 管理组 或 执行组。」
- `prompt` 是岗位提示词，默认空字符串，保存时去首尾空白，结果最多 8000 个 Unicode 码点。员工 `instructions` 保存自己的专属工作说明。派工时先取岗位提示词，两个字段都有内容时以空行连接，只有一项时直接使用该项。
- `position.update` 仅更新请求提供的字段，设置 `prompt:""` 可清空岗位提示词。员工启用或执行进行中均可更新。提示词从下一次派工起使用，已派工的执行沿用派工时的快照。归档和恢复保留岗位配置。
- SQLite v15 原地迁移 v14，旧岗位 `coordination` 映射为 `management`，`execution` 保持原值。迁移时用该映射回填岗位的建议分组和员工分组，岗位提示词初始化为空。工作区总控岗位在团队范围之外。
- 项目目录可为普通目录或 Git 工作树。后端保存解析符号链接后的可访问绝对目录，并拒绝重复目录。实际更换目录时，项目须无进行中或等待对账的执行。新执行与旧任务重试使用当前目录，既有执行保留各自登记的目录。
- 项目归档同样要求没有进行中或等待对账的执行。通过 `workspace.read {include_archived:true}` 查找待恢复项目，通过项目 ID 可继续读取详情和历史。归档项目恢复后可再启动任务和经理执行。岗位剩余启用员工时，归档失败并返回人数。移岗或停用后可归档，通过 `project.read {project_id,include_archived:true}` 找回岗位。读响应只在归档对象上附 `archived:true`。员工及执行历史仍保留其原有归属。
- 新项目默认启用本机订阅渠道 `codex` 和 `antigravity`，岗位和员工由用户创建。员工只能使用所属项目中的岗位和订阅渠道。传 `enabled:false` 停用员工，若该员工仍有进行中或等待对账的执行则报冲突。停用时可以保留员工已绑定的停用渠道，已停用员工也可以保留其已归档的岗位。恢复员工前须确保渠道与岗位可用。`project.read.employees` 仍返回停用员工和他们的 `position_id`，可结合归档岗位视图显示。全局员工目录沿用原筛选语义。
- 员工保存保留 `model`、`effort` 字符串。去掉首尾空白后以 `-` 开头的值无效，空串或省略使用渠道默认值。保存无需验证候选、登录或运行 CLI。派发时才检查员工、渠道、CLI 和目录。
- 写入成功后保存同事务回执。相同操作和数据用相同 `request_id` 重试时返回原成功回执。相同 ID 搭配不同操作或数据返回 `conflict`。失败写入回滚，修正数据后使用新请求 ID。

编辑器可用 `channel.models` 读取所选渠道的候选及其已知强度，保留模型和强度的自由输入。`channel.inspect {project_id,channel_id,model}` 仍可查询已配置模型的说明。旧桥的 `ClaudeModelCandidates` 和验证渠道所得候选适用于旧渠道设置流程。`ScanApplications` 提供本机安装检测。

组织操作的错误码为 `invalid_request`（参数或名称无效）、`not_found`（记录不存在或不属于指定项目）、`conflict`（重名、目录占用、归档限制、执行未结清或请求号冲突）、`directory_unavailable`（工作目录无效或不可访问）、`channel_disabled`（订阅渠道停用）。组织请求和响应样例见 [MVP 组织示例](examples/mvp-organization.json)，由 [MVP 组织 schema](mvp-organization.schema.json) 校验。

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

## 跨项目员工目录

`workspace.employees.read` 在同一个 SQLite 只读事务中查询所有 MVP 项目的员工，可省略 `request_id`。员工以 `id` 标识，同名员工分别返回。工作区控制岗位没有 MVP 项目归属，其员工不进入目录。员工行的 `enabled` 只反映该员工的启用状态，停用渠道不会改变员工的启用状态。`channel_id` 是项目快照中的渠道标识，`channel_key` 是员工绑定的实际渠道记录 ID。

所有筛选条件均可省略。`enabled` 默认 `true`，传 `false` 只查停用员工，传 `null` 查询全部员工。`query` 是姓名子串，去首尾空白后做不区分大小写的匹配。`project_id`、`channel_id`、`position_id` 按 ID 精确匹配，`group` 对员工所属分组精确匹配，只接受 `management` 或 `execution`。所有已提供的筛选条件取交集。`models` 是 `(string | null)[]`，数组内取并集，`null` 匹配未知模型，省略数组表示不限模型，空数组匹配零行。

```ts
type EmployeePage = {
  generated_at: string;
  revision: string;
  total: number;
  employees: Array<{
    id: string; name: string; enabled: boolean;
    project_id: string; project_name: string;
    channel_id: string; channel_key: string; channel_name: string;
    position_id: string; position_name: string; group: EmployeeGroup;
    model: string | null;
    quota: {status: 'unknown'};
    activity_state: null; last_activity_at: null;
  }>;
  next_page_cursor: string | null;
};
```

`generated_at` 为 UTC 的 RFC 3339 时间。`group` 取员工自己的所属分组。岗位 ID 和名称取自员工当前绑定的岗位，含已归档岗位。空配置模型返回 `null`。当前员工额度统一返回 `{"status":"unknown"}`，活动状态和最后活动时间均返回 `null`。

`limit` 为 1 至 200 的整数，默认 100。先筛选，再按 `project_id` 和员工 `id` 升序分页。`total` 为筛选后的总数，无匹配时 `employees` 为 `[]`。`revision` 是完整目录内容的稳定摘要，不含生成时间。续页保留相同筛选并原样回传 `next_page_cursor`，其值为 `null` 时已读完。目录变化、游标无效或与当前筛选不符时返回 `cursor_invalid`，客户端从首页重新读取。宿主重启后也从首页读取。

参数无效返回 `invalid_request`，指定的项目未登记时返回 `not_found`。Go 测试生成的请求、成功响应和错误样例位于 [`testdata/mvp-monitor`](testdata/mvp-monitor/)。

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
| `case.create` | `{project_id, title, manager_id, employee_ids, brief: {name, markdown}}`；允许先留空并保存任务书；执行员工身份唯一，经理可来自任意自建岗位并与执行员工分开 | `{case_id}`，保存原始任务书并停在讨论状态 |
| `case.roster` | `{project_id, case_id, employee_ids}`；在讨论状态下补选或修改执行员工 | `{case_id}` |
| `case.read` | `{project_id, case_id}` | `Case`，窗口重开及讨论期间轮询 |
| `case.message` | `{project_id, case_id, text, action:"discuss" | "dispatch"}`。第一轮可传空 `text`，经理读取已保存任务书。显式请求结束讨论时使用 `"dispatch"`；普通消息使用 `"discuss"` | `{case_id, execution_id}`；执行由指定经理的实际配置启动 |
| `case.dispatch` | `{project_id, case_id, version}`。派发当前经理方案；相同方案版本、员工组合唯一，重复提交复用原执行，未入队的分工可修复配置后另发请求 | `{case_id, assignments: [{employee_id, task_id, execution_id?, error?:{code,message}}]}` |

`project.read` 增加 `cases: {id,title,state}[]`，普通项目返回空数组。讨论期间的信息及已经派发的上下文通过 `case.read` 回读。

```ts
type Case = {
  id: string; title: string; manager_id: string; employee_ids: string[];
  brief: {name: string; markdown: string};
  state: 'discussing' | 'manager_running' | 'ready_to_dispatch' | 'dispatched';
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

一位执行员工也可沟通并派发。尚未选执行员工时任务书仍可保存和回读，发起经理沟通返回 employee_unavailable。补选用 case.roster。经理方案的首次派单走 case.dispatch；已开始过的分工可通过固定目标重新指派。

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
