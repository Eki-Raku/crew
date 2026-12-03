# Windows x64 原生复验

## 员工页重开原生会话

本轮已交叉构建真实 Wails Windows x64 桌面程序，macOS 上通过前端和路径逻辑检查。Win32 实窗、进程句柄继承、关窗和重开仍待在 Windows 实机执行。当前入口仅面向 Windows 本机盘符路径下的原工作区，以及已交付执行绑定的原生 PE `.exe`。通过 `.cmd`、`.bat`、`.ps1` 或 WSL 启动的工具、UNC 路径、设备路径、远端执行、缺失历史及其他来源的会话均不在范围内。

| 上游 | Windows 准入检查 |
| --- | --- |
| Codex | 已绑定的本机 Codex EXE、ChatGPT 登录和默认本机订阅。核对 `%USERPROFILE%\.codex` 或可验证的绝对 `CODEX_HOME` 中的 `sessions`，确认原 UUID、工作目录及内置 OpenAI 提供方后，用 `resume` 按原 UUID 恢复。API、命名供应商、仅桌面端的会话及 WSL 历史不在此入口范围内。[Windows 资料目录](https://learn.chatgpt.com/docs/windows/windows-app) · [恢复命令](https://learn.chatgpt.com/docs/developer-commands) |
| Claude Code | 已绑定的本机 Claude Code EXE。从 `%USERPROFILE%\.claude\projects` 或可验证的绝对 `CLAUDE_CONFIG_DIR\projects` 查核原 UUID、工作目录和渠道，再执行 `--resume <UUID>`。[Windows 配置路径](https://code.claude.com/docs/en/settings) · [会话存储与恢复](https://code.claude.com/docs/en/how-claude-code-works) |
| Antigravity | 官方 Windows 安装的 `agy.exe` 位于 `%LOCALAPPDATA%\agy\bin`。Crew 仅在当前 Windows 用户资料的 `.gemini\antigravity-cli` 下，能够用只读 SQLite 核对工作目录、本地 UUID 与非空步骤，并且 `agy conversations list` 把同一 UUID 列为 `idle` 时，执行 `--conversation <UUID>`。其他资料布局、缺失步骤及无法匹配的 URI 会拒绝。Windows 历史路径只接受本地盘符式文件 URI，如 `file:///D:/项目%20目录`。[Windows 安装](https://antigravity.google/docs/cli/tutorial/) · [本地历史与恢复命令](https://antigravity.google/docs/cli/commands/resume/) |

实机验收使用独立资料和离线夹具。工作区、Crew 数据目录和原程序路径应至少包含中文和空格。先准备已交付且与原历史匹配的执行，再从实际员工页检查以下行为。

1. 进入员工页时启动数为 0。点击「原窗口已关闭，在 Windows 控制台重开」后应出现一个系统控制台，由原生 CLI 在原工作目录用同一 UUID 打开，留出空的输入行供用户操作。
2. 核对 GUI 助手通过新控制台的 `CONIN$` 和 `CONOUT$` 向 CLI 传递真实标准输入输出，包括 GUI 启动时现有标准句柄为空或已重定向的情形。保持窗口存活时重复点击，启动数应维持为 1。关窗并确认 CLI 退出后再次点击，启动数应变为 2。核对两次的原目录、实际参数及零自动输入。[控制台句柄说明](https://learn.microsoft.com/en-us/windows/console/getstdhandle)
3. 实机测试可从源码使用 `go -C desktop test -run TestWindowsNative`，或运行交叉编译的桌面测试可执行文件并传入 `-test.run TestWindowsNative`。再用离线夹具在 CLI 活动期间仅结束本次助手，核对 CLI 未退出时仍拒绝重复开窗，CLI 退出后锁自动释放。记录控制台关闭、正常退出和异常退出各自的结果。
4. 核对错误员工、运行中或未绑定的执行、错误目录、未知或空历史、非原生启动器和不同渠道被拒绝。Codex 的按钮不应打开 ChatGPT 桌面应用。不要粘贴提示词或发起商业调用。
5. 用离线夹具让终端助手的启动阶段分别延迟超过 350 毫秒后成功和失败。应等原生 CLI 进程成功创建才收到成功回执。绑定、历史或渠道复核失败、控制台不可用及 CLI 启动失败应返回分类提示，界面不显示本机路径。回执确认后，关闭工作台应不影响已打开的 CLI。
6. 让启动超过一次性票据的期限（最多 20 秒），再从员工页重试。工作台应报告超时，迟到回执只能属于旧请求。若旧助手在超时时恰已创建 CLI，缺少回执确认时应只结束该次 CLI 并释放锁。另用 Antigravity 清单夹具复验清单进程退出或到达票据期限时，遗留输出管道最多再等待 250 毫秒。旧助手应释放同一会话锁，后续点击使用自己的票据正常重开。

启动回执表示操作系统已创建原生 CLI 进程。该进程能否实际显示历史，仍需用各上游的 Windows 真 CLI 在实机确认。延迟、超时和回执归属目前仅以宿主进程夹具验证。

在 Crew 获分配的 Windows x64 会话中，将验证包解压到 NTFS 本地磁盘。使用独立测试用户及 Python 3.9 或更新版本，记录 Windows 版本、架构和 revision.txt 中的产品版本。Crew-runtime-windows-x64.zip 用于核心进程检查，包含 crew-runtime.exe 和离线夹具 fixture.exe。另一个包含 Crew.exe 的 M0 桌面验证包还需 WebView2 Runtime。

在解压目录的 PowerShell 中执行下列命令。evidence 应为全新目录。

~~~powershell
Get-FileHash *.exe -Algorithm SHA256
py -3 processes.py .\crew-runtime.exe .\fixture.exe .\evidence --require-cancel
~~~

比对 SHA256SUMS。脚本同时启动 A 与 B，检查两棵进程树及独立会话。支持停止时，脚本对 A 提交相同请求，在停止前后重试，核对一个关联原上游 PID 的停止回执，再用另一请求 ID 检查冲突。B 应继续运行，放行后只交付自己的 UTF-8 原文一次，重接后两项终态应保持。结果写入 evidence/result.json。

03ba7b9 缺少 stop 命令。3b16ac3 的 Stop 实现在 Windows 明确返回 stop_unsupported，此处是源码结论，尚待原生运行留证。对这两种情况，严格模式会先校验其余可用行为，再以非零退出并保存取消诊断。单独复验其余流程可省略 --require-cancel。

## M0 桌面包的原生窗口

1. 在测试用户的 PowerShell 中设定独立数据目录，将夹具复制到专用目录。版本文件放在可执行文件旁。
2. 启动 Crew.exe，查看“首次使用 → 应用清单”。确认 Codex 路径、版本及重新扫描后的版本变化，核对另外两项 CLI 和托管服务行。保存窗口截图，记录 WebView2 进程和版本。
3. 进入“工作台 → 本机任务”，提交中文文本。在工作区出现 child.pid、页面出现 fixture 会话后关闭整个 Crew 窗口。确认夹具仍运行，在对应工作区创建 release 空文件。再次打开 Crew，核对原执行、会话、工作区、观测空窗及产物原文。用另一项任务复验强制退出桌面进程。只终止该次测试的桌面 PID。
4. 单独记录真实 CLI 登录、正式安装或升级的结果。夹具无需登录。

~~~powershell
$trial = Join-Path $env:TEMP ("Crew 平台 " + [guid]::NewGuid())
$bin = New-Item -ItemType Directory -Path (Join-Path $trial '工具 目录') -Force
Copy-Item .\fixture.exe (Join-Path $bin.FullName codex.exe)
[IO.File]::WriteAllText((Join-Path $bin.FullName codex.exe.version), 'offline-fixture 1')
$env:PATH = $bin.FullName + ';' + $env:PATH
$env:CREW_DESKTOP_DATA_DIR = Join-Path $trial '工作台 数据'
$gui = Start-Process .\Crew.exe -PassThru
# 首次发现后改写版本，再通过窗口重新扫描
[IO.File]::WriteAllText((Join-Path $bin.FullName codex.exe.version), 'offline-fixture 2')
# 在对应工作区放行之前，先关闭桌面进程并确认已退出
Get-ChildItem (Join-Path $env:CREW_DESKTOP_DATA_DIR workspaces)
# $workspace 设置为本次执行的完整工作区路径
# New-Item -ItemType File -Path (Join-Path $workspace release)
~~~
