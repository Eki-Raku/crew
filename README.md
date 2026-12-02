# Crew

Crew 是用于观察本机 AI 任务的桌面工作台。当前开发版可以扫描本机 CLI，使用已登录的 Codex CLI 启动只读任务，并在重新打开工作台后查看进度和交付文本。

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
