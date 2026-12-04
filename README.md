# Crew

Crew 是管理和观察本机 AI 任务的桌面工作台。在 Apple 芯片 Mac 上，将按下文构建的 `desktop/build/bin/Crew.app` 拷到「应用程序」，双击即可启动。首次打开会创建空工作区，已验证退出后替换同名应用能保留原项目、员工和任务。应用清单可查看本机 CLI 的路径、版本和检测状态。可用已登录的 Codex CLI 启动只读本机任务，重开工作台后查看交付。接入渠道后，可配置总控、协调员和执行者，在项目中查看任务、进度和交付。固定目标按验收条件签收，也可退回返工。Loop 记录每轮观察与反馈，由新事实触发下一轮。

从项目员工侧栏可以打开与该员工执行绑定、工作区匹配的原生会话。使用终端入口前，请确认原窗口已关闭且后台执行已退出。Crew 会按原会话 ID 打开，输入留给用户。

| 平台 | 原生会话入口 |
| --- | --- |
| macOS | 默认本机订阅的 Codex 会话在 ChatGPT 桌面应用中打开。Claude Code 和 Antigravity 使用 Terminal。 |
| Linux | 默认本机订阅的 Codex、Claude Code 和 Antigravity 使用图形终端。需要 X11 或 XWayland，以及系统安装的 `/usr/bin/x-terminal-emulator` 或 `/usr/bin/xterm`。 |
| Windows x64 | 已实现本机 Codex、Claude Code 和 Antigravity 的控制台入口。桌面程序已交叉构建，实际窗口、控制台及原生 CLI 恢复待实机验收。[Windows 验收说明](verification/platforms/WINDOWS.md) |

Codex 可使用原生订阅或已配置的 API／中转渠道，Antigravity 可使用已验证的原生订阅。Claude Code 可先读取 CLI 候选模型，再选择模型并点击「验证此模型」。这会发送一次请求，可能消耗配额。只有已验证模型可用于配置员工。

macOS 已验证 Codex CLI 和 Antigravity CLI 的真实执行。Crew 的非交互式验证已通过 Claude Code 2.1.332 在已配置的中转上取得 Sonnet 5.5（`claude-sonnet-5-5`）的最终回执。当前正式验证入口的离线测试确认，收到限流时只发出一次生成请求。Debian 13.8 arm64 已验证关窗后交付与重接。GrokBot 云端执行暂缓。[平台与渠道验证记录](verification/platforms/RESULTS.md)

## 从源码构建

以下步骤适用于安装了 Xcode 命令行工具、Go 1.26、Node.js 22、Python 3.11 或更高版本和 Make 的 macOS 开发机。请在仓库根目录运行以下命令。

```sh
python3 -m venv .venv
. .venv/bin/activate
python -m pip install 'jsonschema>=4,<5'
go install github.com/wailsapp/wails/v2/cmd/wails@v2.17.1
export PATH="${GOBIN:-$(go env GOPATH)/bin}:$PATH"

make check
make build
open desktop/build/bin/Crew.app
```

`make check` 校验消息契约和样例，运行前端与 Go 测试，并执行 Go 静态检查。`make build` 构建独立运行端 `runtime/.local/crew-runtime` 和桌面应用。在仓库根目录运行 `runtime/.local/crew-runtime scan` 可单独查看应用发现结果。

## 源码入口

| 目录 | 内容 |
| --- | --- |
| [contracts](contracts/README.md) | `crew.v1` 消息格式、样例和校验器。 |
| [runtime](runtime/README.md) | Go 运行端、应用发现、独立执行与任务观察。 |
| [desktop](desktop/README.md) | Wails 桌面应用、前端和本机任务视图。 |

使用许可见 [LICENSE](LICENSE)。
