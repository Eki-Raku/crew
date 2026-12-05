/** 样板页右栏Inspector组件(Inspector.tsx) */
import * as Collapsible from '@radix-ui/react-collapsible'
import { IconChevronDown } from './icons'
import { EmployeeBadge } from './Parts'

export function Inspector({ selectedTask }: { selectedTask: { title: string; employee: string; version: number; time: string; conclusion: string } | null }) {
  if (!selectedTask) {
    return (
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '200px', color: 'var(--cw-text-3)', fontSize: '13px' }}>
        未选中对象
      </div>
    )
  }

  return (
    <div>
      <div style={{ position: 'sticky', top: 0, background: 'var(--cw-surface)', paddingBottom: '8px', borderBottom: '1px solid var(--cw-border)', marginBottom: '12px' }}>
        <div style={{ fontSize: '11px', fontWeight: 600, color: 'var(--cw-text-3)', marginBottom: '4px' }}>任务书</div>
        <h2 style={{ fontSize: '15px', fontWeight: 600, color: 'var(--cw-text)' }}>{selectedTask.title}</h2>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'max-content 1fr', gap: '8px 12px', fontSize: '12px', marginBottom: '16px' }}>
        <span style={{ color: 'var(--cw-text-2)' }}>谁</span>
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
          <EmployeeBadge status="waiting" color="#f1e3c6" initial="B" />
          <span>{selectedTask.employee}</span>
        </div>
        <span style={{ color: 'var(--cw-text-2)' }}>哪一版</span>
        <span>v{selectedTask.version}</span>
        <span style={{ color: 'var(--cw-text-2)' }}>何时</span>
        <span>{selectedTask.time}</span>
        <span style={{ color: 'var(--cw-text-2)' }}>结论</span>
        <span>{selectedTask.conclusion}</span>
      </div>

      <Collapsible.Root defaultOpen>
        <Collapsible.Trigger asChild>
          <button
            style={{
              all: 'unset',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              width: '100%',
              height: '32px',
              fontSize: '12px',
              fontWeight: 600,
              color: 'var(--cw-text)',
              cursor: 'pointer',
              borderTop: '1px solid var(--cw-border)',
              paddingTop: '12px',
            }}
          >
            <span>沟通记录</span>
            <IconChevronDown size={14} style={{ transition: 'transform 160ms' }} />
          </button>
        </Collapsible.Trigger>
        <Collapsible.Content style={{ paddingTop: '8px' }}>
          <div style={{ fontSize: '12px', color: 'var(--cw-text-2)' }}>
            <div style={{ display: 'flex', alignItems: 'flex-start', gap: '8px', marginBottom: '8px' }}>
              <span style={{ width: '12px', height: '12px', borderRadius: '50%', background: 'var(--cw-text-3)', flexShrink: 0, marginTop: '2px' }} />
              <div>
                <div style={{ fontSize: '11px', color: 'var(--cw-text-3)' }}>示例：2 分钟前</div>
                <div>用户：示例沟通内容 1</div>
              </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'flex-start', gap: '8px' }}>
              <span style={{ width: '12px', height: '12px', borderRadius: '50%', background: 'var(--cw-text-3)', flexShrink: 0, marginTop: '2px' }} />
              <div>
                <div style={{ fontSize: '11px', color: 'var(--cw-text-3)' }}>示例：5 分钟前</div>
                <div>经理：示例回复内容</div>
              </div>
            </div>
          </div>
        </Collapsible.Content>
      </Collapsible.Root>

      <Collapsible.Root>
        <Collapsible.Trigger asChild>
          <button
            style={{
              all: 'unset',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              width: '100%',
              height: '32px',
              fontSize: '12px',
              fontWeight: 600,
              color: 'var(--cw-text)',
              cursor: 'pointer',
              borderTop: '1px solid var(--cw-border)',
              paddingTop: '12px',
              marginTop: '12px',
            }}
          >
            <span>执行版本</span>
            <IconChevronDown size={14} style={{ transition: 'transform 160ms' }} />
          </button>
        </Collapsible.Trigger>
        <Collapsible.Content style={{ paddingTop: '8px' }}>
          <div style={{ fontSize: '12px', color: 'var(--cw-text-2)' }}>示例版本历史占位</div>
        </Collapsible.Content>
      </Collapsible.Root>

      <Collapsible.Root>
        <Collapsible.Trigger asChild>
          <button
            style={{
              all: 'unset',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              width: '100%',
              height: '32px',
              fontSize: '12px',
              fontWeight: 600,
              color: 'var(--cw-text)',
              cursor: 'pointer',
              borderTop: '1px solid var(--cw-border)',
              paddingTop: '12px',
              marginTop: '12px',
            }}
          >
            <span>产物</span>
            <IconChevronDown size={14} style={{ transition: 'transform 160ms' }} />
          </button>
        </Collapsible.Trigger>
        <Collapsible.Content style={{ paddingTop: '8px' }}>
          <div style={{ fontSize: '12px', color: 'var(--cw-text-2)' }}>示例产物路径</div>
        </Collapsible.Content>
      </Collapsible.Root>
    </div>
  )
}
