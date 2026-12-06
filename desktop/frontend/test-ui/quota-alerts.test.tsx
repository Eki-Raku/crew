import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { UiProvider } from '../src/ui'
import { HomePage } from '../src/shell/HomePage'
import {
  evaluateMachineQuotaAlerts,
  evaluateWindowAlert,
  FIVE_HOUR_LOOKBACK_HOURS,
  WEEKLY_LOOKBACK_HOURS,
} from '../src/features/quotaAlerts'
import type { MachineQuotaTool, QuotaHistoryResult } from '../src/features/types'
import snapshotData from '../src/frame/snapshot.json'

const snapshot = snapshotData as unknown as { projects: Array<any> }

describe('quotaAlerts pure functions', () => {
  const now = new Date('2026-12-06T12:00:00Z')
  const t0 = new Date('2026-12-06T11:00:00Z')
  const t30 = new Date('2026-12-06T11:30:00Z')
  const resetAt1400 = new Date('2026-12-06T14:00:00Z')

  it('R=10 triggers low_quota while R=10.01 does not', () => {
    const r10 = evaluateWindowAlert({
      channelId: 'codex',
      windowKey: 'five_hour',
      remainingPct: 10,
      resetTime: resetAt1400,
      now,
      samples: [],
    })
    expect(r10.isLow).toBe(true)
    expect(r10.reason).toBe('low_quota')

    const r1001 = evaluateWindowAlert({
      channelId: 'codex',
      windowKey: 'five_hour',
      remainingPct: 10.01,
      resetTime: resetAt1400,
      now,
      samples: [],
    })
    expect(r1001.isLow).toBe(false)
    expect(r1001.reason).toBeNull()
  })

  it('ETA strictly earlier than T alerts, ETA === T does not alert', () => {
    // 11:00 -> 11:30 dropped 10% (rate = 20%/h). At 12:00 R=40% -> ETA = 14:00 === T -> no alert
    const etaEqualT = evaluateWindowAlert({
      channelId: 'codex',
      windowKey: 'five_hour',
      remainingPct: 40,
      resetTime: resetAt1400,
      now,
      samples: [
        { sampledAt: t0, remainingPct: 60 },
        { sampledAt: t30, remainingPct: 50 },
      ],
    })
    expect(etaEqualT.projectionStatus).toBe('projected')
    expect(etaEqualT.willDepleteBeforeReset).toBe(false)
    expect(etaEqualT.reason).toBeNull()

    // Reset 1 minute later (14:01) -> ETA (14:00) < T -> alerts
    const resetAt1401 = new Date('2026-12-06T14:01:00Z')
    const etaBeforeT = evaluateWindowAlert({
      channelId: 'codex',
      windowKey: 'five_hour',
      remainingPct: 40,
      resetTime: resetAt1401,
      now,
      samples: [
        { sampledAt: t0, remainingPct: 60 },
        { sampledAt: t30, remainingPct: 50 },
      ],
    })
    expect(etaBeforeT.projectionStatus).toBe('projected')
    expect(etaBeforeT.willDepleteBeforeReset).toBe(true)
    expect(etaBeforeT.reason).toBe('deplete_before_reset')
    expect(etaBeforeT.detailText).toMatch(/^预计 \d{2}:\d{2} 耗尽 · \d{2}:\d{2} 重置$/)
  })

  it('sample span 14 min is unprojected while 15 min is projected', () => {
    const s14Start = new Date('2026-12-06T11:30:00Z')
    const s14End = new Date('2026-12-06T11:44:00Z')
    const span14 = evaluateWindowAlert({
      channelId: 'codex',
      windowKey: 'five_hour',
      remainingPct: 20,
      resetTime: resetAt1400,
      now,
      samples: [
        { sampledAt: s14Start, remainingPct: 50 },
        { sampledAt: s14End, remainingPct: 25 },
      ],
    })
    expect(span14.projectionStatus).toBe('unprojected')
    expect(span14.willDepleteBeforeReset).toBe(false)

    const s15End = new Date('2026-12-06T11:45:00Z')
    const span15 = evaluateWindowAlert({
      channelId: 'codex',
      windowKey: 'five_hour',
      remainingPct: 20,
      resetTime: resetAt1400,
      now,
      samples: [
        { sampledAt: s15Start(s14Start), remainingPct: 50 },
        { sampledAt: s15End, remainingPct: 25 },
      ],
    })
    expect(span15.projectionStatus).toBe('projected')
    expect(span15.willDepleteBeforeReset).toBe(true)
  })

  it('single sample is unprojected', () => {
    const single = evaluateWindowAlert({
      channelId: 'codex',
      windowKey: 'five_hour',
      remainingPct: 25,
      resetTime: resetAt1400,
      now,
      samples: [{ sampledAt: t0, remainingPct: 80 }],
    })
    expect(single.projectionStatus).toBe('unprojected')
    expect(single.willDepleteBeforeReset).toBe(false)
  })

  it('rate <= 0 does not alert', () => {
    const zeroRate = evaluateWindowAlert({
      channelId: 'codex',
      windowKey: 'five_hour',
      remainingPct: 50,
      resetTime: resetAt1400,
      now,
      samples: [
        { sampledAt: t0, remainingPct: 50 },
        { sampledAt: t30, remainingPct: 50 },
      ],
    })
    expect(zeroRate.projectionStatus).toBe('projected')
    expect(zeroRate.willDepleteBeforeReset).toBe(false)
    expect(zeroRate.reason).toBeNull()
  })

  it('discards samples before mid-cycle rebound (reset) and uses only post-reset samples', () => {
    // Before reset: 11:05 -> 40%, 11:20 -> 10%. Reset at 11:25 -> 95%. 11:40 -> 93%.
    // Post-reset span: 11:25 -> 11:40 = 15 min, drop = 2% (rate = 8%/h).
    // At 12:00 R=90%, ETA = +11.25h >> T (14:00) -> should NOT alert!
    const res = evaluateWindowAlert({
      channelId: 'codex',
      windowKey: 'five_hour',
      remainingPct: 90,
      resetTime: resetAt1400,
      now,
      samples: [
        { sampledAt: '2026-12-06T11:05:00Z', remainingPct: 40 },
        { sampledAt: '2026-12-06T11:20:00Z', remainingPct: 10 },
        { sampledAt: '2026-12-06T11:25:00Z', remainingPct: 95 },
        { sampledAt: '2026-12-06T11:40:00Z', remainingPct: 93 },
      ],
    })
    expect(res.projectionStatus).toBe('projected')
    expect(res.willDepleteBeforeReset).toBe(false)
    expect(res.reason).toBeNull()
  })

  it('handles unknown R vs R=0 properly', () => {
    const unknownR = evaluateWindowAlert({
      channelId: 'codex',
      windowKey: 'five_hour',
      remainingPct: null,
      resetTime: resetAt1400,
      now,
      samples: [
        { sampledAt: t0, remainingPct: 80 },
        { sampledAt: t30, remainingPct: 50 },
      ],
    })
    expect(unknownR.remainingPct).toBeNull()
    expect(unknownR.isLow).toBe(false)
    expect(unknownR.projectionStatus).toBe('unprojected')
    expect(unknownR.reason).toBeNull()

    const zeroR = evaluateWindowAlert({
      channelId: 'codex',
      windowKey: 'five_hour',
      remainingPct: 0,
      resetTime: resetAt1400,
      now,
      samples: [
        { sampledAt: t0, remainingPct: 40 },
        { sampledAt: t30, remainingPct: 20 },
      ],
    })
    expect(zeroR.remainingPct).toBe(0)
    expect(zeroR.isLow).toBe(true)
    expect(zeroR.willDepleteBeforeReset).toBe(true)
    expect(zeroR.reason).toBe('deplete_before_reset')
    expect(zeroR.alsoLow).toBe(true)
  })

  it('includes date in ETA / reset text when crossing calendar day and uses 6h lookback for weekly windows', () => {
    const crossDayReset = new Date(now.getTime() + 36 * 60 * 60 * 1000)
    const weekly = evaluateWindowAlert({
      channelId: 'codex',
      windowKey: 'seven_day',
      remainingPct: 30,
      resetTime: crossDayReset,
      now,
      samples: [
        { sampledAt: new Date(now.getTime() - 5 * 60 * 60 * 1000), remainingPct: 55 },
        { sampledAt: new Date(now.getTime() - 1 * 60 * 60 * 1000), remainingPct: 35 },
      ],
    })
    expect(weekly.lookbackHours).toBe(WEEKLY_LOOKBACK_HOURS)
    expect(weekly.willDepleteBeforeReset).toBe(true)
    expect(weekly.detailText).toMatch(/\d{2}-\d{2} \d{2}:\d{2}/)

    const fiveHour = evaluateWindowAlert({
      channelId: 'codex',
      windowKey: 'five_hour',
      remainingPct: 50,
      resetTime: resetAt1400,
      now,
      samples: [],
    })
    expect(fiveHour.lookbackHours).toBe(FIVE_HOUR_LOOKBACK_HOURS)
  })
})

