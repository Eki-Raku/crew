import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { useRef, useState } from 'react'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import {
  Button,
  ChannelIcon,
  Combobox,
  FormField,
  FormSection,
  PathField,
  Select,
  SidePanel,
  Textarea,
  TextInput,
  UiProvider,
  useSidePanelClose,
  useToast,
} from '@/ui'

function CancelButton({ disabled }: { disabled?: boolean }) {
  const requestClose = useSidePanelClose()
  return (
    <Button variant="secondary" disabled={disabled} onClick={() => requestClose?.()}>
      取消
    </Button>
  )
}

function SidePanelHarness({
  size = 'sm',
  initialDirty = false,
  busy = false,
  onSubmit = () => {},
}: {
  size?: 'sm' | 'md'
  initialDirty?: boolean
  busy?: boolean
  onSubmit?: () => void
}) {
  const [open, setOpen] = useState(false)
  const [dirty, setDirty] = useState(initialDirty)
  const [name, setName] = useState('')
  const [channel, setChannel] = useState('codex')
  const [model, setModel] = useState('')
  const [notes, setNotes] = useState('')
  const nameRef = useRef<HTMLInputElement>(null)

  return (
    <UiProvider>
      <Button onClick={() => setOpen(true)}>打开抽屉</Button>
      <SidePanel
        open={open}
        onOpenChange={setOpen}
        title="测试抽屉"
        subtitle="副标题"
        size={size}
        dirty={dirty}
        busy={busy}
        initialFocusRef={nameRef}
        footer={
          <>
            <CancelButton disabled={busy} />
            <Button type="submit" form="test-form" variant="primary" loading={busy}>
              保存
            </Button>
          </>
        }
      >
        <form
          id="test-form"
          onSubmit={(e) => {
            e.preventDefault()
            onSubmit()
          }}
        >
          <FormSection title="基本信息">
            <FormField label="名称" required>
              <TextInput
                ref={nameRef}
                value={name}
                onChange={(e) => {
                  setName(e.target.value)
                  setDirty(true)
                }}
              />
            </FormField>
            <FormField label="渠道">
              <Select
                aria-label="渠道"
                value={channel}
                onChange={(v) => {
                  setChannel(v)
                  setDirty(true)
                }}
                options={[
                  {
                    value: 'codex',
                    label: 'Codex',
                    icon: <ChannelIcon id="codex" provider="codex" size={14} />,
                  },
                  {
                    value: 'antigravity',
                    label: 'Antigravity',
                    icon: <ChannelIcon id="antigravity" provider="antigravity" size={14} />,
                    meta: '已停用',
                  },
                ]}
              />
            </FormField>
            <FormField label="模型">
              <Combobox
                aria-label="模型"
                value={model}
                onChange={(v) => {
                  setModel(v)
                  setDirty(true)
                }}
                options={[
                  { value: 'gpt-5.4', description: '主力模型' },
                  { value: 'gpt-5.3-codex', description: '代码模型' },
                ]}
              />
            </FormField>
            <FormField label="说明">
              <Textarea
                aria-label="说明"
                value={notes}
                onChange={(e) => {
                  setNotes(e.target.value)
                  setDirty(true)
                }}
              />
            </FormField>
          </FormSection>
        </form>
      </SidePanel>
    </UiProvider>
  )
}

