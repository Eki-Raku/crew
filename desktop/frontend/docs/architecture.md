# Crew 前端架构与设计说明

## 1. 设计目标与产品原则

本架构面向 Crew Mac MVP 桌面应用（Wails + React 19 + TypeScript + Vite），遵循以下核心约束：

1. **浅色优先（Light-First）**：依据 `design-decision.md`，默认主题为浅色（`light`），`:root` 直接声明浅色设计令牌避免首屏闪黑，同时在顶栏保留深浅色手动切换（持久化键 `crew.theme`）。
2. **明确的左中右三栏桌面应用信息架构**：
   - **左栏（石板侧边栏 `#f4f6f9`）**：项目内持久导航，带左侧 3px 主题指示条（非颜色唯一标识）与清晰键盘焦点环；窄窗（`≤ 860px`）自动转为顶部横向标签栏。
   - **中栏（纯白主工作画布 `#ffffff`）**：摆脱“灰底叠白卡片”的网页/PPT 观感，三个主视图分别采用适配各自任务的桌面交互形态：
     - **团队组织**：`OrgGraph` 结构图（严格表现「项目 → 岗位 → 并列成员」树形连线，不虚构成员汇报关系，支持空岗位/空团队与非空岗位增员）+ 紧凑渠道切换条。
     - **任务书与经理**：`ConversationPane` 桌面对话布局（顶行紧凑 `StageTrack` 阶段轨迹 + 中间可滚动真实对话流 + 底部吸底回复与转派操作栏，确保 820×630 窄窗下回复区始终可见）。
     - **执行与交付**：`SelectableList` 高密度键盘可交互任务行（`role="listbox"` + 方向键导航）+ `ExecutionTimeline` 真实事件与版本轨迹图（支持点选节点同步右栏）。
   - **右栏（微灰检查器 `#f8fafc`）**：随当前页面与选中对象动态切换，以 `.cw-inspector-section` 分割线取代卡片套娃；真实渠道额度通过 `QuotaBarList` 渲染带文字数值与窗口含义的横条图（严格区分真实 `0%` 与未知，绝不伪造进度条）；宽桌面（`> 960px`）常驻支持收起/再开，窄桌面（`≤ 960px`）收起并可通过顶栏「打开右栏」以右侧 `Drawer` 呼出。
3. **真实状态与诚实降级**：
   - 组织页右栏展示供应商模型资料及出处，未探测或无返回字段时如实显示未知，绝不伪造介绍或伪链接。
   - 执行页右栏展示真实本地工作目录、领取回执（`claim.state`）、原生 `session_id`、真实产物入口与可核实渠道额度；无实测额度数据时如实显示未知。
   - 沟通页右栏承载当前派发版本上下文、总目标与约束，以及默认折叠的原始 `.md` 任务书全文（使用 `Collapsible`）。
4. **生产与预览严格隔离**：正式应用入口（`index.html` → `src/main.tsx` → `src/app/Root.tsx`）绝不引用 `src/preview/*`，也不包含模拟桥接注入。

---

## 2. 目录分层与职责边界

