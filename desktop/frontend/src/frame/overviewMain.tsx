import {
  START_TITLE,
  employeeOf,
  employeeWork,
  formatBytes,
  goalRows,
  lanePhases,
  materialRefs,
  orderLanes,
  projectPhase,
  triggerText,
} from './overview'
import type { Lane, Selection, WorkRow } from './overview'
import { Chip, LinkButton, PhaseSteps, Section, When, WorkRowItem, isSelected, onNavKeys, rowTime } from './overviewParts'
import type { OverviewCtx } from './overviewParts'

/**
 * 中栏：当前工作范围的工作区。
 * 项目总览 = 项目现状 + 开工入口 + 按任务书分组的推进看板；其余范围是对应功能的只读视图。
 */
export function OverviewMain({ ctx, lanes }: { ctx: OverviewCtx; lanes: Lane[] }) {
  const { scope } = ctx
  return (
    <div className="ov-main" onKeyDown={onNavKeys}>
      {scope.kind === 'overview' ? <ProjectBoard ctx={ctx} lanes={lanes} /> : null}
      {scope.kind === 'case' ? <CaseView ctx={ctx} lane={lanes.find((l) => l.c.id === scope.id)} /> : null}
      {scope.kind === 'goals' ? <GoalsView ctx={ctx} /> : null}
      {scope.kind === 'team' ? <TeamView ctx={ctx} /> : null}
      {scope.kind === 'materials' ? <MaterialsView ctx={ctx} /> : null}
    </div>
  )
}

function peersOf(rows: WorkRow[]) {
  return rows.map((r) => rowTime(r)?.at)
}

// ---------------- 项目总览 ----------------

function ProjectBoard({ ctx, lanes }: { ctx: OverviewCtx; lanes: Lane[] }) {
  const { project } = ctx
  const goals = goalRows(project)
  const phase = projectPhase(project, lanes, goals)
  const ordered = orderLanes(lanes)
  const open = ordered.filter((l) => l.focus.rank < 5)
  const done = ordered.filter((l) => l.focus.rank >= 5)
  const team = (project.employees ?? []).filter((e) => e.enabled).length
  const facts = [
    lanes.length > 0 ? `${lanes.length} 份任务书` : null,
    goals.length > 0 ? `${goals.length} 项固定目标` : null,
    team > 0 ? `团队 ${team} 人` : null,
    project.directory ? `目录「${project.directory}」` : null,
  ].filter(Boolean)

  return (
    <div className="ov-page">
      <header className="ov-hero">
        <h2 className="ov-hero__title">{phase.title}</h2>
        {facts.length > 0 ? <p className="ov-hero__facts">{facts.join(' · ')}</p> : null}
      </header>

      {phase.setup ? <SetupPath ctx={ctx} need={phase.setup} /> : <StartStrip ctx={ctx} />}

      {open.length > 0 ? (
        <Section title="推进中的任务书" count={open.length}>
          <div className="ov-lanes">
            {open.map((lane) => (
              <LaneCard key={lane.c.id} ctx={ctx} lane={lane} />
            ))}
          </div>
        </Section>
      ) : null}

      {goals.length > 0 ? (
        <Section
          title="固定目标"
          count={goals.length}
          action={<LinkButton onClick={() => ctx.setScope({ kind: 'goals' })}>全部固定目标</LinkButton>}
        >
          <ul className="ov-rows">
            {goals.map((row) => (
              <WorkRowItem key={row.task.id} ctx={ctx} row={row} peers={peersOf(goals)} compact />
            ))}
          </ul>
        </Section>
      ) : null}

      {done.length > 0 ? (
        <details className="ov-done">
          <summary>已完成的任务书 {done.length}</summary>
          <div className="ov-lanes">
            {done.map((lane) => (
              <LaneCard key={lane.c.id} ctx={ctx} lane={lane} />
            ))}
          </div>
        </details>
      ) : null}
    </div>
  )
}

