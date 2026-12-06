# Crew 后端方案 B-1 · 首页监控与跨项目员工

**先交付任务事件历史。** 现有控制库已有执行失败的发生时间和来源。把这些事件按项目、任务和执行版本读给首页，第一片就能让现场已有的失败出现在正确日期。随后接入用量读模型、能提供真实读数的渠道，以及跨项目员工目录。下文的接口和迁移是实施规格，现状证据的路径均相对仓库根目录。


## PM 审阅意见（2026-12-05，派发前生效）

方案通过，以下调整优先于正文：

1. **派发顺序**：1 → 9 → 2 → 3 → 4 → 4b → 5 → 6 → 7 → 8 → 10（4b 见「第二批」）。跨项目员工目录（9）不依赖额度窗口：员工行的 quota 先返回 `{"status":"unknown"}`，5 完成后补投影。产品负责人明确要求员工按项目/渠道/角色分组、按名字/模型筛选，提前交付。
2. **分工**：每片的后端交付物 = Go 实现 + 测试 + `CallMVP` op + 宿主 golden JSON（放 `contracts/testdata/mvp-monitor/`，同一份 JSON 驱动前端 Vitest）。表中列出的 `desktop/frontend/src/shell/*` 接线由前端业务工程师按 golden JSON 完成，后端实施者不改前端文件。
3. **成功率**：`results` / `success_rate` 仅作复核字段保留，首页不展示（产品负责人已否决该指标）。
4. **禁止事项**：不提交到 master；CI 与单测不调用真实 CLI 或供应商；不引入任何种子/占位数值；未证实字段一律 null / unknown。
5. **每片验收**：`go test ./...`（runtime 与 desktop）、`python3 contracts/verify.py`、前端 `npm run typecheck && npm run test:ui && npm test && npm run build` 全绿；有界面变化的片由 PM 截图核对后再进入下一片。


## 产品负责人决定（2026-12-06，机器额度）

- 机器额度覆盖当前设备检测到的 Codex、Claude 和 Antigravity。通过可执行文件或本地配置存在性检测，后台按默认 15 分钟间隔读取，项目无需配置相应渠道。检测只检查文件系统，凭据检查发生在采集时。
- 同一默认 OS 账户每轮采集一次，共用手动刷新 30 秒下限、退避、403 自动禁用和钥匙串拒绝冷却。结果保存在机器渠道，同时写入匹配项目的额度历史。机器设置控制共享采集，项目开关控制项目读数的更新。
- SQLite v13 新增 `machine_quota_samples`、`machine_quota_hourly`、`machine_channel_sample_state` 和 `machine_collector_settings`。已有项目、事件和设置保留。机器和项目历史沿用近 90 天原始读数、旧数据按小时保留最低值和最后值的规则。
- 机器额度面板调用 `quota.machine.read`。机器曲线、手动刷新和设置分别调用 `quota.history.read`、`quota.refresh`、`quota.settings.update`，使用 `codex`、`claude` 或 `antigravity` 作为 `channel_id`，省略 `project_id`。机器界面可省略 `detected=false` 的工具。项目和员工视图继续读取各自的项目渠道。参见 [桥接契约](../contracts/mvp.md)。

## 产品负责人决定（2026-12-05，覆盖正文 §3、§9 的默认值）

1. **额度后台定时采集**，用于连续曲线。（读取方式见下方「第二批」，Claude 也纳入。）默认每 15 分钟一次，间隔可配置；手动刷新立即读并重置该渠道计时。约束：不得频繁调用 CLI（同渠道串行、全局错峰、失败指数退避上限 2 小时、执行占用 CLI 时顺延）；读失败不产生数值事实；测试一律用假时钟与假采集器，不调用真实 CLI。归属第 5 片（额度窗口持久化 + 后台采集器），依赖第 3、4 片；第 6 片把 Codex 额度接入同一调度器。
2. **token 不完整时**：首页只显示能确定日期的已采样用量，并注明缺失分项和未分日条数；不按天均摊、不按比例补齐。


## 调研结论与产品负责人决定（2026-12-05 第二批，覆盖正文 §3 与第 3–8 片；与上一节冲突时以本节为准）

依据：Antumi 0.22.4 / CC Switch 4.0.47 调研（只读），产品负责人三条答复。

### A. 额度读取（Claude 与 Antigravity 跟随 CC Switch）

| 渠道 | 请求（与 CC Switch 一致） | 凭据从哪读（按需、只读） | 解析 |
|---|---|---|---|
| Codex | `GET https://chatgpt.com/backend-api/wham/usage`，`Authorization: Bearer`，`ChatGPT-Account-Id` | `~/.codex/auth.json`，或 macOS Keychain service `Codex Auth` | `rate_limit.primary_window/secondary_window.{used_percent,limit_window_seconds,reset_at}` |
| Claude | `GET https://api.anthropic.com/api/oauth/usage`，Bearer、`anthropic-beta: oauth-2025-04-20`、`Accept: application/json`，15 秒 | macOS Keychain `Claude Code-credentials` 先查当前账户，再按服务名查，跳过仅 MCP 的条目，随后读 `$CLAUDE_CONFIG_DIR` 或默认目录的 `.credentials.json`，接受两种 Claude OAuth 键 | 五小时、每周、Fable、Opus、Sonnet 与其他窗口。模型周窗口可由 `limits[]` 覆盖，场景子窗口忽略。另解析 `extra_usage` |
| Antigravity | `agy --print /usage --output-format json`，30 秒，`source=agy-usage` | 默认使用当前官方登录。macOS 按需预检 Keychain `gemini/antigravity`，SSH、文件存储、ADC 或钥匙串关闭时跳过预检 | 只接受 SUCCESS 回执，识别 Gemini 五小时、每周、Argon 每周和 Claude/GPT 五小时、每周桶。未知桶忽略，比例限定在 0–1 |

实现参考 CC Switch 的 `subscription.rs`、`subscription_agy.rs`、`agy_config.rs` 和 `claude_account/usage.rs`，以脱敏夹具验证解析。

1. 令牌只在读数期间留在内存。User-Agent 为 `Crew/<版本>`，诊断只保存安全错误码。
2. Claude 仍会尝试直接查询标为过期的访问令牌。鉴权失败或确认为待刷新时，允许符合条件的默认账号通过 `claude -p /usage` 让 Claude Code 更新自己的登录和额度缓存。命令限时 45 秒，同账号至少间隔 10 分钟。只读与当前账号匹配且不超过 10 分 45 秒的缓存，保留原采样时间，来源为 `claude-usage`。
3. 后台额度采集按 PATH 和常见安装路径查找 Antigravity 可执行文件，跳过遗留包装器。独立额度探针仍支持登录 shell 查找。可通过 `CREW_AGY_CONFIG_DIR`（兼容 `ANTIGRAVITY_HOME`）设置覆盖根目录。检测到网关开启或未安装 CLI 时跳过额度命令。
4. 每个渠道的主动订阅读取默认开启，接口沿用 `web_read_enabled`。该字段分别控制 Codex 网页、Claude 网页及原生缓存回落、Antigravity CLI 读取。
5. Codex 的 app-server 和 rollout、Claude 的 stream-json 回执继续提供补充读数。被动读数只更新被点名的窗口，并且只接受更新的样本。
6. 后台默认每 15 分钟，采集间隔可配置。手动刷新有 30 秒下限，同渠道合并并发。瞬时错误进入来源状态并保留此前读数，重试指数退避（上限 2 小时）。403 明确封禁时自动关闭网页读取，钥匙串拒绝后冷却 6 小时。`CREW_QUOTA_KEYCHAIN=off` 关闭 Crew 的钥匙串读取和预检。
7. 验证使用脱敏 fixture、假 HTTP、假 Keychain runner、假命令和假时钟。

### B. 窗口与历史
- 按窗口时长分类（300 分钟 = 5 小时，10080 分钟 = 每周），不按 primary/secondary 位置；Pro 可能只有每周窗口。
- 既有 Codex 和 Claude 的已用 0% 占位重置时间存 null，Antigravity 来源保留 CLI 提供的有效重置时间。样本键含账号身份（已验证的账号 ID/邮箱的哈希，不存令牌）；重置时间变化、已用比例下降或换号时曲线断开。
- 保留：原始样本至少 90 天，更早的降采样为小时级（每小时保留最小剩余比例与最后一条）。
- `last_error_code` 枚举：`auth_expired / request_failed / parse_failed / not_signed_in / cli_missing / rate_limited / tos_blocked / disabled / keychain_denied / credential_incomplete`。

