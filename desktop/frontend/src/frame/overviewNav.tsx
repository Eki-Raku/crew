import type { ReactNode } from 'react'
import { goalRows, orderLanes, scopeKey } from './overview'
import type { Lane, Scope } from './overview'
import { Chip, onNavKeys } from './overviewParts'
import type { OverviewCtx } from './overviewParts'

/**
 * 左栏：只负责「我在哪、换到哪」。
 * 第一项回到项目总览；中间是任务书（需要你推进的在前，后跟一个状态词）；最后是项目级的固定目标、团队、材料。
 */
export function OverviewNav({ ctx, lanes }: { ctx: OverviewCtx; lanes: Lane[] }) {
  const { project } = ctx
  const ordered = orderLanes(lanes)
  const goals = goalRows(project)
  const employees = (project.employees ?? []).filter((e) => e.enabled)
  const materials = project.materials ?? []
  return (
    <div className="ov-nav" onKeyDown={onNavKeys}>
      <ul className="ov-nav__list">
        <NavItem ctx={ctx} scope={{ kind: 'overview' }} label="项目总览" />
      </ul>

      <div className="ov-nav__group" id="ov-nav-cases">
        任务书<span className="ov-nav__count">{lanes.length}</span>
      </div>
      {ordered.length > 0 ? (
        <ul className="ov-nav__list" aria-labelledby="ov-nav-cases">
          {ordered.map((lane) => (
            <NavItem
              key={lane.c.id}
              ctx={ctx}
              scope={{ kind: 'case', id: lane.c.id }}
              label={lane.c.title}
              hint={<Chip tone={lane.focus.tone}>{lane.focus.word}</Chip>}
              hintText={lane.focus.word}
            />
          ))}
        </ul>
      ) : (
        <p className="ov-nav__empty">还没有任务书</p>
      )}

      <div className="ov-nav__group" id="ov-nav-project">
        项目
      </div>
      <ul className="ov-nav__list" aria-labelledby="ov-nav-project">
        <NavItem ctx={ctx} scope={{ kind: 'goals' }} label="固定目标" count={goals.length} />
        <NavItem ctx={ctx} scope={{ kind: 'team' }} label="团队与渠道" count={employees.length} countUnit="人" />
        <NavItem ctx={ctx} scope={{ kind: 'materials' }} label="项目材料" count={materials.length} />
      </ul>
    </div>
  )
}

function NavItem({
  ctx,
  scope,
  label,
  hint,
  hintText,
  count,
  countUnit = '项',
}: {
  ctx: OverviewCtx
  scope: Scope
  label: string
  hint?: ReactNode
  hintText?: string
  count?: number
  countUnit?: string
}) {
  const current = scopeKey(ctx.scope) === scopeKey(scope)
  const name = [label, hintText, count !== undefined ? `${count} ${countUnit}` : null].filter(Boolean).join(' · ')
  return (
    <li>
      <button
        type="button"
        className="ov-nav__item"
        data-nav-item
        aria-current={current ? 'page' : undefined}
        aria-label={name}
        title={label}
        onClick={() => {
          ctx.setScope(scope)
          ctx.select(undefined)
        }}
      >
        <span className="ov-nav__label">{label}</span>
        {hint}
        {count !== undefined ? <span className="ov-nav__num">{count}</span> : null}
      </button>
    </li>
  )
}
