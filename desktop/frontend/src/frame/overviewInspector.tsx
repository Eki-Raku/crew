import { useState } from 'react'
import type { ReactNode } from 'react'
import { formatEventTimeRaw } from '@/app/time'
import { channelQuotaText } from './chrome'
import type { SnapExecution, SnapTask } from './chrome'
import {
  START_TITLE,
  assignmentOf,
  briefReadiness,
  buildActivity,
  caseRows,
  caseStage,
  employeeOf,
  employeeWork,
  formatBytes,
  goalReadiness,
  latestOf,
  materialRefs,
  positionName,
  taskSource,
  taskState,
  triggerText,
} from './overview'
import type { Check, Selection } from './overview'
import { Chip, Facts, LinkButton, RealActions, Section, When, WorkRowItem, onNavKeys, rowTime, runTime } from './overviewParts'
import type { OverviewCtx } from './overviewParts'
import { modelLabel } from './modelLabel'

/**
 * 右栏：先说选了什么、现在什么状态，再给依据和下一步，原始记录放最后。
 * 没有选中对象时，显示当前工作范围的概况与最近动态。
 */
export function OverviewInspector({ ctx }: { ctx: OverviewCtx }) {
  const sel = ctx.selection
  return (
    <div className="ov-insp" onKeyDown={onNavKeys}>
      {!sel ? <ScopeSummary ctx={ctx} /> : null}
      {sel?.kind === 'case' ? <CaseInspector ctx={ctx} id={sel.id} /> : null}
      {sel?.kind === 'task' ? <TaskInspector key={sel.id} ctx={ctx} id={sel.id} /> : null}
      {sel?.kind === 'employee' ? <EmployeeInspector ctx={ctx} id={sel.id} /> : null}
      {sel?.kind === 'channel' ? <ChannelInspector ctx={ctx} id={sel.id} /> : null}
      {sel?.kind === 'material' ? <MaterialInspector ctx={ctx} path={sel.path} /> : null}
      {sel?.kind === 'start' ? <StartInspector ctx={ctx} what={sel.what} /> : null}
    </div>
  )
}

function Head({
  kicker,
  title,
  sub,
  chip,
  onClear,
}: {
  kicker: string
  title: string
  sub?: ReactNode
  chip?: ReactNode
  onClear?: () => void
}) {
  return (
    <header className="ov-ihead">
      <div className="ov-ihead__kicker">
        {kicker}
        {onClear ? (
          <button type="button" className="ov-ihead__clear" aria-label="取消选中" title="取消选中" onClick={onClear}>
            ×
          </button>
        ) : null}
      </div>
      <h2 className="ov-ihead__title">{title}</h2>
      {sub ? <div className="ov-ihead__sub">{sub}</div> : null}
      {chip ? <div className="ov-ihead__state">{chip}</div> : null}
    </header>
  )
}

function Next({ children }: { children: ReactNode }) {
  return <p className="ov-next">{children}</p>
}

// ---------------- 未选中：范围概况 ----------------

function ScopeSummary({ ctx }: { ctx: OverviewCtx }) {
  const { scope } = ctx
  if (scope.kind === 'case') return <CaseInspector ctx={ctx} id={scope.id} asScope />
  if (scope.kind === 'team') return <TeamSummary ctx={ctx} />
  if (scope.kind === 'goals') return <StartInspector ctx={ctx} what="goal" asScope />
  if (scope.kind === 'materials') return <MaterialsSummary ctx={ctx} />
  return <ProjectSummary ctx={ctx} />
}

