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

Git 工作树通过 Git 的工作树注册表解析到主工作树的 `.crew/`，多个工作树或子目录归一到同一个项目。普通目录项目使用其实际目录。日常和专题使用独立、受管的本机目录。新版拥有 `.crew/crew-v1/`，含 `identity.json`、`shared/` 和 `local/`。启用上传许可仅改变正常 Git 操作的资格。新命名空间自身默认被 Git 忽略，已有同名目录及其中旧文件保留。创建中断后，只有格式和项目 ID 均匹配的已准备命名空间才可被继续引用。旧版数据清理和向远端传送共享材料另行执行。

在 runtime 目录运行 `go test -race ./domain`。测试使用临时机库、合同首启与交回样例、中文空格路径、真实关联工作树、独立连接、跨重开和竞争写入。

## 固定目标与 Loop

`goal.record` 将用户原文及约束按修订写入项目 `.crew/crew-v1/shared/`；源自员工的摘要留在工作视图。不可变决定、周期反馈、证据和交付签收按项目及内容摘要保存。SQLite 提交后发布其版本引用。读取文件时重新核验内容摘要和资料根身份，`WorkContext(ctx, projectID, taskID)` 从这些材料及当前进度重建上下文。

`task.plan` 登记计划，`execution.dispatch` 只预留唯一执行和员工占位。运行端通过 `ExecutionIntent` 读取快照，以 `ClaimExecution` 获得首次或重放结果；只有 `Fresh=true` 的调用可以进入 `WithExecutionAdmission`。启动尝试先落盘，再在最新资格下执行回调。若此前已尝试启动，按原运行标识核对现场。真实启动通过 `BindSession` 关联，结束及交付由 `RecordExecutionState`、`RegisterArtifact`、`RecordStep` 登记。产物按项目/执行/产物 ID 查询。任务收尾需要所有计划步骤和版本化验收成功，整目标另用 `goal.accept` 对当前每条标准签收。

`loop.record` 用上一修订号作条件更新，保留旧周期与证据。完成当前周期可等待下一触发或在有新事实时继续；暂停和停止分别控制后续开工。已停止使命终结。同源的同一版本观察，即使改名也不能唤醒等待中的使命。测试使用独立临时项目和虚构的玩家观察。

`employee.configure` 保留初始员工快照。职责或目标变更进入持久待投递队列。已连接的独立执行端在事件到达或观察循环中调用 `DeliverPendingUpdates(ctx, projectID, executionID, sessionID, epoch, send)`，窗口关闭后仍能消费。回调收到稳定投递 ID 和实际内容，成功只记录已投递。上游确认后调用 `RecordUpdateReceipt(ctx, kind, fact)`。原生能力未知或人工持有期间保留待生效；模型、渠道和 CLI 变更仅在下一执行交接时使用。
