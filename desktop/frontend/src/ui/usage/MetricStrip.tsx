// Adapted from CC Switch (MIT, (c) 2025 Jason Young): UsageHero.tsx

import { useState, useId } from 'react'

/** 单个指标格 — toggle button，selected 时下沿 2px 线，大数值 + 标签，可选 help popover */
interface MetricCellProps {
  label: string
  help?: { title: string; body: string }
  value: string
  /** 完整数字悬停提示 */
  title?: string
  selected: boolean
  onSelect: () => void
}

function MetricCell({ label, help, value, title, selected, onSelect }: MetricCellProps) {
  return (
    <div className="ui-metric-cell__container">
      <button
        type="button"
        aria-pressed={selected}
        aria-label={`${label} ${value}`}
        onClick={onSelect}
        className={`ui-metric-cell__button ${selected ? 'ui-metric-cell__button--selected' : ''}`.trim()}
      />
      <div className="ui-metric-cell__content">
        <div className="ui-metric-cell__label-row">
          <span className={`ui-metric-cell__label ${selected ? 'ui-metric-cell__label--selected' : ''}`.trim()}>
            {label}
          </span>
          {help && (
            <button
              type="button"
              className="ui-metric-cell__help"
              title={`${help.title}: ${help.body}`}
              onClick={(e) => {
                e.stopPropagation()
                // Popover 实现可选，本版用 title 属性
              }}
              aria-label={`${help.title}帮助`}
            >
              ?
            </button>
          )}
        </div>
        <span
          className={`ui-metric-cell__value ${selected ? 'ui-metric-cell__value--selected' : ''}`.trim()}
          title={title}
          onClick={onSelect}
        >
          {value}
        </span>
      </div>
    </div>
  )
}

/** Tokens 组成部分 — 展开行里的一格，标签在上、数值在下 */
interface SubMetricProps {
  label: string
  value: string
  title?: string
  muted?: boolean
  help?: { title: string; body: string }
}

function SubMetric({ label, value, title, muted, help }: SubMetricProps) {
  return (
    <div className="ui-sub-metric">
      <span className="ui-sub-metric__label">
        {label}
        {help && (
          <button
            type="button"
            className="ui-metric-cell__help"
            title={`${help.title}: ${help.body}`}
            aria-label={`${help.title}帮助`}
            onClick={(e) => e.stopPropagation()}
          >
            ?
          </button>
        )}
      </span>
      <span
        className={`ui-sub-metric__value ${muted ? 'ui-sub-metric__value--muted' : ''}`.trim()}
        title={title}
      >
        {value}
      </span>
    </div>
  )
}

/** 指标条 — 4 个主指标 + 可展开的 4 个子指标 */
export interface MetricStripProps {
  /** 真实消耗 tokens */
  realTokens: { value: string; exact?: string; help?: { title: string; body: string } }
  /** 请求数 */
  requests: { value: string; exact?: string }
  /** 缓存命中率 */
  hitRate: { value: string; help?: { title: string; body: string } }
  /** 新增输入 */
  freshInput: { value: string; exact?: string }
  /** 输出 */
  output: { value: string; exact?: string }
  /** 缓存写入 */
  cacheWrite: { value: string; exact?: string; muted?: boolean; help?: { title: string; body: string } }
  /** 缓存命中 */
  cacheRead: { value: string; exact?: string }
  /** 当前选中的主指标 */
  selected: 'realTokens' | 'requests' | 'hitRate'
  /** 选中回调 */
  onSelect: (metric: 'realTokens' | 'requests' | 'hitRate') => void
  /** 是否窄容器（< 360px 时 2 列布局） */
  compact?: boolean
}

export function MetricStrip({
  realTokens,
  requests,
  hitRate,
  freshInput,
  output,
  cacheWrite,
  cacheRead,
  selected,
  onSelect,
  compact = false
}: MetricStripProps) {
  const [moreOpen, setMoreOpen] = useState(false)
  const moreId = useId()

  return (
    <section aria-label="用量指标" className="ui-metric-strip">
      <div className={`ui-metric-strip__row ${compact ? 'ui-metric-strip__row--compact' : ''}`.trim()}>
        <MetricCell
          label="真实消耗"
          help={realTokens.help ?? { title: '真实消耗 tokens', body: '新增输入 + 输出 + 缓存写入 + 缓存命中' }}
          value={realTokens.value}
          title={realTokens.exact}
          selected={selected === 'realTokens'}
          onSelect={() => onSelect('realTokens')}
        />
        <MetricCell
          label="请求数"
          value={requests.value}
          title={requests.exact}
          selected={selected === 'requests'}
          onSelect={() => onSelect('requests')}
        />
        <MetricCell
          label="缓存命中率"
          help={hitRate.help ?? { title: '缓存命中率', body: '缓存命中 ÷ (新增输入 + 缓存写入 + 缓存命中)' }}
          value={hitRate.value}
          selected={selected === 'hitRate'}
          onSelect={() => onSelect('hitRate')}
        />
      </div>

      {/* 展开行 */}
      <div
        id={moreId}
        className={`ui-metric-strip__more ${moreOpen ? 'ui-metric-strip__more--open' : ''}`.trim()}
        inert={!moreOpen}
      >
        <div className="ui-metric-strip__more-content">
          <div className={`ui-metric-strip__row ${compact ? 'ui-metric-strip__row--compact' : ''}`.trim()}>
            <SubMetric label="新增输入" value={freshInput.value} title={freshInput.exact} />
            <SubMetric label="输出" value={output.value} title={output.exact} />
            <SubMetric
              label="缓存写入"
              value={cacheWrite.value}
              title={cacheWrite.exact}
              muted={cacheWrite.muted}
              help={cacheWrite.help}
            />
            <SubMetric label="缓存命中" value={cacheRead.value} title={cacheRead.exact} />
          </div>
        </div>
      </div>

      {/* 展开按钮 */}
      <button
        type="button"
        aria-label="更多"
        aria-expanded={moreOpen}
        aria-controls={moreId}
        onClick={() => setMoreOpen(!moreOpen)}
        className="ui-metric-strip__toggle"
        title="更多"
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            d="M6 9l6 6 6-6"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            className={`ui-metric-strip__toggle-icon ${moreOpen ? 'ui-metric-strip__toggle-icon--open' : ''}`.trim()}
          />
        </svg>
      </button>
    </section>
  )
}
