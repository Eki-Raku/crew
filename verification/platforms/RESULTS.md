# Crew 平台实测 · 2026-12-02

## D-037 · Debian 实装桌面停止指定执行

候选 `ffcf7f801b103f0586ddff7d86680c0c90f6f484` 包含领域 `6f8ee0b` 和执行桥接 `a832cda`。Debian 13.8 arm64、LinuxKit 7.0.14、GTK 3.24.49、WebKitGTK 2.54.3，普通用户 verifier 经已安装的桌面入口操作。构建所用 Go 1.26.11、Node 20.19.2。上游为断网 Codex 协议夹具，全程没有真实账号或模型调用。

| 检查 | 窗口与持久记录 |
| --- | --- |
| 只停止 A | 从首次使用页建团队和日常项目，在同一固定目标下给两名员工分别规划并派发普通任务。两项执行均已启动、会话不同。在 A 行点一次「停止执行」后，事件 #10 是用户的 `stop_requested`，#11 是运行端的 `stopped`。A 无交付。 |
| B 独立交付 | A 停止时 B 的宿主、上游、子进程仍存活，窗口仍显示 B 运行中。随后放行 B，上游交付一次，事件 #12 登记唯一产物，#13 确认 B 已退出。 |
| 重开回读 | 正常关窗后重开，同一项目显示原执行 A 已停止、B 已退出，时间线保留 A 的两条记录。打开 B 的产物读到 `D037-delivery-B`。重开前后的运行日志、项目回执和产物记录一致。 |
| 宿主回收 | **未通过。** 上游及子进程均已消失。两项任务结束后，原桌面 PID 55 保持打开 20.25 秒，A、B 的宿主 PID 199、211 仍为 Z（已退出、等待父进程回收）。正常关窗并以 PID 230 重开后，两棵树的六个 PID 均已消失。严格复验退出码为 2。 |

实装验证包 SHA-256 为 `530a00e6473d992eb307d79c39b11c84e1f5f65cab0c33612d6723d5ca47b1d3`。本轮在两项执行均已进入运行状态后才点击停止。启动期间的停止竞态与 Windows 原生运行均在本轮范围之外。