/** 首次进入：按顺序先配团队，再导入任务书；未就绪的步骤不能越过 */
function SetupPath({ ctx, need }: { ctx: OverviewCtx; need: 'team' | 'brief' }) {
  const steps: { what: 'team' | 'brief'; title: string; text: string }[] = [
    { what: 'team', title: '配置团队', text: '建岗位，添加项目经理和执行员工，为每人选订阅渠道与模型。' },
    { what: 'brief', title: '导入任务书', text: '选择 Markdown 任务书并指定项目经理，先和经理沟通需求。' },
  ]
  return (
    <ol className="ov-setup" aria-label="开工步骤">
      {steps.map((s, i) => {
        const done = need === 'brief' && s.what === 'team'
        const current = s.what === need
        const key = `start:${s.what}`
        return (
          <li key={s.what} className={`ov-setup__step${current ? ' ov-setup__step--current' : ''}${done ? ' ov-setup__step--done' : ''}`}>
            <span className="ov-setup__num" aria-hidden="true">
              {done ? '✓' : i + 1}
            </span>
            <span className="ov-setup__body">
              <span className="ov-setup__title">{s.title}</span>
              <span className="ov-setup__text">{done ? '已完成' : s.text}</span>
            </span>
            {current ? (
              <button
                type="button"
                className="ov-primary"
                data-nav-item
                aria-current={isSelected(ctx, key) ? 'true' : undefined}
                onClick={() => ctx.select({ kind: 'start', what: s.what })}
              >
                {s.title}
              </button>
            ) : null}
          </li>
        )
      })}
    </ol>
  )
}

/** 已开工的项目：新建入口退到次要位置 */
function StartStrip({ ctx }: { ctx: OverviewCtx }) {
  const items: Selection[] = [
    { kind: 'start', what: 'brief' },
    { kind: 'start', what: 'goal' },
  ]
  return (
    <div className="ov-strip" role="group" aria-label="新建">
      {items.map((sel) =>
        sel.kind === 'start' ? (
          <button
            key={sel.what}
            type="button"
            className="ov-secondary"
            data-nav-item
            aria-current={isSelected(ctx, `start:${sel.what}`) ? 'true' : undefined}
            onClick={() => ctx.select(sel)}
          >
            <span aria-hidden="true">＋</span>
            {START_TITLE[sel.what]}
          </button>
        ) : null,
      )}
    </div>
  )
}

function LaneCard({ ctx, lane }: { ctx: OverviewCtx; lane: Lane }) {
  const { c } = lane
  const key = `case:${c.id}`
  const manager = employeeOf(ctx.project, c.managerId)?.name
  const meta = [lane.stage.word, manager ? `经理 ${manager}` : null].filter(Boolean).join(' · ')
  return (
    <article className={`ov-lane ov-lane--${lane.focus.tone}`} aria-label={c.title}>
      <div className="ov-lane__head">
        <button
          type="button"
          className="ov-lane__title"
          data-nav-item
          aria-current={isSelected(ctx, key) ? 'true' : undefined}
          aria-label={`任务书「${c.title}」 · ${lane.focus.word}`}
          onClick={() => ctx.select({ kind: 'case', id: c.id })}
        >
          {c.title}
        </button>
        <Chip tone={lane.focus.tone}>{lane.focus.word}</Chip>
        <span className="ov-lane__spacer" />
        <When at={lane.lastAt} label="最近" now={ctx.now} />
        <LinkButton label={`打开任务书「${c.title}」`} onClick={() => ctx.setScope({ kind: 'case', id: c.id })}>
          打开
        </LinkButton>
      </div>
      <div className="ov-lane__meta">
        <PhaseSteps status={lanePhases(lane)} />
        <span className="ov-lane__stage">{meta}</span>
      </div>
      {lane.rows.length > 0 ? (
        <ul className="ov-rows">
          {lane.rows.map((row) => (
            <WorkRowItem key={row.task.id} ctx={ctx} row={row} peers={peersOf(lane.rows)} compact />
          ))}
        </ul>
      ) : null}
    </article>
  )
}

// ---------------- 任务书 ----------------

