import type { TaskEvent, TaskEventPage, TokenUsagePage, TokenUsageRow } from '@/features/types'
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
  coverage: TaskEventPage['coverage']['status'] = 'unknown') {
  const { formatter, days } = calendarDays(now, tz)
  const rows = days.slice(0, 7).map(day => ({
    label: day.slice(5), value: [0, 0, 0, 0], color: eventLegend.map(item => item.color),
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
  activity.sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
  // 覆盖不完整时，没有事件的日子不能画成 0：保留日期标签，但不画柱（空数组）
  const data = rows.map(row => coverage === 'complete' || row.value.some(Boolean) ? row : { ...row, value: [] as number[] })
  return { data, activity }
}

export function snapshotWeeklyEvents(tasks: SnapTask[], now: Date) {
  const end = now.getTime()
  const days = calendarDays(now, 'Asia/Taipei').days.slice(0, 7)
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

const fields = ['fresh_input', 'cache_read', 'cache_write', 'output'] as const
const fieldNames = { fresh_input: '输入', cache_read: '缓存读', cache_write: '缓存写', output: '输出' }
const palette = [1, 6, 3, 4, 2, 5].map(index => `var(--ui-chart-${index})`)

export function tokenUsageView(page: TokenUsagePage | null, channels: readonly Pick<SnapChannel, 'id' | 'name'>[],
  now: Date, tz = 'Asia/Taipei') {
  const dates = calendarDays(now, tz).days.slice(0, 7)
  // Already-bucketed rows cannot be reassigned to a different time zone.
  const rows = page?.tz === tz ? page.rows.filter(row => dates.includes(row.day)) : []
  const names = new Map(channels.map(channel => [channel.id, channel.name]))
  const used = new Set(rows.map(row => row.channel_id))
  const ids = [...new Set([...names.keys(), ...Array.from(used).sort()])].filter(id => used.has(id))
  const series = ids.map(id => {
    const index = channels.findIndex(channel => channel.id === id)
    const fallback = Array.from(id).reduce((hash, char) => (hash * 31 + char.charCodeAt(0)) >>> 0, 0)
    return { label: names.get(id) ?? id, color: palette[(index < 0 ? fallback : index) % palette.length] }
  })
  const groups = new Map<string, TokenUsageRow[]>()
  const daily = new Map<string, number[]>()
  let total: number | null = null
  for (const row of rows) {
    const key = JSON.stringify([row.channel_id, row.model])
    const group = groups.get(key) ?? []
    group.push(row)
    groups.set(key, group)
    const known = fields.map(field => row[field]).filter(value => value !== null)
    if (!known.length) continue
    const amount = known.reduce((sum, value) => sum + value, 0)
    const day = daily.get(row.day) ?? ids.map(() => 0)
    day[ids.indexOf(row.channel_id)] += amount
    daily.set(row.day, day)
    total = (total ?? 0) + amount
  }
  const days = dates.map(date => ({
    label: date.slice(5), color: series.map(item => item.color),
    value: daily.get(date) ?? (page?.tz === tz && page.coverage.status === 'complete' && !rows.some(row => row.day === date)
      ? ids.map(() => 0) : []),
  }))
  const models = Array.from(groups, ([key, group]) => {
    const first = group[0]
    const missing = fields.filter(field => group.some(row => row[field] === null))
    const sum = (field: typeof fields[number]) => group.reduce((n, row) => n + (row[field] ?? 0), 0)
    const known = group.some(row => fields.some(field => row[field] !== null))
    return { key, model: first.model ?? '未知模型', channel: names.get(first.channel_id) ?? first.channel_id,
      input: missing.includes('fresh_input') ? null : sum('fresh_input'),
      output: missing.includes('output') ? null : sum('output'),
      cache: missing.includes('cache_read') || missing.includes('cache_write') ? null : sum('cache_read') + sum('cache_write'),
      total: known ? fields.reduce((n, field) => n + sum(field), 0) : null,
      missing: missing.map(field => fieldNames[field]),
    }
  }).sort((a, b) => (b.total ?? -1) - (a.total ?? -1) || a.key.localeCompare(b.key))
  const notes: string[] = []
  if (page?.coverage.missing_fields.length) notes.push('缺' + page.coverage.missing_fields.map(f => fieldNames[f]).join('、') + '分项')
  if (page?.coverage.undated_sessions) notes.push(page.coverage.undated_sessions + ' 个会话未分日，未计入每日趋势')
  if (rows.some(row => row.estimated)) notes.push('含估算')
  if (rows.length && days.some(day => !day.value.length)) notes.push('空白日期缺少采样')
  return { total, days, series, models, notes }
}
