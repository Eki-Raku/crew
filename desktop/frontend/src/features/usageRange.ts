/** 计算用量历史查询区间：最近 7 个本地日（6 天前本地 0 点至当前时刻，带本地时区偏移） */
export function usageRange(
  now: Date = new Date(),
  tz: string = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
): { from: string; to: string; tz: string } {
  const dayFormatter = new Intl.DateTimeFormat('sv-SE', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  })
  const clock = new Intl.DateTimeFormat('en-GB', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
    timeZoneName: 'longOffset',
  })

  function formatWithOffset(ms: number): string {
    const parts = Object.fromEntries(clock.formatToParts(ms).map((p) => [p.type, p.value]))
    const offset = parts.timeZoneName.slice(3) || '+00:00'
    return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}${offset}`
  }

  const today = dayFormatter.format(now)
  const startDate = new Date(`${today}T00:00:00Z`)
  startDate.setUTCDate(startDate.getUTCDate() - 6)
  const startDay = startDate.toISOString().slice(0, 10)

  // 二分查找该本地日的第一瞬间，兼容夏令时跳变
  const utc = Date.parse(`${startDay}T00:00:00Z`) / 1000
  let low = utc - 18 * 3600
  let high = utc + 18 * 3600
  while (low < high) {
    const mid = Math.floor((low + high) / 2)
    if (dayFormatter.format(mid * 1000) < startDay) low = mid + 1
    else high = mid
  }

  return {
    from: formatWithOffset(low * 1000),
    to: formatWithOffset(now.getTime()),
    tz,
  }
}