```text
desktop/frontend/
├── index.html                  # 正式桌面入口（唯一打入 dist/ 的页面）
├── preview.html                # 独立预览入口（仅用于 dev:preview / build:preview）
├── vite.config.ts              # 正式构建输出至 dist/（Wails go:embed）；preview 模式输出至 dist-preview/
├── vitest.config.ts            # UI 单元测试配置（test-ui/）
├── src/
│   ├── main.tsx                # 正式入口：动态探测 src/features/Workbench
│   ├── app/
│   │   ├── Root.tsx            # 顶层容器：ToastProvider + ShellSlotProvider + AppShell + Workbench 加载
│   │   ├── AppShell.tsx        # 左中右三栏壳体 + useShellSlot 动态插槽 + 窄屏右栏 Drawer
│   │   ├── bridge.ts           # 唯一访问 window.go.main.Desktop 的生产桥接层 + createBridge 工厂
│   │   ├── loadWorkbench.ts    # 业务页动态解析器
│   │   └── theme.ts            # 浅色优先主题读取与切换
│   ├── components/             # 33 个无业务耦合的通用 UI 组件（含新增 Collapsible）
│   ├── styles/                 # tokens.css（浅色优先）、base.css、layout.css、components.css、path.css
│   ├── preview/                # 独立预览样例（不进入正式构建产物 dist/）
│   ├── features/               # [前端业务负责，现为 Gemini-4-Hydrogen (medium)] 真实业务页面与状态机
│   └── *.js                    # [保留] 旧行为模块，供 npm test（node --test test/*.test.js）回归验证
├── test/                       # 旧行为回归测试（25 个用例，直接测 src/*.js，不依赖 dist）
└── test-ui/                    # 新架构与业务 UI 测试（Vitest + Testing Library + user-event）
```

---

## 3. 外壳动态插槽机制（`ShellSlotProvider` + `useShellSlot`）

业务页（`src/features/Workbench.tsx`）需要在切换页面或选中实体时，实时同步左侧导航状态、顶栏操作按钮与右侧情境栏内容到外层 `AppShell`，同时不能引发 React 渲染循环。

本架构采用 **`useSyncExternalStore` 外部轻量 Store** 实现：

- `ShellSlotProvider` 在 `useRef` 中持有稳定的 `ShellSlotStore` 实例，Provider 本身不因槽位更新而重渲染。
- `useShellSlot(config)` 通过 `useLayoutEffect` 将最新 `ShellConfig` 写入 Store，并在组件卸载时按 `ownerId` 精准清理，确保状态严格跟随路由与生命周期。
- `AppShell` 订阅 Store 快照，仅刷新壳体自身的顶栏、左导航与右栏，不会反向触发 `children`（业务子树）重渲染。
- **导航切换滚动回顶**：`AppShell` 监听 `activeKey` 变化，切换页面时自动将中央滚动区（`.cw-main__content`）与右栏滚动区（`.cw-aside__body`）重置回顶部；后台定时轮询（`activeKey` 不变）保持用户当前滚动位置。
- **正式桌面去技术标识**：`mode === 'desktop'` 时顶栏不展示「桌面宿主」绿色技术徽标；浏览器不可操作模式保留「浏览器预览」徽标与「未连接桌面宿主」提示横幅。
- `useShellSlotAvailable()` 允许业务页在脱离 `Root` 的独立单测中安全探测并走内联兜底，保证单测零破坏。

---

## 4. 桥接隔离与构建交付链路

### 4.1 桥接隔离
- `src/app/bridge.ts` 已彻底移除 `setDesktopMock` 与 `mockBindings`。
- `desktop()` 与 `bridgeMode()` 每次调用实时读取 `window.go?.main?.Desktop`（不缓存），缺失时明确返回 `unavailable`，与空数据严格区分。
- 提供 `callMVP(op, data, { requestId })` 统一封装（解析 `error.message` 与 `error.code`，并支持调用方在通信异常重试时传入固定 `requestId` 保证幂等），同时提供 `createBridge(getBindings)` 工厂函数供测试夹具显式注入，不污染全局对象与生产构建。

### 4.2 构建与 Wails 集成
- 已移除会覆盖 `dist/` 的旧脚本 `build.mjs`。
- `npm run build` 执行 `tsc --noEmit && vite build`，输出到 `desktop/frontend/dist/`，仅打包 `index.html`，供 `desktop/main.go` 的 `//go:embed all:frontend/dist` 与 `make build`（Wails）直接加载；构建插件在 `closeBundle` 自动保留被 Git 跟踪的 `dist/.keep`，防止干净检出时 `go:embed` 失败。
- `npm run watch` 执行 `vite build --watch`，与 `desktop/wails.json` 的 `frontend:dev:watcher` 对齐。
- `npm run build:preview` 使用 `--mode preview` 输出至独立 `dist-preview/`，确保正式 `dist/` 中零预览代码与零 mock 标识。
- CI（`.github/workflows/tests.yml`）使用 `npm --prefix desktop/frontend ci` 严格遵循 `package-lock.json`；`Makefile` 的 `check` 同时执行旧回归测试 `npm test`、UI 测试 `npm run test:ui` 与正式构建 `npm run build`。

