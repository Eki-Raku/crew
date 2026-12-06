import type { TaskEvent, TaskEventPage } from '@/features/types'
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
  { label: '新建任务', color: 'var(--cw-status-running)' },
]
const CREATED = 4
export interface CreatedTask { title: string; at: string }

const taipeiDay = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit',
})

function calendarDays(now: Date, tz: string) {
  const formatter = tz === 'Asia/Taipei' ? taipeiDay : new Intl.DateTimeFormat('sv-SE', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
  })
  const today = formatter.format(now)
  const days = Array.from({ length: 8 }, (_, index) => {
    const date = new Date(today + 'T00:00:00Z')
    date.setUTCDate(date.getUTCDate() + index - 6)
    return date.toISOString().slice(0, 10)
  })
  return { formatter, days }
}

export function eventRange(now: Date, tz = 'Asia/Taipei') {
  const { days, formatter } = calendarDays(now, tz)
  const clock = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit',
    second: '2-digit', hourCycle: 'h23', timeZoneName: 'longOffset' })
  function start(day: string) {
    // Find the first local instant, including zones that skip or repeat midnight.
    const utc = Date.parse(day + 'T00:00:00Z') / 1000
    let low = utc - 18 * 3600
    let high = utc + 18 * 3600
    while (low < high) {
      const mid = Math.floor((low + high) / 2)
      if (formatter.format(mid * 1000) < day) low = mid + 1
      else high = mid
    }
    const parts = Object.fromEntries(clock.formatToParts(low * 1000).map(p => [p.type, p.value]))
    const offset = parts.timeZoneName.slice(3) || '+00:00'
    return formatter.format(low * 1000) + 'T' + parts.hour + ':' + parts.minute + ':' + parts.second + offset
  }
  return { from: start(days[0]), to: start(days[7]), tz }
}

export function weeklyEvents(events: TaskEvent[], now: Date, tz = 'Asia/Taipei',
  coverage: TaskEventPage['coverage']['status'] = 'unknown', created: CreatedTask[] = []) {
  const { formatter, days } = calendarDays(now, tz)
  const rows = days.slice(0, 7).map(day => ({
    label: day.slice(5), value: eventLegend.map(() => 0), color: eventLegend.map(item => item.color),
  }))
  const series = { delivered: 0, review_passed: 1, returned: 2, failed: 3 }
  const activity = []
  for (const event of events) {
    const row = rows[days.indexOf(formatter.format(Date.parse(event.at)))]
    if (!row) continue
    let label = '领取'
    if (event.type !== 'claimed') {
      const index = series[event.type]
      row.value[index]++
      label = eventLegend[index].label
    }
    activity.push({ at: event.at, title: event.task_title, label })
  }
  const end = now.getTime()
  for (const item of created) {
    const time = Date.parse(item.at)
    const row = Number.isFinite(time) && time <= end ? rows[days.indexOf(formatter.format(time))] : undefined
    if (!row) continue
    row.value[CREATED]++
    activity.push({ at: item.at, title: item.title, label: eventLegend[CREATED].label })
  }
  activity.sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
  // 覆盖不完整时，没有事件的日子不能画成 0：保留日期标签，但不画柱（空数组）
  const data = rows.map(row => coverage === 'complete' || row.value.some(Boolean) ? row : { ...row, value: [] as number[] })
  return { data, activity }
}

export function snapshotWeeklyEvents(tasks: SnapTask[], now: Date, created: CreatedTask[] = []) {
  const end = now.getTime()
  const days = calendarDays(now, 'Asia/Taipei').days.slice(0, 7)
  const data = days.map(day => ({
    label: day.slice(5), value: eventLegend.map(() => 0), color: eventLegend.map(item => item.color),
  }))
  const activity: { title: string; label: string; at: string }[] = []
  let hasEvents = false
  for (const task of [...tasks, ...created.map(item => ({ title: item.title, created: item.at, executions: [] }))]) {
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
    if ('created' in task) record(task.created, CREATED)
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