describe('SidePanel 与表单基础组件（§18.8 / §18.9）', () => {
  it('SidePanel size="sm" 为 440px、size="md" 为 520px，具备 dialog aria 与初始焦点', async () => {
    const user = userEvent.setup()
    const { rerender } = render(<SidePanelHarness size="sm" />)

    await user.click(screen.getByRole('button', { name: '打开抽屉' }))
    const dialogSm = await screen.findByRole('dialog', { name: '测试抽屉' })
    expect(dialogSm).toHaveAttribute('aria-modal', 'true')
    expect(dialogSm).toHaveClass('ui-side-panel__content--sm')
    expect(dialogSm).toHaveStyle({ width: '440px' })
    expect(screen.getByLabelText(/名称/)).toHaveFocus()

    await user.keyboard('{Escape}')
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    })

    rerender(<SidePanelHarness size="md" />)
    await user.click(screen.getByRole('button', { name: '打开抽屉' }))
    const dialogMd = await screen.findByRole('dialog', { name: '测试抽屉' })
    expect(dialogMd).toHaveClass('ui-side-panel__content--md')
    expect(dialogMd).toHaveStyle({ width: '520px' })
  })

  it('在 1280 与 1440 视口下保持标准抽屉宽度', async () => {
    const user = userEvent.setup()
    for (const width of [1280, 1440]) {
      Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: width })
      const { unmount } = render(<SidePanelHarness size="sm" />)
      await user.click(screen.getByRole('button', { name: '打开抽屉' }))
      const dialog = await screen.findByRole('dialog', { name: '测试抽屉' })
      expect(dialog).toHaveStyle({ width: '440px' })
      unmount()
    }
  })

  it('Esc 在 dirty=false 时直接关闭并归还焦点；dirty=true 时弹出确认框且默认焦点在继续编辑', async () => {
    const user = userEvent.setup()
    render(<SidePanelHarness initialDirty={false} />)

    const trigger = screen.getByRole('button', { name: '打开抽屉' })
    await user.click(trigger)
    await screen.findByRole('dialog', { name: '测试抽屉' })

    await user.keyboard('{Escape}')
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: '测试抽屉' })).not.toBeInTheDocument()
      expect(trigger).toHaveFocus()
    })

    await user.click(trigger)
    await screen.findByRole('dialog', { name: '测试抽屉' })
    await user.type(screen.getByLabelText(/名称/), '新改动')

    await user.keyboard('{Escape}')
    const confirmDialog = await screen.findByRole('dialog', { name: '放弃未保存的改动' })
    expect(confirmDialog).toBeInTheDocument()
    const keepEditingBtn = screen.getByRole('button', { name: '继续编辑' })
    expect(keepEditingBtn).toHaveFocus()

    await user.click(keepEditingBtn)
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: '放弃未保存的改动' })).not.toBeInTheDocument()
    })
    expect(screen.getByRole('dialog', { name: '测试抽屉' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '取消' }))
    await screen.findByRole('dialog', { name: '放弃未保存的改动' })
    await user.click(screen.getByRole('button', { name: '放弃改动' }))
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: '测试抽屉' })).not.toBeInTheDocument()
    })
  })

  it('busy=true 时拦截 Esc 与关闭按钮', async () => {
    const user = userEvent.setup()
    render(<SidePanelHarness busy />)
    await user.click(screen.getByRole('button', { name: '打开抽屉' }))
    await screen.findByRole('dialog', { name: '测试抽屉' })

    const closeBtn = screen.getByRole('button', { name: '关闭面板' })
    expect(closeBtn).toBeDisabled()
    await user.keyboard('{Escape}')
    expect(screen.getByRole('dialog', { name: '测试抽屉' })).toBeInTheDocument()
  })

  it('嵌套 Esc 栈：先关 Select/Combobox 弹层，再按一次 Esc 才关 SidePanel', async () => {
    const user = userEvent.setup()
    render(<SidePanelHarness />)
    await user.click(screen.getByRole('button', { name: '打开抽屉' }))
    await screen.findByRole('dialog', { name: '测试抽屉' })

    const selectTrigger = screen.getByRole('button', { name: '渠道' })
    await user.click(selectTrigger)
    expect(await screen.findByRole('listbox', { name: '渠道' })).toBeInTheDocument()

    await user.keyboard('{Escape}')
    await waitFor(() => {
      expect(screen.queryByRole('listbox', { name: '渠道' })).not.toBeInTheDocument()
    })
    expect(screen.getByRole('dialog', { name: '测试抽屉' })).toBeInTheDocument()

    const combo = screen.getByRole('combobox', { name: '模型' })
    await user.click(combo)
    expect(await screen.findByRole('listbox')).toBeInTheDocument()
    await user.keyboard('{Escape}')
    await waitFor(() => {
      expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
    })
    expect(screen.getByRole('dialog', { name: '测试抽屉' })).toBeInTheDocument()
  })

  it('FormField 正确绑定 aria-invalid 与 aria-describedby，Textarea Enter 换行、⌘↵ 提交', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    render(
      <UiProvider>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            onSubmit()
          }}
        >
          <FormField label="工作说明" error="工作说明最多 8000 个字符">
            <Textarea aria-label="工作说明" defaultValue="hello" />
          </FormField>
        </form>
      </UiProvider>,
    )

    const textarea = screen.getByLabelText('工作说明')
    const alert = screen.getByRole('alert')
    expect(alert).toHaveTextContent('工作说明最多 8000 个字符')
    expect(textarea).toHaveAttribute('aria-invalid', 'true')
    expect(textarea).toHaveAttribute('aria-describedby', alert.id)

    await user.click(textarea)
    await user.keyboard('{Enter}')
    expect(onSubmit).not.toHaveBeenCalled()

    fireEvent.keyDown(textarea, { key: 'Enter', metaKey: true })
    expect(onSubmit).toHaveBeenCalledTimes(1)
  })

  it('Select 渲染 ChannelIcon 与 meta 并支持键盘 ↑↓+Enter；Combobox 空候选时展示 emptyHint 并允许自由手填', async () => {
    const user = userEvent.setup()
    function SelectComboHarness() {
      const [ch, setCh] = useState('codex')
      const [model, setModel] = useState('')
      return (
        <div>
          <Select
            aria-label="渠道"
            value={ch}
            onChange={setCh}
            options={[
              {
                value: 'codex',
                label: 'Codex',
                icon: <ChannelIcon id="codex" provider="codex" size={14} />,
              },
              {
                value: 'antigravity',
                label: 'Antigravity',
                icon: <ChannelIcon id="antigravity" provider="antigravity" size={14} />,
                meta: '已停用',
              },
            ]}
          />
          <Combobox
            aria-label="模型"
            value={model}
            onChange={setModel}
            options={[]}
            emptyHint="未能读取模型候选，可直接输入模型标识；留空将使用渠道默认"
          />
        </div>
      )
    }

    const { container } = render(<SelectComboHarness />)
    expect(container.querySelector('[data-channel-icon]')).toBeInTheDocument()

    const trigger = screen.getByRole('button', { name: '渠道' })
    await user.click(trigger)
    expect(screen.getByText('已停用')).toBeInTheDocument()

    const listbox = screen.getByRole('listbox', { name: '渠道' })
    fireEvent.keyDown(listbox, { key: 'ArrowDown' })
    fireEvent.keyDown(listbox, { key: 'Enter' })
    expect(trigger).toHaveTextContent('Antigravity')

    expect(
      screen.getByText('未能读取模型候选，可直接输入模型标识；留空将使用渠道默认'),
    ).toBeInTheDocument()
    const combo = screen.getByRole('combobox', { name: '模型' })
    await user.type(combo, 'custom-model-v1')
    expect(combo).toHaveValue('custom-model-v1')
  })

  it('PathField 选目录写入路径，取消返回空字符串时保留原值', async () => {
    const user = userEvent.setup()
    const pickMock = vi
      .fn<() => Promise<string | null>>()
      .mockResolvedValueOnce('/Users/test/project-a')
      .mockResolvedValueOnce('')

    function PathHarness() {
      const [dir, setDir] = useState('/Users/test/initial')
      return <PathField value={dir} onChange={setDir} onPickDirectory={pickMock} />
    }

    render(<PathHarness />)
    const input = screen.getByRole('textbox')
    expect(input).toHaveValue('/Users/test/initial')

    await user.click(screen.getByRole('button', { name: '选择目录' }))
    await waitFor(() => {
      expect(input).toHaveValue('/Users/test/project-a')
    })

    await user.click(screen.getByRole('button', { name: '选择目录' }))
    await waitFor(() => {
      expect(pickMock).toHaveBeenCalledTimes(2)
    })
    expect(input).toHaveValue('/Users/test/project-a')
  })

  it('Toast 渲染 role="status"，4 秒后自动消失，悬停期间暂停计时', () => {
    vi.useFakeTimers()
    function ToastHarness() {
      const { toast } = useToast()
      return (
        <Button onClick={() => toast({ message: '已创建项目「Demo」', tone: 'done' })}>
          弹出通知
        </Button>
      )
    }

    render(
      <UiProvider>
        <ToastHarness />
      </UiProvider>,
    )

    fireEvent.click(screen.getByRole('button', { name: '弹出通知' }))
    const status = screen.getByRole('status')
    expect(status).toHaveTextContent('已创建项目「Demo」')

    fireEvent.mouseEnter(status)
    act(() => {
      vi.advanceTimersByTime(5000)
    })
    expect(screen.getByRole('status')).toBeInTheDocument()

    fireEvent.mouseLeave(status)
    act(() => {
      vi.advanceTimersByTime(4100)
    })
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
    vi.useRealTimers()
  })

  it.each([
    ['sm', '440px'],
    ['md', '520px'],
  ] as const)(
    'SidePanel size="%s" 打开时设置 --cw-sheet-offset=%s，Toast 不遮挡 footer 按钮且关闭后清理变量',
    async (size, expectedOffset) => {
      const user = userEvent.setup()
      const onSave = vi.fn()

      function SheetToastHarness() {
        const [open, setOpen] = useState(true)
        const { toast } = useToast()
        return (
          <>
            <SidePanel
              open={open}
              onOpenChange={setOpen}
              size={size}
              title={`面板-${size}`}
              footer={
                <>
                  <Button variant="secondary" onClick={() => setOpen(false)}>
                    取消
                  </Button>
                  <Button variant="primary" onClick={onSave}>
                    保存
                  </Button>
                </>
              }
            >
              <Button
                variant="ghost"
                onClick={() => toast({ message: '已创建岗位', tone: 'done' })}
              >
                触发提示
              </Button>
            </SidePanel>
          </>
        )
      }

      const { unmount } = render(
        <UiProvider>
          <SheetToastHarness />
        </UiProvider>,
      )

      expect(document.documentElement.style.getPropertyValue('--cw-sheet-offset')).toBe(expectedOffset)
      expect(document.documentElement.dataset.cwSheetOpen).toBe('true')

      await user.click(screen.getByRole('button', { name: '触发提示' }))
      expect(screen.getByRole('status', { hidden: true })).toHaveTextContent('已创建岗位')

      const viewport = document.querySelector('.ui-toast-viewport')
      expect(viewport).toBeInTheDocument()
      const uiCss = readFileSync(resolve(process.cwd(), 'src/ui/ui.css'), 'utf8')
      expect(uiCss).toMatch(/\.ui-toast-viewport\s*\{[^}]*right:\s*calc\(var\(--cw-sheet-offset,\s*0px\)\s*\+\s*16px\)/)
      expect(uiCss).toMatch(/\.ui-toast-viewport\s*\{[^}]*bottom:\s*calc\(var\(--cw-layout-footer,\s*24px\)\s*\+\s*16px\)/)

      const saveBtn = screen.getByRole('button', { name: '保存' })
      saveBtn.focus()
      expect(saveBtn).toHaveFocus()
      await user.click(saveBtn)
      expect(onSave).toHaveBeenCalledTimes(1)

      await user.click(screen.getByRole('button', { name: '取消' }))
      await waitFor(() => {
        expect(document.documentElement.style.getPropertyValue('--cw-sheet-offset')).toBe('')
        expect(document.documentElement.dataset.cwSheetOpen).toBeUndefined()
      })

      unmount()
    },
  )
})
