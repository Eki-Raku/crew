# 本机控制库

`crew.local/runtime/domain` 提供本机唯一的渠道、组织、项目、设置及会话属主控制库。桌面与独立执行端须传入同一机器目录。每个进程独立调用 `Open(machineDir)` 或 `OpenWithVerifier(machineDir, verify)`，退出时调用 `Close()`。控制库在该目录下的 `crew-v1/control.sqlite3`，已有的新版首次使用数据随格式升级保留。

桌面桥通过 `Store.Call(ctx, json.RawMessage) (json.RawMessage, error)` 发送协议对象。操作拒绝使用协议错误，磁盘、数据库故障及调用方取消通过 Go error 返回。本阶段支持首用的四个创建操作、三种工作区/项目/事件查询、设置修改、渠道启停、员工归档、主动接管和交回。已提交的同键同参写操作即使在渠道不可用或属主再次改变之后，仍原样返回首次响应。[公共消息及示例](../../contracts/README.md)

`ChannelVerifier` 在 SQLite 写事务外核实渠道使用的原生身份、已验证模型目录与实际程序版本。点击连接或重新验证时，适配器返回 `ChannelProbeResult.Route`，其中含 `ProviderScope`、`ExecutablePath`、`ExecutableVersion` 和小写十六进制 SHA-256 `Fingerprint`。库自行打开程序核对指纹后，才保存机器本地版本。身份引用不含凭据。模型目录未知时可以显示已连接，总控与招聘仍需从已核实的模型中选择。

现有渠道显式调用 `channel.reverify`，传 `channel_id` 和从工作区读到的 `expected_revision`。工作区渠道返回 `binding_revision` 和 `binding_status`。旧记录缺少程序证明时，修订为 0，状态为 `needs_verification`。程序被替换或移走时，保留原修订并同样提示重验。成功重验会递增渠道修订，保留既有员工身份与配置。独立端调用 `Store.ChannelBinding(ctx, channelID) (ChannelBinding, error)` 读取并核对当前绑定，每次派发从 `DispatchIntent.Binding` 和 `ChannelRevision` 获取已预留的准确版本。运行中的执行继续使用原版本，尚未启动的过期预留需要对账。历史事件、已提交回执及运行快照按原格式读取。

## 执行端的 Go 入口

| 方法 | 调用时机 |
| --- | --- |
| `WithDispatchAdmission(ctx, projectID, employeeID, channelID, start func() error) error` | 每次逻辑启动、排队任务或后续交付步骤实际开工前，在同一 SQLite 写锁下检查所属项目、固定渠道、启停和归档，再执行一次启动回调。 |
| `BindSession(ctx, binding SessionBinding) error` | 在取得真实原生执行和会话身份后持久绑定。使用 `ProjectID, ExecutionID, EmployeeID, SessionID, RunnerID, Harness, ProviderScope, NativeID, UpstreamRef`。同一运行重连沿用相同身份。若继续使用原生会话承载新执行，独立端须确认上一执行已结束，带上 `PreviousExecutionID`；仅自动属主可以更换绑定。 |
| `SessionOwner(ctx, projectID, sessionID) (Ownership, error)` | 读取 `ExecutionID, Owner, Epoch, PendingRequestID` 等持久现场。 |
| `WithAutomaticInput(ctx, projectID, executionID, sessionID, epoch, send func() error) error` | 在真正写入原生输入时核对当前执行、会话、自动属主及代数。接管与写入按事务串行。归档和渠道停用仍允许已开始的执行收尾。 |
| `RecordHandback(ctx, fact Fact) error` | 独立端收到用户交回意图，核对现场后提交 `#/$defs/Recovery`。库在一个事务里比对请求 ID、项目、执行、会话、代数、当前属主及证据。匹配的已核实结论恢复自动输入并产生新的代数，未决回执保留对账状态。 |
| `RecordObservation(ctx, fact Fact) error` | 保存 `#/$defs/Observation` 及其项目事件。针对此执行提交当前完整的观察状态与仍可见的全部空窗。开窗的终点可为 null，闭合区间必须按时间正序。 |
| `WithGitPolicy(ctx, apply func(allowUpload bool) error) error` | 在实际提交/推送边界读取并锁定机器设置，回调核对待提交或待推送的实际内容并执行项目操作。 |