---

## 4.3 三稿工作区骨架（`src/app/workspace/`）

交互层级固定为「对象选择 → 当前工作 → 按需辅助」，三页分别对应三种 `WorkMode`：

- `arrange`（团队）：顶部 ActionBar，下方 OrgGraph 画布。
- `converse`（经理）：头部，对话流，底部 ActionBar（含输入框）。
- `review`（交付）：左侧对象栏，右侧 ActionBar 和时间线。

规则如下：

- 每页只有一个 `ActionBar`，当前状态的主操作只出现在这里，最多 1 个主操作、2 个次操作。
- 点击对象只改变选中项。
- 右栏统一用 `Inspector` 组件，按身份、关键事实、分节、可折叠内容的顺序排列。

`ShellConfig` 新增 `workMode`、`asideContext`、`asideRevealKey`、`onTitleClick`，均为可选字段。设置 `workMode` 后，中栏滚动交给 Workspace 内部处理。

各页主操作表和验收方法见 `~/.local/state/crew-mvp-team/advisory-input/三稿接入.md`。

三稿细则在此基础上新增了以下内容，详见同目录 `三稿细则.md`：

- `ShellConfig.jumps`：顶栏待办跳转，只做导航，计数为 0 时不渲染。
- `ShellConfig.statusbar`：底部只读读数，没有数据的项省略，全部为空时整条不渲染。
- `workspace/versions.ts`：`reviewStance` 等纯函数，保证办理控件只作用于当前查看的版本，签收前必须先查看该版报告。
- 时间显示统一使用公共组件 `ActivityTime`（`src/components/ActivityTime.tsx`）。

## 5. 验收检查清单

1. `npm run typecheck` 通过。
2. `npm run test:ui` 全部通过（含样例隔离断言 `not.toMatch(/setDesktopMock/)`、浅色默认主题、三栏动态插槽与收起展开、以及组合业务树的 `workbench.test.tsx`）。
3. `npm test` 旧行为回归 25/25 通过。
4. `npm run build` 生成 `dist/`，确认 `dist/.keep` 保持存在，且 `dist/` 不含 `preview.html`、`setDesktopMock` 或预览样例标识。
5. `make build`（Wails）产出可运行的 `Crew.app`。
6. 宽桌面（`1240×810`）与窄桌面（`820×630`）浅色三栏渲染截图复核，以及真实桌面窗口启动验收（从 Finder/本地打开 `Crew.app`，验证中文目录选择、读取/提交/重开恢复）。

## 6. 当前分工（2026-12-05，Drive 05 的 D-075、D-077、D-093）

- 总控兼项目经理：Armstrong（Grok Bot）
- 前端架构：Gemini-4-Neon（思考强度 high，经 Antigravity CLI `agy`；接替 Claude Opus 5-5），负责 `src/app/`、`src/components/`、`src/ui/`、`src/styles/` 等公共层
- 前端业务：Gemini-4-Hydrogen（思考强度 medium，经 `agy`；接替 Codex GPT-6.2 Astra Low），负责 `src/features/`、`src/shell/`
- Gemini 两个 Pro 账号（CC Switch 中 Antigravity 的 EKI / XIE）轮换：每次派发前预检额度，当前账号低于 15% 时在 CC Switch 窗口切换（无命令行切换方式，Crew 不改写凭据）
- 后端架构：Codex CLI GPT-6.2 Astra（思考强度 high）
- 后端实现、测试与运维：Codex GPT-6.2 Sol xhigh，在后端架构师之下实施
- 顾问：Claude opus