[完整操作、进程及回执记录](evidence/ffcf7f8-debian-arm64-window-stop.json) · [A 已停止、B 仍在运行的窗口](.artifacts/d037-ffcf7f8/only-a-stopped.png) · [重开后的产物](.artifacts/d037-ffcf7f8/reopened-artifact.png) · [重开后的时间线](.artifacts/d037-ffcf7f8/reopened-timeline.png) · [用修正候选重复检查](README.md#linux-实装桌面的双任务停止复验)

## 运行候选 3b16ac3 · Linux 任务停止

**Linux arm64 严格检查在两个独立容器通过。** 运行端取自 3b16ac3734a9dfeecaf8397f1b0e153361ae6a3b，runtime 源码树为 8856ee307be6b4e2e746002b22b1d1ce829d2c8a，包含引入停止能力的 9eaef3d。验证程序来自平台分支 a5471da，并适配了该候选的 Codex 参数顺序和停止回执。环境为 Debian 13.8、LinuxKit 7.0.14、Go 1.26.11 和普通用户 verifier。测试时容器无网络，两项任务都使用离线 Codex 协议夹具，无账号认证或模型调用。

| 第二次实测 | 已记录的 Linux 行为 |
| --- | --- |
| 两项运行中的任务 | A 是宿主 47 → 上游 60 → 子进程 71，B 是 62 → 78 → 84。两棵树分别持有夹具会话，A、B 的上游进程组分别为 60、78。 |
| 停止 A | 对执行 a 提交 stop-a。10:22:46.354763093 UTC 收到单条 host/stopped，回执关联上游 PID 60。A 的三个 PID 均从 /proc 消失，未生成交付文件。 |
| 重复停止 | 首次提交、立即重试和 A 退出后再试，退出码均为 0。另一请求 ID 返回退出码 1 与 stop_already_requested。重接后 A 仍为 stopped，事件记录未增加。 |
| B 继续 | A 退出后，B 的三个 PID 均存活，B 没有停止请求。放行后 10:22:46.458629927 UTC 交付“验收 文本 b”。重派和重接后仍是同一会话，只有一次上游启动和一次交付。B 的三个进程也全部回收。 |

[完整双任务回执](evidence/3b16ac3-linux-arm64-stop.json) · [复验入口与命令](README.md#精确运行候选的停止复验)

Windows x64 已交叉构建此候选的核心和夹具，并回读 ZIP、核对可执行文件哈希。候选源码对 Windows 显式返回 stop_unsupported。当前未分配项目原生 Windows 会话，Win32 进程树仍未实测。[Windows 原生复验说明](WINDOWS.md)

macOS 真实上游已由协调方确认。本轮 Linux 验证使用夹具，GrokBot 按约定未做实测。更新夹具后再次运行 M0 图形回归，应用发现、正常关窗、强退和重接均通过；文件选择器仍出现下文已记录的 GTK 诊断。

## M0 样机 03ba7b9

产品提交 03ba7b991da9cf4c733fdf70c96ed3794fbe4e8c。runtime 源码树 44f85b1c8b436397991c4d3b0f82a341e462b2fe，desktop 源码树 a6f09b09e3eb8882477111e905eb5b544fe20f07。复验入口及命令见 [README.md](README.md)。

| 平台 | 执行环境 | 当前结论 |
| --- | --- | --- |
| Linux arm64 | Docker Desktop Linux 引擎 29.8.2，Debian 13.8，LinuxKit 7.0.14，普通用户 verifier | APT 安装验证包、X11 窗口、图形发现与重扫、独立任务、离线交付及原会话重接实测通过。上游使用离线夹具。 |
| Windows x64 | macOS arm64 交叉构建，Go 1.26.0、Wails CLI 2.17.1 | 桌面、核心和夹具均为 PE32+ x86-64；验证包八个条目已逐一回读比对。原生执行待获得项目专用 Windows 会话。 |
| macOS | 由已有样机任务负责 | 本轮没有重跑。 |

## Linux 的实际观察

- Linux 内用 Go 1.26.11、Wails 2.17.1、Node 20.19.2 构建桌面。GTK 3.24.49、WebKitGTK 2.54.3（4.1 ABI）、libsoup 3.6.5。运行端及桌面 Go 测试通过，前端 4 个测试通过。dpkg-deb 构建验证用 0.0.1 包，APT 在独立环境安装，普通用户从 .desktop 入口打开 1440 × 1000 Xvfb 上的真实工作台窗口。
- 在应用清单依次验证初始未发现、已知位置、PATH 优先、版本失败、重扫版本变化、原生文件选择器手选及失效路径。扫描时夹具调用记录共六次，参数均为 --version。截图和控件树见本地 [应用清单](.artifacts/linux-m0/discovery.png)。
- 从核心并发派发两项任务，宿主、上游和子进程 PID 分别为 57/63/74、76/86/95。运行中读取到独立的 fixture 会话；分别按 UTF-8 请求原文交付至各自工作区对应的运行记录。重派同一请求后，上游启动与交付计数各为 1。
- 从工作台提交两项任务，依次关闭窗口、强制退出桌面。下表的交付时刻均位于重开后的观测空窗内。重开直接展示原会话、原交付路径和文本，运行日志均仅有一次上游启动及一次交付。

| 桌面退出方式 | 桌面 PID → 重开 PID | 退出后存活的宿主 / 上游 / 子进程 | 观测空窗（UTC） | 离线交付（UTC） |
| --- | --- | --- | --- | --- |
| Alt+F4 正常关闭 | 158 → 348 | 326 / 333 / 339 | 10:17:28.671979585 至 10:17:29.072627502 | 10:17:28.906651668 |
| 终止桌面进程 | 348 → 472 | 450 / 457 / 463 | 10:17:30.509345419 至 10:17:31.007263753 | 10:17:30.857231419 |

[逐次窗口与重接记录](.artifacts/linux-m0/window.json) · [双任务及取消结果](.artifacts/linux-m0/processes/result.json) · [崩溃后重开的真实窗口](.artifacts/linux-m0/recovered-crash.png) · [环境与安装文件](.artifacts/linux-m0/system.txt)

Linux 全流程在第二个干净容器中复跑通过。第二次的 GTK 文件选择器操作期间，日志出现一次 gtk_widget_event 的 WIDGET_REALIZED_FOR_EVENT 断言提示；文件选择、显示、重扫和后续重接均完成。当前证据未定位该提示的来源。另以 --require-cancel 实测基线返回非零，记录仍保留双任务其余检查的通过结果。

## M0 的缺口及后续状态

- 基线运行端调用 stop 返回退出码 1 和仅含 scan、start、observe、watch、reconnect 的用法，缺少取消入口。严格检查会报告缺口。后续 3b16ac3 的 Linux 结果见本报告首节；Windows 原生检查仍待执行。
- 当前机器是 macOS arm64，Docker 引擎为 Linux。本仓库工作流只有 Ubuntu 与 macOS 测试；未获分配原生 Windows runner。本轮 Windows 的 Win32 进程树、中文盘符路径、WebView2 实窗、安装及重接均未执行。[Windows 原生检查步骤](WINDOWS.md)
- 真实账号登录的上游任务、正式发行包安装升级、固定目标和 Loop 的完整交付需要单独验收。本次恢复使用本机文件交付；未执行真实上游审查或 Git 合并。