### C. token
- 首页 token 汇总**本机所有已采样用量**，包括扫描到的 Claude、Codex 和 Antigravity 会话以及去重后的 Crew 执行回执。可验证归属的请求标为 `crew`，保留项目、员工及可唯一确定的执行身份。其余请求标为 `non_crew`，按公开渠道进入全机汇总。
- 只显示可归日的已采样用量，注明缺失分项和未分日条数（如「N 个会话只有累计用量，未计入每日趋势」）。
- 存四项：`fresh_input`、`cache_read`、`cache_write`、`output`，附 `input_semantics`（Codex = `includes_cache`，原始 input 含缓存读，入库前拆出；Claude / Antigravity = `excludes_cache`）与 `output_includes_reasoning`。
- Antigravity **有** token 来源：`~/.gemini/antigravity*/brain/<会话>/.system_generated/logs/transcript_full.jsonl` 中 `PLANNER_RESPONSE/DONE` 行的 `input_tokens/output_tokens/cache_read_tokens/cache_write_tokens?/model/created_at/step_index`；模型为编排器别名时留 unknown；`CANCELED/ERROR` 不计。
- 去重键：Claude `message.id`(+`requestId`)；Codex 计数器签名 + 会话 + 时间；Antigravity `会话:step_index`。Codex 分叉/续接（`forked_from_id`、`spawned_from`）须校验，避免重复计父线程。同一轮执行回执与日志只取一种。

### E. 用量统计粒度（产品负责人 2026-12-05：借鉴 CC Switch 用量统计页）
- 首页 token 卡与新增「用量」页采用 CC Switch 的指标口径：真实消耗 = 新增输入 + 输出 + 缓存写入 + 缓存命中；缓存命中率 = 缓存命中 /（新增输入 + 缓存写入 + 缓存命中），由求和重新计算，不对比率求平均；请求数 = 去重后可归时的请求记录条数。费用列暂缓。
- 第 4 片存储粒度改为**单条请求记录**（Claude `message.id`(+`requestId`)、Codex 每次 `token_count` 增量、Antigravity `会话:step_index`），字段：发生时间（UTC + 来源偏移）、渠道、模型（未知为 null）、原生会话、`crew` / `non_crew` 标记及可验证的 Crew 归属、四项 token（null = 未报告）、`input_semantics`、`output_includes_reasoning`、`estimated`、来源。
- 新增只读 op `usage.history.read`（第 4 片）：请求 `{from,to,tz,channel_ids?,project_id?}`，最多 31 个本地日。省略项目查询全机，指定项目只查询归属该项目的请求。响应 `TokenUsageHistory` 按小时、渠道、模型及估算标记聚合，桶含 `requests`、`crew_requests` 和四项 token（未报告为 null）。coverage 提供状态、未归时会话数、缺失字段、未报告缓存写入的渠道及全机范围说明。前端按 tz 派生「当天（逐小时）/ 7 天（逐日）」。golden 放 `contracts/testdata/mvp-monitor/usage-history.*.json`，字段与前端 `TokenUsageHistory` 一致。
- 第 4b 片扫描器按单条请求入库，同一请求多帧只计一次；无法定位小时的记录计入 undated_sessions，不分摊。

### D. 切片调整（覆盖 §8 对应行）
派发顺序：1 → 9 → 2 → 3 → 4 → 4b → 5 → 6 → 7 → 8 → 10。

| 切片 | 调整 |
|---|---|
| 3 | 加：~~额度样本保留与降采样~~（PM 2026-12-05：移到第 5 片随采集器一起做，第 3 片不删除任何事件）；设置项（每渠道网页读取开关默认开、采集间隔默认 15 分钟）；`channel_sample_state` 错误枚举按 B。 |
| 4 | 加：四项 token + `input_semantics` + `output_includes_reasoning`；首页汇总本机所有已采样用量。 |
| **4b（新增，0.5–1 天）** | 本机日志扫描器：Claude `~/.claude/projects`、Codex `~/.codex/sessions` + `archived_sessions`（含 `.zst`）、Antigravity brain 日志。断点（文件 id/size/mtime/offset/首 4KB 与 offset 前 4KB 摘要 + 解析器状态），记录与游标同事务；读取中文件变化则放弃本次；超长行跳过仍推进；墓碑防复活。导入所有支持的本机会话。扫描器版本 2 触发已存在游标重读，历史 Crew 请求沿用原去重键。后台每 10 分钟 + 首页打开时一次（30 秒下限），慢扫描不排队。测试用脱敏日志 fixture。依赖 3、4。 |
| 5 | 改为：后台额度采集器，接入 Codex 网页、Claude 网页及原生缓存、Antigravity CLI 与既有被动来源。调度、退避、TOS 封禁自动关闭、30 秒下限、单飞全部用假时钟/假 HTTP 测试。 |
| 6 | 已实现：Codex 三来源按时长归类；rollout 随 4b 扫描写入被动额度；app-server 回落避让运行；运行用量和 rollout 同轮只保留先入库来源。 |
| 7 | 已实现：指定 Codex provider 复用 4b 扫描器，匹配绑定的 provider 后记录原生用量和额度窗口；模型目录仅用于许可。 |
| 8 | 已实现（脱敏 fixture 验收）：Claude 网页额度为 `web`，运行流额度为 `stream-json`，同窗口只接收更新的被动样本。业务用量为 `claude-result` 或 `claude-project-log`，按消息／请求身份和运行时间关联，同轮保留先入库来源。 |

## 1. 现状盘点

| 前端需求原名 | 已有事实与代码位置 | 交付缺口 |
|---|---|---|
| 渠道额度与用量历史 | `runtime/domain/resources.go:54–105,110–146,164–184` 已追加 `resource.observed`，并分别维护共享池和指定供应商模型的准入状态。MVP 只建立 Codex、Antigravity 两个本机订阅渠道，快照初始为 unknown（`runtime/domain/mvp.go:339–346`、`mvp_views.go:96–106`）。宿主通过同一采集器保存 Antigravity 的组、窗口、剩余比例、重置时间、来源和采集状态。 | 将真实窗口写入历史；重开后可读上次采样、失败和过期原因。首页及脚栏按有效窗口的原始比例取最小值，最后一步才取整。 |
| 任务事件历史 | `runtime/domain/schema.sql:50–57` 有项目序号和事件 ID。领取有原生证据（`mvp_claim.go:88–115`），交付与签收已有校验和时间关联（`mvp_times.go:57–62,88–123`）。普通失败写入最后一条宿主日志的时间，启动前失败在本地事务落时（`runtime/projectrun/artifact.go:120–138`、`runtime/domain/mvp.go:684–709`、`ownership.go:254–280`）。 | `mvp_views.go:193–203,229–249` 只给失败原因。`desktop/frontend/src/shell/dashboardData.ts:29–49` 只遍历领取、交付和核验。样本快照 `src/frame/snapshot.json:631–652` 的失败领取无时间。需要直接读取失败事实，并保持历史版本。 |
| token 消耗历史 | `contracts/v1.schema.json:1212–1233` 已定义四种 measure、三种 scope、可空 value、unit、sampled_at、estimated。Go 接受标量，但同时对 model 和 valid_until 施加额度许可约束（`runtime/domain/resources.go:14–54`）。Codex 解析完成状态，Claude 读取 modelUsage 做身份验证（`runtime/execution/adapters.go:146–153,193–206,313–334`）。`src/shell/HomePage.tsx:12,27,68,132–134` 接受的用量数组默认空。 | 执行回执到数据库之间缺计量写入，读取端缺模型、四项 token 和来源投影。不能从订阅余量变化反算 token。 |
| 成功率 | 退回、通过均绑定本次执行与产物，重派保留以前的核验（`runtime/domain/mvp.go:551–587,593–621`、`mvp_views.go:193–203,247–253`）。`src/shell/dashboardData.ts:21–49` 只对可定位日期的事件作图。 | 在历史查询中附区间结果数、覆盖与缺时数，供复核。沿用首页现有内容。 |
| 跨项目员工列表 | 设备控制库已有 employees、positions、projects、channels（`runtime/domain/schema.sql:8–44`）。旧组织 inventory 能跨项目读配置（`views.go:51–77`）。MVP 当前按项目读员工、从 config 映射渠道与模型（`mvp_views.go:118–130`），页面按当前项目查名称并只列启用员工（`src/shell/EmployeesPage.tsx:16–48`）。 | 以工作区已登记的 MVP 项目为集合，一次联查。保留所属项目、实际渠道绑定和公开渠道 ID，支持同名对象和跨项目选中。 |
| 实时变更或轮询 | `src/shell/ShellApp.tsx:82–104,114–128` 每秒读工作区、项目、再并发读该项目所有任务书；成功时间取浏览器时钟。旧桥 `desktop/project_observation.go:19–40,92–110` 的游标绑定单次执行与桌面中断，`runtime/domain/views.go:175,239–258` 则有项目事件水位和连续页。快照采样时间固定（`src/frame/snapshot.json:1–4`）。 | 活动页合并为一次 5 秒刷新调度，区分页面读取时间、事实发生时间和供应商采样时间；项目组织配置也要刷新。 |
| Wails 宿主联调 | `desktop/mvp.go:20–68` 解析字符串并转发，成功的 project.read 还补充渠道信息；`runtime/projectrun/mvp.go:51–55,95–106` 对 project.read/case.read 先对账。旧组织桥支持 events.read（`desktop/organization.go:91–136`）；旧单任务入口只恢复最近一次独立任务（`desktop/tasks.go:35–73`）。现有 TS 契约与桥在 `src/features/types.ts:181–188,207–220`、`src/features/bridge.ts:135–153,224,306`。 | 在同一 CallMVP 加三个只读 op。前端收口记录只确认了“宿主已连接、无项目”，有项目、历史翻页、待办跳转和员工 Inspector 需要同版本联调（`desktop/frontend/docs/frontend-phase-closeout.md:22–25`）。 |

