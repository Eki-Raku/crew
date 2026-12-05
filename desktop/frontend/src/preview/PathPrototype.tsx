import { useState } from 'react'
import {
  Badge,
  Banner,
  Button,
  Card,
  Checklist,
  CodeBlock,
  DataTable,
  Field,
  KeyValue,
  MessageItem,
  MessageList,
  PageHeader,
  Progress,
  Section,
  StatusBadge,
  Stepper,
  TextArea,
  useToast,
} from '../components'
import type { ChecklistItem, ChecklistStatus, StepItem } from '../components'
import { SAMPLE_ACCEPTANCE, SAMPLE_BRIEF, SAMPLE_BRIEF_PATH, SAMPLE_DISPATCH } from './sample'

interface Turn {
  id: number
  author: string
  role: string
  time: string
  align: 'start' | 'end' | 'system'
  body: string
}

const INITIAL_TURNS: Turn[] = [
  {
    id: 1,
    author: '你',
    role: '用户',
    time: '样例时间',
    align: 'end',
    body: '这份安全审计任务书交给项目经理，先与你沟通再派发。',
  },
  {
    id: 2,
    author: '样例项目经理',
    role: '项目经理',
    time: '样例时间',
    align: 'start',
    body: '范围与约束已明确。还需要确认：审查结论的输出形式与严重级别口径。',
  },
  {
    id: 3,
    author: '你',
    role: '用户',
    time: '样例时间',
    align: 'end',
    body: '输出 Markdown 报告，严重级别分高/中/低，只做防御性审查。',
  },
  {
    id: 4,
    author: '样例项目经理',
    role: '项目经理',
    time: '样例时间',
    align: 'start',
    body: '信息已足够。我将按「输入校验审查」与「密钥与鉴权审查」两个岗位分别派单。',
  },
]

const STEPS: StepItem[] = [
  { key: 'brief', label: '选择任务书', description: '本地 .md，原文留档', status: 'done' },
  { key: 'discuss', label: '与项目经理沟通', description: '澄清问答与有效目标', status: 'current' },
  { key: 'dispatch', label: '派单上下文', description: '岗位拆分与上下文版本', status: 'pending' },
  { key: 'work', label: '各人领取与产物', description: '真实回执与工作产物', status: 'pending' },
  { key: 'signoff', label: '签收或退回', description: '按验收条件核对', status: 'pending' },
]

