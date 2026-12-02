// The controller can inspect local dispatches even before an employee is bound.
export function taskTimeline(snap) {
  if (!snap) return []
  const kinds = {
    started: '派发已启动',
    delivered: '交付回执',
    failed: '失败回执',
  }
  return snap.events
    .filter((e) => e.source === 'host' && kinds[e.type])
    .map((e) => ({
      time: new Date(e.time).toLocaleString(),
      type: kinds[e.type],
      summary: snap.request.prompt,
      task: snap.request.task,
      run: snap.request.run,
      artifact: e.type === 'delivered' ? snap.artifact : '',
    }))
}

export function renderTimeline(events) {
  const list = document.createElement('ol')
  list.className = 'timeline'
  list.setAttribute('aria-label', '任务派发与回执')
  for (const event of events) {
    const item = document.createElement('li')
    for (const value of [
      event.time,
      event.type,
      event.summary,
      event.task,
      event.run,
      event.artifact,
    ].filter(Boolean)) {
      const line = document.createElement('div')
      line.textContent = value
      item.append(line)
    }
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