表中 `src/` 均指 `desktop/frontend/src/`，未带目录的 Go 文件与该格上一个文件同目录。以下方案沿用 DESIGN.md §17 的办理归属、只读快照和未知状态。

## 2. 数据模型与迁移

### 2.1 任务事件与区间结果

直接对 `events(project_id,seq,event_id,body)` 建只读投影。关联同项目 `mvp_tasks → executions`，排除经理讨论的内部任务（已有筛选在 `mvp_views.go:154–163`）。公开身份为 `(project_id,event_id)`；同一 ID 重读只算一次。`execution_id` 是执行版本的稳定身份。`execution_version` 为同一项目、任务的全部执行按现有创建顺序的 1 基序号（与 `mvp_views.go:203` 及 `shell/data.ts:35–41` 一致，在日期筛选和翻页前计算）。返工的 step revision、attempt、方案版本和产物版本分别保留各自含义。

| 读模型 type | 提取条件 | 归日使用的 at |
|---|---|---|
| claimed | `case.employee_claimed`；复用 mvp_claims 的原生会话、任务、员工、方案版本、摘要及归档领取证据校验 | `claim.evidence.at` |
| delivered | 本地 runner 的 `execution.state/exited`，detail 为 delivered，reply 产物 locator/version 与 observed 证据一致 | 终态事实的 occurred_at |
| review_passed / returned | desktop 用户的 `task.reviewed`，由 `data.step.execution_id` 定位，核对任务、acceptance 步骤、输入产物版本和本次 mvp_reviews.outcome。accepted → review_passed，returned → returned | 同一用户核验事务的 recorded_at，与现有 review.at 一致 |
| failed | 本次执行已被领域接受的 `execution.state/failed`，包括尚未启动即关闭的预留。归属与来源走原写入端的校验。领取未确认与执行失败指向同一终态时只出一条 failed | runner 终态的 occurred_at，或启动前失败事务自己的发生时间 |

所有新失败写入入口必须在状态转换时取得可靠时间，重放保留原值。原生没有时钟而宿主当场确认失败时，以宿主首次确认时刻作为来源并标明 time_basis；离线补读只知道入库时间时，保留 recorded_at，发生时间为 null。旧库按原日志核对，已有可信时间可直接使用。对于只有旧状态、没有终态日志的已失败执行，按 (project_id,execution_id,failed) 在 coverage 中计一次，不编造 event_id；缺可靠时间的旧执行也进入覆盖缺口，禁止用迁移、读取、文件修改或上一个领取的时间补齐。stopped、unknown、waiting_quota、经理讨论出错、验收证据里的 failed 均不额外生成任务失败。

历史请求指定半开区间 `[from,to)` 和 IANA `tz`（默认 Asia/Taipei）。UTC 用于比较和存储；按该区当地日历取两个相邻午夜，分别换算 UTC，兼容夏令时和非整小时偏移。`occurred_at`、`recorded_at`、`sampled_at` 独立。新采集器在转换 UTC 前保存已知的原始偏移，输入没有时区的时间不当作当地时刻。旧的 UTC 值若已经丢失来源偏移，偏移返回 null。显示采用查询 tz。

区间汇总固定在同一读水位，按去重的结果事件计算 `passed / (passed + returned + failed)`。分母为零回 null；一次退回后重派并通过，对分母贡献两次。返回请求区间、可验证覆盖的起止与状态，以及项目中无法定位日期的结果总数 `undated_results`（按执行和结果去重，含可证实结果却无匹配日志的旧行）。这个数不能分摊到某天。覆盖以项目完整记账起点及已核实缺口为界；最早/最晚观测只证明两端有记录，不能单独证明中间完整。缺口与请求范围关系无法判断时标 partial，起点无法证明标 unknown。可同时返回已知结果的比例和覆盖标记，完整率未知；图中只有完整覆盖且确实没有事件的日子可以画零。

### 2.2 额度与用量样本

一条 `resource.observed` 表示一个来源在一个时刻对一个计量对象的一次观测。沿用源信封、project_id、event_id、seq 和 data 下已有标量字段。额度每个窗口一条；token 每个实际模型/计数器/原生回执一条，四个分项在同一对象内。原生账单才可给 credits/cost，unit 保留积分单位或币种。许可型 `unit=permission,value=null` 可以表达已耗尽或可用，但其百分比仍未知。

- 物理渠道取 execution intent/config 中的 channel_id，保留其绑定修订或有证据的计量身份。MVP 的公开 channel_id 是 `codex` 等 provider slug，物理键由项目登记关联（`runtime/domain/mvp.go:259,373–379`）。宿主同时回 `channel_id` 和 `channel_key`。模型取原生实际值，只有获证实的池才填 quota_group_id。窗口另有稳定 window_id、原名、组和 reset_time；同名窗口按组及来源原生键区分。时窗复位会开始新的计数周期。
- 新测量附 `meter` 对象，字段及约束见 §6。meter.source 是能够识别读数出处的标签，如 `codex.exec.turn.completed`，原信封 source 保留可追溯的生产者。estimated 来自原始测量方法；任何估算必须有方法/来源。默认仅接实测。来源、时间或身份无法证实时返回缺项或未采样。一次读取失败不产生值为零或“尚有额度”的事实。
- `token_breakdown` 的 `input/output/cache_read/cache_write` 都是可空非负整数。统一 input 为不含缓存的输入，output 包含供应商计入输出的推理 token。先按已核实的源格式消除重叠，如原生 input 包含 cached input，则仅在相应项已知时相减。缺失、超范围或语义不明的分项留 null。总量 value 优先取口径匹配的原生总计，或取已证明完整且互斥的分项之和。原生明示不适用的分项可按该版本协议处理，不能凭字段缺失当零。只有总量时保留总量与四个 null；只有部分分项时保留分项，总量可为 null。同一条记录的总计和分项不能再相加。
- 历史事实保留 delta / cumulative / remaining。查询提供原值及可加的 `delta_value/delta_breakdown`。delta 原样；remaining 从不作为消耗相加。累计按项目、物理渠道、绑定身份、实际模型、计数器、单位、池/窗口及周期分流；执行级计数器含执行 ID，跨执行共享会话只有在能证明完整归属时才能分配。按采样 instant、稳定来源次序去重排序。取区间前最近一条同流基线（含分页前驱），逐个已知分项求差。首次无基线、复位、计数倒退、断档后身份不明或同一时刻顺序不明的差值为 null。明确的新周期从首条重新建基线；真实零差为 0。有缺值的分项须独立检查基线和连续性。绝不跨账户、跨模型、跨窗口拼接。
- 迟到、重读和并发写按原生回执身份去重。事件键以绑定身份、原生会话/轮次、稳定回执标识和窗口或模型生成；无原生回执 ID 的手动额度刷新为一次实际命令分配稳定采样批次 ID。单纯重读缓存不生成批次。同键异值报冲突。一个调用来源同时给增量、累计、总计时按协议选一个权威计数器，第二种仅校验，避免双计。差值的估算标志取两端 OR，并回传两端事实 ID。跨自然日的累计差无法精确分日时保留为未分日消耗；已知轮次 delta 按轮次记账时刻归日。按日期、渠道、模型汇总时，未采样与部分覆盖均显式保留。分页与迟到样本到达后按固定水位重算受影响区间。

