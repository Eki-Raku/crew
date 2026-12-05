# Crew Mac MVP 验收

`./verification/mvp/verify.sh check` 验证原 crew.v1 契约、两个 Go 模块的 race 和 vet。离线测试通过真实独立宿主和隔离的 CLI 夹具覆盖固定目标签收、返工、换员工、用途错误、经理澄清、派单去重和接续。夹具不会向真实订阅提交请求。

`WAILS=/path/to/wails ./verification/mvp/verify.sh package /path/to/integrated/frontend /path/to/new-output` 从独立构建目录使用正常 npm build 和 Wails 生产模式生成 Crew.app，并复查 macOS 本机签名。构建输出包含 Go 元数据和可执行文件 SHA-256。

验收时双击交付目录里的 **启动 Crew 验收.command**。项目、任务和产物都保存在同目录的「验收数据」中。退出后再次双击同一个启动文件即可回到原项目。

## 真实订阅

下面的脚本会启动现有本机登录渠道，仅处理传入的合成测试 workspace。每次运行输入一个新输出目录。脚本遇到首个未确认启动或交付失败时报告该执行，保留可以查阅的现场。

```sh
mkdir -p desktop/.local/mvp-live
(cd runtime && go build -o ../desktop/.local/mvp-live/crew-runtime ./cmd/crew-runtime)

./verification/mvp/live.py \
  --worker desktop/.local/mvp-live/crew-runtime \
  --root desktop/.local/mvp-live/fixed-run-01

./verification/mvp/live-audit.py \
  --worker desktop/.local/mvp-live/crew-runtime \
  --root desktop/.local/mvp-live/audit-run-01 \
  --brief /path/to/安全审计任务书.md \
  --workspace '/path/to/验收项目 A'
```

固定目标验证先使用 Codex `gpt-6.2-sol`，退回后由 Antigravity `gemini-4-hydrogen-high` 在同一 Crew 任务接续。审查脚本验证经理明确结束沟通后形成的两份分工，复查每位员工自己的原文快照、同一原生会话中的领取与正式工作、实际 Markdown 产物，以及重复派单复用执行。两条脚本都会在相应验收目录写入 `evidence.json`。

```sh
(cd desktop && CREW_MVP_METADATA_LIVE=1 go test . -run '^TestLiveMVPNativeMetadata$' -count=1 -v)
```

这条命令只读 Codex 模型缓存并运行 Antigravity 原生额度命令，无模型生成。右栏 Finder 打开已登记项目目录。最终用户验收还需在集成 App 检查原生目录选择、窗口重开、三栏与窄窗，以及用户明确签收。任务书的工作区原文快照由 Go 1.24 或更高版本提供路径边界保护。Mac Wails 构建使用 Go 1.26。
