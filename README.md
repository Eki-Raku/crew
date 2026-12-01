# Crew

[English](README.en.md) · [MIT](LICENSE)

Crew 在本机按项目管理协调者、执行者和任务。Bot、应用或 CLI 对话都能承载角色。CLI、终端界面和浏览器管台共享 SQLite 工作区，可以查询任务进度、负责人、约束版本和交接记录。

## 从一个项目开始

需要 Python 3.11+。在项目目录运行插件里的 `bin/crew`，或把插件的 `bin/` 加入 PATH 后使用以下命令。

```sh
crew project register --path .
crew runtime list --probe
crew dashboard
```

在工作台点「写下第一件事」，写下目标并添加工程师。可用 `session bind` 按精确的宿主会话 ID 绑定已有会话。「仅登记派发」记录分配，「派发并立即启动」（`task dispatch --launch`）会请求本机 CLI 执行任务。任务建好后，也可以在派发前新建会话。Web 提交「创建并启动会话」时会请求发送首条消息；TUI 先预览，确认后才发送（CLI 对应 `session start --execute`）。立即启动和发送首条消息都可能消耗模型额度或产生费用。预览若返回 `can_execute=false`，请查看原因。例如 `HOST_DISABLED` 表示该宿主已禁用。即使预览通过，启动前仍会复核授权。

若提交后失联，用 `crew session ticket-list --project-id P` 列出项目 P 的未结算票据。用 `crew session ticket-status --project-id P --kind start --ticket-id S` 只读查询原票，S 为返回的 `start_id`。同键同参重试沿用原票，已消费的消息不会重发，打开会话的重试只回读结果。结果仍不明时，保留占用并核对宿主回执，勿换键重发。

下次从项目目录打开，待签收任务会优先显示。点交付文件可预览文本，点评审头像可回到对应会话。需要重做时点「退回修改」，写下原因，原交付和评审记录都会保留。喜欢键盘操作可以运行 `crew tui`。

要让已启用并信任的宿主 Hook 使用这个项目，运行 `crew workspace activate`。若检测到旧数据，先按下节预览、导入并切换。

## 接入已有项目

已有 v1 工作区提示 `SCHEMA_UPGRADE_REQUIRED` 时，先退出旧版调度入口，在本机运行 `crew workspace upgrade`。该命令升级整个工作区，并列出需要核对的票据。

```sh
crew workspace migrate
crew workspace migrate --apply
crew workspace activate
```

先检查预览，再导入和切换。新项目可直接激活。当前版本的宿主 Hook 根据项目的激活状态选择工作区；切换前退出仍在使用旧插件的客户端。用 `crew workspace status` 检查当前模式，`crew workspace rollback` 保存切换后的数据并回到旧入口。RolePilot 的原迁移入口仍为 `crew migrate`。

## 集成与验证

用 `crew task --help` 查看机器接口。写操作支持请求 ID，任务变更使用预期版本。派发与实际启动、宿主停止与人工验收分别记录。CLI 的可用性、打开原窗口和按 ID 续接以当前宿主能力为准。

```sh
python3 -m unittest discover -s tests -q
python3 scripts/build_codex_cli.py --output /tmp/crew-cli.zip
```

打包命令要求输出路径尚不存在。插件包包含运行代码、Hook 和离线管台资源；项目内部文档保存在本地。
