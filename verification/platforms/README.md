# Crew 平台验证

这些脚本从当前提交取出 desktop/ 与 runtime/，构建并运行对应版本。2026-12-02 的样机基线为 03ba7b991da9cf4c733fdf70c96ed3794fbe4e8c。产品源码两个目录的 Git tree ID 和提交号依次写入 revision.txt，可用于跨合并提交核对同一份源码。

## Linux

在仓库根目录使用 Docker 的本机 Linux 引擎、Git 和宿主 Go 1.26。指定一个尚不存在的结果目录。Docker 构建阶段需要访问 Debian 官方包源和基础镜像仓库，宿主 Go 需要取得 desktop/go.sum 对应的模块。

~~~sh
mkdir -p verification/platforms/.artifacts
verification/platforms/linux.sh verification/platforms/.artifacts/linux-run
~~~

脚本在 Linux 内原生编译 Go 核心、前端资源和带 desktop、production、webkit2_41 标签的 Wails 应用，并运行 runtime、desktop 和前端现有测试。dpkg-deb 制作只含 Crew、自身运行端和桌面入口的验证包。独立 Debian 图形环境通过 APT 安装该包及所声明的动态库。用户 verifier 在无网络的容器、独立 HOME 和 D-Bus 会话内，从安装好的桌面入口启动程序。Xvfb 与 Openbox 提供 1440 × 1000 的 X11 屏幕。

- 图形操作通过 AT-SPI 读取已显示的 GTK/WebKit 控件，再用鼠标、键盘和原生文件选择器操作。发现覆盖缺失、已知位置、PATH、多处共存、版本错误、手选和失效路径。检查夹具在扫描期间仅收到 --version。
- 在工作台提交两次中文任务，分别关闭窗口和强制终止桌面进程。对每次运行依次核对会话出现、桌面进程退出、独立宿主与两层夹具存活、离线交付、重开时的观测空窗、原会话及交付文本。检查上游和交付记录各一次。
- 另从 crew-runtime 派发两个并发任务，核验六个进程、独立会话、中文空格工作区及不同请求原文。基线没有取消接口，脚本明确记录缺口，放行夹具完成其余检查。有 stop 接口时，脚本实际请求停止 A 并检查 B 的进程和交付。严格检查见 WINDOWS.md。

查看 system.txt、engine.txt、build.txt 核对环境与包。window.json 记录每次关窗或强退前后的进程、会话、原始事件和空窗；processes/result.json 保存双任务记录。PNG 和同名文本对应实际窗口及其无障碍控件树。若图形断言失败，保留现场和已完成的记录。验证包、夹具、截图和原始记录保存在忽略目录，可以从新目录重跑。

## 精确运行候选的停止复验

在仓库根目录指定运行端提交与全新的输出目录。该入口使用当前工作树的验证程序，从 Git 导出指定提交的 runtime 源码，在 Linux 内构建。运行时容器使用独立测试用户、进程命名空间及 init，关闭网络。桌面程序不参与此项检查。

~~~sh
mkdir -p verification/platforms/.artifacts
verification/platforms/runtime-stop.sh 3b16ac3734a9dfeecaf8397f1b0e153361ae6a3b verification/platforms/.artifacts/stop-run
~~~

脚本通过实际 CLI 同时派发 A 和 B，用 /proc 核对宿主、上游与子进程的父子关系和进程组。停止 A 后，它等待 A 的三个 PID 消失，再核对回执关联的执行、请求和上游 PID。立即重试及确认退出后重试均应成功，另一个停止请求 ID 应返回 stop_already_requested。B 在放行前仍应存活，放行后应仅交付一次。最后由新进程重接两项任务，核对各自会话和终态。若目标缺少停止能力，严格检查返回非零。

revision.txt 按顺序记录运行端提交和 runtime 目录的 Git tree ID。processes/result.json 记录进程、停止调用、夹具身份和重接结果，processes/fixture.jsonl 记录实际参数。system.txt 记录 Linux 版本、架构与二进制哈希。同一来源交叉构建的 Crew-runtime-windows-x64.zip 可供原生 Windows runner 执行核心检查。

## Windows x64

交叉构建需要 Go 1.26、Wails 2.17.1 CLI、Node/npm、Git 和 Python 3。WAILS 可指向本机已安装的 Wails CLI。在仓库根目录执行：

~~~sh
mkdir -p verification/platforms/.artifacts
verification/platforms/windows-build.sh verification/platforms/.artifacts/windows-x64
~~~

输出的 Crew-windows-x64-verification.zip 包含 Crew.exe、crew-runtime.exe、独立夹具、检查脚本、产品源码标识、哈希及原生执行说明。Windows 实机步骤和严格取消验收见 [WINDOWS.md](WINDOWS.md)。

## 证据边界

测试夹具由验证程序放置在隔离目录，用真实操作系统进程接收参数、UTF-8 输入和输出，自行生成带 fixture 前缀的会话。没有使用真实账号、订阅、模型、用户工作区或宿主机 macOS 凭据。首版安装包的签名与升级、旧数据清理、真实上游兼容性、固定目标与 Loop 的完整业务验收均需要对应版本的独立结果。Linux 容器的 GTK/X11 结果只适用于记录中的发行版、依赖和架构。
