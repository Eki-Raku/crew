# Crew 桌面工作台

从仓库的 `desktop/` 目录运行。Go 模块依赖同一 checkout 中的 `../runtime`。本地开发使用 Go 1.26、Node.js 22 和 Wails 2.17.1。

```sh
go install github.com/wailsapp/wails/v2/cmd/wails@v2.17.1
"$(go env GOPATH)/bin/wails" doctor
npm --prefix frontend run build
npm --prefix frontend test
go test -race ./...
go vet ./...
"$(go env GOPATH)/bin/wails" dev
```

执行 `"$(go env GOPATH)/bin/wails" build` 构建当前平台应用。macOS 产物为 `build/bin/Crew.app`。在 macOS 开发机从本目录执行 `"$(go env GOPATH)/bin/wails" build -platform windows/amd64 -o Crew.exe` 可生成 `build/bin/Crew.exe`。Windows x64 已完成交叉构建，原生运行待实机验收。[Windows 验收说明](../verification/platforms/WINDOWS.md)

## 使用

- 打开「应用清单」，可查看路径、版本、检测状态，重新扫描或为本机 CLI 手选已有路径。手选路径在当前进程有效。发现不会自动建立渠道。
- 首次使用页可验证 Codex 或 Antigravity 原生订阅。在「应用设置 → 添加渠道」中也可选择 Codex 已配置的 API 或中转提供方，分别命名、验证及启停。选择服务端已核实的模型后创建总控，与总控讨论工作模式。确认或编辑推荐的岗位、员工名称、职责、模型和渠道，再选择项目文件夹、日常项目或虚拟专题。确认结果保存在本机 SQLite，重启后可在工作台查看项目岗位与成员。
- Claude Code 的模型验证可从应用清单、首次使用或应用设置进入。在首次使用或应用设置中，可将当前本机 Claude CLI 配置标注为订阅、中转或 API，并分别命名。重验时选择对应渠道。无需填写端点或凭据；验证仅确认实际回应的模型，账号、计费与额度均未知。读取候选和查看历史不会发送模型请求。选择 CLI 返回的候选后，点击「验证此模型」会发送一次请求，可能消耗配额。验证通过的模型才会出现在总控和员工配置中。正式验证进程禁用重试和模型回退。离线限流复验仅观察到一次生成请求，限流后可由用户发起重验。Claude Code 2.1.332 的 Sonnet 5.5 中转已通过 Crew 非交互式验证。[验证记录](../verification/platforms/RESULTS.md)
- 管理角色通过绑定的渠道和模型收发日常消息，每一轮都有独立执行记录、原生会话关联和交付回执。保持绑定时可在原生会话中续聊。更换模型或渠道后，下次发言会在新会话中交接该管理者已交付的问答，窗口保留新旧会话关联。组织配置与日常对话不会创建项目任务。
- “本机任务”使用实际发现的 Codex CLI。在独立目录执行只读任务，保留请求、上游事件、会话 ID 和交付文本。当前任务结束后可启动下一项。
- 桌面与聚合观察在一个进程内。任务由同一可执行文件的独立宿主进程持有。关闭窗口不会终止宿主。重开应用会从持久化记录自动恢复最近一次派发，展示最后确认的进度、观测空窗与产物。
- 项目员工侧栏的终端入口只在已交付的本机执行和原会话历史可核对时打开。确认原窗口已关闭后点击，Crew 在原工作目录用原会话 ID 启动，输入由用户操作。macOS 的 Claude Code 和 Antigravity 使用 Terminal。默认本机订阅的 Codex 使用 ChatGPT 桌面应用入口。Linux 的三个 CLI 通过 X11 或 XWayland 下的系统图形终端打开，其中 Codex 仅限默认本机订阅。Windows 提供系统控制台入口，仅用于通过核验的本机盘符路径和原生 `.exe`，Codex 同样仅限默认本机订阅。Windows 实窗、控制台句柄和实际恢复均待实机。[Windows 适用范围](../verification/platforms/WINDOWS.md) · [macOS 与 Linux 记录](../verification/platforms/RESULTS.md)
- 数据默认位于系统用户配置目录下的 `Crew/workbench`。独立验收可在启动前将环境变量 `CREW_DESKTOP_DATA_DIR` 设为一个专用绝对路径。重复打开同一应用时使用相同目录。

## 桌面复验

1. 打开「应用清单」，重扫并核对检测时间更新。托管服务的本地版本与路径应显示不适用。
2. 在工作台切换总控、协调员和执行者。管理角色提供对话与横向时间线，执行角色提供任务、进度和产物。
3. 选择本机任务，提交一个无需工具的简短文本请求。出现上游启动事件和会话 ID 后退出整个桌面。宿主及上游进程应继续运行。
4. 重新打开同一应用。核对自动恢复的执行 ID、原生会话、观测空窗、交付文本，以及运行记录中仅有的一次上游启动和一次交付。

前端契约测试和 Go 恢复测试仅使用测试数据。本机任务需要可用的 Codex CLI。创建总控、招聘员工和发起管理对话均需选择可用渠道及其已验证模型。