额度准入沿用 `quota_samples` 与 `provider_quota_samples` 的原校验、过期及共享语义。新增 meter 样本只是读数；写入端在任何准入表更新之前分流。现有 `RecordResource` 要求已尝试启动、匹配来源、非零 channel revision；MVP 本机订阅绑定省略 revision，且 `Finish` 对 LocalSubscription 提前返回（`resources.go:55–74`、`mvp.go:450–477`、`projectrun/bridge.go:161–178`）。实施时给**显示用**样本两条受限内部入口：

1. 执行观测检查项目、持久化 intent、launch_attempted、原生会话和 runner；正式绑定继续校验 revision。MVP 本机订阅仅允许匹配已冻结路由、已启动执行和会话的显示读数，缺少绑定修订就返回 null。执行中把最小计量回执随宿主日志持久化，再由 Sync 幂等转存，覆盖已完成、失败及桌面关闭时段。
2. 用户主动刷新产生的无执行样本，查已登记的项目/渠道、实际选中的程序及可验证来源，事务写 `resource.observed`，省略 execution_id。只允许受信宿主提交已解析的显示读数，不开放前端任意写样本的 op，不借用某个员工的执行。共享订阅池未被证实时读数只在其观测上下文展示。执行身份或账户变化后作废旧缓存，保留原历史。

### 2.3 员工目录及 SQLite 升级

目录以 `mvp_projects → projects → positions → employees` 联查，按 employees.channel_id 连 channels，沿用项目快照的显示名规则。返回员工 ID/姓名、enabled（!archived）、项目/渠道/岗位的 ID 与名称、配置模型（空串规范化为 null）。渠道停用和员工停用是不同字段。默认列启用员工，允许查询停用或全部；搜索、模型筛选先于分页。身份按 ID，重名不合并。员工额度指其绑定渠道适用的窗口，员工本人消耗只有证据能关联其执行才可汇总。工作区控制岗无 MVP 项目归属，不混入目录。

任务历史、Crew 用量历史和员工目录复用项目数据。SQLite v12 保留项目事件正文，以生成列补齐请求归属标记，并新增 `local_request_usage` 存本机未归属请求。全机查询合并两处用量，小时桶在读取时生成。项目读路径复用项目序号主键，给 `events` 的项目/事件类型/执行键及资源历史的项目/采样时间/seq 建部分表达式索引，UTC 比较采用与 `facts.go:38` 等价的可排序 instant key（不得直接字典序混排有无小数的 Z 字符串）。按真实查询检查 EXPLAIN QUERY PLAN。增加一张 `channel_sample_state`，因为失败尝试没有数值事实，原来的五分钟内存缓存无法跨重启交代最近失败。主键为项目、物理渠道、来源和观测范围键，存 latest_attempt_at、last_success_at、last_error_code、last_error_at、last_success_event_id 及可核对的绑定身份；成功批次的窗口与状态更新同事务提交，失败只更新状态。按尝试顺序条件更新，迟到的旧错误不可覆盖新成功。已存原生窗口仍在 events。同步游标、员工清单、日桶均不另存表。

当前 `control.sqlite3` 带 application_id=0x43525731，`store.go:120–204` 对 v9 立即返回，其他版本走分段升级。首片可读 v9 原始事实；持久化与索引片升到 v10。保留空库与 v1–v8 的原升级顺序，先到 v9，再在同一个写事务内执行 v9→v10；校验应用标识，支持 v9 输入，v10 快速返回，拒绝外来库和未来版本。所有步骤成功才设置最终 user_version；进程中断整体回滚。新表初始空，必要索引由原表构建。历史投影按需重放，旧日志原样保留。升级前的验证使用关闭所有旧写入者后的旧库副本或 SQLite online backup 一致副本（含 WAL 已提交数据）；严禁只复制运行中主文件。切换时先退出旧桌面及旧版独立写入进程，同版本组件共同读写 v10；回退使用升级前整库备份。测试要求见 §7。

## 3. 采集器

| 渠道与入口 | 额度从哪里来 | token 从哪里来 | 触发时机及失败处理 |
|---|---|---|---|
| Codex 本机订阅 | 现有 app-server stdio 的 account/read、account/rateLimits/read 只解析 permission、账户/limit 组与 plan（`runtime/execution/probe.go:161–176`、`quota.go:13–42`）；MVP 的 models_cache.json 提供模型说明及员工编辑器候选。扩展原生响应解析，仅在匹配账户并明确返回窗口 usedPercent、时长和重置时，投影 `1-usedPercent/100`。permission 无百分比时单独展示。 | 现有 `codex exec --json` 流的 `thread.started → turn.completed` 边界。实现时用同版本脱敏回执验证 `usage.input_tokens/output_tokens/cached_input_tokens` 是否存在及包含关系。只读该执行自己的 stdout；无法证明实际模型时可留未知模型。两阶段领取与正式工作是两轮（`runtime/execution/mvp_assignment.go:13–49`），各自计一次。 | 每个已绑定业务轮次完成时被动提取。主动额度读取复用已解析路由、限时 15 秒，五分钟缓存期内读缓存；只有明确点刷新才发新命令。CLI 缺失、账户不匹配、没有窗口或没有 usage 时按对应项留未知。 |
| Codex 指定 API/relay provider | `runtime/execution/provider_quota.go:78–105,131–171` 仅接受绑定 rollout 的 session_meta、provider、cwd、模型和本次 turn；从 `event_msg.token_count.rate_limits` 读取当前窗口。模型准入保留 native valid_until 和已有短 TTL。展示窗口 reset_time 取各窗口自身 resets_at，区别于许可有效期。 | 同一已绑定 rollout 的 token_count 若有可验证的 `info.last_token_usage` 或 `info.total_token_usage` 可分别用于轮次或累计；当前 parser 只提取 rate_limits。优先有归属的轮次终结回执；使用累计须有连续基线。stdout 和 rollout 描述同轮时只取一种。 | 随执行 Sync/Finish 或恢复时读取精确会话；文件缺失、多匹配、续接轮次无法消歧、读到半行均不认定新样本。完整行可重试；重读保持原始时间。已有等待额度监控约每分钟一次（`projectrun/quota.go:41–69,110–144`），保留原调度。provider 的 /models 是模型目录（`codex_provider.go:113–145`），没有已接入的供应商账单/usage API。 |
| Claude Code 订阅及已支持的配置网关 | `runtime/execution/claude_probe.go:97–106,227–264` 验证登录与指定模型。当前没有可归属的剩余比例、窗口或账单接口。rate_limited、登录成功均不能折算为剩余额度。 | 正常执行的 stream-json 最终 result.modelUsage 按模型已有 inputTokens/outputTokens 入口（`adapters.go:146–153,313–334`）；扩展为可区分“字段缺失”的数值指针。只有回执明确提供时读取 cacheReadInputTokens/cacheCreationInputTokens 或已验证的等价原生字段。按实际模型、实际调用归属，累计/单轮由源格式证实；不能同时叠加 assistant 消息、result.usage 与 modelUsage。 | 仅在真实业务运行终结或重放其持久化计量片段时处理；不触发会发一轮请求的 VerifyClaudeModel 来取数。现有 MVP 的 ProviderKind 只含 codex/antigravity；Claude 的运行时采集不需要给 MVP 新增可选渠道。缺 token 明细独立留 null，额度保持未采样。 |
| Antigravity 本机订阅 | `agy --print /usage --output-format json`，从 SUCCESS 回执按 bucket ID 读取剩余比例与重置时间。Gemini、Argon 与 Claude/GPT 的窗口独立。 | CLI 用量回执提供额度比例。已绑定执行的 token 另按「第二批」的日志归属规则读取。 | 与后台采集共用 30 秒硬超时、30 秒手动刷新下限和同渠道并发合并。失败记录安全错误码，详情可以显示上次成功读数和时间。 |
| Grok Bot / 其他 | Grok Bot 为 hosted routine，`runtime/execution/channel.go:42–48`、`routine.go:40–50` 只报告 webhook 受理状态。未知适配器没有计量能力。 | 无已验证 token 源。 | 无定时探测；状态保持未采样。后续有实际回执及其归属证据再注册解析器。 |

所有采集都可离线用脱敏输入验证。新的计量片段只保存必要的计数、时间、原生来源键与绑定信息。流未送达、权限不足或输出格式升级不阻断任务交付，读数保持 unknown/partial 并可按同一回执补取。刷新失败保留上次真实成功时间，超出 TTL、过重置或账户/路由无法确认时停止展示当前数值。源未提供重置时间时保留 null，按来源 TTL 判断新鲜度。涉及数值的协议字段必须有相应版本的本地样本才开启解析；代码中已看到的入口与尚待验证的原生字段已在表中区分。

## 4. 实时更新

