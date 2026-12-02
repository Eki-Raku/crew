# Windows x64 原生复验

在 Crew 获分配的 Windows x64 桌面会话中，将验证包解压到 NTFS 本地磁盘。使用独立测试用户、Python 3.9 或更新版本及 WebView2 Runtime。Crew.exe 和 crew-runtime.exe 为验证二进制，fixture.exe 为离线上游夹具。记录 Windows 版本、架构、WebView2 版本及 revision.txt 中的产品版本。

在解压目录的 PowerShell 中执行下列命令。evidence 应为全新目录。

~~~powershell
Get-FileHash *.exe -Algorithm SHA256
py -3 processes.py .\crew-runtime.exe .\fixture.exe .\evidence --require-cancel
~~~

检查 SHA256SUMS。脚本在“中文 路径”下放置测试夹具，检查两项任务的宿主、上游和子进程是否各自独立。它请求停止 A，同一请求重试后核验 A 的三个进程退出、取得停止回执、没有交付；B 仍运行，收到放行后仅交付自己的 UTF-8 文本一次。独立的重接进程再核对执行 ID、会话和工作区。结果写入 evidence/result.json。基线 03ba7b9 缺少 stop，严格模式应在完成其余检查后返回非零并记录缺口。仅复验该样机其余项时可省略 --require-cancel。首次发布、签名、安装升级和旧数据处理需要相应发行包。

## 原生窗口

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
