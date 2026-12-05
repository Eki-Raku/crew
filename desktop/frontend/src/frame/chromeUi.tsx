import { useEffect, useId, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent, ReactNode, RefObject } from 'react'
import { AGENDA_META, itemTime, selectionText, sourceText } from './chrome'
import type { Agenda, AgendaItem, FooterReading, SnapProject } from './chrome'

// ---------------- 轻量弹出层：就近展开、Esc / 外部点击关闭、焦点回到触发按钮 ----------------

function usePopover() {
  const [open, setOpen] = useState(false)
  const wrapRef = useRef<HTMLDivElement | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const panelRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!open) return
    const panel = panelRef.current
    const first =
      panel?.querySelector<HTMLElement>('[data-autofocus]') ?? panel?.querySelector<HTMLElement>('button')
    ;(first ?? panel)?.focus()
    const onPointerDown = (event: PointerEvent) => {
      if (!wrapRef.current?.contains(event.target as Node)) setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      setOpen(false)
      triggerRef.current?.focus()
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  const close = () => {
    setOpen(false)
    triggerRef.current?.focus()
  }

  return { open, setOpen, close, wrapRef, triggerRef, panelRef }
}

/** 弹出层内上下方向键在按钮间移动，Home / End 到首尾 */
function onListKeys(event: ReactKeyboardEvent<HTMLElement>) {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
  const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not([disabled])'))
  if (buttons.length === 0) return
  event.preventDefault()
  const index = buttons.indexOf(document.activeElement as HTMLButtonElement)
  const next =
    event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? buttons.length - 1
        : event.key === 'ArrowDown'
          ? Math.min(buttons.length - 1, index + 1)
          : Math.max(0, index - 1)
  buttons[next]?.focus()
}

function Panel({
  id,
  label,
  placement,
  panelRef,
  children,
}: {
  id: string
  label: string
  placement: 'below' | 'above'
  panelRef: RefObject<HTMLDivElement | null>
  children: ReactNode
}) {
  return (
    <div
      ref={panelRef}
      id={id}
      role="dialog"
      aria-label={label}
      tabIndex={-1}
      className={`fr-pop fr-pop--${placement}`}
      onKeyDown={onListKeys}
    >
      {children}
    </div>
  )
}

// ---------------- 页眉：当前项目 ----------------

export function ProjectSwitcher({
  projects,
  currentId,
  onSelect,
}: {
  projects: SnapProject[]
  currentId?: string
  onSelect: (id: string) => void
}) {
  const pop = usePopover()
  const panelId = useId()
  const current = projects.find((p) => p.id === currentId)
  if (!current) return null
  return (
    <div className="fr-anchor" ref={pop.wrapRef}>
      <button
        ref={pop.triggerRef}
        type="button"
        className="fr-project"
        aria-haspopup="dialog"
        aria-expanded={pop.open}
        aria-controls={pop.open ? panelId : undefined}
        aria-label={`当前项目：${current.name}，切换项目`}
        title={current.name}
        onClick={() => pop.setOpen(!pop.open)}
      >
        <span className="fr-project__name">{current.name}</span>
        <Caret />
      </button>
      {pop.open ? (
        <Panel id={panelId} label="切换项目" placement="below" panelRef={pop.panelRef}>
          <div className="fr-pop__head">项目</div>
          <ul className="fr-pop__list">
            {projects.map((p) => {
              const selected = p.id === current.id
              return (
                <li key={p.id}>
                  <button
                    type="button"
                    className="fr-pop__item"
                    aria-current={selected ? 'true' : undefined}
                    data-autofocus={selected || undefined}
                    onClick={() => {
                      onSelect(p.id)
                      pop.close()
                    }}
                  >
                    <span className="fr-pop__mark" aria-hidden="true">
                      {selected ? '✓' : ''}
                    </span>
                    <span className="fr-pop__title">{p.name}</span>
                  </button>
                </li>
              )
            })}
          </ul>
        </Panel>
      ) : null}
    </div>
  )
}

// ---------------- 页眉：下一件 + 全部待办 ----------------