**推荐活动页每 5 秒轮询。** 现有执行由 detached worker 写 SQLite，桌面关闭时仍可推进；Wails 通知需要额外转发、重连及丢通知补读，最终仍要走持久化水位。将现有每秒多次读库和逐任务书对账改为单个活动窗口调度器，首开、切项目、恢复前台及写操作成功后立即读一次。隐藏窗口暂停轮询。一次未结束就跳过下一次 tick；切换项目后丢弃旧请求结果。旧工作台继续使用其原来的接口。5 秒是健康情况下开始下一次读取的间隔。

- 每轮读 workspace.read 和选中的 project.read；在 project.read 原有对账后，同一读事务读取项目及 `max(events.seq)`。渠道最新事实、采样状态一起读入快照；从这份数据生成额度及同步元数据，避免宿主再用内存缓存覆盖。继续保留模型说明的附加处理。任务书只对选中、办理中或影响待办的变更项读 case.read。初次仍需装载待办摘要所缺的明细，可批量比较摘要/任务变更后再回读；有经理轮次或无法定位影响范围时刷新相关任务书，避免仅按 case.state 判断而漏掉同状态的新回复。
- `sync.cursor` 是版本化、不透明的项目游标，内含项目 ID、已提交的事件高水位及快照中组织配置/任务书/渠道采样状态的内容修订值。后者可用排序后相关字段的稳定摘要；任务书摘要要涵盖 roster、plan 版本和最后轮次标识。相同数据重读不变，排除生成时间。旧的员工保存路径并不保证写事件（`mvp.go:389–401`），仅比较事件 seq 会漏改名。项目读取可带前次游标，返回从中识别的 change_types，如 task、case、roster、resource；首次或不能确定具体类型则为 full。即使无变化也按过期时间重新判断额度。历史有迟到样本或新事件时按当前界面区间刷新；跨午夜、换 tz 或筛选变化也重新查询。员工页每五秒独立读工作区目录，覆盖其他项目的变化。
- `generated_at` 是本次宿主生成快照的 UTC 时刻；`last_success_at` 为本项最后一次完整成功读取时间；`last_error` 是最近未恢复的结构化故障，成功后清空。一次全失败没有新快照，保留客户端按项目/查询保存的最近成功数据和时间，将业务错误或 Promise rejection 映射给 SyncState.error。分页中途失败不推进完整区间的成功时间。若最后成功读取超过两个轮询周期，显示“上次同步于…”及过期状态；来源额度的新鲜度独立由 sampled_at、来源 TTL 和各窗口 reset_time 决定。定时读取永远只消费存量计量数据。`HomePage.tsx:81` 的 syncTime 当前固定为 null；接入时从同一次成功的项目读取取值。
- `page_cursor` 是列表续页令牌，和上述变更游标分开。事件/样本首次读取冻结 high_seq；后续页绑定 op、项目、区间、tz、筛选、high_seq 和上个排序键。条件不符返回 cursor_invalid；查询期间追加的新事实留到下一轮，避免跳页或重复。原始 crew.v1 events.read 的连续 seq 规则原样执行；筛过的 MVP 页允许 seq 有间隔。

## 5. 宿主接口清单

所有方法均为现有 `window.go.main.Desktop.CallMVP(JSON.stringify({op,data}))`，返回 JSON 字符串。读操作可省略 request_id。下表用 JSON 示例表示请求 data，用命名的响应对象表示成功 data；下方给出三个新增 op 的完整响应形状。示例中的 ID、时刻和数字仅用于说明协议。业务失败统一为 `{"ok":false,"error":{"code":"…","message":"…"}}`，系统/桥故障为 Promise rejection。成功包为 `{"ok":true,"data":…}`。由 Store.CallMVP 的 read 白名单分派新增查询，开只读事务，不查写回执、不启动执行、不调用探针。

