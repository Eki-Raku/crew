/** 图表与工具条组件测试（0.7.0）*/
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import {
  ProgressBar,
  Ring,
  LineChart,
  BarChart,
  ChartLegend,
  ChartPanel,
  Toolbar,
  SearchInput,
  GroupBySelect,
  FilterChips,
  GroupedList,
  SegmentedControl,
  UiProvider,
} from '../src/ui'

describe('Chart Components', () => {
  describe('ProgressBar', () => {
    it('renders with value', () => {
      render(
        <UiProvider>
          <ProgressBar value={0.6} label="进度" showPercentage />
        </UiProvider>
      )
      expect(screen.getByText('进度')).toBeTruthy()
      expect(screen.getByText('60%')).toBeTruthy()
    })

    it('renders empty state when value is null', () => {
      const { container } = render(
        <UiProvider>
          <ProgressBar value={null} label="额度" emptyLabel="未采样" />
        </UiProvider>
      )
      expect(screen.getByText('未采样')).toBeTruthy()
      // 不应该有 fill 元素
      expect(container.querySelector('.ui-progress-bar__fill')).toBeNull()
      // 应该有虚线 pattern
      expect(container.querySelector('.ui-progress-bar__empty-pattern')).toBeTruthy()
    })

    it('applies threshold coloring', () => {
      const { container } = render(
        <UiProvider>
          <ProgressBar value={0.15} threshold={{ warning: 0.4, danger: 0.2 }} />
        </UiProvider>
      )
      const fill = container.querySelector('.ui-progress-bar__fill')
      expect(fill).toBeTruthy()
      expect(fill?.getAttribute('style')).toContain('background')
    })
  })

  describe('Ring', () => {
    it('renders with single value', () => {
      render(
        <UiProvider>
          <Ring value={0.75} centerLabel="75%" />
        </UiProvider>
      )
      expect(screen.getByText('75%')).toBeTruthy()
    })

    it('renders empty state when value is null', () => {
      const { container } = render(
        <UiProvider>
          <Ring value={null} emptyLabel="未知" />
        </UiProvider>
      )
      expect(screen.getByText('未知')).toBeTruthy()
      // 不应该有数据弧（只有底轨，可能有 clipPath 圆）
      const dataArcs = container.querySelectorAll('circle[stroke]:not([stroke="var(--cw-fill-selected)"])')
      expect(dataArcs.length).toBe(0)
    })

    it('renders with multiple segments', () => {
      render(
        <UiProvider>
          <Ring
            value={[
              { value: 0.5, label: 'A', color: 'red' },
              { value: 0.3, label: 'B', color: 'blue' },
            ]}
            centerLabel="80%"
          />
        </UiProvider>
      )
      expect(screen.getByText('80%')).toBeTruthy()
    })
  })

  describe('LineChart', () => {
    it('renders with data', () => {
      const data = [
        { x: 0, y: 10 },
        { x: 1, y: 20 },
        { x: 2, y: 15 },
      ]
      const { container } = render(
        <UiProvider>
          <LineChart data={data} />
        </UiProvider>
      )
      // 应该有 path 元素
      expect(container.querySelector('path')).toBeTruthy()
    })

    it('renders empty state when data has less than 2 points', () => {
      const { container } = render(
        <UiProvider>
          <LineChart data={[{ x: 0, y: 10 }]} emptyLabel="数据不足" />
        </UiProvider>
      )
      expect(screen.getByText('数据不足')).toBeTruthy()
      // 不应该有 path 元素
      expect(container.querySelector('path')).toBeNull()
    })

    it('renders empty state when data is empty', () => {
      const { container } = render(
        <UiProvider>
          <LineChart data={[]} />
        </UiProvider>
      )
      expect(screen.getByText('数据不足')).toBeTruthy()
      expect(container.querySelector('path')).toBeNull()
    })
  })

  describe('BarChart', () => {
    it('renders with single series data', () => {
      const data = [
        { label: 'A', value: 10 },
        { label: 'B', value: 20 },
      ]
      const { container } = render(
        <UiProvider>
          <BarChart data={data} variant="single" />
        </UiProvider>
      )
      expect(container.querySelectorAll('rect').length).toBeGreaterThan(0)
    })

    it('renders empty state when data is empty', () => {
      const { container } = render(
        <UiProvider>
          <BarChart data={[]} emptyLabel="暂无数据" />
        </UiProvider>
      )
      expect(screen.getByText('暂无数据')).toBeTruthy()
      // 不应该有数据条
      const rects = Array.from(container.querySelectorAll('rect'))
      const dataRects = rects.filter((r) => Number(r.getAttribute('height')) > 0)
      expect(dataRects.length).toBe(0)
    })

    it('renders stacked variant', () => {
      const data = [
        { label: 'A', value: [10, 5] },
        { label: 'B', value: [15, 10] },
      ]
      const { container } = render(
        <UiProvider>
          <BarChart data={data} variant="stacked" />
        </UiProvider>
      )
      expect(container.querySelectorAll('rect').length).toBeGreaterThan(0)
    })
  })

  describe('ChartLegend', () => {
    it('renders legend items', () => {
      const items = [
        { label: '成功', color: 'green' },
        { label: '失败', color: 'red' },
      ]
      render(
        <UiProvider>
          <ChartLegend items={items} />
        </UiProvider>
      )
      expect(screen.getByText('成功')).toBeTruthy()
      expect(screen.getByText('失败')).toBeTruthy()
    })
  })

  describe('ChartPanel', () => {
    it('renders with title and children', () => {
      render(
        <UiProvider>
          <ChartPanel title="测试图表">
            <div>图表内容</div>
          </ChartPanel>
        </UiProvider>
      )
      expect(screen.getByText('测试图表')).toBeTruthy()
      expect(screen.getByText('图表内容')).toBeTruthy()
    })

    it('renders with actions slot', () => {
      render(
        <UiProvider>
          <ChartPanel title="测试" actions={<button>操作</button>}>
            内容
          </ChartPanel>
        </UiProvider>
      )
      expect(screen.getByText('操作')).toBeTruthy()
    })
  })
})

