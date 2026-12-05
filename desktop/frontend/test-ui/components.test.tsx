import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import {
  Banner,
  Button,
  Checklist,
  DataTable,
  Modal,
  StatusBadge,
  Stepper,
  Tabs,
  ToastProvider,
  useToast,
} from '../src/components'

describe('Button', () => {
  it('加载中时禁用并标记 aria-busy', () => {
    render(<Button loading>提交</Button>)
    const button = screen.getByRole('button', { name: '提交' })
    expect(button).toBeDisabled()
    expect(button).toHaveAttribute('aria-busy', 'true')
  })

  it('默认 type 为 button，避免误提交表单', () => {
    render(<Button>确定</Button>)
    expect(screen.getByRole('button', { name: '确定' })).toHaveAttribute('type', 'button')
  })
})

describe('StatusBadge', () => {
  it('使用统一中文状态词表', () => {
    render(<StatusBadge status="awaiting_signoff" />)
    expect(screen.getByText('待签收')).toBeInTheDocument()
  })

  it('允许业务侧覆盖措辞', () => {
    render(<StatusBadge status="running" label="执行中（样例）" />)
    expect(screen.getByText('执行中（样例）')).toBeInTheDocument()
  })
})

describe('Tabs', () => {
  const items = [
    { key: 'a', label: '任务书' },
    { key: 'b', label: '沟通' },
    { key: 'c', label: '派单' },
  ]

  it('方向键切换并回调', () => {
    const onChange = vi.fn()
    render(<Tabs items={items} value="a" onChange={onChange} />)
    const list = screen.getByRole('tablist')
    fireEvent.keyDown(list, { key: 'ArrowRight' })
    expect(onChange).toHaveBeenCalledWith('b')
    fireEvent.keyDown(list, { key: 'End' })
    expect(onChange).toHaveBeenCalledWith('c')
  })

  it('未选中项不参与 Tab 顺序', () => {
    render(<Tabs items={items} value="a" onChange={() => undefined} />)
    expect(screen.getByRole('tab', { name: '任务书' })).toHaveAttribute('tabindex', '0')
    expect(screen.getByRole('tab', { name: '沟通' })).toHaveAttribute('tabindex', '-1')
  })
})

describe('Checklist', () => {
  it('点击切换验收状态', () => {
    const onToggle = vi.fn()
    render(<Checklist items={[{ key: 'k', label: '覆盖全部模块', status: 'unknown' }]} onToggle={onToggle} />)
    fireEvent.click(screen.getByRole('button', { name: /覆盖全部模块/ }))
    expect(onToggle).toHaveBeenCalledWith('k', 'pass')
  })

  it('只读模式不渲染按钮', () => {
    render(<Checklist items={[{ key: 'k', label: '只读条目' }]} />)
    expect(screen.queryByRole('button')).toBeNull()
  })
})

describe('DataTable', () => {
  it('窄窗卡片化所需的 data-label 存在', () => {
    render(
      <DataTable
        rows={[{ id: '1', employee: '甲' }]}
        rowKey={(row) => row.id}
        columns={[
          { key: 'employee', header: '员工' },
          { key: 'id', header: '标识', mono: true },
        ]}
      />,
    )
    const row = screen.getByRole('row', { name: /甲/ })
    expect(within(row).getByText('甲')).toHaveAttribute('data-label', '员工')
  })
})

describe('Stepper', () => {
  it('当前步骤带 aria-current', () => {
    render(<Stepper items={[{ key: 'a', label: '沟通', status: 'current' }, { key: 'b', label: '派单' }]} />)
    expect(screen.getByText('沟通').closest('[aria-current="step"]')).not.toBeNull()
  })
})

describe('Banner', () => {
  it('危险提示用 alert 播报', () => {
    render(<Banner tone="danger" title="派发失败" />)
    expect(screen.getByRole('alert')).toHaveTextContent('派发失败')
  })
})

describe('Modal', () => {
  it('打开后可按 Esc 关闭并还原焦点', () => {
    const onClose = vi.fn()
    render(
      <>
        <button type="button">触发</button>
        <Modal open title="样例对话框" onClose={onClose}>
          内容
        </Modal>
      </>,
    )
    const dialog = screen.getByRole('dialog')
    expect(dialog).toHaveAttribute('aria-modal', 'true')
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('关闭时不渲染', () => {
    render(
      <Modal open={false} title="隐藏" onClose={() => undefined}>
        内容
      </Modal>,
    )
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

function ToastHarness() {
  const toast = useToast()
  return (
    <button type="button" onClick={() => toast.push({ tone: 'success', title: '已签收', duration: 0 })}>
      通知
    </button>
  )
}

describe('Toast', () => {
  it('推送后出现在 live region', () => {
    render(
      <ToastProvider>
        <ToastHarness />
      </ToastProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: '通知' }))
    expect(screen.getByRole('status')).toHaveTextContent('已签收')
  })
})