function ProjectSummary({ ctx }: { ctx: OverviewCtx }) {
  const { project } = ctx
  const activity = buildActivity(project)
  const [all, setAll] = useState(false)
  const shown = all ? activity : activity.slice(0, 8)
  return (
    <>
      <Head kicker="项目" title={project.name} sub={project.directory ? `目录「${project.directory}」` : undefined} />
      <Section title="最近动态" count={activity.length > 0 ? activity.length : undefined}>
        {activity.length > 0 ? (
          <>
            <ol className="ov-feed">
              {shown.map((a) => (
                <li key={a.key}>
                  <button
                    type="button"
                    className="ov-feed__item"
                    data-nav-item
                    onClick={() => ctx.select(a.target)}
                  >
                    <When at={a.at} now={ctx.now} peers={shown.map((x) => x.at)} />
                    <span className="ov-feed__text">{a.text}</span>
                  </button>
                </li>
              ))}
            </ol>
            {activity.length > shown.length || all ? (
              <LinkButton onClick={() => setAll(!all)}>{all ? '收起' : `显示全部 ${activity.length} 条`}</LinkButton>
            ) : null}
          </>
        ) : (
          <p className="ov-empty">还没有动态。经理回复、员工领取、交付与签收会按发生时间列在这里。</p>
        )}
      </Section>
    </>
  )
}

function TeamSummary({ ctx }: { ctx: OverviewCtx }) {
  return (
    <>
      <Head kicker="团队与渠道" title="能否开工" />
      <CheckList checks={briefReadiness(ctx.project)} />
    </>
  )
}

function MaterialsSummary({ ctx }: { ctx: OverviewCtx }) {
  const materials = ctx.project.materials ?? []
  return (
    <>
      <Head kicker="项目材料" title={ctx.project.directory ? `目录「${ctx.project.directory}」` : '项目目录'} />
      <Facts
        rows={[
          { label: '文件', value: `${materials.length} 份` },
          { label: '用途', value: '派单时随附给员工，派单记录材料当时的版本。' },
        ]}
      />
    </>
  )
}

function CheckList({ checks }: { checks: Check[] }) {
  return (
    <ul className="ov-checks" aria-label="开工条件">
      {checks.map((c) => (
        <li key={c.label} className={`ov-check ov-check--${c.ok ? 'ok' : 'no'}`}>
          <span className="ov-check__mark" aria-hidden="true">
            {c.ok ? '✓' : '○'}
          </span>
          <span className="ov-check__label">{c.label}</span>
          <span className="ov-check__detail">{c.detail}</span>
          <span className="ov-sr">{c.ok ? '已满足' : '未满足'}</span>
        </li>
      ))}
    </ul>
  )
}

// ---------------- 任务书 ----------------

function CaseInspector({ ctx, id, asScope = false }: { ctx: OverviewCtx; id: string; asScope?: boolean }) {
  const { project } = ctx
  const c = project.cases.find((x) => x.id === id)
  if (!c) return <Gone ctx={ctx} />
  const stage = caseStage(c, project.tasks)
  const rows = caseRows(project, c)
  const manager = employeeOf(project, c.managerId)?.name
  const crew = (c.employeeIds ?? []).map((e) => employeeOf(project, e)?.name).filter(Boolean)
  const turns = c.turns ?? []
  const lastOk = [...turns].reverse().find((t) => !t.failed)
  const failed = turns.filter((t) => t.failed).length

  let next: string
  let actions: string[] = []
  if (c.state === 'ready_to_dispatch') {
    next = `方案 v${c.planVersion} 已定稿，派发后 ${rows.length} 位员工各领一份派单。`
    actions = [`派发方案 v${c.planVersion}（${rows.length} 份派单）`]
  } else if (c.state === 'discussing') {
    next = c.lastTurn?.failed ? '经理上一轮回复失败，可以重新发送。' : c.lastTurn?.replied ? '经理在等你答复。' : '还没有和经理沟通。'
    actions = ['回复经理', '结束沟通并生成派单']
  } else if (c.state === 'manager_running') {
    next = '经理正在处理你的上一条消息。'
  } else {
    const open = rows.filter((r) => r.task.state !== 'accepted')
    next = open.length === 0 ? '全部派单已签收。' : `已派发。${open.map((r) => `「${r.task.title}」${r.state.word}`).join('，')}。`
  }

  return (
    <>
      <Head
        kicker="任务书"
        title={c.title}
        sub={[manager ? `经理 ${manager}` : null, crew.length > 0 ? `员工 ${crew.join('、')}` : null].filter(Boolean).join(' · ')}
        chip={<Chip tone={stage.tone}>{stage.word}</Chip>}
        onClear={asScope ? undefined : () => ctx.select(undefined)}
      />
      <Next>{next}</Next>
      <RealActions items={actions} />
      {ctx.scope.kind !== 'case' || ctx.scope.id !== c.id ? (
        <LinkButton onClick={() => ctx.setScope({ kind: 'case', id: c.id })}>在中栏打开这份任务书</LinkButton>
      ) : null}

      {rows.length > 0 ? (
        <Section title={c.plan ? `派单 · 方案 v${c.plan.version}` : '派单'} count={rows.length}>
          <ul className="ov-rows ov-rows--tight">
            {rows.map((r) => (
              <WorkRowItem key={r.task.id} ctx={ctx} row={r} peers={rows.map((x) => rowTime(x)?.at)} compact />
            ))}
          </ul>
        </Section>
      ) : null}

      <Section title="依据">
        <Facts
          rows={[
            { label: '任务书', value: c.brief ? `${c.brief.name} · ${formatBytes(c.brief.bytes)}` : null },
            {
              label: '沟通',
              value: `${turns.length - failed} 轮${failed > 0 ? `（另有 ${failed} 轮经理回复失败）` : ''}`,
            },
            { label: '最近回复', value: lastOk?.at ? <When at={lastOk.at} now={ctx.now} /> : null },
            { label: '方案', value: c.plan ? `v${c.plan.version} · ${triggerText(c.plan.trigger)}` : '尚未生成' },
          ]}
        />
      </Section>

      <details className="ov-more ov-tech">
        <summary>技术详情</summary>
        <Facts
          rows={[
            { label: '任务书编号', value: c.id },
            { label: '状态原值', value: c.state },
            { label: '最近回复原始记录', value: formatEventTimeRaw(lastOk?.at) },
            { label: '登记序号', value: lastOk?.seq ?? null },
          ]}
        />
      </details>
    </>
  )
}