| 方法 / CallMVP op | 请求 data | 成功 data / 前端消费者 | 分页与限制 | 失败或空态 |
|---|---|---|---|---|
| 现有 workspace.read | `{}` | `{"projects":[]}`，元素为 features/types.ts 的 Project；ShellApp 项目选择 | 原有全量轻量目录 | 空工作区正常返回 [] |
| 现有 project.read（增量字段） | `{"project_id":"p","since_cursor":"C"}`，since_cursor 可省略 | ProjectSnapshot 的 project/channels/positions/employees/tasks/cases 加下述 sync；shell/data.ts → SnapProject → quotaRow、脚栏、待办 | 单项目，原数组不分页 | not_found、cursor_invalid；新客户端遇旧宿主缺 sync 时仅展示可证实的旧字段 |
| 现有 case.read | `{"project_id":"p","case_id":"c"}` | AuditCase 本体（id/title/manager_id/employee_ids/brief/state/turns/可选 plan）；adaptCase，待办跳管理岗 | 一份任务书 | not_found；前端保留上次明细与真实错误 |
| 现有 channel.inspect / channel.refresh | `{"project_id":"p","channel_id":"antigravity","model":"m","refresh":false}` / `{"project_id":"p","channel_id":"antigravity"}` | `{"model":{"status":"unknown"},"quota":{"status":"unknown"}}` / `{"channels":[]}`；ChannelInspectResult、Channel.quota | inspect 单渠道，refresh 可省 channel_id；主动刷新遵守来源缓存 | directory_unavailable、quota_timeout、quota_invalid_reply、quota_unavailable；读取没有采样为 unknown |
| 新增 channel.models | `{"channel_id":"antigravity","refresh":true}`，refresh 可省略 | `ChannelModelCatalog`，员工编辑器模型候选 | 桌面桥直接读取，空工作区可用。Codex 读本地缓存，Antigravity 采样进程内缓存 10 分钟，主动刷新间隔至少 30 秒 | 来源不可用时返回 `status:"unavailable"`、`reason` 和空候选数组，参数无效时返回 `invalid_request`。见 [MVP 桥契约](../contracts/mvp.md#渠道模型候选) |
| 新增 task.events.read | `{"project_id":"p","from":"2026-12-01T16:00:00Z","to":"2026-12-08T16:00:00Z","tz":"Asia/Taipei","limit":100}` | TaskEventPage；weeklyEvents 的四系列与领取动态，区间结果供成功率复核 | 按 seq 升序；默认 100，1–500，后续加 page_cursor；区间最多 31 个当地自然日 | invalid_request、not_found、cursor_invalid；缺时数在 coverage |
| 新增 resource.history.read | `{"project_id":"p","from":"2026-12-01T16:00:00Z","to":"2026-12-08T16:00:00Z","tz":"Asia/Taipei","measure":"tokens","channel_id":"codex","limit":100}` | ResourcePage；UsageSample、weeklyTokens、额度窗口趋势。可选 measure/channel_id/model/window_id，省略时取全部 | 同上，按 sampled_at instant、seq 升序；求差先找基线再分页 | 同上；从未采样为 samples:[]，未知值 null |
| 新增 workspace.employees.read | `{"enabled":true,"query":"林","models":["m"],"limit":100}` | EmployeePage；EmployeesPage、员工 Inspector。可选 project_id/channel_id/position_id/group，enabled 缺省 true，null 表示全部；models 可含 null 表示未知模型 | 默认 100，1–200；先筛选再按 project_id、employee.id 排序，以 page_cursor 续读 | invalid_request、cursor_invalid、指定的项目未登记为 not_found；筛选无匹配为 [] |

所有时间字段使用 RFC 3339；请求须带偏移，服务端规范化 UTC 并校验 from < to、有效 IANA 名称和 limit。结束边界可以是未来的本地午夜，图仅展示截至当前生成时刻已有的事实。客户端翻完有界区间才发布完整图表，失败可保留上一完整结果。超范围返回 invalid_request，禁止静默截断。以下例子为解包后的 **data**。

**TaskEventPage**（结果计数及 coverage 每页均为整个固定区间的汇总，调用方只取一次）：

```json
{
  "project_id":"p","tz":"Asia/Taipei","high_seq":42,"generated_at":"2026-12-05T02:01:00Z",
  "events":[{"project_id":"p","event_id":"e","seq":42,"type":"failed","task_id":"t","task_title":"核对交付","execution_id":"r","execution_version":2,"at":"2026-12-05T02:00:00Z","recorded_at":"2026-12-05T02:00:01Z","time_basis":"occurred_at","source_offset":null}],
  "coverage":{"from":"2026-12-01T16:00:00Z","to":"2026-12-08T16:00:00Z","verified_from":null,"verified_to":null,"status":"partial","undated_results":1},
  "results":{"passed":0,"returned":0,"failed":1,"success_rate":0},
  "next_page_cursor":null
}
```

`at` 为 §2.1 的归日时刻，time_basis 取 occurred_at、host_confirmed_at、claim_evidence_at 或 review_recorded_at。区间列表只含可归日事件；coverage 按 complete/partial/unknown 给出已核实的连续覆盖段，无法给出连续段则两个时间为 null。前端新增 shell/TaskEvent 类型；weeklyEvents 改为按 type、at、event_id 聚合并用 task_title 展示动态，平时按 at、seq 倒序显示动态。当前参数是 SnapTask[]，不能把事件数组直接传入。只读静态快照可以沿用有证据的原投影。旧失败无时间时不画点。前端将现有固定时区的 taipeiDay 和减 86400000 的七日计算改成按请求 tz 的当地日历生成日期。成功率字段只供备查。

**ResourcePage**（示例为单条原生 delta；原始累计与差值可以并存）：

```json
{
  "project_id":"p","tz":"Asia/Taipei","high_seq":44,"generated_at":"2026-12-05T02:01:00Z",
  "samples":[{"event_id":"u","seq":44,"project_id":"p","execution_id":"r","channel_id":"codex","channel_key":"p:codex","binding_revision":null,"model":null,"quota_group_id":null,"window_id":null,"window_label":null,"group":null,"reset_time":null,"counter_id":"turn-r","measure":"tokens","scope":"delta","unit":"tokens","value":18,"status":"available","estimated":false,"source":"codex.exec.turn.completed","sampled_at":"2026-12-05T02:00:00Z","source_offset":null,"token_breakdown":{"input":null,"output":3,"cache_read":null,"cache_write":null},"delta_value":18,"delta_breakdown":{"input":null,"output":3,"cache_read":null,"cache_write":null},"delta_estimated":false,"baseline_event_id":null,"day":"2026-12-05"}],
  "coverage":{"status":"partial","unallocated_deltas":0},"next_page_cursor":null
}
```

每行是单一来源，`day` 为按请求 tz 可归属的日期，不能归日的差值为 null 日；区间按样本末端时刻选取，`unallocated_deltas` 为所选区间内有差值却不能定位日期的条数。四个分项各自可空；非 token 的 breakdown 对象为 null。旧事实缺 meter 时，source 来自原信封明确的 kind/ref（展示可用安全来源标签），缺窗口、模型及拆分按 null 输出。历史发现总量可用但时间、模型或覆盖不完整时显示“已采样用量”与来源。TS `UsageSample` 的 model、execution_id 当前为可省字符串，需要 shell 层 wire DTO 接受 null，新增 source、窗口、分项、差值和归日字段。weeklyTokens 只聚合服务端给出的 delta，保持按渠道、模型、日及四个分项查看的能力；移除重复求差，区分无可加样本（总计 null）与真实零。estimate 传到图例及明细；任一参与量为估算即标注并可查来源。区间缺测日用 null/断点。不要先生成一系列零再作图。

**EmployeePage**（相同筛选下，页间目录发生改变就返回 cursor_invalid 并从首页重读）：

```json
{
  "generated_at":"2026-12-05T02:01:00Z","revision":"D","total":1,
  "employees":[{"id":"u","name":"林","enabled":true,"project_id":"p","project_name":"审计","channel_id":"codex","channel_key":"p:codex","channel_name":"Codex 订阅","position_id":"pos","position_name":"审查","model":null,"quota":{"status":"unknown"},"activity_state":null,"last_activity_at":null}],
  "next_page_cursor":null
}
```

目录可在一个读事务生成经排序的目录内容修订摘要（所有影响过滤、排序或行展示的字段，排除生成时间）；续页绑定筛选与修订。query 去首尾空白、按不区分大小写的子串匹配；同一组内模型多选取并集，多个筛选维度取交集。获取全部启用员工后可以在 shell 本地分组/生成模型 chips，数据量较大可走同一 op 的服务器筛选。total 是筛后总行数。映射至 `SnapEmployee.id/name/enabled/positionId/channelId/model` 并新增所属项目、可见名称；按 ID 分组和选中，显示名称。quota 是同一项目渠道在该模型组的 ChannelQuota。活动状态/时间只按真实项目执行与领取/交付事实推导；缺依据为 null，不能用当前选中项目的任务推断其他项目所有人空闲。点员工时按 row.project_id 加载其项目及 Inspector，再按 row.id 选择。

**ProjectSnapshot.sync** 的示例是 `{"project_id":"p","cursor":"C","change_types":["task"],"generated_at":"2026-12-05T02:01:00Z","last_success_at":"2026-12-05T02:01:00Z","last_error":null}`。last_error 非空形状为 `{"code":"unavailable","message":"读取中断","at":"2026-12-05T02:01:00Z"}`。shell/data.ts 将其映射到 SyncState.lastOkAt/error，并把 generated_at、cursor 交给刷新调度器。首次全失败时 lastOkAt 缺省。Channel.quota 保留 status/source/sampled_at/estimated/windows，每个窗口映射 `window_id → window`、`window_label → label`，另保留 group/remaining_fraction/reset_time。可加 `last_attempt_at/last_success_at/last_error/expires_at`；未知沿用旧 DTO 的可省字段，消费时归一为 null。来源失败、过期、估算、未采样分别显示文字。同一渠道当前视图取同一绑定与同一最新成功采样批次的有效窗口，避免把新短窗与已失效的旧长窗拼在一起；历史仍可查各批次。现有 chrome.ts:391–413 只识别部分状态且先将比例取整；按 §17 在 shell 适配器保留原比例、过滤失效/估算窗口，再传给首页和脚栏相同的有效读数，失败明细仍可回查。

前端在 `src/shell/` 添加窄类型和桥适配，复用现有 MVP 字符串信封及错误处理。若现有 client 未公开通用 call，则给 shell 新读方法做薄包装；要调整只读的共享 features/frame 文件时，由前端负责人按 §17 统一纳入接口变更。另将 project.read 已返回的 case_id/case_title/case_version 映射回 SnapTask；当前 `shell/data.ts:76–96` 写死 null，导致从首页待办定位原任务书时丢失关联。

## 6. 契约变更

保留线协议 `crew.v1`、SQLite 版本和 MVP 桥版本三个独立概念。对 `contracts/v1.schema.json` 作以下加法；旧事件仍能用新 schema 校验。新 writer 与新 reader 同版发放；旧的严格 validator 会拒绝新增字段。§5 三个 op 只登记在 `contracts/mvp.md` 的 MVP 桥 v1 增量中，不放进 crew.v1 的 Operation/Request/Success。

**公共 schema 的字段差异。** 下表中 Id、Instant、Revision 均指已有同名 $defs。新增对象均设 additionalProperties=false。可选字段在事实中省略，宿主 DTO 可转为显式 null。

| schema 路径 | 精确增量 |
|---|---|
| `$defs.SourceOffset` | 新增字符串，pattern 为 `^(Z\|[+-]([01][0-9]\|2[0-3]):[0-5][0-9])$`（此表中竖线为正则分支）。未知偏移省略，RFC 3339 的 -00:00 表示来源偏移未知，投影为 null。已有 Instant 继续只接受 UTC Z。 |
| `$defs.Event.properties` | 新增可选 `source_offset: SourceOffset`，表示 occurred_at 的来源偏移；新增可选 `time_basis: enum["source","host_confirmed"]`。只在能证明来源时写。沿用已有 required 清单和 occurred_at 可空性。在写入端拒绝无 occurred_at 却带这两个字段。 |
| `$defs.TokenBreakdown` | 新增 object，properties 和 required 都包含 input、output、cache_read、cache_write；各值为 null 或 integer，minimum=0、maximum=9007199254740991。 |
| `$defs.MeterWindow` | 新增 object，必填 id:Id、label:Id；可选 group:Id、reset_time:Instant、reset_offset:SourceOffset。reset_offset 依赖 reset_time。 |
| `$defs.ResourceMeter` | 新增 object，必填 source:Id，表示解析的原生读数来源；可选 model:Id、binding_revision:Revision、counter_id:Id、window:MeterWindow、token_breakdown:TokenBreakdown、sample_offset:SourceOffset、estimate_method:Id。counter_id 标识原生计数器及周期，资料不足以建立连续性的样本不可用于求差。 |
| `$defs.Event.oneOf[event=resource.observed].properties.data` | 在 properties 增加可选 `meter:{"$ref":"#/$defs/ResourceMeter"}`。原有 required、measure/scope/status 枚举、model ↔ valid_until 成对约束和 model 的 quota/remaining/非估算/无池条件全部保留。追加 allOf 条件如下。 |
| `$defs.Event.oneOf` 的已有 MVP 日志 | 补登记下方两个已由运行端写出的类型，做到真实 MVP 原始日志中的领取与验收也能通过对应事件分支。§2 中的五个读模型 type 只出现在宿主响应。 |

resource.observed **附加条件**按 JSON Schema 的 if.required + then 校验，if 中涉及可选属性时须显式 required，避免对旧样本误触发：

1. 有 meter 时禁止顶层 data.model 和 data.valid_until 同时或各自出现。计量模型写 `data.meter.model`；旧式许可继续使用 `data.model + data.valid_until`。读模型 model 依次取 meter.model、旧许可 model 或 null。两种事实用原信封的 source 做来源校验。
2. 有 meter 且 measure=tokens 时，unit 固定为 tokens，非空 value 限 JS 安全的非负整数；若 meter.token_breakdown 存在则 measure 必为 tokens、scope 为 delta 或 cumulative。meter 样本为 cumulative 时要求 meter.counter_id。有 meter 且 estimated=true 时要求 meter.estimate_method；派生差值继承来源并可追溯基线。历史无 meter 的样本沿用旧规则。
3. 有 meter.window 且 measure=quota、unit=fraction、scope=remaining 时 value 为 null 或 [0,1] 的数。有效窗口必须有明确的数值才进入当前比例排序。显示与准入分流同样在 Go 写入端强制，不能只靠 schema。对于计量 token，status=available 表示本读数可用；status=unknown 表示无法确认，不能转成额度许可。

**补登记的日志分支**均为 `Event.oneOf` 内以 event.const 判别的独立 properties 分支，data 为封闭对象：

- `task.reviewed` 的必填属性为 task_id:Id、objective:VersionRef、step:Step、outcome:enum[accepted,returned]。step 约束 kind=acceptance，execution_id 为 Id，input 为 Artifact。事务来源 user/desktop；匹配 task_id、run、产物、outcome 的跨字段校验留在 Go 及 trace 测试中。
- `case.employee_claimed` 的 data 必填 execution_id:Id 和 claim。claim 必填 case_id、task_id、employee_id、context_digest（各 Id）、plan_version:Revision、state:const claimed、evidence。evidence 为封闭对象，必填 kind:const structured_ack、session_id:Id、artifact_id:Id、version:Id、at:string(format=date-time，必须带 Z 或显式数值偏移，以兼容旧原生证据)；新 writer 写 UTC。claim 可含 event_seq:Revision。凭据的原偏移从写入前的 evidence.at 采得，并用于领取投影；在 evidence.properties 新增可选 source_offset:SourceOffset，规范化前有明确偏移才写入。信封 source_offset 仍指信封自己的 occurred_at。

`contracts/verify.py:45–48,288–296,371–378` 用顶层 model 检查许可截止时间，还会删除成对字段验证拒绝。这些断言继续生效。为 meter、领取和验收添加正反例与来源语义检查，给现有 traces 的允许名单明确加入新增示例文件名（若新增 JSONL），保留旧 traces 及拒绝样例。实际写入的脱敏事件也走 Draft202012Validator 和 verify_trace。checked_at 或 stored recorded_at 与 occurred_at 的区别在 `contracts/mvp.md` 中并列说明。资源读取后不应因带了 meter 而在 Go 的 decode → Marshal 路径丢字段；knownFact 比较应覆盖新增语义字段，重放旧事件时保持兼容。

## 7. 测试策略

| 层 | 最小测试及可观察结果 |
|---|---|
| 领域事件 | 用现有 `mvp_times_test.go` 的“产物不匹配”和“缺发生时间但有入库时间”回归为基础。另造一项任务两次执行，先领/交/退，再交/过；另一个任务真失败。预期 returned=1、passed=1、failed=1、成功率 1/3，领取只进动态。假领取、unknown、stopped、内部经理轮次和重复 Sync 均不多计。分别覆盖启动前失败、运行中失败、可信时钟与缺时旧失败。 |
| 时间、查询及分页 | 台北午夜前后同一分钟各一条、同一瞬间的 Z 与 +08:00、夏令时 23/25 小时日、来源偏移保真、边界 to 排除、并发插入及迟到事件、分页重新开始、A 项目游标用于 B、无分母。第一页与整区间汇总相符，固定水位内翻页无重无漏；无数据、实测 0 与覆盖不足各有独立断言。 |
| 领域资源/员工 | 四 measure × 合法 scope 的边界，四分项缺失/确切零、缓存已含在输入、累计倒退、同刻冲突、区间前基线、跨页及跨日、共池去重、换模型/绑定不能串数、两端估算传播。显示样本绝不能改变 quotaAt 或自动接续。两项目两位同名员工、同名岗位、独立物理渠道、一位停用、空模型；搜索、过滤、翻页、改名后游标作废。 |
| 采集器 | 注入 clock、命令输出/runner 或临时会话文件。Codex 完整/缺失 usage、重复 token_count、错误 provider/cwd/turn、过期窗口；Claude 同一次消息多帧/多模型、坏 result、缓存缺失、验证轮次排除；Antigravity 零轮次、两组、坏日期/比例、超时与 stale；Grok 无读数。失败后再次显示真实上次成功。CI 只用本地 fixture、临时 SQLite 与假进程，不接真实 provider，不读取开发者原生账户目录。 |
| SQLite 迁移 | 用上一版二进制/固定旧版建库脚本先创建带真实结构的 v9 测试库，含历史执行、资源、旧许可、空时间、员工及 receipts；另测新空库和较早支持版本的升级链。保留原件，升级一致副本，前后比对原表计数、事件 ID/body/seq、产物关联和请求回执，运行 integrity_check、foreign_key_check。重复 Open、两个进程争首开、故障注入回滚后重试均应得到同一个 v10；未知版本拒绝且无写入。新增状态表没有假样本。 |
| 契约与宿主 | 从 Desktop.CallMVP 字符串入口测试成功、空数组/显式 null、应用层错误及桥异常，和冻结时间的 golden JSON 比对（含旧三个只读入口）。从同一次持久化操作抽取 crew.v1 事件，分别验证 schema 和历史投影。用同一份 `contracts/testdata/mvp-monitor/*.json` 供 Go golden 和 Vitest 读取；夹具包含 request、response、期望标签/计数，不进入生产模块。 |
| 前端与实机 | Vitest 读相同宿主响应，检查 weeklyEvents、weeklyTokens、quotaRow、脚栏、目录和跨项目 Inspector；模拟慢页/旧请求回到已切换的项目。随后用同版本 Wails 和有业务历史的本地验收库副本，从项目选择进入首页，核对数据库中的失败时间、退回版本、最低窗口和未知提示，点击待办进入对应管理岗，跨项目同名员工打开正确 Inspector。无项目、未采样、断开后恢复分别核对。记录版本、项目、操作和观察结果；没有真实业务回执的渠道仍标“未采样”。 |

实施验收命令，从仓库根目录进入对应目录运行：

- `python3 -B contracts/verify.py`，最后一行为 `crew.v1: schema, local references, examples and rejection checks passed`。本方案编写时已离线验证**现有基线**；新增 schema、fixture 与迁移需在实施时重新验证。
- `(cd runtime && go test ./domain ./execution ./projectrun)`；针对迁移再运行 `(cd runtime && go test ./domain -run TestMonitorMigration -count=2)`，该测试名由迁移片新增。各相关包应为 ok。
- `(cd desktop && go test ./...)`；`(cd desktop/frontend && npm run typecheck && npm run test:ui && npm test && npm run build)`。Go/Vitest 对同一份 fixture 的语义断言一致，失败回读不会把缺值转成 0。Wails 有项目联调另记实际结果。

## 8. 工作拆分

Sol xhigh 按下表顺序实施，每片约半天至一天。每片交付可从正常入口验收的一项能力。表中 shell 接线由前端负责人沿用现有页面完成，后端交付同一响应、fixture 与联调入口；无需重新设计页面。

| 切片 / 目标 | 涉及文件（仓库相对路径） | 验证 | 完成条件 | 依赖 |
|---|---|---|---|---|
| **Slice 1 · 项目任务事件历史，含失败时间**（1 天） | runtime/domain/{mvp_times,mvp_views,mvp,results}.go、runtime/projectrun/artifact.go、contracts/mvp.md；桌面沿用 desktop/mvp.go，shell/{dashboardData,HomePage}.ts(x) 接线 | domain 的两版执行/失败/旧缺时/水位页测试；task.events.read 宿主 golden 驱动首页 Vitest | 打开有历史的项目，在正确的台北日期看到一次真实失败及相应执行版本，领取可在动态找到，退回与再签收分开。按 §5 回 events、coverage、results；旧缺时只报告缺口。可直接读 v9。 | 无 |
| 2 · 登记日志与用量契约（0.5 天） | contracts/{v1.schema.json,mvp.md,verify.py,examples/}、runtime/domain/{ownership,facts}.go | verify 正负例、旧许可负例、偏移往返及幂等重放 | 新旧事件合法，模型计量与模型许可分别满足约束；任何新失败都有可说明来源的时间。 | 1 |
| 3 · v10 升级与显示用事实写入（1 天） | runtime/domain/{store,resources,results}.go、迁移 SQL 与测试 | TestMonitorMigration、资源权限和重放测试 | 旧库副本重复打开内容一致；执行/无执行两类显示样本能落库，调度用准入值不受影响。另建 `quota_collector_settings`（或 settings 键）保存后台采集间隔，默认 15 分钟，可配置。 | 2 |
| 4 · 用量历史读回与归日（1 天） | runtime/domain/{resources,mvp}.go、新历史查询文件、contracts/testdata/mvp-monitor、shell/dashboardData.ts | 累计基线、乱序、重置、缓存、跨日和分页 golden + Vitest | resource.history.read 从库中返回真实原值和可加差值，首页能区分未知、实测零及估算。token 汇总只计可归日的已采样用量，并回传缺失分项与未分日条数（产品负责人已定）。 | 3 |
| 5 · Antigravity 窗口持久化（0.5–1 天）（含后台额度采集器） | desktop/mvp_channel_details.go、runtime/execution/quota.go、runtime/domain/mvp_views.go | 零轮次、多组、TTL、并发刷新失败及重开测试；后台调度器用假时钟 + 假采集器测试：间隔、错峰、退避、手动刷新插队、桌面关闭/休眠后恢复 | 一次主动刷新、重开后历史仍可读；首页与脚栏选择同一有效最小窗口。无上游证据时保持未采样。后台采集器：对支持额度读取的渠道每 15 分钟读一次（可配置），手动刷新立即读；同渠道串行、失败指数退避（上限 2 小时），不在执行繁忙时抢 CLI；不支持的渠道不调度。 | 3、4 |
| 6 · Codex 订阅运行的计量回执（1 天） | runtime/execution/{adapters,run,mvp_assignment,probe,quota}.go、runtime/projectrun/{artifact,bridge}.go、desktop/mvp_channel_details.go | 脱敏 stdout、双轮次、重复 Sync、账户窗口独立测试 | 已证实的字段进入真实执行的历史；无回执或不明分项留空。普通页面读取不会调用 CLI。Codex 额度窗口接入第 5 片的后台采集器。 | 3、4 |
| 7 · 指定 Codex provider 的 rollout（0.5–1 天） | runtime/execution/{provider_quota,codex_provider}.go、runtime/projectrun/quota.go | 多来源同轮、无匹配模型、续接、有效期和原许可回归 | 同一轮只写一次，用量、原生窗口及许可各自可追源；/models 不参与计量。沿用已有等待额度监控的调度，不重复采集。 | 4、6 |
| 8 · Claude 运行计量与无来源渠道（已实现） | runtime/execution、runtime/internal/quotareading、runtime/projectrun、runtime/domain | 脱敏额度与用量回执、探测轮排除、扫描双向去重、Antigravity 脑日志回归 | 仅已绑定业务执行采集 Claude 回执。Grok 与 Antigravity 运行回执维持 unknown，Antigravity 脑日志继续入库。 | 4、6 |
| 9 · 跨项目员工目录（1 天） | runtime/domain/{mvp,mvp_views,views}.go、shell/{data,EmployeesPage,ShellApp}.ts(x) | 两项目同名员工、分页和 Inspector fixture | workspace.employees.read 可按字段筛选；姓名相同的两人可分别跳转到其项目，员工行展示本人的渠道和岗位。 | 1（PM 调整：quota 先回 `{"status":"unknown"}`，5 完成后再接窗口投影） |
| 10 · 活动页刷新与有项目 Wails 验收（1 天） | runtime/domain/mvp_views.go、desktop/mvp.go、shell/{ShellApp,data}.ts(x)、宿主 golden 与既有 UI 测试 | 5 秒定时器/写后立即回读、并发切换、过期/恢复、§7 的 Wails 路径 | 首页、脚栏、员工 Inspector 同步时间一致；失败保留最近一次成功，后台不轮询。以有项目的同版宿主记录核对结果和仍缺来源的渠道。 | 1、4、5、9；已接入的 6–8 随版本复核 |

## 9. 风险与需要产品负责人决定的问题

**实施风险。** MVP 项目渠道名与设备绑定 ID 不同；额度共享和跨项目筛选都必须保留真实绑定。SQLite 事件序号是项目内序号，客户端跨项目复用会漏数据。独立进程可能晚于桌面写入；排序、水位、幂等与升级须用多进程测试。原生日志格式和计数口径随 CLI 版本变化，缺少同版本字段证据就交付相应空态。新旧 Wails 客户端共存时，识别不支持的新 op，显示能力不可用并保留已有项目阅读路径。

### 需要产品负责人决定（已于 2026-12-05 决定，见文首「产品负责人决定」）

1. **额度多久主动采一次？** 建议沿用当前“用户点击刷新才读取账号额度，五分钟内复用”的行为，真实执行产生的回执随执行入库。若希望闲置时也有连续的额度曲线，可另行决定哪些渠道允许后台读取及频率。工作台每五秒回读现有数据可独立落地。
2. **旧记录不足时如何展示 token 总量？** 建议只展示可明确归日的“已采样用量”，提供缺失分项和未分日条数；无可归时样本显示“未采样”。默认不按天均摊跨日累计差，也不按比例补齐未接入渠道。由此得到的数字可从支持的本机日志和执行回执复核。

## 10. MVP 全局组织与任务绑定 · SQLite v16

本节记录 t39u 的实施结果。上文中的项目内组织与员工目录属于历史方案。当前桥接报文由 [MVP 桥契约](../contracts/mvp.md) 定义。

- 岗位、员工和团队模板属于本机。岗位明确归属管理组或执行组，成员及岗位槽位的分组随岗位读取。首开只预置七个敏捷岗位和「敏捷软件开发团队」模板。用户连接渠道后创建员工，再添加团队成员。
- 项目登记名称和工作目录。一份任务书只绑定一个团队或一名员工。团队任务书由团队管理组经理对话及筹划，派给同队指定的执行组成员。单人任务书直接与绑定员工对话，方案只派给本人。返工仍走既有执行和产物流程。
- 岗位分组变更和跨组调岗受未完成团队任务约束。团队有未完成任务时不能归档，相关经理和执行名单成员不能移除。全部分工签收为团队任务完成。
- 主控总览只读本机数据，汇总团队及项目的任务和人员。每份任务书只计一次，未识别的状态不计。旧固定目标入口仍可用于绑定员工的直接派工。

### v15 → v16 迁移

| 处理 | 表及范围 |
|---|---|
| 保留 | `settings`、`channels`、`channel_bindings`、`projects`、`mvp_projects`、`mvp_archived_projects`、`events`、`material_git_pending` |
| 保留用量 | `usage_scan_checkpoints`、`local_request_usage`、`codex_run_usage_spans`、`claude_usage_receipts` |
| 保留额度与采集设置 | `quota_samples`、`provider_quota_samples`、`quota_display_hourly`、`quota_display_retention`、`channel_sample_state`、`channel_collector_settings`、`quota_collector_settings`、`machine_quota_samples`、`machine_quota_hourly`、`machine_channel_sample_state`、`machine_collector_settings` |
| 清空组织与执行投影 | `positions`、`employees`、`config_history`、`mvp_cases`、`mvp_case_turns`、`mvp_case_assignments`、`mvp_claims`、`mvp_tasks`、`mvp_reviews`、`tasks`、`executions`、`artifacts`、`run_updates`、`update_attempts`、`work_conflicts`、`session_owners`、`owner_commands`、`observations`、`quota_exits`。岗位归档改存在 `positions` 内，移除 `mvp_archived_positions` |
| 按记录清理 | 移除 `work_heads` 的 `objective`、`loop`，以及 `project_materials` 的 `objective`、`loop`、`plan`、`signoff`、`handoff`、`artifact`、`evidence`。移除被清空记录对应的组织及任务写入回执。保留其他记录和本地文件 |
| 新建及预置 | `teams`、`team_roles`、`team_members`。在全局岗位池为空时预置岗位和敏捷团队槽位 |

迁移保留旧项目事件序号及事件体，供用量与额度历史继续引用。MVP 不使用旧项目岗位树或工作区控制器。运行时保留旧版 `crew.v1` 入口及项目额度路由。工作执行按项目记录统计，启动前按快照检查全局员工渠道是否启用。