function CaseView({ ctx, lane }: { ctx: OverviewCtx; lane?: Lane }) {
  if (!lane) {
    return (
      <div className="ov-page">
        <p className="ov-empty">这份任务书已不在当前项目中。</p>
        <LinkButton onClick={() => ctx.setScope({ kind: 'overview' })}>回到项目总览</LinkButton>
      </div>
    )
  }
  const { c } = lane
  const manager = employeeOf(ctx.project, c.managerId)?.name
  const turns = c.turns ?? []
  const turnPeers = turns.map((t) => t.at)
  return (
    <div className="ov-page">
      <header className="ov-pagehead">
        <LinkButton onClick={() => ctx.setScope({ kind: 'overview' })}>项目总览</LinkButton>
        <span className="ov-crumb" aria-hidden="true">
          /
        </span>
        <h2 className="ov-pagehead__title">
          <button
            type="button"
            className="ov-titlebtn"
            data-nav-item
            aria-current={isSelected(ctx, `case:${c.id}`) ? 'true' : undefined}
            onClick={() => ctx.select({ kind: 'case', id: c.id })}
          >
            {c.title}
          </button>
        </h2>
        <Chip tone={lane.stage.tone}>{lane.stage.word}</Chip>
      </header>
      <PhaseSteps status={lanePhases(lane)} large />

      {c.plan ? (
        <Section title={`派单 · 方案 v${c.plan.version}`} count={lane.rows.length}>
          <ul className="ov-rows">
            {lane.rows.map((row) => (
              <WorkRowItem key={row.task.id} ctx={ctx} row={row} peers={peersOf(lane.rows)} />
            ))}
          </ul>
          <details className="ov-more">
            <summary>方案要点 · {triggerText(c.plan.trigger)}</summary>
            <p className="ov-para">{c.plan.objective}</p>
            <ListBlock title="约束" items={c.plan.constraints} />
            <ListBlock title="验收" items={c.plan.acceptance} />
          </details>
        </Section>
      ) : null}

      <Section title="与经理沟通" count={turns.length}>
        {turns.length > 0 ? (
          <ol className="ov-turns">
            {turns.map((t, i) => (
              <li key={t.id} className={`ov-turn${t.failed ? ' ov-turn--failed' : ''}`}>
                <div className="ov-turn__head">
                  <span className="ov-turn__n">第 {i + 1} 轮</span>
                  {t.action === 'dispatch' ? <Chip tone="info">结束沟通</Chip> : null}
                  {i === turns.length - 1 ? <Chip tone="neutral">最新</Chip> : null}
                  <span className="ov-lane__spacer" />
                  {t.failed ? (
                    <span className="ov-turn__fail">经理回复失败 · 无回复记录</span>
                  ) : (
                    <When at={t.at} label="经理回复" peers={turnPeers} now={ctx.now} />
                  )}
                </div>
                <p className="ov-turn__you">
                  <span className="ov-turn__who">你</span>
                  {t.text.trim() !== '' ? t.text : <em className="ov-turn__none">（导入任务书后首次请经理阅读）</em>}
                </p>
                {t.reply ? (
                  <p className="ov-turn__mgr">
                    <span className="ov-turn__who">{manager ?? '经理'}</span>
                    {t.reply}
                  </p>
                ) : null}
                {t.questions && t.questions.length > 0 ? (
                  <details className="ov-more">
                    <summary>经理的 {t.questions.length} 个问题</summary>
                    <ol className="ov-list">
                      {t.questions.map((q) => (
                        <li key={q}>{q}</li>
                      ))}
                    </ol>
                  </details>
                ) : null}
              </li>
            ))}
          </ol>
        ) : (
          <p className="ov-empty">还没有和经理沟通。</p>
        )}
      </Section>

      {c.brief ? (
        <Section title="任务书原文">
          <details className="ov-more">
            <summary>
              {c.brief.name} · {formatBytes(c.brief.bytes)}
            </summary>
            <pre className="ov-pre">{c.brief.markdown}</pre>
          </details>
        </Section>
      ) : null}
    </div>
  )
}

function ListBlock({ title, items }: { title: string; items?: string[] }) {
  if (!items || items.length === 0) return null
  return (
    <div className="ov-listblock">
      <div className="ov-listblock__title">{title}</div>
      <ul className="ov-list">
        {items.map((i) => (
          <li key={i}>{i}</li>
        ))}
      </ul>
    </div>
  )
}

// ---------------- 固定目标 ----------------

function GoalsView({ ctx }: { ctx: OverviewCtx }) {
  const goals = goalRows(ctx.project)
  return (
    <div className="ov-page">
      <ScopeHead ctx={ctx} title="固定目标" />
      <div className="ov-strip">
        <button
          type="button"
          className="ov-secondary"
          data-nav-item
          aria-current={isSelected(ctx, 'start:goal') ? 'true' : undefined}
          onClick={() => ctx.select({ kind: 'start', what: 'goal' })}
        >
          <span aria-hidden="true">＋</span>新建固定目标任务
        </button>
      </div>
      {goals.length > 0 ? (
        <ul className="ov-rows">
          {goals.map((row) => (
            <WorkRowItem key={row.task.id} ctx={ctx} row={row} peers={peersOf(goals)} />
          ))}
        </ul>
      ) : (
        <p className="ov-empty">还没有固定目标任务。不经经理沟通、直接派给一位员工的工作放在这里。</p>
      )}
    </div>
  )
}

function ScopeHead({ ctx, title }: { ctx: OverviewCtx; title: string }) {
  return (
    <header className="ov-pagehead">
      <LinkButton onClick={() => ctx.setScope({ kind: 'overview' })}>项目总览</LinkButton>
      <span className="ov-crumb" aria-hidden="true">
        /
      </span>
      <h2 className="ov-pagehead__title">{title}</h2>
    </header>
  )
}