function Gone({ ctx }: { ctx: OverviewCtx }) {
  return (
    <>
      <Head kicker="已选对象" title="不在当前项目中" onClear={() => ctx.select(undefined)} />
      <p className="ov-empty">切换项目后，之前选中的对象不再适用。</p>
    </>
  )
}

// ---------------- 任务 ----------------

function taskNext(task: SnapTask, run: SnapExecution | undefined): { text: string; actions: string[] } {
  const v = run ? `v${run.ordinal}` : ''
  switch (task.state) {
    case 'awaiting_review':
      return { text: `${run?.employee ?? '员工'} 已交付 ${v}，等你核验后签收或退回。`, actions: [`签收 ${v}`, `退回 ${v}（需写返工要求）`] }
    case 'failed':
    case 'stopped':
    case 'unknown':
      return { text: `${v} 未完成：${run?.error ?? '执行没有成功结束。'}`, actions: ['重新派发', '换员工或渠道接续'] }
    case 'returned':
      return { text: `${v} 已退回，等待返工。`, actions: ['重新派发'] }
    case 'accepted':
      return { text: `${v} 已签收。签收记录只读。`, actions: [] }
    case 'queued':
      return task.caseId
        ? { text: '随任务书整体派发，派发后员工领取。', actions: [] }
        : { text: '还没有指派员工。', actions: ['派发给…'] }
    default:
      return { text: `${run?.employee ?? '员工'} 正在执行 ${v}。`, actions: ['停止执行'] }
  }
}

