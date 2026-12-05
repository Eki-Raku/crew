# 前端阶段收口（2026-12-05）

## 已有约束
- **设计规范**：`DESIGN.md` 0.7.0。文首写产品定位：中枢管理类应用，终端级信息密度，组件编排服务于调度和编排。规范还包括：只做浅色暖灰；正文 13px；导航行 40；「等你」用琥珀色；禁止白底配陶橙；禁止左侧色条；禁止文档式排版；每页 1 个主操作 + 最多 2 个次操作；右栏始终是 Inspector；不伪造数据，未知就写「未知」；办理归属管理岗，首页只做入口；图表选择规则；§17 是业务页接入指南。
- **设计变量**：`--cw-*`，图表色 `--ui-chart-1..6` 映射到强调色和状态色。
- **公用组件**（`src/ui`）：
  - 基础：Button、IconButton、TextInput、SplitButton、Menu、Dialog、Popover、Tabs、SegmentedControl
  - 列表与表格：List/Row、DataTable、SettingsGroup/SettingsRow、GroupedList
  - 状态：StatusIcon、StatusSquare、StatusBadge、StageBar、WaitingLine、ActivityTime、Readout
  - 容器：Panel、StatCard、FactTable、InspectorSection、EmptyState
  - 图表：ProgressBar/QuotaBar、Ring、LineChart/Sparkline、BarChart、ChartLegend、ChartPanel
  - 工具条：Toolbar、SearchInput、GroupBySelect、FilterChips
- **外壳与页面**（`src/shell`）：
  - 左栏有首页、员工、团队、项目空间，加置顶和「更多」。
  - 首页：数字卡片、图表、额度预警、待办表格。
  - 员工页可分组和筛选；团队页按岗位分组，管理岗旁有待办入口。
  - 管理岗办理页可以签收、退回、派发、回复。
  - 项目空间是表格面板。
  - 数据模式：本机、`?data=snapshot` 只读快照、`?data=demo` 演示（只在开发环境可用）、`?legacy=1` 旧工作台。
- **测试**：`npm run typecheck`；`npm run test:ui` 221 项；`npm test` 25 项；`npm run build`。

## 还没做的
- 新外壳里还不能新建项目、改配置、认领证据、刷新频道、使用目录工具（暂时在旧工作台里做）。
- 额度和用量历史、带时间的失败事件、跨项目员工列表需要后端提供（见 `docs/backend-needs.md`）。
- 真实宿主只验证过「已连接、但没有项目」这种状态；有项目时的联调要等后端和测试项目到位。
- 主包约 512 kB，以后可以做代码分包。
- 深色主题只预留了变量。

## 进入后端开发的条件
可以开始。前端约束已经写进文档，并有测试覆盖。后端按 `docs/backend-needs.md` 提供数据和宿主接口；前端业务工程师按 DESIGN.md §17 接入新接口。
