/** 图表组件防溢出测试（DESIGN §15A）— 断言一律严格，不加条件守卫 */
import { describe, it, expect } from 'vitest'
import { render } from '@testing-library/react'
import { fitCenterLabel, estimateTextWidth, abbreviateLabel } from '../src/ui/charts/fitCenterLabel'
import { Ring, BarChart, ProgressBar, UiProvider } from '../src/ui'

const SIZES = [72, 80, 96, 120, 160, 200]
const STROKES = [6, 8, 10, 12]
const VALUES = ['50%', '100%', '12345', '1234567', '未知', '未采样', '99.9%']
const SUBS = [undefined, '成功率', 'token 消耗', '近 7 天 token 消耗总量']

describe('fitCenterLabel：中心文字始终在内圈内切正方形里', () => {
  for (const size of SIZES) for (const stroke of STROKES) for (const value of VALUES) for (const sub of SUBS) {
    it(`size ${size} stroke ${stroke} "${value}" / ${sub ?? '无副标签'}`, () => {
      const r = fitCenterLabel({ size, strokeWidth: stroke, value, sublabel: sub })
      expect(r.mode).toBe('center')
      expect(r.fontSize).toBeGreaterThanOrEqual(10)
      expect(estimateTextWidth(r.text, r.fontSize)).toBeLessThanOrEqual(r.availableWidth)
      expect(r.blockHeight).toBeLessThanOrEqual(r.availableHeight)
      expect(r.sublabelWidth).toBeLessThanOrEqual(r.availableWidth)
      // 文字块的外接矩形对角线不超过内圈直径
      const inner = size - 2 * stroke - 4
      const w = Math.max(estimateTextWidth(r.text, r.fontSize), r.sublabelWidth)
      expect(Math.hypot(w, r.blockHeight)).toBeLessThanOrEqual(inner + 0.001)
    })
  }

  it('小于 72px 一律放到环右侧', () => {
    for (const size of [40, 48, 56, 64, 71]) {
      expect(fitCenterLabel({ size, strokeWidth: 8, value: '50%', sublabel: '成功率' }).mode).toBe('side')
    }
  })

  it('72px 放不下副标签时隐藏，200px 放得下时显示', () => {
    expect(fitCenterLabel({ size: 72, strokeWidth: 8, value: '50%', sublabel: '成功率' }).showSublabel).toBe(false)
    expect(fitCenterLabel({ size: 200, strokeWidth: 10, value: '80%', sublabel: '完成率' }).showSublabel).toBe(true)
  })

  it('大数会缩写', () => {
    expect(abbreviateLabel('12345')).toBe('12.3k')
    expect(abbreviateLabel('1234567')).toBe('1.2M')
    expect(abbreviateLabel('99.9%')).toBe('100%')
    expect(fitCenterLabel({ size: 72, strokeWidth: 8, value: '1234567' }).text).toBe('1.2M')
  })
})

describe('Ring 渲染', () => {
  it('56px：数值和副标签都在环右侧，SVG 里没有文字', () => {
    const { container } = render(<UiProvider><Ring size={56} strokeWidth={8} value={0.5} centerLabel="50%" centerSubLabel="成功率" /></UiProvider>)
    expect(container.querySelector('.ui-ring--label-side')).not.toBeNull()
    expect(container.querySelectorAll('svg text').length).toBe(0)
    expect(container.querySelector('.ui-ring__side-value')?.textContent).toBe('50%')
    expect(container.querySelector('.ui-ring__side-sub')?.textContent).toBe('成功率')
  })

  it('72px：中心字号等于适配结果，副标签不进圈但留在 title 里', () => {
    const fit = fitCenterLabel({ size: 72, strokeWidth: 8, value: '50%', sublabel: '成功率' })
    const { container } = render(<UiProvider><Ring size={72} strokeWidth={8} value={0.5} centerLabel="50%" centerSubLabel="成功率" /></UiProvider>)
    const texts = container.querySelectorAll('svg > g > text')
    expect(texts.length).toBe(1)
    expect(Number(texts[0].getAttribute('font-size'))).toBe(fit.fontSize)
    expect(texts[0].querySelector('title')?.textContent).toBe('成功率')
    expect(container.querySelector('clipPath circle')).not.toBeNull()
  })

  it('200px：显示副标签', () => {
    const { container } = render(<UiProvider><Ring size={200} strokeWidth={10} value={0.8} centerLabel="80%" centerSubLabel="完成率" /></UiProvider>)
    const texts = Array.from(container.querySelectorAll('svg > g > text')).map((t) => t.textContent)
    expect(texts).toEqual(['80%', '完成率'])
  })
})