`Fact` 带 `ProjectID, EventID, SourceKind, SourceRef, OccurredAt, Data`。发送方在重试时保留相同事件 ID、原始时间与载荷。发生时间未知传 nil，来源需可回查。事件、观察视图和属主变化原子提交，消费端按项目序号补取。上述方法是独立端或观察器的 Go 入口，桌面消息无法自报已取得原生身份或已完成交回对账。

启动、输入和 Git 回调只执行对应的实际副作用，期间不能嵌套调用 Store。独立端在回调以外持久保存任务交付计划和副作用身份；提交结果未明时先核对既有副作用。项目只收到原生绑定时保存真实会话和启动事件，任务/目标/证据详情由各自的领域命令落盘。项目尚未接入这些命令时相应集合为空。

## 项目资料归属

Git 工作树通过 Git 的工作树注册表解析到主工作树的 `.crew/`，多个工作树或子目录归一到同一个项目。普通目录项目使用其实际目录。日常和专题使用独立、受管的本机目录。新版拥有 `.crew/crew-v1/`，含 `identity.json`、`shared/` 和 `local/`。创建时核对目录归属，重试时核对格式和项目 ID。

上传许可默认关闭。通过 `settings.update` 开启后，主资料根中的 Git 忽略规则逐个放行已登记的共享文档。此时正常的 `git add` 可以选择这些文档；提交与推送仍由项目实际操作触发。重新关闭会恢复对新资料的忽略，保留所有本地文档、已有 Git 历史及用户的索引。Git 会继续显示已跟踪文件的改动。

独立端在受管 Git 操作前使用 `WithProjectGitPolicy(ctx, projectID, apply)`。回调在设置写锁下收到当前许可和已登记共享文档的「仓库相对路径 → 文件原始字节的 SHA-256」映射。执行端用实际待提交或待传播的变更核对路径与内容。关闭时映射为空。文件系统离线导致忽略规则暂时无法写入时，设置已入库，受管操作仍可读取当前许可。重新打开控制库或重放原操作可重试未完成的规则更新。

在 runtime 目录运行 `go test -race ./domain`。测试使用临时机库、合同首启与交回样例、中文空格路径、真实关联工作树、独立连接、跨重开和竞争写入。

## 固定目标与 Loop

`goal.record` 将用户原文及约束按修订写入项目 `.crew/crew-v1/shared/`；源自员工的摘要留在工作视图。不可变决定、周期反馈、证据和交付签收按项目及内容摘要保存。SQLite 提交后发布其版本引用。读取文件时重新核验内容摘要和资料根身份，`WorkContext(ctx, projectID, taskID)` 从这些材料及当前进度重建上下文。

`task.plan` 登记计划，`execution.dispatch` 只预留唯一执行和员工占位。运行端通过 `ExecutionIntent` 读取快照，以 `ClaimExecution` 获得首次或重放结果；只有 `Fresh=true` 的调用可以进入 `WithExecutionAdmission`。启动尝试先落盘，再在最新资格下执行回调。若此前已尝试启动，按原运行标识核对现场。真实启动通过 `BindSession` 关联，结束及交付由 `RecordExecutionState`、`RegisterArtifact`、`RecordStep` 登记。产物按项目/执行/产物 ID 查询。任务收尾需要所有计划步骤和版本化验收成功，整目标另用 `goal.accept` 对当前每条标准签收。

`loop.record` 用上一修订号作条件更新，保留旧周期与证据。完成当前周期可等待下一触发或在有新事实时继续；暂停和停止分别控制后续开工。已停止使命终结。同源的同一版本观察，即使改名也不能唤醒等待中的使命。测试使用独立临时项目和虚构的玩家观察。