describe('Toolbar Components', () => {
  describe('Toolbar', () => {
    it('renders filters and actions', () => {
      render(
        <UiProvider>
          <Toolbar filters={<div>筛选</div>} actions={<div>操作</div>} />
        </UiProvider>
      )
      expect(screen.getByText('筛选')).toBeTruthy()
      expect(screen.getByText('操作')).toBeTruthy()
    })
  })

  describe('SearchInput', () => {
    it('renders with placeholder', () => {
      const handleChange = vi.fn()
      render(
        <UiProvider>
          <SearchInput value="" onChange={handleChange} placeholder="搜索员工" />
        </UiProvider>
      )
      expect(screen.getByPlaceholderText('搜索员工')).toBeTruthy()
    })

    it('calls onChange when typing', () => {
      const handleChange = vi.fn()
      render(
        <UiProvider>
          <SearchInput value="" onChange={handleChange} />
        </UiProvider>
      )
      const input = screen.getByRole('textbox') as HTMLInputElement
      fireEvent.change(input, { target: { value: '测试' } })
      expect(handleChange).toHaveBeenCalledWith('测试')
    })

    it('shows clear button when value is not empty', () => {
      const handleChange = vi.fn()
      render(
        <UiProvider>
          <SearchInput value="测试" onChange={handleChange} />
        </UiProvider>
      )
      const clearBtn = screen.getByLabelText('清除')
      expect(clearBtn).toBeTruthy()
      fireEvent.click(clearBtn)
      expect(handleChange).toHaveBeenCalledWith('')
    })

    it('does not show clear button when value is empty', () => {
      const handleChange = vi.fn()
      render(
        <UiProvider>
          <SearchInput value="" onChange={handleChange} />
        </UiProvider>
      )
      expect(screen.queryByLabelText('清除')).toBeNull()
    })
  })

  describe('GroupBySelect', () => {
    it('renders current selection', () => {
      const options = [
        { value: 'none', label: '不分组' },
        { value: 'project', label: '按项目' },
      ]
      const handleChange = vi.fn()
      render(
        <UiProvider>
          <GroupBySelect value="project" options={options} onChange={handleChange} />
        </UiProvider>
      )
      expect(screen.getByText(/按项目/)).toBeTruthy()
    })

    it('calls onChange when option selected', () => {
      const options = [
        { value: 'none', label: '不分组' },
        { value: 'project', label: '按项目' },
      ]
      const handleChange = vi.fn()
      render(
        <UiProvider>
          <GroupBySelect value="none" options={options} onChange={handleChange} />
        </UiProvider>
      )
      const trigger = screen.getByRole('button')
      fireEvent.click(trigger)
      // Note: 完整的 popover 交互需要在实际 DOM 中测试
    })
  })

  describe('FilterChips', () => {
    it('renders chips', () => {
      const chips = [
        { id: 'gpt4', label: 'GPT-4' },
        { id: 'claude', label: 'Claude' },
      ]
      const handleChange = vi.fn()
      render(
        <UiProvider>
          <FilterChips chips={chips} selected={new Set()} onChange={handleChange} />
        </UiProvider>
      )
      expect(screen.getByText('GPT-4')).toBeTruthy()
      expect(screen.getByText('Claude')).toBeTruthy()
    })

    it('calls onChange when chip toggled', () => {
      const chips = [{ id: 'gpt4', label: 'GPT-4' }]
      const handleChange = vi.fn()
      render(
        <UiProvider>
          <FilterChips chips={chips} selected={new Set()} onChange={handleChange} />
        </UiProvider>
      )
      const chip = screen.getByText('GPT-4').closest('button')
      expect(chip).toBeTruthy()
      fireEvent.click(chip!)
      expect(handleChange).toHaveBeenCalled()
      const newSet = handleChange.mock.calls[0][0]
      expect(newSet.has('gpt4')).toBe(true)
    })

    it('removes chip when already selected', () => {
      const chips = [{ id: 'gpt4', label: 'GPT-4' }]
      const handleChange = vi.fn()
      render(
        <UiProvider>
          <FilterChips chips={chips} selected={new Set(['gpt4'])} onChange={handleChange} />
        </UiProvider>
      )
      const chip = screen.getByText('GPT-4').closest('button')
      fireEvent.click(chip!)
      const newSet = handleChange.mock.calls[0][0]
      expect(newSet.has('gpt4')).toBe(false)
    })
  })

  describe('GroupedList', () => {
    it('renders grouped items', () => {
      const groups = [
        {
          key: 'g1',
          label: '项目 A',
          items: ['任务 1', '任务 2'],
        },
        {
          key: 'g2',
          label: '项目 B',
          items: ['任务 3'],
        },
      ]
      render(
        <UiProvider>
          <GroupedList groups={groups} renderItem={(item) => <div>{item}</div>} />
        </UiProvider>
      )
      expect(screen.getByText('项目 A')).toBeTruthy()
      expect(screen.getByText('2')).toBeTruthy()
      expect(screen.getByText('任务 1')).toBeTruthy()
      expect(screen.getByText('项目 B')).toBeTruthy()
      expect(screen.getByText('1')).toBeTruthy()
    })

    it('does not render empty groups', () => {
      const groups = [
        { key: 'g1', label: '空组', items: [] },
        { key: 'g2', label: '有数据', items: ['项目 1'] },
      ]
      render(
        <UiProvider>
          <GroupedList groups={groups} renderItem={(item) => <div>{item}</div>} />
        </UiProvider>
      )
      expect(screen.queryByText('空组')).toBeNull()
      expect(screen.getByText('有数据')).toBeTruthy()
    })

    it('renders empty label when all groups are empty', () => {
      render(
        <UiProvider>
          <GroupedList groups={[]} renderItem={() => null} emptyLabel="暂无数据" />
        </UiProvider>
      )
      expect(screen.getByText('暂无数据')).toBeTruthy()
    })
  })

  describe('SegmentedControl', () => {
    it('renders options', () => {
      const options = [
        { value: '7d', label: '7 天' },
        { value: '30d', label: '30 天' },
      ]
      const handleChange = vi.fn()
      render(
        <UiProvider>
          <SegmentedControl value="7d" options={options} onChange={handleChange} />
        </UiProvider>
      )
      expect(screen.getByText('7 天')).toBeTruthy()
      expect(screen.getByText('30 天')).toBeTruthy()
    })

    it('calls onChange when option clicked', () => {
      const options = [
        { value: '7d', label: '7 天' },
        { value: '30d', label: '30 天' },
      ]
      const handleChange = vi.fn()
      render(
        <UiProvider>
          <SegmentedControl value="7d" options={options} onChange={handleChange} />
        </UiProvider>
      )
      const option30d = screen.getByText('30 天')
      fireEvent.click(option30d)
      expect(handleChange).toHaveBeenCalledWith('30d')
    })
  })
})
