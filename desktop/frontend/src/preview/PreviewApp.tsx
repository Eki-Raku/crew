import { useState } from 'react'
import { AppShell } from '../app/AppShell'
import { bridgeMode } from '../app/bridge'
import {
  Badge,
  Banner,
  Button,
  CodeBlock,
  Collapsible,
  ConversationPane,
  ErrorBoundary,
  ExecutionTimeline,
  KeyValue,
  MessageItem,
  MessageList,
  OrgGraph,
  QuotaBarList,
  SelectableList,
  StageTrack,
  StatusBadge,
  TextArea,
  ToastProvider,
} from '../components'
import { ComponentGallery } from './ComponentGallery'
import { LayoutDemo } from './LayoutDemo'

type PageKey = 'team' | 'case' | 'delivery' | 'components' | 'layout'

const SAMPLE_BRIEF_MD = `# 安全审计任务书（预览样例）

## 目标
核查本地客户端与运行态桥接边界，确认无伪造回执与越权文件读取。

## 约束
- 只使用本机已登记项目目录，不访问目录外文件
- 所有签收必须绑定实际产物与版本`

/** 独立预览入口：无业务树时也可运行，演示重做后的浅色桌面三栏应用形态。 */
export function PreviewApp() {
  const [page, setPage] = useState<PageKey>('team')
  const [orgSel, setOrgSel] = useState<{ type: 'project' | 'position' | 'member'; id: string }>({
    type: 'member',
    id: 'm-1',
  })
  const [selectedTaskId, setSelectedTaskId] = useState('t-1')
  const [selectedRunId, setSelectedRunId] = useState('r-2')
  const [draft, setDraft] = useState('')
  const mode = bridgeMode()

  const asideTitle =
    page === 'team'
      ? '对象检查器 · 组织与额度'
      : page === 'case'
        ? '当前决定与原文'
        : page === 'delivery'
          ? '选中任务 · 轨迹与额度'
          : undefined

  const asideContent =
    page === 'team' ? (
      <>
        <div className="cw-inspector-section">
          <div className="cw-inspector-section__header">
            <h3 className="cw-inspector-section__title">当前选中对象</h3>
            <Badge tone="accent">{orgSel.type === 'member' ? '成员' : orgSel.type === 'position' ? '岗位' : '项目'}</Badge>
          </div>
          <KeyValue
            items={[
              { key: 'name', label: '名称', value: orgSel.id === 'm-2' ? '隐私审查乙' : orgSel.id === 'm-pm' ? '项目经理' : '权限审查甲' },
              { key: 'ch', label: '订阅渠道', value: orgSel.id === 'm-2' ? 'Antigravity 订阅' : 'Codex 订阅' },
              { key: 'model', label: '当前模型', value: orgSel.id === 'm-2' ? 'gemini-4-hydrogen-high' : 'gpt-6.2-sol' },
            ]}
          />
        </div>
        <div className="cw-inspector-section">
          <div className="cw-inspector-section__header">
            <h3 className="cw-inspector-section__title">真实渠道额度（样例）</h3>
          </div>
          <QuotaBarList
            items={[
              { id: 'q1', label: 'Gemini Models · Weekly Limit', remainingPercent: 27, resetText: '重置于 2026-12-08 06:09 UTC' },
              { id: 'q2', label: 'Gemini Models · 5-Hour Limit', remainingPercent: 61, resetText: '重置于 2026-12-04 15:06 UTC' },
              { id: 'q3', label: 'Claude & GPT · Weekly Limit', remainingPercent: 50, resetText: '重置于 2026-12-05 12:15 UTC' },
            ]}
            sampledAt="2026-12-04 10:59 UTC"
            source="Antigravity CLI（预览样例）"
          />
        </div>
      </>
    ) : page === 'case' ? (
      <>
        <div className="cw-inspector-section">
          <div className="cw-inspector-section__header">
            <h3 className="cw-inspector-section__title">本次决定与版本</h3>
            <Badge tone="info">经理沟通中</Badge>
          </div>
          <KeyValue
            items={[
              { key: 'pm', label: '项目经理', value: '白鹭项目经理' },
              { key: 'roster', label: '执行成员', value: '权限审查甲、隐私审查乙' },
              { key: 'ver', label: '派发版本', value: '尚未定稿（第 1 轮沟通）' },
            ]}
          />
        </div>
        <Collapsible title="原始任务书（安全审计任务书.md）" subtitle="按需展开，不占中栏对话空间" meta={<Badge>MD</Badge>}>
          <CodeBlock code={SAMPLE_BRIEF_MD} wrap />
        </Collapsible>
      </>
    ) : page === 'delivery' ? (
      <>
        <div className="cw-inspector-section">
          <div className="cw-inspector-section__header">
            <h3 className="cw-inspector-section__title">项目工作位置</h3>
          </div>
          <div className="cw-mono" style={{ fontSize: 'var(--cw-font-size-xs)', wordBreak: 'break-all' }}>
            /Users/example/Crew
          </div>
        </div>
        <div className="cw-inspector-section">
          <div className="cw-inspector-section__header">
            <h3 className="cw-inspector-section__title">选中对象详情</h3>
            <StatusBadge status={selectedTaskId === 't-1' ? 'accepted' : 'awaiting_signoff'} />
          </div>
          <KeyValue
            items={[
              { key: 'task', label: '任务', value: selectedTaskId === 't-1' ? '工作台权限边界审查' : '日志隐私约束审查' },
              { key: 'run', label: '当前轨迹节点', value: selectedRunId },
              { key: 'art', label: '工作产物', value: 'audit-report.md · v2' },
            ]}
          />
        </div>
        <div className="cw-inspector-section">
          <div className="cw-inspector-section__header">
            <h3 className="cw-inspector-section__title">渠道额度</h3>
          </div>
          <QuotaBarList
            items={[
              { id: 'dq1', label: 'Gemini Models · Weekly Limit', remainingPercent: 27, resetText: '重置于 2026-12-08 06:09 UTC' },
              { id: 'dq2', label: 'Gemini Models · 5-Hour Limit', remainingPercent: 61, resetText: '重置于 2026-12-04 15:06 UTC' },
            ]}
            source="Antigravity CLI（预览样例）"
          />
        </div>
      </>
    ) : undefined

  return (
    <ToastProvider>
      <AppShell
        mode={mode}
        config={{
          title: '白鹭审计验收',
          subtitle: '/Users/xieyile/.local/state/crew-mvp-team/acceptance/验收项目 A',
          activeKey: page,
          onNavigate: (key) => setPage(key as PageKey),
          nav: [
            { key: 'team', label: '团队组织', badge: <Badge>3</Badge> },
            { key: 'case', label: '任务书与经理', badge: <Badge tone="accent">1</Badge> },
            { key: 'delivery', label: '执行与交付', badge: <Badge>2</Badge> },
            { key: 'components', label: '组件总览' },
            { key: 'layout', label: '布局与窄窗' },
          ],
          asideTitle,
          aside: asideContent,
          banner: (
            <Banner
              tone="warning"
              title="预览样例（非正式业务数据）"
              description="仅用于无业务树时的组件与桌面视觉预审；正式应用不加载此入口。"
            />
          ),
        }}
      >
        <ErrorBoundary>
          {page === 'team' ? (
            <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}>
              <div className="cw-view-bar">
                <div className="cw-view-bar__left">
                  <h2 className="cw-view-bar__title">团队组织</h2>
                  <div className="cw-channel-strip">
                    <button type="button" className="cw-channel-chip cw-channel-chip--selected">
                      Codex 订阅 <Badge tone="success">启用</Badge>
                    </button>
                    <button type="button" className="cw-channel-chip">
                      Antigravity 订阅 <Badge tone="success">启用</Badge>
                    </button>
                  </div>
                </div>
                <div className="cw-view-bar__actions">
                  <Button size="sm" variant="secondary">新建岗位</Button>
                  <Button size="sm" variant="primary">招录新员工</Button>
                </div>
              </div>
              <div className="cw-page">
                <OrgGraph
                  projectName="白鹭审计验收（预览样例）"
                  selectedType={orgSel.type}
                  selectedId={orgSel.id}
                  onSelectProject={() => setOrgSel({ type: 'project', id: 'proj' })}
                  onSelectPosition={(id) => setOrgSel({ type: 'position', id })}
                  onSelectMember={(id) => setOrgSel({ type: 'member', id })}
                  onAddMember={(posId) => setOrgSel({ type: 'position', id: posId })}
                  positions={[
                    {
                      id: 'pos-pm',
                      name: '项目经理',
                      members: [
                        { id: 'm-pm', name: '白鹭项目经理', channelLabel: 'Codex 订阅', modelLabel: 'gpt-6.2-sol', enabled: true },
                      ],
                    },
                    {
                      id: 'pos-sec',
                      name: '安全审计',
                      members: [
                        { id: 'm-1', name: '权限审查甲', channelLabel: 'Codex 订阅', modelLabel: 'gpt-6.2-sol', enabled: true },
                        { id: 'm-2', name: '隐私审查乙', channelLabel: 'Antigravity 订阅', modelLabel: 'gemini-4-hydrogen-high', enabled: true },
                      ],
                    },
                  ]}
                />
              </div>
            </div>
          ) : null}

          {page === 'case' ? (
            <ConversationPane
              header={
                <div className="cw-stack cw-stack--tight">
                  <div className="cw-row cw-row--between">
                    <div className="cw-row">
                      <strong style={{ fontSize: 'var(--cw-font-size-md)' }}>白鹭安全审计 · 交付格式确认</strong>
                      <Badge tone="info">经理沟通中</Badge>
                    </div>
                    <Button size="sm" variant="secondary">选择新 .md 任务书</Button>
                  </div>
                  <StageTrack
                    items={[
                      { key: 's1', label: '任务书', meta: '已导入', status: 'done' },
                      { key: 's2', label: '澄清沟通', meta: '第 1 轮', status: 'current' },
                      { key: 's3', label: '拆单方案', status: 'pending' },
                      { key: 's4', label: '领取交付', status: 'pending' },
                    ]}
                  />
                </div>
              }
              composer={
                <div className="cw-stack cw-stack--tight">
                  <TextArea
                    rows={2}
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    placeholder="回复项目经理的澄清提问，或直接下达结束沟通指令…"
                  />
                  <div className="cw-row cw-row--between">
                    <span className="cw-muted" style={{ fontSize: 'var(--cw-font-size-xs)' }}>
                      执行成员：权限审查甲、隐私审查乙
                    </span>
                    <div className="cw-row">
                      <Button size="sm" variant="secondary">发送沟通消息</Button>
                      <Button size="sm" variant="primary">结束沟通并产出派单方案</Button>
                    </div>
                  </div>
                </div>
              }
            >
              <MessageList>
                <MessageItem author="你" role="发起人" align="end" time="18:55">
                  请阅读《安全审计任务书.md》，先澄清边界再拆给两位审计员。
                </MessageItem>
                <MessageItem author="白鹭项目经理" role="项目经理" time="18:56">
                  已读完任务书，请确认两点即可拆单：
                  {'\n'}1. 除本地合成材料外，是否需要排除外部依赖目录？
                  {'\n'}2. 报告是否按「领取范围、问题与原文依据、修复建议、验收条件」组织？
                </MessageItem>
              </MessageList>
            </ConversationPane>
          ) : null}

          {page === 'delivery' ? (
            <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}>
              <div className="cw-view-bar">
                <div className="cw-view-bar__left">
                  <h2 className="cw-view-bar__title">执行与交付</h2>
                  <Badge>2 项任务</Badge>
                </div>
                <div className="cw-view-bar__actions">
                  <Button size="sm" variant="primary">新建固定目标任务</Button>
                </div>
              </div>
              <div className="cw-page">
                <SelectableList
                  ariaLabel="任务列表"
                  selectedId={selectedTaskId}
                  onSelect={setSelectedTaskId}
                  items={[
                    {
                      id: 't-1',
                      title: '工作台权限边界审查',
                      subtitle: '隐私审查乙 · 已领取 · 执行 2 次 · 版本 89cff6f6',
                      badge: <StatusBadge status="accepted" />,
                    },
                    {
                      id: 't-2',
                      title: '日志隐私约束审查',
                      subtitle: '权限审查甲 · 已领取 · 执行 1 次 · 版本 5fde5fcf',
                      badge: <StatusBadge status="awaiting_signoff" />,
                    },
                  ]}
                />
                <ExecutionTimeline
                  selectedId={selectedRunId}
                  onSelect={setSelectedRunId}
                  items={[
                    {
                      id: 'r-1',
                      title: '第 1 次执行 · 退回重做',
                      actor: '权限审查甲',
                      statusLabel: '已退回',
                      tone: 'warning',
                      meta: '版本 v1 · 退回原因：缺少配置行号定位',
                    },
                    {
                      id: 'r-2',
                      title: '第 2 次执行 · 接手续作并签收',
                      actor: '隐私审查乙',
                      statusLabel: '已签收',
                      tone: 'success',
                      meta: '已领取（第 2 版） · 产物版本 89cff6f6',
                    },
                  ]}
                />
              </div>
            </div>
          ) : null}

          {page === 'components' ? <ComponentGallery /> : null}
          {page === 'layout' ? <LayoutDemo /> : null}
        </ErrorBoundary>
      </AppShell>
    </ToastProvider>
  )
}