独立执行端确定实际启动方式后，调用 `ClaimExecutionWithDutyMode(ctx, projectID, executionID, runnerID, mode)` 认领执行。现有的 Codex `exec`、Antigravity `--print` 和 Claude `--print` 传 `DutyPromptAtLaunch`。有运行中输入通道的启动方式传 `DutyPromptLive`。原入口 `ClaimExecution` 对应 `DutyPromptUnknown`。首次成功认领在同一事务中固定模式。

`employee.configure` 保存新职责并保留执行的初始快照。`project.read.execution_updates[].data` 用 `execution_id`、`field=duty_prompt`、`revision` 和 `value` 定位此次修改。只在启动时接收职责的执行记为 `next_execution`，下次新执行读取最新配置。能力未知或支持运行中输入的执行记为 `pending`。旧数据库中的职责更新保留原状态。

独立执行端有可用的输入通道时，调用 `DeliverPendingUpdates(ctx, projectID, executionID, sessionID, epoch, send)` 投递待处理的职责和目标变更。回调收到稳定的投递 ID 和实际内容。人工接管期间暂停自动投递。职责送出成功记为 `submitted`，收到与该版本相符的原生证据后通过 `RecordUpdateReceipt(ctx, kind, fact)` 确认为 `effective`。模型、渠道和 CLI 变更用于下一次执行。

支持运行中改职责的宿主在获知活动回合后，使用 `DeliverPendingUpdatesForTurn(ctx, projectID, executionID, sessionID, epoch, turnID, send)`。发送时要求上游核对目标回合，并将 `PendingUpdate.DeliveryID` 作为客户端消息 ID 传入。领域在 `config.sync` 的 `submitted` 事件保存 `native_delivery`，包括原生会话、回合、客户端消息 ID、Crew 会话和职责原文的 SHA-256。

宿主收到上游消息项后，用其实际返回的会话、回合、客户端消息 ID、消息项 ID 和观察到的职责原文摘要构造 `native_delivery`。调用 `RecordUpdateReceipt` 时使用原执行、字段和配置修订，`Fact.SourceKind` 为 `native`，`SourceRef` 为原生会话 ID。证据的来源同样指向该原生会话，`artifact.locator` 为消息项 ID，`artifact.version` 为所在回合 ID。领域核对已提交的投递记录和证据后登记 `effective`。没有可核对回合的投递保持待确认，历史回执可按原样读取及重放。

## 执行交接、额度和停止

同一任务的下一次执行遇到模型、CLI、渠道或渠道验证版本变化时，`execution.dispatch` 保留原员工和工作区，以 `previous_execution_id` 关联原执行。接手人从 `DispatchIntent.Handoff` 和启动指令取得目标、约束、旧会话、进度、版本化产物、证据和待办。通过 `execution.handoff` 保存的交接包可从 `project.read.handoffs` 回读。更换工作负责人时，原执行须已收尾，交接包须匹配该步骤最近一次执行。

独立宿主用 `Store.RecordResource(ctx, executionID, fact)` 登记原生资源观察。事实必须来自执行绑定的宿主或原生会话。调度只使用已确认的剩余额度或上游可用性标记。令牌、成本和估算值可作为使用记录。渠道验证器可以报告 `BillingSource` 和 `QuotaGroupID`，已确认的同组额度会影响所有绑定到该组的渠道。没有可用性证明时保留未知。

命名 Codex API 和中转渠道按单个模型记录可用窗口。宿主在 `resource.observed` 中传入原生回合报告的 `model`、`sampled_at` 和 `valid_until`，并将 `quota_group_id` 置为 null。领域层核对执行预留的模型和渠道修订。选择替补、预留和启动前均按该员工的模型读取最新观测。到达截止时间后状态即为未知，重复读取同一原生事实不会续期。只有具体模型有这项观测，渠道总览的额度保持未知。

