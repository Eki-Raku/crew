# 批次 5 前端交接

在旧打开票据（`kind=open`、`legacy=true`、`state=opened`）的核对弹窗中展示项目、会话、原票号与当前 revision。此状态只允许核实后提交 `stopped`。沿用现有 `session.ticket-reconcile` 请求及理由，向 `evidence` 补充以下信息。

| 字段 | 输入与核验 |
| --- | --- |
| installation_id、native_target | 对应会话的精确安装 ID 和原生 ID，展示给用户核实。 |
| terminal | 用户核实的原终端标识。有已记录的 TTY 时使用状态查询返回的 terminal。 |
| terminal_closed | 用户明确确认该终端已关闭后提交布尔值 true。 |
| worker_verification | 用户描述如何核实旧 worker 的执行环境已退出或被可靠隔离。 |

保留 method、worker_disposition 和 observation，要求同时核实原生会话已停止。仅观察不到窗口时保留占用。出现 RECONCILE_REQUIRED 时展示原因与观测。session.open 返回 locate 且带 opening_ticket 时，使用其中的 project_id、session_id、kind、ticket_id 查询当前票据，供用户选择撤销或核对。轮询使用 session.ticket-status。
