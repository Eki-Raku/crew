import { useState } from 'react'
import {
  Badge,
  Banner,
  Button,
  Card,
  Checkbox,
  Checklist,
  CodeBlock,
  DataTable,
  Drawer,
  EmptyState,
  Field,
  IconButton,
  KeyValue,
  MessageItem,
  MessageList,
  Modal,
  PageHeader,
  Progress,
  Section,
  Select,
  Skeleton,
  SkeletonText,
  Spinner,
  SplitView,
  StatusBadge,
  Stepper,
  Switch,
  Tabs,
  TextArea,
  TextInput,
  Toolbar,
  useToast,
} from '../components'
import type { WorkStatus } from '../components'

const STATUSES: WorkStatus[] = [
  'draft',
  'ready',
  'dispatching',
  'running',
  'awaiting_signoff',
  'accepted',
  'returned',
  'failed',
  'cancelled',
]

export function ComponentGallery() {
  const toast = useToast()
  const [tab, setTab] = useState('overview')
  const [segment, setSegment] = useState('day')
  const [checked, setChecked] = useState(true)
  const [switched, setSwitched] = useState(false)
  const [text, setText] = useState('')
  const [choice, setChoice] = useState('codex')
  const [modalOpen, setModalOpen] = useState(false)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [selected, setSelected] = useState('row-1')

  return (
    <>
      <PageHeader title="组件总览" subtitle="公共组件与通用样式的可视化清单" />
      <div className="cw-page">
        <Section title="按钮与图标按钮">
          <Card>
            <div className="cw-row">
              <Button variant="primary">主要</Button>
              <Button>次要</Button>
              <Button variant="ghost">轻量</Button>
              <Button variant="danger">危险</Button>
              <Button size="sm">小号</Button>
              <Button size="lg">大号</Button>
              <Button loading>加载中</Button>
              <Button disabled>禁用</Button>
              <IconButton label="刷新" icon="⟳" />
              <IconButton label="删除" icon="✕" tone="danger" />
            </div>
          </Card>
        </Section>

        <Section title="状态与徽标">
          <Card>
            <div className="cw-row">
              {STATUSES.map((status) => (
                <StatusBadge key={status} status={status} />
              ))}
            </div>
            <div className="cw-row" style={{ marginTop: 'var(--cw-space-3)' }}>
              <Badge>中性</Badge>
              <Badge tone="accent">强调</Badge>
              <Badge tone="success">成功</Badge>
              <Badge tone="warning">警告</Badge>
              <Badge tone="danger">危险</Badge>
              <Badge tone="info">信息</Badge>
              <Badge outline>描边</Badge>
              <Badge size="md" dot>
                中号带点
              </Badge>
            </div>
          </Card>
        </Section>

        <Section title="表单">
          <Card>
            <div className="cw-grid">
              <Field label="名称" htmlFor="g-name" required hint="用于在组织中显示">
                <TextInput id="g-name" value={text} placeholder="例如：样例员工" onChange={(event) => setText(event.target.value)} />
              </Field>
              <Field label="渠道" htmlFor="g-channel" error="该渠道尚未验证">
                <Select
                  id="g-channel"
                  value={choice}
                  invalid
                  onChange={(event) => setChoice(event.target.value)}
                  options={[
                    { value: 'codex', label: 'Codex 本机订阅' },
                    { value: 'antigravity', label: 'Antigravity 订阅' },
                    { value: 'claude', label: 'Claude Code 中转', disabled: true },
                  ]}
                />
              </Field>
              <Field label="说明" htmlFor="g-note">
                <TextArea id="g-note" rows={3} placeholder="多行文本" />
              </Field>
              <div className="cw-stack cw-stack--tight">
                <Checkbox
                  label="保存为未验证草案"
                  description="验证失败时保留草案与任务"
                  checked={checked}
                  onChange={(event) => setChecked(event.target.checked)}
                />
                <Switch checked={switched} onChange={setSwitched} label="启用该渠道" id="g-switch" />
              </div>
            </div>
          </Card>
        </Section>

        <Section title="导航与切换">
          <Card>
            <div className="cw-stack">
              <Tabs
                ariaLabel="页内标签"
                value={tab}
                onChange={setTab}
                items={[
                  { key: 'overview', label: '概览' },
                  { key: 'context', label: '派单上下文', badge: <Badge tone="accent">2</Badge> },
                  { key: 'artifacts', label: '产物' },
                  { key: 'disabled', label: '不可用', disabled: true },
                ]}
              />
              <Tabs
                variant="segmented"
                ariaLabel="分段切换"
                value={segment}
                onChange={setSegment}
                items={[
                  { key: 'day', label: '今日' },
                  { key: 'week', label: '本周' },
                  { key: 'all', label: '全部' },
                ]}
              />
              <Stepper
                items={[
                  { key: 'a', label: '已完成', status: 'done' },
                  { key: 'b', label: '进行中', status: 'current', description: '当前阶段' },
                  { key: 'c', label: '失败', status: 'error' },
                  { key: 'd', label: '受阻', status: 'blocked' },
                  { key: 'e', label: '待办' },
                ]}
              />
              <Toolbar
                left={
                  <>
                    <Button size="sm">筛选</Button>
                    <Button size="sm" variant="ghost">
                      重置
                    </Button>
                  </>
                }
                right={<Badge tone="neutral">共 3 条</Badge>}
              />
            </div>
          </Card>
        </Section>

        <Section title="反馈与状态">
          <Card>
            <div className="cw-stack">
              <Banner tone="info" title="信息提示" description="用于说明当前阶段与下一步。" />
              <Banner tone="success" title="已完成" description="真实回执已确认。" onDismiss={() => undefined} />
              <Banner tone="warning" title="需要注意" description="验证失败时保留草案与任务。" />
              <Banner tone="danger" title="失败" description="派发未获得启动回执。" />
              <div className="cw-row">
                <Spinner />
                <Spinner size="sm" />
                <Spinner size="lg" label="加载中" />
                <Button size="sm" onClick={() => toast.push({ tone: 'info', title: '信息通知' })}>
                  信息通知
                </Button>
                <Button size="sm" onClick={() => toast.push({ tone: 'success', title: '成功通知', description: '带说明文字' })}>
                  成功通知
                </Button>
                <Button size="sm" onClick={() => toast.push({ tone: 'danger', title: '失败通知', duration: 0 })}>
                  常驻通知
                </Button>
              </div>
              <Progress value={45} label="确定进度" meta="3/7" />
              <Progress label="不确定进度" />
              <Progress value={100} tone="success" size="sm" label="已完成" />
              <div className="cw-stack cw-stack--tight">
                <Skeleton height={18} width="40%" />
                <SkeletonText lines={3} />
                <Skeleton height={32} width={120} pill />
              </div>
            </div>
          </Card>
        </Section>

        <Section title="数据展示">
          <div className="cw-grid">
            <Card title="键值列表" subtitle="上下文版本、约束与验收">
              <KeyValue
                items={[
                  { key: 'id', label: '执行 ID', value: 'exec-样例', mono: true },
                  { key: 'version', label: '上下文版本', value: 'ctx-3', mono: true },
                  { key: 'goal', label: '有效目标', value: '防御性安全审计' },
                ]}
              />
            </Card>
            <Card title="验收清单" subtitle="可点击切换状态">
              <Checklist
                onToggle={() => undefined}
                items={[
                  { key: '1', label: '覆盖全部模块', status: 'pass' },
                  { key: '2', label: '逐条可定位', status: 'fail', description: '缺少行号' },
                  { key: '3', label: '无漏洞利用', status: 'pending' },
                  { key: '4', label: '报告可读', status: 'unknown' },
                ]}
              />
            </Card>
          </div>
          <Card title="派单对照表" subtitle="窄窗自动改为卡片">
            <DataTable
              ariaLabel="派单对照"
              selectedKey={selected}
              onRowClick={(row) => setSelected(row.id)}
              rowKey={(row) => row.id}
              rows={[
                { id: 'row-1', employee: '样例甲', scope: 'input/ 与 api/', version: 'ctx-3' },
                { id: 'row-2', employee: '样例乙', scope: 'auth/ 与 config/', version: 'ctx-3' },
                { id: 'row-3', employee: '样例丙', scope: 'report/', version: 'ctx-2' },
              ]}
              columns={[
                { key: 'employee', header: '员工' },
                { key: 'scope', header: '范围' },
                { key: 'version', header: '上下文版本', mono: true },
              ]}
            />
          </Card>
          <Card title="任务书代码块" subtitle="原文留档与剪裁信息对照">
            <CodeBlock
              code={'# 标题\n- 范围：仅合成小项目\n- 约束：只读审查'}
              title="样例.md"
              language="markdown"
              wrap
            />
          </Card>
          <Card title="沟通消息" subtitle="经理沟通与系统说明">
            <MessageList>
              <MessageItem author="你" role="用户" time="样例" align="end">
                先与项目经理沟通。
              </MessageItem>
              <MessageItem author="样例项目经理" role="项目经理" time="样例">
                需要确认输出形式。
              </MessageItem>
              <MessageItem author="系统" align="system">
                样例：进入派发阶段
              </MessageItem>
            </MessageList>
          </Card>
          <Card title="空状态" subtitle="尚无内容时使用">
            <EmptyState
              icon="⌗"
              title="还没有任务"
              description="选择一份本地 Markdown 任务书开始。"
              action={<Button size="sm">选择任务书</Button>}
            />
          </Card>
        </Section>

        <Section title="列表与详情">
          <Card bodyPadding="none">
            <SplitView
              listWidth={260}
              list={
                <ul className="cw-list">
                  {['样例任务甲', '样例任务乙', '样例任务丙'].map((name, index) => (
                    <li
                      key={name}
                      className={[
                        'cw-list__item',
                        'cw-list__item--interactive',
                        index === 0 ? 'cw-list__item--selected' : '',
                      ]
                        .filter(Boolean)
                        .join(' ')}
                    >
                      <div className="cw-list__main">
                        <div className="cw-list__title">{name}</div>
                        <div className="cw-list__meta">
                          <StatusBadge status={index === 0 ? 'running' : 'ready'} />
                          <span>ctx-3</span>
                        </div>
                      </div>
                      <div className="cw-list__aside">
                        <IconButton label="打开详情" icon="›" size="sm" />
                      </div>
                    </li>
                  ))}
                </ul>
              }
            >
              <div className="cw-page">
                <h3>样例任务甲</h3>
                <KeyValue
                  items={[
                    { key: 'goal', label: '有效目标', value: '防御性安全审计' },
                    { key: 'acceptance', label: '验收', value: '逐条可定位、输出报告' },
                  ]}
                />
              </div>
            </SplitView>
          </Card>
        </Section>

        <Section title="对话框与抽屉">
          <Card>
            <div className="cw-row">
              <Button onClick={() => setModalOpen(true)}>打开对话框</Button>
              <Button variant="ghost" onClick={() => setDrawerOpen(true)}>
                打开抽屉
              </Button>
            </div>
          </Card>
          <Modal
            open={modalOpen}
            title="样例对话框"
            description="支持 Esc 关闭、焦点约束与关闭后还原焦点"
            onClose={() => setModalOpen(false)}
            footer={
              <>
                <Button variant="ghost" onClick={() => setModalOpen(false)}>
                  取消
                </Button>
                <Button variant="primary" onClick={() => setModalOpen(false)}>
                  确认
                </Button>
              </>
            }
          >
            <Field label="退回原因" htmlFor="m-reason" required>
              <TextArea id="m-reason" rows={3} placeholder="说明未满足的验收条件" />
            </Field>
          </Modal>
          <Drawer
            open={drawerOpen}
            title="样例抽屉"
            description="窄窗占满宽度"
            onClose={() => setDrawerOpen(false)}
            footer={<Button onClick={() => setDrawerOpen(false)}>关闭</Button>}
          >
            <KeyValue
              items={[
                { key: 'a', label: '执行 ID', value: 'exec-样例', mono: true },
                { key: 'b', label: '原生会话', value: 'session-样例', mono: true },
              ]}
            />
          </Drawer>
        </Section>
      </div>
    </>
  )
}
