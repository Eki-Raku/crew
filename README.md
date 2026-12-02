# Crew

Crew 是管理和观察本机 AI 任务的桌面工作台。在 Apple 芯片 Mac 上，将按下文构建的 `desktop/build/bin/Crew.app` 拷到「应用程序」，双击即可启动。首次打开会创建空工作区，已验证退出后替换同名应用能保留原项目、员工和任务。应用清单可查看本机 CLI 的路径、版本和检测状态。可用已登录的 Codex CLI 启动只读本机任务，重开工作台后查看交付。接入渠道后，可配置总控、协调员和执行者，在项目中查看任务、进度和交付。固定目标按验收条件签收，也可退回返工。Loop 记录每轮观察与反馈，由新事实触发下一轮。

用户确认原窗口已关闭后，可从项目员工侧栏重开已确认退出且与原工作区匹配的 Claude Code 会话。macOS 使用 Terminal。Linux 需要 X11 或 XWayland 显示，以及系统安装的 `/usr/bin/x-terminal-emulator` 或 `/usr/bin/xterm`。已核实的默认本机 Codex 会话可在 macOS 的 ChatGPT 桌面应用中打开。Windows 暂未提供这些入口。

Codex 可使用原生订阅或已配置的 API／中转渠道，Antigravity 可使用已验证的原生订阅。Claude Code 可先读取 CLI 候选模型，再选择模型并点击「验证此模型」。这会发送一次请求，可能消耗配额。只有已验证模型可用于配置员工。

macOS 已验证 Codex CLI 和 Antigravity CLI 的真实执行。Claude 此前的真实账号验证曾收到 HTTP 429。12 月 2 日的真实中转验证中，`claude-haiku-5-5` 单次请求返回 `model_not_found`，未签发验证。安装版 Claude CLI 的模型回复和同一会话续聊已在隔离服务上验证。GrokBot 云端执行暂缓。Linux 已在 Debian 13.8 arm64 验证关窗后交付与重接，Windows x64 原生运行待验。

2026 年 12 月 2 日，旧中转的 Sonnet 4.5 单次请求未获可核实回执。更换中转后，服务目录与已安装的 Claude CLI 均列出 `claude-sonnet-5-5`。台北时间 21:23，Crew `4939962` 发起一次模型验证，约 35.5 秒后返回 `server_auth_unverified`。服务端是否完成未知，未重试。 用户提供的 Claude Code 2.1.332 交互界面显示，Sonnet 5.5 经当前中转实际答复，交互式中转已验证。Crew 的非交互式验证仍待取得可核实回执。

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