function TaskInspector({ ctx, id }: { ctx: OverviewCtx; id: string }) {
  const { project } = ctx
  const task = project.tasks.find((t) => t.id === id)
  const runs = task?.executions ?? []
  const latest = task ? latestOf(task) : undefined
  const [viewId, setViewId] = useState<string | undefined>(latest?.id)
  if (!task) return <Gone ctx={ctx} />
  const view = runs.find((r) => r.id === viewId) ?? latest
  const state = taskState(task)
  const owner = assignmentOf(project, task.id)
  const ownerName = latest?.employee ?? employeeOf(project, owner?.a.employeeId)?.name
  const next = taskNext(task, latest)
  const scopeTarget = task.caseId ? ({ kind: 'case', id: task.caseId } as const) : ({ kind: 'goals' } as const)
  const inScope =
    (ctx.scope.kind === 'case' && ctx.scope.id === task.caseId) || (ctx.scope.kind === 'goals' && !task.caseId)

  return (
    <>
      <Head
        kicker={task.caseId ? '派单' : '固定目标任务'}
        title={task.title}
        sub={[taskSource(task), task.caseVersion ? `方案 v${task.caseVersion}` : null].filter(Boolean).join(' · ')}
        chip={
          <>
            <Chip tone={state.tone}>{state.word}</Chip>
            {ownerName ? <span className="ov-ihead__who">{ownerName}</span> : null}
          </>
        }
        onClear={() => ctx.select(undefined)}
      />
      <Next>{next.text}</Next>
      <RealActions items={next.actions} />
      {!inScope ? (
        <LinkButton onClick={() => ctx.setScope(scopeTarget)}>
          {task.caseId ? `在中栏打开「${task.caseTitle}」` : '在中栏打开固定目标'}
        </LinkButton>
      ) : null}

      {runs.length > 0 ? (
        <Section title="交付版本" count={runs.length}>
          <ol className="ov-versions" aria-label="交付版本">
            {[...runs].reverse().map((r) => {
              const t = runTime(r)
              const isView = r.id === view?.id
              const isLatest = r.id === latest?.id
              return (
                <li key={r.id}>
                  <button
                    type="button"
                    className="ov-version"
                    data-nav-item
                    aria-pressed={isView}
                    onClick={() => setViewId(r.id)}
                  >
                    <span className="ov-version__v">v{r.ordinal}</span>
                    <span className="ov-version__who">{r.employee ?? '员工'}</span>
                    <RunChip run={r} />
                    {isLatest ? <span className="ov-tag">最新</span> : null}
                    {isView ? <span className="ov-tag ov-tag--view">当前查看</span> : null}
                    <span className="ov-lane__spacer" />
                    {t ? <When at={t.at} label={t.label} now={ctx.now} /> : null}
                  </button>
                </li>
              )
            })}
          </ol>
          {view ? <RunDetail ctx={ctx} run={view} latest={view.id === latest?.id} /> : null}
        </Section>
      ) : null}

      <details className="ov-more">
        <summary>目标与验收条件</summary>
        {task.objective ? <p className="ov-para">{task.objective}</p> : null}
        {owner?.a.scope ? <p className="ov-para">范围：{owner.a.scope}</p> : null}
        {task.acceptance && task.acceptance.length > 0 ? (
          <ol className="ov-list">
            {task.acceptance.map((a) => (
              <li key={a}>{a}</li>
            ))}
          </ol>
        ) : null}
        {owner?.a.sources && owner.a.sources.length > 0 ? (
          <Facts
            rows={owner.a.sources.map((s) => ({
              label: '随附材料',
              value: (
                <LinkButton onClick={() => ctx.select({ kind: 'material', path: s.path })}>
                  {s.path} · {s.version.slice(0, 8)}
                </LinkButton>
              ),
            }))}
          />
        ) : null}
      </details>

      <details className="ov-more ov-tech">
        <summary>技术详情</summary>
        <Facts
          rows={[
            { label: '任务编号', value: task.id },
            { label: '执行编号', value: view?.id },
            { label: '渠道 / 模型', value: [view?.channelId, view?.model].filter(Boolean).join(' · ') },
            { label: '派单摘要', value: view?.claim?.digest ?? owner?.a.digest },
            { label: '产物版本', value: view?.artifactVersion },
            { label: '领取原始记录', value: formatEventTimeRaw(view?.claim?.at) },
            { label: '交付原始记录', value: formatEventTimeRaw(view?.delivery?.at) },
            { label: '交付登记时间', value: formatEventTimeRaw(view?.delivery?.recordedAt) },
            { label: '核验原始记录', value: formatEventTimeRaw(view?.review?.at) },
          ]}
        />
      </details>
    </>
  )
}