export function PathPrototype() {
  const toast = useToast()
  const [step, setStep] = useState('discuss')
  const [turns, setTurns] = useState<Turn[]>(INITIAL_TURNS)
  const [draft, setDraft] = useState('')
  const [checks, setChecks] = useState<ChecklistItem[]>(SAMPLE_ACCEPTANCE)

  const send = (kind: 'dispatch' | 'hold') => {
    const text = draft.trim()
    if (text) {
      setTurns((current) => [
        ...current,
        { id: current.length + 1, author: '你', role: '用户', time: '样例时间', align: 'end', body: text },
      ])
      setDraft('')
    }
    if (kind === 'dispatch') {
      toast.push({ tone: 'info', title: '样例：结束沟通并进入派发', description: '真实实现需以派发回执确认。' })
      setStep('dispatch')
    } else {
      toast.push({ tone: 'warning', title: '样例：信息不足，继续讨论', description: '真实实现需保留在讨论态。' })
    }
  }

  const toggleCheck = (key: string, next: ChecklistStatus) => {
    setChecks((current) => current.map((item) => (item.key === key ? { ...item, status: next } : item)))
  }

  return (
    <>
      <PageHeader
        title="固定目标主路径"
        subtitle="任务书 → 经理沟通 → 派单上下文 → 各人领取与产物 → 签收或退回"
        meta={
          <>
            <Badge tone="warning">原型样例</Badge>
            <Badge tone="neutral" outline>
              非真实业务状态
            </Badge>
          </>
        }
        actions={
          <>
            <Button size="sm" variant="ghost" onClick={() => setStep('discuss')}>
              回到沟通
            </Button>
            <Button size="sm" onClick={() => toast.push({ tone: 'success', title: '样例通知', description: '组件行为演示' })}>
              触发通知
            </Button>
          </>
        }
      />

      <div className="cw-page">
        <Stepper items={STEPS} onSelect={setStep} ariaLabel="主路径阶段" />

        <Section title="① 任务书（原文留档）">
          <Card
            title="本地 Markdown 任务书"
            subtitle="派发后仍保留原始 MD，退出重开可找回"
            actions={<Badge tone="info">原文</Badge>}
          >
            <KeyValue
              items={[
                { key: 'path', label: '路径', value: SAMPLE_BRIEF_PATH, mono: true },
                { key: 'nature', label: '性质', value: '防御性代码审查，不制作漏洞利用' },
                { key: 'scope', label: '范围', value: '自带合成小项目，不接触真实用户数据' },
              ]}
            />
            <div style={{ marginTop: 'var(--cw-space-4)' }}>
              <CodeBlock code={SAMPLE_BRIEF} title={SAMPLE_BRIEF_PATH} language="markdown" maxHeight={200} wrap />
            </div>
          </Card>
        </Section>

        <Section title="② 与项目经理沟通">
          <Card
            title="澄清问答"
            subtitle="需求已明确或用户显式指令时结束沟通；信息不足则留在讨论"
            actions={<StatusBadge status={step === 'dispatch' ? 'ready' : 'draft'} label={step === 'dispatch' ? '可派发' : '讨论中'} />}
          >
            <MessageList ariaLabel="沟通记录">
              {turns.map((turn) => (
                <MessageItem key={turn.id} author={turn.author} role={turn.role} time={turn.time} align={turn.align}>
                  {turn.body}
                </MessageItem>
              ))}
            </MessageList>
            <div className="cw-stack" style={{ marginTop: 'var(--cw-space-4)' }}>
              <Field label="补充说明" htmlFor="preview-reply" hint="样例输入框，不会发送真实请求">
                <TextArea
                  id="preview-reply"
                  rows={3}
                  value={draft}
                  placeholder="向项目经理补充范围、约束或验收口径"
                  onChange={(event) => setDraft(event.target.value)}
                />
              </Field>
              <div className="cw-row cw-row--end">
                <Button variant="ghost" onClick={() => send('hold')}>
                  信息不足，继续讨论
                </Button>
                <Button variant="primary" onClick={() => send('dispatch')}>
                  结束沟通并派发
                </Button>
              </div>
              <Banner
                tone="info"
                title="两种转换都需真实回执"
                description="「需求已明确」与「用户显式指令」都要以真实交互验证；仅切换前端状态不算通过。"
              />
            </div>
          </Card>
        </Section>

        <Section title="③ 派单上下文">
          <Card title="岗位拆分与上下文版本" subtitle="各人只取得自己所需的原文或剪裁信息、范围、目标、约束与验收">
            <DataTable
              ariaLabel="派单上下文"
              rows={SAMPLE_DISPATCH}
              rowKey={(row) => row.employee}
              columns={[
                { key: 'employee', header: '员工' },
                { key: 'post', header: '岗位' },
                { key: 'scope', header: '范围' },
                { key: 'goal', header: '目标' },
                { key: 'constraints', header: '约束' },
                { key: 'acceptance', header: '验收' },
                { key: 'contextVersion', header: '上下文版本', mono: true },
              ]}
            />
            <div style={{ marginTop: 'var(--cw-space-4)' }}>
              <KeyValue
                items={[
                  { key: 'goal', label: '有效目标', value: '完成合成小项目的防御性安全审计并输出报告' },
                  { key: 'constraints', label: '约束', value: '只读审查；不制作漏洞利用；不接触真实用户数据' },
                  { key: 'acceptance', label: '验收', value: '覆盖指定模块、逐条可定位、输出可读报告' },
                  { key: 'version', label: '派发时上下文版本', value: 'ctx-3（样例）', mono: true },
                ]}
              />
            </div>
          </Card>
        </Section>

        <Section title="④ 各人领取与产物">
          <div className="cw-grid">
            {SAMPLE_DISPATCH.map((row, index) => (
              <Card
                key={row.employee}
                title={row.employee}
                subtitle={row.post}
                actions={<StatusBadge status={index === 0 ? 'running' : 'awaiting_signoff'} />}
              >
                <KeyValue
                  items={[
                    { key: 'claim', label: '领取回执', value: index === 0 ? '样例：已收到派单' : '样例：待领取' },
                    { key: 'session', label: '原生会话', value: '样例：待真实启动回执', mono: true },
                    { key: 'artifact', label: '工作产物', value: index === 0 ? '样例：审查报告草稿' : '—' },
                  ]}
                />
                <div style={{ marginTop: 'var(--cw-space-3)' }}>
                  <Progress value={index === 0 ? 60 : 20} label="样例进度" />
                </div>
              </Card>
            ))}
          </div>
          <Banner
            tone="warning"
            title="通过依据"
            description="以真实的员工收件/领取、与本员工执行匹配的原生启动及实际工作产物为准；仅把状态改为已领取/已启动不通过。"
          />
          <Banner
            tone="neutral"
            title="失败与重复派发"
            description="验证失败保留草案与任务；重复派发需可识别并给出提示，不静默覆盖。"
          />
        </Section>

        <Section title="⑤ 签收或退回">
          <Card title="验收条件" subtitle="逐条核对后签收；不满足则退回返工">
            <Checklist items={checks} onToggle={toggleCheck} ariaLabel="验收条件" />
            <div className="cw-row cw-row--end" style={{ marginTop: 'var(--cw-space-4)' }}>
              <Button
                variant="danger"
                onClick={() => toast.push({ tone: 'danger', title: '样例：退回返工', description: '真实实现需记录退回原因与版本。' })}
              >
                退回返工
              </Button>
              <Button
                variant="primary"
                onClick={() => toast.push({ tone: 'success', title: '样例：签收', description: '真实实现需写入验收结论。' })}
              >
                签收
              </Button>
            </div>
          </Card>
        </Section>
      </div>
    </>
  )
}
