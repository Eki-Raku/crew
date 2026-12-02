# 519da32 Debian 桌面窗口验收

2026 年 12 月 2 日，渠道停用与普通接管交回两项通过。两次从同一源码提交 `519da3231d9484b1e440ffd8d7c7989e7e65a314` 构建，安装包 SHA-256 均为 `fa94076c8ac230a2afcfad539df2c482255a6b662f7218858794cc259098dfb5`。通过 Debian 13.8 arm64 的桌面入口启动已安装的 Crew 工作台，使用 GTK 3.24.49、WebKitGTK 2.54.3、X11。两项分别从新的普通用户资料开始，受控上游只使用容器回环网络。

## 从应用设置停用 A

| 窗口操作 | 实际结果 |
| --- | --- |
| 在「应用设置」分别添加 API 渠道 A（`qa-direct`）和中转渠道 B（`qa-gateway`），给两名员工各派一个任务 | 两个独立的测试端点分别收到自己的请求和已登记模型。两个请求都在等待响应时，从 A 所在行点击一次「停用渠道」。 |
| A 停用后放行其在途响应，再放行 B 的在途响应 | A 原执行完成并登记一份产物。此时 B 原执行仍在运行，随后也完成并登记一份产物。 |
| 打开员工 B 的「执行渠道」选单，再通过原来绑定 A 的员工派发新任务 | 选单列出 B，已无 A。项目页仍允许尝试向员工 A 派发，随即显示 “Employee or channel is not eligible in this project.”。执行表和 A 端点均没有新任务。 |
| 给 B 派发新任务，再关闭并重开工作台 | B 再次完成，第三份产物正文哈希符合预期。两端累计各交付一次和两次。重开后 A 仍停用、B 仍启用，三笔执行状态、项目事件及端点任务数未变。 |

[重开后的渠道设置](channels-after-reopen.png)

## 普通接管交回

两名员工同时执行时，从 A 的员工页点击「接管」。A 原进程随后产生一条进展，B 保持自动第 1 代并完成一次交付。首次重开时 A 的原会话仍由人工持有。A 的原任务交付后，从工作台查看产物，再点击一次「提交交回」。

此次申请只产生一笔用户交回请求和一份独立执行端回执。回执确认原生消息、工作区、产物、任务四项，返回 `already_done`。会话哈希、测试工作区 Git 提交和产物哈希分别与原始来源相符。界面显示「已交回自动执行」以及自动第 4 代。观察 15 秒后再次重开并查看进度、时间线，项目事件数始终为 21，接管后新增自动输入和上游任务均为 0。

[重开后的员工窗口](handoff-after-reopen.png) · [程序哈希、窗口摘录、端点请求、属主与独立回执](records.json)

## 复验

在含验证程序提交 `7eeab5d2d22ce6fe1912e059f09f6b791fdc47cd` 的工作树运行以下命令，每次指定新的输出目录。渠道场景使用两个本机 HTTP 测试端点，交回场景使用受控上游自己记录的会话历史和任务开始前准备的干净 Git 工作区。验证器通过只读连接核对工作台数据库。

~~~sh
candidate=519da3231d9484b1e440ffd8d7c7989e7e65a314
mkdir -p verification/platforms/.artifacts
verification/platforms/linux.sh --channel-disable "$candidate" verification/platforms/.artifacts/final-channel-rerun
HANDOFF_AT=delivered HANDOFF_HISTORY=present HANDOFF_WORKSPACE=git verification/platforms/linux.sh --project-handoff "$candidate" verification/platforms/.artifacts/final-handoff-rerun
~~~
