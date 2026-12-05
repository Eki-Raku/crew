import { channelQuota, channelQuotaText, type SnapChannel, type SnapTask } from '@/frame/chrome'

export function quotaRow(channel: SnapChannel, now: Date) {
  const view = channelQuota(channel, now)
  const window = view.windows.reduce<(typeof view.windows)[number] | null>(
    (lowest, item) => !lowest || item.pct < lowest.pct ? item : lowest, null)
  return { channel, status: view.status, window, description: channelQuotaText(channel, now) }
}

export const eventLegend = [
  { label: '交付', color: 'var(--cw-accent)' },
  { label: '签收通过', color: 'var(--cw-status-done)' },
  { label: '退回', color: 'var(--cw-status-waiting)' },
  { label: '失败', color: 'var(--cw-status-failed)' },
]

const taipeiDay = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit',
})

export function weeklyEvents(tasks: SnapTask[], now: Date) {
  const end = now.getTime()
  const days = Array.from({ length: 7 }, (_, i) => taipeiDay.format(end - (6 - i) * 86400000))
  const data = days.map(day => ({
    label: day.slice(5), value: [0, 0, 0, 0], color: eventLegend.map(item => item.color),
  }))
  const activity: { title: string; label: string; at: string }[] = []
  let hasEvents = false
  for (const task of tasks) {
    function record(at: string | null | undefined, series: number) {
      if (!at) return
      const time = Date.parse(at)
      if (!Number.isFinite(time) || time > end) return
      const day = days.indexOf(taipeiDay.format(time))
      if (day < 0) return
      activity.push({ at, title: task.title, label: series < 0 ? '领取' : eventLegend[series].label })
      if (series < 0) return
      data[day].value[series]++
      hasEvents = true
    }
    for (const execution of task.executions ?? []) {
      record(execution.claim?.at, execution.claim?.state === 'failed' ? 3 : -1)
      record(execution.delivery?.at, 0)
      if (execution.review?.outcome === 'accepted') record(execution.review.at, 1)
      if (execution.review?.outcome === 'returned') record(execution.review.at, 2)
    }
  }
  activity.sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
  return { data: hasEvents ? data : [], activity }
}

/** 首页所需的 resource.observed 投影。当前宿主尚未提供历史。 */
export interface UsageSample {
  measure: 'tokens' | 'credits' | 'quota' | 'cost'
  channel_id: string
  model?: string
  execution_id?: string
  quota_group_id: string | null
  unit: string
  value: number | null
  scope: 'delta' | 'cumulative' | 'remaining'
  estimated: boolean
  sampled_at: string
  status: 'available' | 'exhausted' | 'unknown'
}

export function weeklyTokens(samples: readonly UsageSample[], now: Date) {
  const end = now.getTime()
  const firstDay = taipeiDay.format(end - 6 * 86400000)
  const days = new Map<string, number>()
  const previous = new Map<string, UsageSample>()
  let estimated = false
  let total = 0
  const ordered = samples.filter(s => s.measure === 'tokens' && s.scope !== 'remaining'
    && Date.parse(s.sampled_at) <= end).sort((a, b) => Date.parse(a.sampled_at) - Date.parse(b.sampled_at))
  for (const sample of ordered) {
    if (sample.value === null || !Number.isFinite(sample.value) || sample.value < 0 || sample.status === 'unknown') continue
    const day = taipeiDay.format(Date.parse(sample.sampled_at))
    let amount = sample.value
    let approximate = sample.estimated
    if (sample.scope === 'cumulative') {
      const key = JSON.stringify([sample.channel_id, sample.model, sample.unit, sample.execution_id, sample.quota_group_id])
      const baseline = previous.get(key)
      previous.set(key, sample)
      if (baseline?.value == null || amount < baseline.value) continue
      amount -= baseline.value
      approximate ||= baseline.estimated
    }
    if (day < firstDay) continue
    days.set(day, (days.get(day) ?? 0) + amount)
    total += amount
    estimated ||= approximate
  }
  return { total, estimated, data: Array.from(days, ([day, value]) => ({ label: day.slice(5), value })) }
}
