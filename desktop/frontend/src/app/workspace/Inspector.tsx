import { Badge, Collapsible } from '../../components'
import type { DisclosureProps, InspectorProps, InspectorSectionProps } from './types'

const MAX_FACTS = 6

/**
 * 右栏检查器：身份行（只出现一次）→ 关键事实（≤6 行）→ 分节 / 按需披露 → 编辑态底栏。
 * 右栏只做参考与按需披露；主操作留在中栏 ActionBar。
 */
export function Inspector({ kind, title, status, facts, children, footer }: InspectorProps) {
  const shownFacts = facts?.slice(0, MAX_FACTS) ?? []
  return (
    <div className="cw-insp">
      <header className="cw-insp__identity">
        <span className="cw-insp__kind">{kind}</span>
        <div className="cw-insp__title-row">
          <h2 className="cw-insp__title">{title}</h2>
          {status ? (
            <Badge tone={status.tone ?? 'neutral'}>
              {status.symbol ? <span aria-hidden="true">{status.symbol} </span> : null}
              {status.label}
            </Badge>
          ) : null}
        </div>
      </header>
      {shownFacts.length > 0 ? (
        <dl className="cw-insp__facts">
          {shownFacts.map((fact) => (
            <div key={fact.label} className="cw-insp__fact">
              <dt>{fact.label}</dt>
              <dd>{fact.value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      {children ? <div className="cw-insp__sections">{children}</div> : null}
      {footer ? <footer className="cw-insp__footer">{footer}</footer> : null}
    </div>
  )
}

export function InspectorSection({ title, action, children }: InspectorSectionProps) {
  return (
    <section className="cw-inspector-section" aria-label={title}>
      <div className="cw-inspector-section__header">
        <h3 className="cw-inspector-section__title">{title}</h3>
        {action}
      </div>
      {children}
    </section>
  )
}

/** 按需披露：原文、路径、技术回执默认折叠。 */
export function Disclosure({ title, meta, defaultOpen = false, children }: DisclosureProps) {
  return (
    <Collapsible className="cw-disclosure" title={title} meta={meta} defaultOpen={defaultOpen}>
      {children}
    </Collapsible>
  )
}
