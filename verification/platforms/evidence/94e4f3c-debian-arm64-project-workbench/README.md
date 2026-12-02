# 普通项目重开与协调员时间线验收

2026-12-02，在 Debian 13.8 ARM64 的 GTK 3.24.49 / WebKitGTK 2.54.3 工作台中通过。两组各自使用新建的普通用户目录、断网容器和本地 Codex 协议夹具，均从已安装应用入口启动。

- 产品提交 `94e4f3c6aacfef45caf07c9c78ed30f4160b1c3c`，源基线 `209293d524715f7eecd7c0cae7a79121ae523053`。
- runtime 源码树 `cf1cc568a56e488522a957e323e0123cc9e701da`，desktop 源码树 `9dde834cdb34bc838b63ec251ffe305ef3016f84`。
- 两个场景的 Debian 验证包 SHA-256 均为 `b3393ecde6c3ee473c30fe10ac1f7877ad73c6c689a6b6db6c0a88bdd0917d3b`。

## D-035 普通项目重开

|实际操作|桌面与独立日志的核对结果|
|---|---|
|项目任务 A 运行时退出整个 Crew，放行原执行端|同一执行和原生会话继续。桌面上次确认为 `2026-12-02T12:33:48.44681451Z`，重开首次读回为 `2026-12-02T12:33:49.377320594Z`。新增进度、回合完成和交付分别来自 `codex.exec.json / item.completed`、`codex.exec.json / turn.completed` 和 `host / delivered`。|
|Crew 持续退出时，验证用独立调度进程通过产品派发入口启动 A 已规划的后续验收步骤，验收步骤也在重开前交付|该执行此前无桌面确认记录。卡片显示“首条独立记录”和“重开读回”，分别为 `2026-12-02T12:33:49.038978969Z`、`2026-12-02T12:33:49.379061677Z`。|
|切到首次使用页，在桌面仍运行时由独立调度进程启动 B，执行端一接单就退出桌面，确认当时没有 B 的桌面游标，随后让 B 交付|B 的首条独立记录早于退出，交付晚于退出。重开区分了此前未观测状态，起止显示 `2026-12-02T12:33:56.901109792Z`、`2026-12-02T12:33:57.388775459Z`。|
|自动刷新、手动刷新及再次完整重开|四个桌面 PID 各不相同。三个有意派发的执行各启动一次、产出一次、登记一件产物。每个被补取的执行只有一条恢复记录。|

空窗起点是桌面实际确认时间，终点是重开后首次读回该执行的时间。此前无确认记录时，界面标明用的是独立日志的首条记录。日志只证明实际记录的事件。

[窗口截图](recovered.png) · [窗口文字](recovered.txt) · [首次读回前退出后的窗口文字](first-read-after-exit.txt) · [执行、原生事件、游标与恢复事实](project-recovery-window.json)

## D-029 / D-030 协调员时间线

项目协调员默认看到 A、B 两人的条目。从 A 的派发点一次“查看任务”，读到 A 的原任务和执行标识。从 B 的步骤回执点一次“查看产物”，读到 B 的登记版本和正文 `D030-delivery-B`。两次返回后焦点均回到原条目。

“只看本人”在这位无亲自承办任务的协调员下显示为空，切回“所管项目”重新显示 A、B。两个执行员工逐人进入“进度”，各自只看到自己的条目。跨项目隔离另以两个有不同任务的项目快照验证，也覆盖历史版本和其他执行的同名产物。

[协调员窗口](managed-timeline.png) · [B 的产物窗口](receipt-artifact.png) · [派发、步骤回执及产物关联记录](project-timeline-window.json)

## 复验

在仓库根目录使用新的输出目录。

~~~sh
mkdir -p verification/platforms/.artifacts
verification/platforms/linux.sh --project-recovery 94e4f3c6aacfef45caf07c9c78ed30f4160b1c3c verification/platforms/.artifacts/recovery-repeat
verification/platforms/linux.sh --project-timeline 94e4f3c6aacfef45caf07c9c78ed30f4160b1c3c verification/platforms/.artifacts/timeline-repeat
~~~

前端测试 22/22，桌面 Go 测试、原生观测与空窗重放、项目恢复及按执行停止的定向测试通过。另跑项目运行端全包时，Git 交付父进程退出测试的两种目标分支均停在 `waiting_signoffs`。在独立导出的原始基线 `209293d` 复跑同一用例，得到相同结果。
