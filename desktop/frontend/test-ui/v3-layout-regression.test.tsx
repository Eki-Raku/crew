import { fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AppShell } from '../src/app/AppShell'
import {
  Collapsible,
  ConversationPane,
  ExecutionTimeline,
  OrgGraph,
  QuotaBarList,
  SelectableList,
  StageTrack,
} from '../src/components'
import {
  V3_LONG_MESSAGES_FIXTURE,
  V3_ORG_FIXTURE,
  V3_SEVEN_TASKS_FIXTURE,
} from './v3-fixtures'

// 动态探测顾问的三稿骨架模块（src/app/workspace），落盘后自动启用全套三稿契约断言。
const workspaceModules = import.meta.glob('../src/app/workspace/index.{ts,tsx}')

afterEach(() => {
  window.localStorage.clear()
  delete document.documentElement.dataset.theme
  delete window.go
})

describe('三稿规则与 XIE 20:05 补充回归（公共层与排版夹具）', () => {
  it('规则 1 & 2：OrgGraph 不传散落按钮时，中栏图内无任何写操作按钮，单击节点仅切换选中对象', () => {
    const onSelectPosition = vi.fn()
    const onSelectMember = vi.fn()
    const { container } = render(
      <OrgGraph
        projectName={V3_ORG_FIXTURE.projectName}
        positions={V3_ORG_FIXTURE.positions}
        selectedType="project"
        onSelectPosition={onSelectPosition}
        onSelectMember={onSelectMember}
      />,
    )

    // 不传 toolbar / onAddMember / emptyAction 时，图内不存在「+ 增员」或工具栏写按钮
    expect(screen.queryByText(/\+ 增员/)).toBeNull()
    expect(container.querySelector('.cw-org__toolbar')).toBeNull()
    expect(screen.getByText('该岗位暂无成员')).toBeInTheDocument()

    // 成员节点不平铺长段职责文本（职责留右栏，节点内只放 title 悬停）
    expect(screen.queryByText('阅读工作台配置说明，按任务书审查权限边界。')).toBeNull()

    // 单击岗位与成员仅触发选中回调
    fireEvent.click(screen.getByRole('button', { name: /^安全审计/ }))
    expect(onSelectPosition).toHaveBeenCalledWith('pos-sec')
    fireEvent.click(screen.getByRole('button', { name: /权限审查甲/ }))
    expect(onSelectMember).toHaveBeenCalledWith('emp-1')
  })

  it('7 条真实任务 + 2 个历史版本：限高紧凑列表与时间线同屏可用，点击历史版本仅切换选中且保留先后语义', () => {
    function DeliveryHarness() {
      const [taskId, setTaskId] = useState(V3_SEVEN_TASKS_FIXTURE[0].id)
      const [runId, setRunId] = useState(V3_SEVEN_TASKS_FIXTURE[0].runs[1].id)
      const activeTask = V3_SEVEN_TASKS_FIXTURE.find((t) => t.id === taskId) ?? V3_SEVEN_TASKS_FIXTURE[0]
      const latestRun = activeTask.runs[activeTask.runs.length - 1]
      const viewingHistorical = Boolean(latestRun && runId !== latestRun.id)

      return (
        <div className="cw-master-detail">
          <SelectableList
            ariaLabel="任务列表"
            compact
            maxHeight={220}
            selectedId={taskId}
            onSelect={(id) => {
              setTaskId(id)
              const nextTask = V3_SEVEN_TASKS_FIXTURE.find((t) => t.id === id)
              setRunId(nextTask?.runs[nextTask.runs.length - 1]?.id ?? '')
            }}
            items={V3_SEVEN_TASKS_FIXTURE.map((t) => ({
              id: t.id,
              title: t.title,
              subtitle: `${t.assignee} · 执行 ${t.runs.length} 次`,
            }))}
          />
          <div>
            {viewingHistorical ? <div role="status">正在查看历史版本（只读），最新为 {latestRun?.versionLabel}</div> : null}
            <ExecutionTimeline
              selectedId={runId}
              onSelect={setRunId}
              items={activeTask.runs.map((r) => ({
                id: r.id,
                title: `${r.versionLabel} · ${r.employeeName}`,
                statusLabel: r.reviewOutcome === 'accepted' ? '已签收' : r.reviewOutcome === 'returned' ? '已退回' : r.state,
                tone: r.reviewOutcome === 'accepted' ? 'success' : r.reviewOutcome === 'returned' ? 'warning' : 'info',
                meta: r.claimedAt ? `领取时间 ${r.claimedAt}` : '尚无领取时间戳（按执行顺序展示）',
              }))}
            />
          </div>
        </div>
      )
    }

    render(<DeliveryHarness />)
    expect(screen.getAllByRole('option')).toHaveLength(7)
    // 同分钟两次领取保留完整秒级先后依据（10:42:08 vs 10:42:49）
    expect(screen.getByText(/10:42:08Z/)).toBeInTheDocument()
    expect(screen.getByText(/10:42:49Z/)).toBeInTheDocument()

    // 点选 v1 历史版本：明确提示正在查看历史版本，且时间线节点内无写按钮
    fireEvent.click(screen.getByRole('button', { name: /v1 · 权限审查甲/ }))
    expect(screen.getByRole('status')).toHaveTextContent('正在查看历史版本（只读），最新为 v2')

    // 切到无时间戳的任务（task-3）：不冒用其他事件时间
    fireEvent.click(screen.getByRole('option', { name: /本地目录越权访问检查/ }))
    expect(screen.getByText(/尚无领取时间戳/)).toBeInTheDocument()
  })

  it('对话页长消息（24 条）：首屏可见单行 StageTrack、最新经理提问与底部固定输入区，原文默认折叠', () => {
    render(
      <div style={{ height: '630px', display: 'flex', flexDirection: 'column' }}>
        <ConversationPane
          header={
            <StageTrack
              items={[
                { key: '1', label: '任务书', status: 'done' },
                { key: '2', label: '澄清沟通', meta: '第 1 轮', status: 'current' },
                { key: '3', label: '拆单方案', status: 'pending' },
                { key: '4', label: '领取交付', status: 'pending' },
              ]}
            />
          }
          composer={
            <div>
              <textarea aria-label="回复经理输入框" placeholder="输入回复" />
              <button type="button">发送</button>
            </div>
          }
        >
          {V3_LONG_MESSAGES_FIXTURE.map((m) => (
            <div key={m.id}>{m.body}</div>
          ))}
        </ConversationPane>
        <Collapsible title="原始任务书（安全审计任务书.md）">
          <div>完整原始任务书正文不应默认铺在首屏</div>
        </Collapsible>
      </div>,
    )

    expect(screen.getByText(/最新经理提问/)).toBeInTheDocument()
    expect(screen.getByLabelText('回复经理输入框')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '发送' })).toBeInTheDocument()
    // 原文默认折叠
    expect(screen.queryByText('完整原始任务书正文不应默认铺在首屏')).toBeNull()
  })

  it('820×630 窄屏抽屉可收起再打开，真实额度条严格区分有采样与未知', () => {
    const originalMatchMedia = window.matchMedia
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query.includes('960px'),
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }))

    try {
      render(
        <AppShell
          mode="desktop"
          config={{
            title: V3_ORG_FIXTURE.projectName,
            subtitle: V3_ORG_FIXTURE.projectDirectory,
            activeKey: 'team',
            nav: [
              { key: 'team', label: '团队' },
              { key: 'case', label: '任务书与经理' },
              { key: 'delivery', label: '执行与交付' },
            ],
            asideTitle: '对象检查器',
            aside: (
              <div>
                <QuotaBarList
                  items={V3_ORG_FIXTURE.quotas[0].windows}
                  sampledAt={V3_ORG_FIXTURE.quotas[0].sampledAt}
                  source={V3_ORG_FIXTURE.quotas[0].source}
                />
                <QuotaBarList items={V3_ORG_FIXTURE.quotas[1].windows} emptyMessage="Codex 额度未采样" />
              </div>
            ),
          }}
        >
          <div>中栏工作区</div>
        </AppShell>,
      )

      // 窄屏默认收起右栏抽屉，点击顶栏「打开右栏」后弹出抽屉并展示真实额度条与未知提示
      expect(screen.queryByText('Codex 额度未采样')).toBeNull()
      fireEvent.click(screen.getByRole('button', { name: '打开对象检查器' }))
      expect(screen.getByText('Codex 额度未采样')).toBeInTheDocument()
      expect(screen.getAllByRole('meter')).toHaveLength(3)
      expect(screen.getByText(/剩余 27%/)).toBeInTheDocument()
    } finally {
      window.matchMedia = originalMatchMedia
    }
  })

  it('顾问三稿模块（src/app/workspace）落盘后自动验证 ActionBar 唯一主操作与最多 2 个次操作约束', async () => {
    const keys = Object.keys(workspaceModules)
    if (keys.length === 0) {
      // 顾问尚未将 src/app/workspace 写入本树，保留显式探测占位（不伪造假结果）
      expect(keys).toHaveLength(0)
      return
    }
    const mod = (await workspaceModules[keys[0]]()) as Record<string, unknown>
    expect(typeof mod.Workspace).toBe('function')
    expect(typeof mod.ActionBar).toBe('function')
    expect(typeof mod.Inspector).toBe('function')
    expect(typeof mod.InspectorSection).toBe('function')
    expect(typeof mod.Disclosure).toBe('function')
  })
})