function RunChip({ run }: { run: SnapExecution }) {
  if (run.review) return <Chip tone={run.review.outcome === 'accepted' ? 'done' : 'attention'}>{run.review.outcome === 'accepted' ? '已签收' : '已退回'}</Chip>
  if (run.state === 'delivered') return <Chip tone="attention">待签收</Chip>
  if (run.state === 'failed' || run.state === 'stopped' || run.state === 'unknown') return <Chip tone="danger">失败</Chip>
  return <Chip tone="info">执行中</Chip>
}

/** 单个版本的有据事件：领取、交付、核验各用自己的时间；核对先后时到秒 */
function RunDetail({ ctx, run, latest }: { ctx: OverviewCtx; run: SnapExecution; latest: boolean }) {
  const claimWord =
    run.claim?.state === 'claimed' ? '已确认领取' : run.claim?.state === 'failed' ? '未确认领取' : run.claim ? '等待领取确认' : null
  return (
    <div className="ov-run" aria-label={`v${run.ordinal} 详情`}>
      {!latest ? <p className="ov-run__history">历史版本 · 只读</p> : null}
      <Facts
        rows={[
          { label: '员工', value: [run.employee, run.model].filter(Boolean).join(' · ') },
          {
            label: '领取',
            value: claimWord ? (
              <>
                {claimWord}
                {run.claim?.planVersion ? ` · 方案 v${run.claim.planVersion}` : ''}{' '}
                <When at={run.claim?.at} now={ctx.now} precision="second" />
              </>
            ) : null,
          },
          { label: '交付', value: run.delivery?.at ? <When at={run.delivery.at} now={ctx.now} precision="second" /> : null },
          {
            label: run.review?.outcome === 'returned' ? '退回' : '签收',
            value: run.review ? (
              <>
                <When at={run.review.at} now={ctx.now} precision="second" />
                <span className="ov-run__note">{run.review.note}</span>
              </>
            ) : null,
          },
          { label: '错误', value: run.error },
        ]}
      />
    </div>
  )
}

// ---------------- 员工 / 渠道 ----------------

function EmployeeInspector({ ctx, id }: { ctx: OverviewCtx; id: string }) {
  const { project } = ctx
  const e = employeeOf(project, id)
  if (!e) return <Gone ctx={ctx} />
  const work = employeeWork(project, id)
  const channel = project.channels.find((c) => c.id === e.channelId)
  const peers = [...work.open, ...work.done].map((r) => rowTime(r)?.at)
  return (
    <>
      <Head
        kicker="员工"
        title={e.name}
        sub={positionName(project, e)}
        chip={<Chip tone={e.enabled ? 'done' : 'neutral'}>{e.enabled ? '在岗' : '已停用'}</Chip>}
        onClear={() => ctx.select(undefined)}
      />
      <Facts
        rows={[
          { label: '渠道', value: channel?.name ?? e.channelId },
          { label: '模型', value: modelLabel(e.model, channel) },
          { label: '工作说明', value: e.duty },
        ]}
      />
      <RealActions items={['编辑岗位、渠道与模型', '停用员工']} />
      <Section title="未结工作" count={work.open.length}>
        {work.open.length > 0 ? (
          <ul className="ov-rows ov-rows--tight">
            {work.open.map((r) => (
              <WorkRowItem key={r.task.id} ctx={ctx} row={r} peers={peers} showSource compact />
            ))}
          </ul>
        ) : (
          <p className="ov-empty">没有未结工作。</p>
        )}
      </Section>
      {work.done.length > 0 ? (
        <details className="ov-more">
          <summary>已签收 {work.done.length}</summary>
          <ul className="ov-rows ov-rows--tight">
            {work.done.map((r) => (
              <WorkRowItem key={r.task.id} ctx={ctx} row={r} peers={peers} showSource compact />
            ))}
          </ul>
        </details>
      ) : null}
    </>
  )
}

