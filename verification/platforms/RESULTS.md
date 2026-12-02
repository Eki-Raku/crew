# M0 平台实测 · 2026-12-02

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

## 尚待验证

- 基线运行端调用 stop 返回退出码 1 和仅含 scan、start、observe、watch、reconnect 的用法，缺少取消入口。严格检查会报告缺口。Linux 和 Windows 都还需在实现停止能力的目标提交上验证 A 全树退出、B 继续，以及重复停止的行为。
- 当前机器是 macOS arm64，Docker 引擎为 Linux。本仓库工作流只有 Ubuntu 与 macOS 测试；未获分配原生 Windows runner。本轮 Windows 的 Win32 进程树、中文盘符路径、WebView2 实窗、安装及重接均未执行。[Windows 原生检查步骤](WINDOWS.md)
- 真实账号登录的上游任务、正式发行包安装升级及旧数据处理、固定目标和 Loop 的完整交付需要单独验收。本次恢复使用本机文件交付；未执行真实上游审查或 Git 合并。
