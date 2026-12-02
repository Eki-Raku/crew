# Windows x64 原生复验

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