function ChannelInspector({ ctx, id }: { ctx: OverviewCtx; id: string }) {
  const { project } = ctx
  const ch = project.channels.find((c) => c.id === id)
  if (!ch) return <Gone ctx={ctx} />
  const users = (project.employees ?? []).filter((e) => e.channelId === id)
  return (
    <>
      <Head
        kicker="订阅渠道"
        title={ch.name}
        chip={<Chip tone={ch.enabled === false ? 'neutral' : 'done'}>{ch.enabled === false ? '未启用' : '已启用'}</Chip>}
        onClear={() => ctx.select(undefined)}
      />
      <Facts
        rows={[
          { label: '使用者', value: users.length > 0 ? users.map((u) => u.name).join('、') : '没有员工使用' },
          { label: '额度', value: channelQuotaText(ch, ctx.now) },
        ]}
      />
      <RealActions items={['重新验证本机登录', ch.enabled === false ? '启用渠道' : '停用渠道']} />
    </>
  )
}

// ---------------- 材料 ----------------

function MaterialInspector({ ctx, path }: { ctx: OverviewCtx; path: string }) {
  const { project } = ctx
  const m = project.materials?.find((x) => x.path === path)
  if (!m) return <Gone ctx={ctx} />
  const refs = materialRefs(project, path)
  return (
    <>
      <Head kicker="项目材料" title={m.path} sub={`${formatBytes(m.bytes)} · 版本 ${m.version.slice(0, 8)}`} onClear={() => ctx.select(undefined)} />
      <Section title="引用它的派单" count={refs.length}>
        {refs.length > 0 ? (
          <ul className="ov-refs">
            {refs.map((r) => {
              const same = r.version === m.version
              return (
                <li key={r.taskId}>
                  <button type="button" className="ov-ref" data-nav-item onClick={() => ctx.select({ kind: 'task', id: r.taskId })}>
                    <span className="ov-ref__title">{r.title}</span>
                    <span className="ov-ref__meta">
                      来自「{r.caseTitle}」{r.employee ? ` · ${r.employee}` : ''}
                    </span>
                    <span className="ov-ref__ver">
                      {r.version ? (same ? '随附版本与现有文件一致' : `随附版本 ${r.version.slice(0, 8)}，与现有文件不同`) : '只登记路径，未随附快照'}
                    </span>
                  </button>
                </li>
              )
            })}
          </ul>
        ) : (
          <p className="ov-empty">还没有派单引用这份材料。</p>
        )}
      </Section>
      {m.text ? (
        <details className="ov-more">
          <summary>原文</summary>
          <pre className="ov-pre">{m.text}</pre>
        </details>
      ) : null}
    </>
  )
}

// ---------------- 新建入口 ----------------

type StartWhat = Extract<Selection, { kind: 'start' }>['what']

export const START_FIELDS: Record<StartWhat, { fields: string[]; then: string }> = {
  brief: {
    fields: ['任务书主题名称', 'Markdown 任务书文件（UTF-8，128 KB 内）', '指定项目经理', '参与的执行员工'],
    then: '保存后先由经理阅读并提问；你回复或结束沟通后，经理生成派单方案。',
  },
  goal: {
    fields: ['任务标题', '固定目标原文', '验收条件（每行一条，至少一条）'],
    then: '保存后在列表里派发给一位员工，不经过经理沟通。',
  },
  team: {
    fields: ['岗位名称（如「项目经理」「安全审计」）', '员工名称', '订阅渠道与模型', '专属工作说明'],
    then: '岗位名称含「经理」的员工可被指定为任务书的项目经理。',
  },
  project: {
    fields: ['项目名称', '本地项目目录'],
    then: '新项目自带 Codex 与 Antigravity 两个订阅渠道，接下来配置团队。',
  },
}

function StartInspector({ ctx, what, asScope = false }: { ctx: OverviewCtx; what: StartWhat; asScope?: boolean }) {
  const spec = START_FIELDS[what]
  const checks = what === 'brief' ? briefReadiness(ctx.project) : what === 'goal' ? goalReadiness(ctx.project) : []
  return (
    <>
      <Head kicker="新建" title={START_TITLE[what]} onClear={asScope ? undefined : () => ctx.select(undefined)} />
      {checks.length > 0 ? <CheckList checks={checks} /> : null}
      <Section title="需要填写">
        <ul className="ov-list">
          {spec.fields.map((f) => (
            <li key={f}>{f}</li>
          ))}
        </ul>
        <p className="ov-para">{spec.then}</p>
      </Section>
      <RealActions items={[START_TITLE[what]]} />
    </>
  )
}