function s15Start(d: Date) {
  return d
}

describe('HomePage 额度预警 panel rendering', () => {
  const project = snapshot.projects[0]
  const now = new Date('2026-12-06T12:00:00Z')

  it('renders depletion alert with low-quota badge when both conditions apply', () => {
    const tools: MachineQuotaTool[] = [
      {
        channel_id: 'codex',
        detected: true,
        detection: 'cli',
        settings: { web_read_enabled: true, disabled_reason: null },
        readings: [
          {
            channel_id: 'codex',
            source: 'web',
            window: 'five_hour',
            label: 'five_hour',
            remaining_fraction: 0.08,
            sampled_at: '2026-12-06T11:55:00Z',
            reset_time: '2026-12-06T15:00:00Z',
          },
        ],
        channel_sample_state: [],
      },
    ]
    const history: Record<string, QuotaHistoryResult | null> = {
      codex: {
        channel_id: 'codex',
        readings: [
          { channel_id: 'codex', source: 'web', window: 'five_hour', label: 'five_hour', remaining_fraction: 0.4, sampled_at: '2026-12-06T11:10:00Z', reset_time: '2026-12-06T15:00:00Z' },
          { channel_id: 'codex', source: 'web', window: 'five_hour', label: 'five_hour', remaining_fraction: 0.1, sampled_at: '2026-12-06T11:50:00Z', reset_time: '2026-12-06T15:00:00Z' },
        ],
      },
    }

    render(
      <UiProvider>
        <HomePage project={project} tokenHistory={null} machineQuotaTools={tools} machineQuotaHistoryByChannel={history} selection={null} now={now} />
      </UiProvider>,
    )

    expect(screen.getByText('Codex · 5 小时')).toBeVisible()
    expect(screen.getByText(/预计 .* 耗尽 · .* 重置/)).toBeVisible()
    expect(screen.getByText('低额度')).toBeVisible()
  })

  it('renders low-quota-only row without depletion projection', () => {
    const tools: MachineQuotaTool[] = [
      {
        channel_id: 'claude',
        detected: true,
        detection: 'credential_file',
        settings: { web_read_enabled: true, disabled_reason: null },
        readings: [
          {
            channel_id: 'claude',
            source: 'web',
            window: 'five_hour',
            label: 'five_hour',
            remaining_fraction: 0.09,
            sampled_at: '2026-12-06T11:55:00Z',
            reset_time: null,
          },
        ],
        channel_sample_state: [],
      },
    ]

    render(
      <UiProvider>
        <HomePage project={project} tokenHistory={null} machineQuotaTools={tools} machineQuotaHistoryByChannel={{}} selection={null} now={now} />
      </UiProvider>,
    )

    expect(screen.getByText('Claude · 5 小时')).toBeVisible()
    expect(screen.getByText('剩余 ≤ 10%')).toBeVisible()
  })

  it('renders empty state with projection explanation when all windows are projected safe', () => {
    const tools: MachineQuotaTool[] = [
      {
        channel_id: 'codex',
        detected: true,
        detection: 'cli',
        settings: { web_read_enabled: true, disabled_reason: null },
        readings: [
          {
            channel_id: 'codex',
            source: 'web',
            window: 'five_hour',
            label: 'five_hour',
            remaining_fraction: 0.8,
            sampled_at: '2026-12-06T11:55:00Z',
            reset_time: '2026-12-06T14:00:00Z',
          },
        ],
        channel_sample_state: [],
      },
    ]
    const history: Record<string, QuotaHistoryResult | null> = {
      codex: {
        channel_id: 'codex',
        readings: [
          { channel_id: 'codex', source: 'web', window: 'five_hour', label: 'five_hour', remaining_fraction: 0.9, sampled_at: '2026-12-06T11:10:00Z', reset_time: '2026-12-06T14:00:00Z' },
          { channel_id: 'codex', source: 'web', window: 'five_hour', label: 'five_hour', remaining_fraction: 0.82, sampled_at: '2026-12-06T11:50:00Z', reset_time: '2026-12-06T14:00:00Z' },
        ],
      },
    }

    const summary = evaluateMachineQuotaAlerts(tools, history, now)
    expect(summary.alerts).toHaveLength(0)
    expect(summary.emptySummary).toBe('按近 1 小时消耗速度推算，所有窗口都撑得到重置')

    render(
      <UiProvider>
        <HomePage project={project} tokenHistory={null} machineQuotaTools={tools} machineQuotaHistoryByChannel={history} selection={null} now={now} />
      </UiProvider>,
    )

    expect(screen.getByText('暂无预警')).toBeVisible()
    expect(screen.getByText('按近 1 小时消耗速度推算，所有窗口都撑得到重置')).toBeVisible()
  })

  it('renders empty state with insufficient sample note when history is missing or too short', () => {
    const tools: MachineQuotaTool[] = [
      {
        channel_id: 'codex',
        detected: true,
        detection: 'cli',
        settings: { web_read_enabled: true, disabled_reason: null },
        readings: [
          {
            channel_id: 'codex',
            source: 'web',
            window: 'five_hour',
            label: 'five_hour',
            remaining_fraction: 0.75,
            sampled_at: '2026-12-06T11:55:00Z',
            reset_time: '2026-12-06T14:00:00Z',
          },
        ],
        channel_sample_state: [],
      },
    ]

    render(
      <UiProvider>
        <HomePage project={project} tokenHistory={null} machineQuotaTools={tools} machineQuotaHistoryByChannel={{}} selection={null} now={now} />
      </UiProvider>,
    )

    expect(screen.getByText('暂无预警')).toBeVisible()
    expect(screen.getByText('样本不足，未推算')).toBeVisible()
  })
})