describe('BarChart 横轴标签', () => {
  it('≤7 个点：全部显示', () => {
    const data = Array.from({ length: 7 }, (_, i) => ({ label: `12-0${i + 1}`, value: i }))
    const { container } = render(<UiProvider><BarChart data={data} width={400} height={200} /></UiProvider>)
    const visible = Array.from(container.querySelectorAll('text')).filter((t) => t.getAttribute('fill') !== 'transparent' && /^12-/.test(t.textContent ?? ''))
    expect(visible.length).toBe(7)
  })

  it('10 个点：隔一取一显示 5 个，其余 5 个只留 title', () => {
    const data = Array.from({ length: 10 }, (_, i) => ({ label: `11-${String(i + 20)}`, value: i }))
    const { container } = render(<UiProvider><BarChart data={data} width={400} height={200} /></UiProvider>)
    const xLabels = Array.from(container.querySelectorAll('text')).filter((t) => /^11-/.test(t.textContent ?? ''))
    const shown = xLabels.filter((t) => t.getAttribute('fill') !== 'transparent')
    const hidden = xLabels.filter((t) => t.getAttribute('fill') === 'transparent')
    expect(shown.map((t) => t.textContent)).toEqual(['11-20', '11-22', '11-24', '11-26', '11-28'])
    expect(hidden.map((t) => t.querySelector('title')?.textContent)).toEqual(['11-21', '11-23', '11-25', '11-27', '11-29'])
  })
})

describe('ProgressBar 长标签', () => {
  it('长名字带 title，走单行省略样式', () => {
    const long = '这是一个非常非常非常长的额度名称，应该被省略'
    const { container } = render(<UiProvider><ProgressBar value={0.7} label={long} /></UiProvider>)
    const label = container.querySelector('.ui-progress-bar__label')
    expect(label?.getAttribute('title')).toBe(long)
    expect(label?.textContent).toBe(long)
  })
})

describe('图表按真实像素绘制，文字不随容器缩放', () => {
  it('BarChart / LineChart 默认宽度时 svg 宽度与 viewBox 一致', async () => {
    const { LineChart } = await import('../src/ui')
    const { container } = render(<UiProvider>
      <BarChart data={[{ label: 'a', value: 1 }, { label: 'b', value: 2 }]} height={120} />
      <LineChart data={[{ x: 'a', y: 1 }, { x: 'b', y: 2 }]} height={120} />
    </UiProvider>)
    const svgs = container.querySelectorAll('svg')
    expect(svgs.length).toBe(2)
    for (const svg of svgs) {
      const [, , vw, vh] = (svg.getAttribute('viewBox') ?? '').split(' ').map(Number)
      expect(Number(svg.getAttribute('width'))).toBe(vw)
      expect(Number(svg.getAttribute('height'))).toBe(vh)
    }
  })
})

describe('BarChart 窄宽度时横轴标签不重叠', () => {
  for (const width of [140, 200, 260, 400]) {
    it(`宽 ${width}px、7 个日期标签`, () => {
      const data = Array.from({ length: 7 }, (_, i) => ({ label: `11-${String(28 + i).padStart(2, '0')}`, value: i + 1 }))
      const { container } = render(<UiProvider><BarChart data={data} width={width} height={120} /></UiProvider>)
      const shown = Array.from(container.querySelectorAll('text')).filter((t) => t.getAttribute('fill') !== 'transparent' && /^11-/.test(t.textContent ?? ''))
      const xs = shown.map((t) => Number(t.getAttribute('x')))
      const labelW = estimateTextWidth('11-28', 11)
      expect(shown.length).toBeGreaterThan(0)
      for (let i = 1; i < xs.length; i++) expect(xs[i] - xs[i - 1]).toBeGreaterThanOrEqual(labelW)
      for (const x of xs) {
        expect(x - labelW / 2).toBeGreaterThanOrEqual(0)
        expect(x + labelW / 2).toBeLessThanOrEqual(width)
      }
    })
  }
})

it('按可选格式显示纵轴和柱提示，默认保留原始数值', () => {
  const data = [{ label: '今日', value: 400000 }]
  const chart = (formatValue?: (value: number) => string) =>
    <UiProvider><BarChart data={data} formatValue={formatValue} /></UiProvider>
  const { container, rerender } = render(chart())
  const ticks = () => Array.from(container.querySelectorAll('text[text-anchor="end"]'), tick => tick.textContent)
  expect(ticks()).toEqual(['400000', '300000', '200000', '100000', '0'])
  expect(container.querySelector('rect title')?.textContent).toBe('今日: 400000')
  rerender(chart(value => abbreviateLabel(String(value))))
  expect(ticks()).toEqual(['400k', '300k', '200k', '100k', '0'])
  expect(container.querySelector('rect title')?.textContent).toBe('今日: 400k')
})

