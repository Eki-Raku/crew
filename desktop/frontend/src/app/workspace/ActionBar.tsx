import { useCallback, useState } from 'react'
import type { KeyboardEvent } from 'react'
import { Badge, Button, Modal } from '../../components'
import type { ActionBarProps, WorkAction } from './types'

const MAX_SECONDARY = 2

/**
 * 每页唯一的「当前工作」操作条：状态 + 上下文 + 至多 1 主 2 次操作 + 内联输入区。
 * 当前对象在当前状态下的主操作只在这里出现。
 */
export function ActionBar({
  status,
  context,
  primary,
  secondary = [],
  extra,
  placement = 'top',
}: ActionBarProps) {
  const [pending, setPending] = useState<WorkAction | null>(null)
  const [running, setRunning] = useState<string | null>(null)

  if (secondary.length > MAX_SECONDARY) {
    console.warn(`[ActionBar] secondary 最多 ${MAX_SECONDARY} 个，已忽略多余项`)
  }
  const shownSecondary = secondary.slice(0, MAX_SECONDARY)

  const execute = useCallback(async (action: WorkAction) => {
    setRunning(action.id)
    try {
      await action.onRun()
    } finally {
      setRunning(null)
    }
  }, [])

  const trigger = (action: WorkAction) => {
    if (action.disabled || action.busy || running) return
    if (action.confirm) {
      setPending(action)
      return
    }
    void execute(action)
  }

  const closeConfirm = useCallback(() => setPending(null), [])

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey)) return
    const target = [primary, ...shownSecondary].find((a) => a?.shortcut === 'mod+enter')
    if (!target) return
    event.preventDefault()
    trigger(target)
  }

  const renderAction = (action: WorkAction, variant: 'primary' | 'secondary') => (
    <Button
      key={action.id}
      size="sm"
      variant={action.danger && variant === 'primary' ? 'danger' : variant}
      loading={Boolean(action.busy) || running === action.id}
      disabled={action.disabled || (running !== null && running !== action.id)}
      title={action.disabled ? action.reason : undefined}
      aria-keyshortcuts={action.shortcut === 'mod+enter' ? 'Meta+Enter Control+Enter' : undefined}
      onClick={() => trigger(action)}
    >
      {action.label}
    </Button>
  )

  const row = (
    <div className="cw-actionbar__row">
      <div className="cw-actionbar__state">
        <Badge tone={status.tone ?? 'neutral'} size="md">
          {status.symbol ? <span aria-hidden="true">{status.symbol} </span> : null}
          {status.label}
        </Badge>
        {context ? <span className="cw-actionbar__context cw-truncate">{context}</span> : null}
      </div>
      <div className="cw-actionbar__ops">
        {primary?.disabled && primary.reason ? (
          <span className="cw-actionbar__reason cw-truncate">{primary.reason}</span>
        ) : null}
        {shownSecondary.map((a) => renderAction(a, 'secondary'))}
        {primary ? renderAction(primary, 'primary') : null}
      </div>
    </div>
  )

  return (
    <div
      className={`cw-actionbar cw-actionbar--${placement}`}
      role="region"
      aria-label="当前操作"
      onKeyDown={onKeyDown}
    >
      {placement === 'bottom' && extra ? <div className="cw-actionbar__extra">{extra}</div> : null}
      {row}
      {placement === 'top' && extra ? <div className="cw-actionbar__extra">{extra}</div> : null}
      <Modal
        open={pending !== null}
        onClose={closeConfirm}
        size="sm"
        title={pending?.confirm?.title ?? ''}
        footer={
          pending ? (
            <>
              <Button size="sm" variant="ghost" onClick={closeConfirm}>
                取消
              </Button>
              <Button
                size="sm"
                variant={pending.danger ? 'danger' : 'primary'}
                onClick={() => {
                  const action = pending
                  setPending(null)
                  void execute(action)
                }}
              >
                {pending.confirm?.confirmLabel ?? pending.label}
              </Button>
            </>
          ) : null
        }
      >
        {pending?.confirm?.body}
      </Modal>
    </div>
  )
}
