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
  const totals = [0, 0, 0, 0]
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
      totals[series]++
    }
    for (const execution of task.executions ?? []) {
      record(execution.claim?.at, execution.claim?.state === 'failed' ? 3 : -1)
      record(execution.delivery?.at, 0)
      if (execution.review?.outcome === 'accepted') record(execution.review.at, 1)
      if (execution.review?.outcome === 'returned') record(execution.review.at, 2)
    }
  }
  const outcomes = totals[1] + totals[2] + totals[3]
  activity.sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
  return { data: totals.some(Boolean) ? data : [], activity, rate: outcomes ? totals[1] / outcomes : null }
}