describe('BarChart / LineChart 纵轴刻度左侧留白防裁切', () => {
  it('十亿量级（2.56B / 1000M→1B）在标准与窄容器（320px）下 y 轴刻度不越过左边界且柱与横轴对齐', async () => {
    const { formatTokensCompact } = await import('../src/features/usage')
    const datasets = [
      {
        name: '2.56e9 -> 4B',
        data: [
          { label: '12-01', value: 1.2e9 },
          { label: '12-02', value: 2.56e9 },
          { label: '12-03', value: 0.9e9 },
        ],
        expectedTopTick: '4B',
      },
      {
        name: '1.6e9 -> 1.6B (含小数与 M/B 混排)',
        data: [
          { label: '12-01', value: 0.8e9 },
          { label: '12-02', value: 1.6e9 },
          { label: '12-03', value: 0.4e9 },
        ],
        expectedTopTick: '1.6B',
      },
      {
        name: '1000M -> 1B',
        data: [
          { label: '12-01', value: 800_000_000 },
          { label: '12-02', value: 1_000_000_000 },
          { label: '12-03', value: 500_000_000 },
        ],
        expectedTopTick: '1B',
      },
    ]

    for (const { data, expectedTopTick } of datasets) {
      for (const width of [600, 320]) {
        const { container } = render(
          <UiProvider>
            <BarChart data={data} width={width} height={160} formatValue={formatTokensCompact} />
          </UiProvider>
        )
        const gridLine = container.querySelector('svg g line')
        expect(gridLine).not.toBeNull()
        const leftPadding = Number(gridLine!.getAttribute('x1'))
        const yTexts = Array.from(container.querySelectorAll('text[text-anchor="end"]'))
        expect(yTexts.length).toBe(5)
        expect(yTexts[0].textContent).toBe(expectedTopTick)

        const maxTickWidth = Math.max(...yTexts.map((t) => estimateTextWidth(t.textContent ?? '', 11)))
        const firstTextX = Number(yTexts[0].getAttribute('x'))
        const axisGap = leftPadding - firstTextX
        expect(axisGap).toBeGreaterThan(0)
        expect(leftPadding).toBeGreaterThanOrEqual(maxTickWidth + axisGap)

        for (const t of yTexts) {
          expect(Number(t.getAttribute('font-size'))).toBe(11)
          const tx = Number(t.getAttribute('x'))
          const tw = estimateTextWidth(t.textContent ?? '', 11)
          expect(tx - tw).toBeGreaterThanOrEqual(0)
        }

        // 柱子与横轴标签保持对齐且在绘图区内
        const rects = Array.from(container.querySelectorAll('svg g rect'))
        const xLabels = Array.from(container.querySelectorAll('text[text-anchor="middle"]'))
        expect(rects.length).toBe(data.length)
        expect(xLabels.length).toBe(data.length)
        const plotRight = Number(gridLine!.getAttribute('x2'))
        for (let i = 0; i < rects.length; i++) {
          const rx = Number(rects[i].getAttribute('x'))
          const rw = Number(rects[i].getAttribute('width'))
          const lx = Number(xLabels[i].getAttribute('x'))
          expect(rx).toBeGreaterThanOrEqual(leftPadding)
          expect(rx + rw).toBeLessThanOrEqual(plotRight + 0.001)
          expect(Math.abs((rx + rw / 2) - lx)).toBeLessThan(0.01)
        }
      }
    }
  })

  it('LineChart showYAxis 动态计算 left padding，窄容器（320px）下不越过左边界', async () => {
    const { LineChart } = await import('../src/ui')
    const { container } = render(
      <UiProvider>
        <LineChart
          width={320}
          height={180}
          showYAxis
          yDomain={[0, 1000]}
          series={[
            {
              label: '5h',
              color: '#000',
              segments: [[{ x: 1, y: 100 }, { x: 2, y: 1000 }]],
            },
          ]}
        />
      </UiProvider>
    )
    const gridLine = container.querySelector('svg line')
    expect(gridLine).not.toBeNull()
    const leftPadding = Number(gridLine!.getAttribute('x1'))
    const yTexts = Array.from(container.querySelectorAll('text[text-anchor="end"]'))
    expect(yTexts.length).toBe(5)
    expect(yTexts[0].textContent).toBe('1000%')
    const maxTickWidth = Math.max(...yTexts.map((t) => estimateTextWidth(t.textContent ?? '', 11)))
    const axisGap = leftPadding - Number(yTexts[0].getAttribute('x'))
    expect(axisGap).toBeGreaterThan(0)
    expect(leftPadding).toBeGreaterThanOrEqual(maxTickWidth + axisGap)
    for (const t of yTexts) {
      expect(Number(t.getAttribute('font-size'))).toBe(11)
      expect(Number(t.getAttribute('x')) - estimateTextWidth(t.textContent ?? '', 11)).toBeGreaterThanOrEqual(0)
    }
  })
})
