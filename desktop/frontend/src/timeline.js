// Journal timestamps are RFC3339Nano. Preserve sub-millisecond gaps when sorting.
function instant(iso) {
  const millis = Date.parse(iso)
  if (!Number.isFinite(millis)) return null
  const fraction = (iso.match(/\.(\d+)/)?.[1] || '').padEnd(9, '0')
  return BigInt(millis) * 1000000n + BigInt(fraction.slice(3, 9) || 0)
}

const clock = new Intl.DateTimeFormat(undefined, {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  fractionalSecondDigits: 3,
  hourCycle: 'h23',
  timeZoneName: 'short',
})
const localTime = (iso) => clock.format(new Date(iso))

export function taskTimeline(snap) {
  if (!snap) return []
  const kinds = {
    started: '派发已启动',
    delivered: '交付回执',
    failed: '失败回执',
  }
  const gaps = new Map()
  for (const gap of snap.gaps || []) {
    const from = instant(gap.from),
      to = instant(gap.to)
    if (from === null || to === null || from >= to) continue
    gaps.set(from + '-' + to, { from, to, gap })
  }
  const rows = Array.from(gaps.values(), ({ from, gap }) => ({
    at: from,
    type: '观测空窗',
    source: '来源：桌面观察者检查点',
    time: '起 ' + localTime(gap.from) + ' · 止 ' + localTime(gap.to),
    rawTimes: [gap.from, gap.to],
    task: snap.request.task,
    run: snap.request.run,
  }))
  for (const event of snap.events) {
    if (event.source !== 'host' || !Object.hasOwn(kinds, event.type)) continue
    const at = instant(event.time)
    if (at === null) continue
    const recovered = Array.from(gaps.values()).some(
      (g) => at > g.from && at <= g.to,
    )
    rows.push({
      at,
      time: localTime(event.time),
      rawTimes: [event.time],
      type: kinds[event.type],
      source: recovered
        ? '来源：独立宿主日志 · 重连回补'
        : '来源：独立宿主日志',
      summary: snap.request.prompt,
      task: snap.request.task,
      run: snap.request.run,
      artifact: event.type === 'delivered' ? snap.artifact : '',
    })
  }
  return rows.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))
}

export function renderTimeline(events) {
  const list = document.createElement('ol')
  list.className = 'timeline'
  list.setAttribute('aria-label', '任务派发、回执与观测空窗')
  for (const event of events) {
    const item = document.createElement('li')
    for (const value of [
      event.time,
      event.type,
      event.source,
      event.summary,
      event.task,
      event.run,
      event.artifact,
    ].filter(Boolean)) {
      const line = document.createElement('div')
      line.textContent = value
      item.append(line)
    }
    const evidence = document.createElement('details')
    const label = document.createElement('summary')
    label.textContent = '原始时间（UTC）'
    evidence.append(label)
    for (const timestamp of event.rawTimes) {
      const stamp = document.createElement('time')
      stamp.dateTime = timestamp
      stamp.textContent = timestamp
      evidence.append(stamp)
    }
    item.append(evidence)
    const link = document.createElement('button')
    link.dataset.role = '本机任务'
    link.dataset.tab = event.artifact ? '产物' : '进度'
    link.textContent = event.artifact ? '查看产物' : '查看执行'
    item.append(link)
    list.append(item)
  }
  if (!events.length) {
    const item = document.createElement('li')
    item.textContent = '暂无派发或回执记录'
    list.append(item)
  }
  return list.outerHTML
}