export function AgendaControl({
  agenda,
  selectedKey,
  onSelect,
  now,
}: {
  agenda: Agenda
  selectedKey?: string
  onSelect: (item: AgendaItem) => void
  now: Date
}) {
  const pop = usePopover()
  const panelId = useId()
  const next = agenda.next
  if (!next) return null
  const nextMeta = AGENDA_META[next.kind]
  const nextSelected = selectedKey === next.key
  const nextSource = next.duplicate ? sourceText(next) : undefined
  const selected = selectedKey ? agenda.groups.flatMap((g) => g.items).find((i) => i.key === selectedKey) : undefined
  // 重新展开时焦点落在已选对象上，避免「下一件」看起来像被选中的那一项
  const focusKey = selected?.key ?? next.key

  return (
    <div className="fr-agenda" ref={pop.wrapRef}>
      <button
        type="button"
        className={`fr-next fr-next--${next.kind}`}
        aria-label={`下一件：${nextMeta.verb}「${next.title}」${nextSource ? ` · ${nextSource}` : ''}`}
        aria-pressed={nextSelected}
        title={[next.title, sourceText(next), next.meta].filter(Boolean).join(' · ')}
        onClick={() => onSelect(next)}
      >
        <span className="fr-next__verb">{nextMeta.verb}</span>
        <span className="fr-next__title">{next.title}</span>
      </button>
      <button
        ref={pop.triggerRef}
        type="button"
        className="fr-agenda__all"
        aria-haspopup="dialog"
        aria-expanded={pop.open}
        aria-controls={pop.open ? panelId : undefined}
        aria-label={`全部待办 ${agenda.total} 项`}
        title={`全部待办 ${agenda.total} 项`}
        onClick={() => pop.setOpen(!pop.open)}
      >
        <span className="fr-agenda__label">待办</span>
        <span className="fr-agenda__count">{agenda.total}</span>
        <Caret />
      </button>
      {selected ? (
        <span
          className="fr-target-note"
          role="status"
          title={`已选中：${selectionText(selected)}\n评审版只记录所选对象，不打开业务页面`}
        >
          <span className="fr-target-note__target">已选中：{selectionText(selected)}</span>
          <span className="fr-target-note__edge"> · 业务页未接入</span>
        </span>
      ) : null}
      {pop.open ? (
        <Panel id={panelId} label="待处理事项" placement="below" panelRef={pop.panelRef}>
          {agenda.groups.map((group) => {
            const meta = AGENDA_META[group.kind]
            return (
              <section key={group.kind} className="fr-pop__group" aria-label={`${meta.group} ${group.items.length} 项`}>
                <div className="fr-pop__head">
                  <span>{meta.group}</span>
                  <span className="fr-pop__count">{group.items.length}</span>
                </div>
                <ul className="fr-pop__list">
                  {group.items.map((item) => {
                    const isSelected = item.key === selectedKey
                    const time = itemTime(item, group, now)
                    const isNext = item.key === next.key
                    const source = sourceText(item)
                    return (
                      <li key={item.key}>
                        <button
                          type="button"
                          className="fr-pop__item fr-pop__item--rich"
                          aria-current={isSelected ? 'true' : undefined}
                          data-autofocus={item.key === focusKey || undefined}
                          title={[item.title, source].filter(Boolean).join(' · ')}
                          onClick={() => {
                            onSelect(item)
                            pop.close()
                          }}
                        >
                          <span className="fr-pop__mark" aria-hidden="true">
                            {isSelected ? '✓' : ''}
                          </span>
                          <span className="fr-pop__body">
                            <span className="fr-pop__title">
                              {item.title}
                              {isNext ? <span className="fr-pop__tag">下一件</span> : null}
                            </span>
                            {source ? (
                              <span className={`fr-pop__source${item.duplicate ? ' fr-pop__source--dup' : ''}`}>
                                {source}
                              </span>
                            ) : null}
                            {item.meta || time ? (
                              <span className="fr-pop__meta">{[item.meta, time].filter(Boolean).join(' · ')}</span>
                            ) : null}
                          </span>
                        </button>
                      </li>
                    )
                  })}
                </ul>
              </section>
            )
          })}
        </Panel>
      ) : null}
    </div>
  )
}

// ---------------- 页脚：参考读数，就近展开来源与精确时间 ----------------

export function FooterReadings({ readings }: { readings: FooterReading[] }) {
  if (readings.length === 0) return null
  return (
    <div className="fr-readings">
      {readings.map((r) => (
        <Reading key={r.id} reading={r} />
      ))}
    </div>
  )
}

function Reading({ reading }: { reading: FooterReading }) {
  const pop = usePopover()
  const panelId = useId()
  return (
    <div className="fr-anchor" ref={pop.wrapRef}>
      <button
        ref={pop.triggerRef}
        type="button"
        className={`fr-reading fr-reading--${reading.tone}`}
        aria-haspopup="dialog"
        aria-expanded={pop.open}
        aria-controls={pop.open ? panelId : undefined}
        onClick={() => pop.setOpen(!pop.open)}
      >
        {reading.tone !== 'neutral' ? <span className="fr-reading__dot" aria-hidden="true" /> : null}
        {reading.short}
      </button>
      {pop.open ? (
        <Panel id={panelId} label={reading.title} placement="above" panelRef={pop.panelRef}>
          <div className="fr-pop__head">{reading.title}</div>
          <dl className="fr-pop__facts">
            {reading.details.map((d) => (
              <div key={d.label} className="fr-pop__fact">
                <dt>{d.label}</dt>
                <dd>{d.value}</dd>
              </div>
            ))}
          </dl>
        </Panel>
      ) : null}
    </div>
  )
}

function Caret() {
  return (
    <svg className="fr-caret" width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" focusable="false">
      <path d="M2.5 3.75 5 6.25l2.5-2.5" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  )
}