额度耗尽后先记录资源事实，再用 `RecordExecutionState` 登记 `waiting_quota`。默认等待原渠道确认恢复。开启 `find_employee` 后，`PrepareQuotaHandoff(ctx, projectID, executionID, suitableEmployeeIDs)` 可记录适合接手的现有项目员工，返回空串时继续等待。自动匹配默认采用同岗位员工，协调者也可传入明确适合的其他项目内员工。订阅、中转、API 均需有已确认的可用额度，员工须空闲且渠道启用。

对于已经退出的限额进程，独立宿主重放持久化的 `source_exit_observed` 到 `ReserveQuotaContinuation(ctx, QuotaExitReceipt)`。传入项目、原执行、Crew 会话、原生会话、宿主 ID 和原退出时间。返回空串时等待。返回执行 ID 时，旧执行已结束，后继已在同一事务预留。宿主重开后用同一回执找回该 ID，并通过 `ClaimExecution`、`WithExecutionAdmission` 启动。程序已进入启动边界且结果未知时，核对原执行现场。人工持有会话或收到停止请求时，停止自动续行。

`execution.stop` 的项目和执行 ID 对应一次具体执行。界面收到操作回执后可显示已请求停止。独立宿主观察实际进程并报告 `stopped`、`exited` 或 `failed`，领域保留最终观察结果。

项目或专题可在协调岗位下设下一级协调岗位或执行岗位，岗位可有多名员工，每名员工归属唯一。带工作分支、目标分支或合并步骤的开发任务由执行岗位承担。项目协调者可规划、验收和承担协调任务。工作区员工记录同时提供持有任务数、排队数、当前执行、任务说明和最近确认的进度。

替补预留后、实际启动前改回等待时，宿主继续观察原渠道并重放原退出回执。原额度恢复且原员工可开工后，领域在一个事务中收回尚未启动的替补预留并建立原员工的新执行 ID。替补身份和回执保留在历史中，新执行的 `previous_execution_id` 指向替补，交接包指向最初的原生会话。重复唤醒返回当前后继。已进入启动边界的替补须由宿主核对现场，避免重复启动。若用户已明确停止执行，或仍持有原会话，自动恢复保持暂停。

## Git 项目交付约定

项目创建和招聘完成后，使用 `project.delivery.configure` 保存目标分支、审查员工和项目验收条件。写入时传 `expected_revision` 和下一版 `delivery.revision`。无配置时从 0 开始。审查人用真实项目员工 ID，`reviewer_id: null` 表示由开发员工自审。`project.read.project.git_delivery` 与 `workspace.read.projects[].git_delivery` 返回当前约定，项目事件保留历史修订。

提交 Git 变更时，`task.plan` 使用原有的 `workspace`、开发员工、验收条件与步骤，另传 `task.git_delivery` 中的 `project_revision`、`reviewer_id`、`acceptor_id` 和 `artifact_path`。多仓库项目用 `repository_root` 选择已登记的根目录。单根项目可省略该字段。尚无项目约定时修订为 0、自审，目标分支取自工作区。领域保存有效计划时并入项目验收条件，固定该任务的审查安排、验收员工和预期产物。独立宿主从 `project.read.tasks[]` 或 `ExecutionIntent.Task` 读取已保存的快照。项目配置的后续修订用于新计划。

工作区 ID、工作目录和仓库内的工作分支归属具体改动。同一改动的只读审查、验收和员工交接可沿用。独立改动争用相同分支或目录时，后提交方得到 `revision_conflict`。正常签收链经过开发、同一候选的验收和审查、合并、目标验证。工作与审查引用 `git:<工作分支>:<产物路径>`，合并记录目标原版本及目标产物，最终检查引用 `git:<目标分支>:<产物路径>`。目标和产物的真实提交版本由宿主核实后用既有步骤回执登记。