// ---------------- 团队与渠道 ----------------

function TeamView({ ctx }: { ctx: OverviewCtx }) {
  const { project } = ctx
  const employees = project.employees ?? []
  const positions = project.positions ?? []
  return (
    <div className="ov-page">
      <ScopeHead ctx={ctx} title="团队与渠道" />
      {employees.length === 0 ? (
        <div className="ov-strip">
          <p className="ov-empty">还没有岗位和员工。任务书沟通需要一位项目经理和至少一位执行员工。</p>
          <button
            type="button"
            className="ov-primary"
            data-nav-item
            aria-current={isSelected(ctx, 'start:team') ? 'true' : undefined}
            onClick={() => ctx.select({ kind: 'start', what: 'team' })}
          >
            配置团队
          </button>
        </div>
      ) : (
        positions.map((pos) => {
          const members = employees.filter((e) => e.positionId === pos.id)
          return (
            <Section key={pos.id} title={pos.name} count={members.length}>
              <ul className="ov-cards">
                {members.map((e) => {
                  const work = employeeWork(project, e.id)
                  const channel = project.channels.find((c) => c.id === e.channelId)?.name ?? e.channelId
                  const key = `employee:${e.id}`
                  return (
                    <li key={e.id}>
                      <button
                        type="button"
                        className="ov-card"
                        data-nav-item
                        aria-current={isSelected(ctx, key) ? 'true' : undefined}
                        onClick={() => ctx.select({ kind: 'employee', id: e.id })}
                      >
                        <span className="ov-card__title">
                          {e.name}
                          {!e.enabled ? <Chip tone="neutral">已停用</Chip> : null}
                        </span>
                        <span className="ov-card__meta">{[channel, e.model].filter(Boolean).join(' · ')}</span>
                        <span className="ov-card__meta">
                          {work.open.length > 0 ? `未结 ${work.open.length} 项` : '没有未结工作'}
                          {work.done.length > 0 ? ` · 已签收 ${work.done.length}` : ''}
                        </span>
                      </button>
                    </li>
                  )
                })}
              </ul>
            </Section>
          )
        })
      )}
      <Section title="订阅渠道" count={project.channels.length}>
        <ul className="ov-cards">
          {project.channels.map((ch) => {
            const users = employees.filter((e) => e.channelId === ch.id && e.enabled)
            const key = `channel:${ch.id}`
            return (
              <li key={ch.id}>
                <button
                  type="button"
                  className="ov-card"
                  data-nav-item
                  aria-current={isSelected(ctx, key) ? 'true' : undefined}
                  onClick={() => ctx.select({ kind: 'channel', id: ch.id })}
                >
                  <span className="ov-card__title">
                    {ch.name}
                    <Chip tone={ch.enabled === false ? 'neutral' : 'done'}>{ch.enabled === false ? '未启用' : '已启用'}</Chip>
                  </span>
                  <span className="ov-card__meta">{users.length > 0 ? users.map((u) => u.name).join('、') : '没有员工使用'}</span>
                </button>
              </li>
            )
          })}
        </ul>
      </Section>
    </div>
  )
}

// ---------------- 项目材料 ----------------

function MaterialsView({ ctx }: { ctx: OverviewCtx }) {
  const { project } = ctx
  const materials = project.materials ?? []
  return (
    <div className="ov-page">
      <ScopeHead ctx={ctx} title="项目材料" />
      {project.directory ? <p className="ov-hero__facts">项目目录「{project.directory}」下的文件，派单时随附给员工。</p> : null}
      {materials.length > 0 ? (
        <ul className="ov-rows">
          {materials.map((m) => {
            const refs = materialRefs(project, m.path)
            const key = `material:${m.path}`
            return (
              <li key={m.path}>
                <button
                  type="button"
                  className="ov-row ov-row--file"
                  data-nav-item
                  aria-current={isSelected(ctx, key) ? 'true' : undefined}
                  onClick={() => ctx.select({ kind: 'material', path: m.path })}
                >
                  <span className="ov-row__main">
                    <span className="ov-row__title">{m.path}</span>
                  </span>
                  <span className="ov-row__who">{refs.length > 0 ? `${refs.length} 份派单引用` : '未被派单引用'}</span>
                  <span className="ov-row__ver" title={`版本 ${m.version}`}>
                    {m.version.slice(0, 8)}
                  </span>
                  <span className="ov-row__time">{formatBytes(m.bytes)}</span>
                </button>
              </li>
            )
          })}
        </ul>
      ) : (
        <p className="ov-empty">项目目录下还没有材料。</p>
      )}
    </div>
  )
}
