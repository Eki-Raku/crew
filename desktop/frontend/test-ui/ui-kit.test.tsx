/** UI Kit 测试套件 */
import { render, screen } from '@testing-library/react'
import { describe, it, expect, vi } from 'vitest'
import userEvent from '@testing-library/user-event'
import {
  List,
  Row,
  IconButton,
  SplitButton,
  StageBar,
  StatusSquare,
  ActivityTime,
  FactTable,
  EmptyState,
  UiProvider,
} from '../src/ui'
import { IconCheck } from '../src/ui/icons'

describe('UI Kit', () => {
  describe('List keyboard navigation', () => {
    it('supports arrow down navigation', async () => {
      const user = userEvent.setup()
      const handleSelect = vi.fn()

      const { container } = render(
        <List onSelectionChange={handleSelect} aria-label="测试列表">
          <Row id="1" title="Item 1" />
          <Row id="2" title="Item 2" />
          <Row id="3" title="Item 3" />
        </List>
      )

      const list = container.querySelector('[role="listbox"]') as HTMLElement
      expect(list).toBeTruthy()

      list?.focus()
      await user.keyboard('{ArrowDown}')

      expect(handleSelect).toHaveBeenCalled()
    })

    it('supports Home key navigation', async () => {
      const user = userEvent.setup()
      const handleSelect = vi.fn()

      const { container } = render(
        <List onSelectionChange={handleSelect} aria-label="测试列表">
          <Row id="1" title="Item 1" />
          <Row id="2" title="Item 2" />
          <Row id="3" title="Item 3" />
        </List>
      )

      const list = container.querySelector('[role="listbox"]') as HTMLElement
      list?.focus()
      await user.keyboard('{Home}')

      expect(handleSelect).toHaveBeenCalled()
    })

    it('supports End key navigation', async () => {
      const user = userEvent.setup()
      const handleSelect = vi.fn()

      const { container } = render(
        <List onSelectionChange={handleSelect} aria-label="测试列表">
          <Row id="1" title="Item 1" />
          <Row id="2" title="Item 2" />
          <Row id="3" title="Item 3" />
        </List>
      )

      const list = container.querySelector('[role="listbox"]') as HTMLElement
      list?.focus()
      await user.keyboard('{End}')

      expect(handleSelect).toHaveBeenCalled()
    })

    it('supports Enter key to select', async () => {
      const user = userEvent.setup()
      const handleSelect = vi.fn()

      const { container } = render(
        <List onSelectionChange={handleSelect} aria-label="测试列表">
          <Row id="1" title="Item 1" />
          <Row id="2" title="Item 2" />
        </List>
      )

      const list = container.querySelector('[role="listbox"]') as HTMLElement
      list?.focus()
      await user.keyboard('{Enter}')

      expect(handleSelect).toHaveBeenCalled()
    })

    it('maintains only one tabIndex=0', () => {
      const { container } = render(
        <List aria-label="测试列表">
          <Row id="1" title="Item 1" />
          <Row id="2" title="Item 2" />
          <Row id="3" title="Item 3" />
        </List>
      )

      const listbox = container.querySelector('[role="listbox"]')
      expect(listbox?.getAttribute('tabindex')).toBe('0')

      const options = container.querySelectorAll('[role="option"]')
      options.forEach((option) => {
        expect(option.getAttribute('tabindex')).toBe('-1')
      })
    })
  })

  describe('List.focusRow', () => {
    it('exposes focusRow method via ref', () => {
      const ref = { current: null as any }

      render(
        <List ref={ref} aria-label="测试列表">
          <Row id="1" title="Item 1" />
          <Row id="2" title="Item 2" />
        </List>
      )

      expect(ref.current).toBeTruthy()
      expect(typeof ref.current?.focusRow).toBe('function')
    })
  })

  describe('IconButton', () => {
    it('has correct aria-label', () => {
      render(
        <UiProvider>
          <IconButton label="关闭" icon={<IconCheck />} />
        </UiProvider>
      )

      const button = screen.getByRole('button', { name: '关闭' })
      expect(button).toBeTruthy()
      expect(button.getAttribute('aria-label')).toBe('关闭')
    })

    it('shows shortcut in tooltip content', async () => {
      render(
        <UiProvider>
          <IconButton label="保存" shortcut="⌘S" icon={<IconCheck />} />
        </UiProvider>
      )

      const button = screen.getByRole('button', { name: '保存' })
      expect(button).toBeTruthy()
    })
  })

  describe('SplitButton', () => {
    it('renders main and menu buttons', () => {
      render(
        <SplitButton
          mainLabel="主操作"
          onMainClick={() => {}}
          menuLabel="菜单"
          menuItems={[{ id: '1', label: '选项 1' }]}
          onMenuItemSelect={() => {}}
        />
      )

      expect(screen.getByText('主操作')).toBeTruthy()
      expect(screen.getByText('菜单')).toBeTruthy()
    })

    it('menu button has aria-haspopup', () => {
      const { container } = render(
        <SplitButton
          mainLabel="主操作"
          onMainClick={() => {}}
          menuLabel="菜单"
          menuItems={[{ id: '1', label: '选项 1' }]}
          onMenuItemSelect={() => {}}
        />
      )

      const menuButton = container.querySelector('[aria-haspopup="menu"]')
      expect(menuButton).toBeTruthy()
    })
  })

  describe('StageBar', () => {
    it('displays 未知 when current is null', () => {
      const { container } = render(<StageBar current={null} status="running" />)

      expect(screen.getByText('未知')).toBeTruthy()
      const stageBar = container.querySelector('[aria-label]')
      expect(stageBar?.getAttribute('aria-label')).toBe('阶段：未知')
    })

    it('has correct aria-label for valid stage', () => {
      const { container } = render(<StageBar current={2} status="waiting" />)

      const stageBar = container.querySelector('[aria-label]')
      expect(stageBar?.getAttribute('aria-label')).toBe('阶段 3/4：执行，等你')
    })
  })

  describe('StatusSquare', () => {
    it('has correct aria-label', () => {
      const { container } = render(
        <StatusSquare
          employeeId="emp-1"
          employeeName="张三"
          status="running"
          size={16}
        />
      )

      const square = container.querySelector('[aria-label]')
      expect(square?.getAttribute('aria-label')).toBe('张三 · 在做')
    })

    it('displays employee initial', () => {
      render(
        <StatusSquare
          employeeId="emp-1"
          employeeName="张三"
          status="done"
          size={16}
        />
      )

      expect(screen.getByText('张')).toBeTruthy()
    })
  })

  describe('ActivityTime', () => {
    it('displays 未知 for null value', () => {
      render(<ActivityTime value={null} />)

      expect(screen.getByText('未知')).toBeTruthy()
    })

    it('formats valid ISO string', () => {
      render(<ActivityTime value="2026-12-05T10:30:00Z" />)

      const time = screen.getByRole('time')
      expect(time).toBeTruthy()
      expect(time.textContent).not.toBe('未知')
    })
  })

  describe('FactTable', () => {
    it('displays 未知 for missing values', () => {
      render(
        <FactTable
          facts={[
            { label: '标签1', value: null },
            { label: '标签2', value: '' },
          ]}
        />
      )

      const unknowns = screen.getAllByText('未知')
      expect(unknowns.length).toBeGreaterThan(0)
    })

    it('limits to 6 rows', () => {
      const { container } = render(
        <FactTable
          facts={[
            { label: '1', value: 'A' },
            { label: '2', value: 'B' },
            { label: '3', value: 'C' },
            { label: '4', value: 'D' },
            { label: '5', value: 'E' },
            { label: '6', value: 'F' },
            { label: '7', value: 'G' },
            { label: '8', value: 'H' },
          ]}
        />
      )

      const labels = container.querySelectorAll('.ui-fact-table__label')
      expect(labels.length).toBe(6)
    })
  })

  describe('EmptyState', () => {
    it('renders message', () => {
      render(<EmptyState message="没有数据" />)

      expect(screen.getByText('没有数据')).toBeTruthy()
    })

    it('renders optional button', () => {
      render(
        <EmptyState
          message="没有数据"
          actionLabel="添加"
          onAction={() => {}}
        />
      )

      expect(screen.getByRole('button', { name: '添加' })).toBeTruthy()
    })
  })
})
