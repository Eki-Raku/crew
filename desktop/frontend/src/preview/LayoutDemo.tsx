import { useEffect, useState } from 'react'
import { Badge, Banner, Card, KeyValue, PageHeader, Section } from '../components'

function breakpoint(width: number): { name: string; note: string } {
  if (width <= 560) return { name: '最小窗', note: '标题栏收紧，隐藏副标题' }
  if (width <= 860) return { name: '窄窗', note: '侧栏改为顶部标签，隐藏右侧栏，双栏改上下，表格改卡片' }
  if (width <= 1180) return { name: '紧凑', note: '侧栏收成图标，页面内边距减小' }
  return { name: '常规桌面', note: '侧栏展开，列表与详情并排' }
}

export function LayoutDemo() {
  const [width, setWidth] = useState(() => window.innerWidth)

  useEffect(() => {
    const onResize = () => setWidth(window.innerWidth)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  const current = breakpoint(width)

  return (
    <>
      <PageHeader title="布局与窄窗" subtitle="真实桌面与窄窗共用一套令牌与断点" />
      <div className="cw-page">
        <Section title="当前视口">
          <Card
            title={`${width}px · ${current.name}`}
            subtitle={current.note}
            actions={<Badge tone={width <= 860 ? 'warning' : 'success'}>{width <= 860 ? '窄窗' : '桌面'}</Badge>}
          >
            <KeyValue
              items={[
                { key: 'regular', label: '常规桌面', value: '> 1180px：侧栏展开，列表与详情并排' },
                { key: 'compact', label: '紧凑', value: '≤ 1180px：侧栏收成图标' },
                { key: 'narrow', label: '窄窗', value: '≤ 860px：顶部标签、隐藏右侧栏、双栏上下、表格卡片化' },
                { key: 'min', label: '最小窗', value: '≤ 560px：标题栏收紧' },
              ]}
            />
          </Card>
          <Banner
            tone="info"
            title="如何验收"
            description="把桌面窗口拖窄到 860px 以下，观察导航、列表详情、表格与对话框的变化；也可以在浏览器开发者工具中切换设备宽度。"
          />
        </Section>

        <Section title="适配约定">
          <Card>
            <KeyValue
              items={[
                { key: 'tokens', label: '尺寸与颜色', value: '一律使用 tokens.css 变量，不写死数值' },
                { key: 'scroll', label: '滚动', value: '页面级滚动只在 .cw-main__content；列表与详情各自滚动' },
                { key: 'min', label: '最小可读宽度', value: '内容区不小于 320px，文本允许换行，不出现横向滚动条' },
                { key: 'touch', label: '点击目标', value: '常规控件高度不小于 26px，主要操作 32px' },
              ]}
            />
          </Card>
        </Section>
      </div>
    </>
  )
}
